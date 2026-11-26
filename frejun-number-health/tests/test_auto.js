// v3 automation: authorised Truecaller API adapter, auto-swap with guardrails, rep Slack notices,
// connectivity-drop diagnosis (spam -> change number; not spam -> keep number).
const assert = require('assert');
const { makeRuntime } = require('./harness');
let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 5).join('\n    ')); process.exitCode = 1; }
}
const R = makeRuntime({ now: '2026-11-26T06:05:00+05:30' });
const run = R.run;
const MAIN = 'https://hooks.slack.com/services/T/B/MAIN', REPS = 'https://hooks.slack.com/services/T/B/REPS';
const slack = [], repsMsgs = [];
let repsDown = false;
R.fetchHandlers.push((url, o) => {
  if (url === REPS) { if (repsDown) return { code: 503, body: 'down' }; repsMsgs.push(JSON.parse(o.payload)); return { code: 200, body: 'ok' }; }
  if (url.startsWith('https://hooks.slack.com/')) { slack.push(JSON.parse(o.payload)); return { code: 200, body: 'ok' }; }
});
const titles = () => slack.map(s => s.text);

// ---------- FreJun simulator ----------
const users = [['u_r', 'Rahul', 'Sharma', 'rahul'], ['u_p', 'Priya', 'Rao', 'priya'], ['u_a', 'Amit', 'Verma', 'amit']].map(([id, f, l, e]) => ({ user_id: id, first_name: f, last_name: l, email: e + '@suraasa.com' }));
const vns = {}; for (let i = 1; i <= 8; i++) vns['vn' + i] = { name: 'Line ' + i, number: '981100000' + i, country_code: '+91', virtual_number_id: 'vn' + i, outbound_user_ids: [], created_at: '2026-01-0' + i };
const ymd = off => new Date(Date.parse('2026-11-26T12:00:00+05:30') + off * 86400000).toISOString().slice(0, 10);
// [recent rate (yesterday+today), baseline rate (2-8 days ago), recent failed share]
const plan = { vn1: [0.09, 0.30, 0.02], vn2: [0.08, 0.32, 0.40], vn3: [0.30, 0.30, 0.02] };
const calls = {};
for (let ago = 0; ago <= 12; ago++) {
  const day = ymd(-ago), list = calls[day] = [];
  Object.entries(plan).forEach(([vn, [recent, base, fail]]) => {
    const n = 40, rate = ago <= 1 ? recent : base, f = ago <= 1 ? fail : 0.02;
    const a = Math.round(n * rate), fl = Math.round(n * f);
    for (let i = 0; i < n; i++) {
      const status = i < a ? 'answered' : i < a + fl ? 'not-reachable' : 'not-answered';
      list.push({ call_id: `${vn}-${day}-${i}`, virtual_number: '+91' + vns[vn].number, call_type: 'outbound', status, call_duration: status === 'answered' ? 80 : 0, candidate_number: '+9170' + ago + vn.slice(2) + String(i).padStart(3, '0') });
    }
  });
}
R.fetchHandlers.unshift((url, o) => {
  if (!url.startsWith('https://api.frejun.com')) return;
  if (url.includes('retrieve-virtual-numbers')) return { code: 200, body: { success: true, data: Object.values(vns) } };
  if (url.includes('/integrations/users/')) return { code: 200, body: { success: true, data: users } };
  if (url.includes('assign-virtual-numbers')) {
    const b = JSON.parse(o.payload);
    (b.outbound_cvn_ids || []).forEach(id => { const v = vns[id]; if (!v) return; v.outbound_user_ids = b.operation === 'add' ? [...new Set(v.outbound_user_ids.concat(b.user_id))] : v.outbound_user_ids.filter(u => u !== b.user_id); });
    return { code: 200, body: { success: true } };
  }
  if (url.includes('/integrations/calls/')) {
    const q = new URL(url).searchParams;
    const [dd, mm, yy] = q.get('date').split(' ')[0].split('/');
    const all = calls[`20${yy}-${mm}-${dd}`] || [];
    const page = +q.get('page'), size = +q.get('page_size');
    return { code: 200, body: { success: true, data: { count: all.length, next: page * size < all.length ? 'n' : null, results: all.slice((page - 1) * size, page * size) } } };
  }
});

// ---------- Authorised Truecaller API simulator ----------
const TC_URL = 'https://tc-partner.example.com/v1/lookup?number={phone}';
const tc = {}; // phone -> {spam, name, type}
let tcHits = 0, tcMode = 'ok', tc429 = 0;
R.fetchHandlers.unshift((url, o) => {
  if (!url.startsWith('https://tc-partner.example.com')) return;
  tcHits++;
  if (o.headers.Authorization !== 'Bearer tc_key_1') return { code: 401, body: { error: 'bad key' } };
  if (tcMode === 'broken') return { code: 200, body: { data: { name: 'X' } } };
  if (tc429 > 0) { tc429--; return { code: 429, body: 'slow down' }; }
  const phone = decodeURIComponent(new URL(url).searchParams.get('number'));
  const s = tc[phone] || { spam: false, name: 'Suraasa' };
  return { code: 200, body: { data: { spam: s.spam, name: s.name, spamType: s.type || null } } };
});

const N = i => R.rows('Numbers').find(n => n.phone === '+91981100000' + i);
const byId = id => R.rows('Numbers').find(n => n.id === id);
const rep = e => R.rows('Reps').find(r => r.email === e + '@suraasa.com');
const hist = (n, ev) => R.rows('History').filter(h => h.numberId === n.id && (!ev || h.eventType === ev));

console.log('Truecaller API adapter');
t('setup + refuses API source until an authorised API is configured', () => {
  run('setup()');
  run(`setSecret('SLACK_WEBHOOK_URL','${MAIN}')`); run(`setSecret('SLACK_REPS_WEBHOOK_URL','${REPS}')`);
  run("setSecret('FREJUN_API_KEY','k_1')"); run("setSetting('FREJUN_ENABLED','TRUE')"); run("setSetting('CALL_BACKFILL_DAYS','12')");
  run("api_upsertRep({email:'rahul@suraasa.com', fullName:'Rahul Sharma', team:'A', slackUserId:'U01RAHUL'})");
  run("api_upsertRep({email:'priya@suraasa.com', fullName:'Priya Rao', team:'B', slackUserId:'U02PRIYA'})");
  run("api_upsertRep({email:'amit@suraasa.com', fullName:'Amit Verma', team:'C'})");
  assert.throws(() => run("api_upsertRep({email:'amit@suraasa.com', fullName:'Amit Verma', slackUserId:'amit'})"), /member ID/);
  assert.strictEqual(rep('rahul').slackUserId, 'U01RAHUL');
  assert.throws(() => run("api_saveSetting('TRUECALLER_SOURCE','API')"), /Configure the Truecaller API first/);
  assert.throws(() => run("api_saveSetting('TRUECALLER_API_URL','http://x.com/?n={phone}')"), /https/);
  assert.throws(() => run("api_saveSetting('TRUECALLER_API_URL','https://search5-noneu.truecaller.com/v2/search?q={phone}')"), /unofficial/);
  assert.throws(() => run("api_saveSetting('TRUECALLER_API_URL','https://x.p.rapidapi.com/lookup?q={phone}')"), /unofficial/);
  run(`api_saveSetting('TRUECALLER_API_URL','${TC_URL}')`);
  run("api_saveSecret('TRUECALLER_API_KEY','tc_key_1')");
  assert.throws(() => run("api_saveSetting('TRUECALLER_SOURCE','API')"), /PROVIDER/);
  run("api_saveSetting('TRUECALLER_API_PROVIDER','Truecaller for Business — test agreement')");
  run("api_saveSetting('TRUECALLER_SOURCE','API')");
  assert.strictEqual(run('Truecaller.isActive()'), true);
});

t('test lookup: SPAM / NOT SPAM / UNKNOWN on missing field, bad key, 429 retry', () => {
  tc['+919999000001'] = { spam: true, name: 'Teacher Jobs', type: 'Telemarketer' };
  let r = run("api_testTruecaller('9999000001')");
  assert.strictEqual(r.conclusion, 'SPAM'); assert.strictEqual(r.truecallerName, 'Teacher Jobs'); assert.strictEqual(r.spamCategory, 'Telemarketing'); assert.strictEqual(r.categoryRaw, 'Telemarketer');
  assert.strictEqual(run("api_testTruecaller('9999000002')").conclusion, 'NOT SPAM');
  tcMode = 'broken';
  r = run("api_testTruecaller('9999000002')");
  assert.strictEqual(r.conclusion, 'UNKNOWN'); assert(/no spam field/.test(r.error));
  tcMode = 'ok';
  run("setSecret('TRUECALLER_API_KEY','wrong')");
  r = run("api_testTruecaller('9999000002')");
  assert.strictEqual(r.conclusion, 'UNKNOWN'); assert(/401/.test(r.error));
  run("setSecret('TRUECALLER_API_KEY','tc_key_1')");
  tc429 = 1;
  r = run("Truecaller.lookupWithRetry('+919999000002')");
  assert.strictEqual(r.sourceStatus, 'OK'); assert.strictEqual(r.tries, 2);
});

console.log('Automatic checks');
t('new FreJun numbers are checked on Truecaller in the hourly run; spam ones never enter the pool', () => {
  tc['+919811000008'] = { spam: true, name: 'Course Offers', type: 'Sales' };
  run('FreJun.sync("SYSTEM")');
  const before = tcHits;
  const r = run('Truecaller.hourly()');
  assert.strictEqual(r.newNumbers, 8); assert.strictEqual(r.spam, 1);
  assert.strictEqual(tcHits - before, 8);
  assert.strictEqual(N(8).allocationStatus, 'Quarantined');
  assert(R.rows('Numbers').every(n => n.lastVerifiedAt), 'all verified');
  assert.strictEqual(run('Truecaller.hourly()').newNumbers, 0, 'not re-checked');
});

t('assign reps; daily cycle runs automatically through the API and closes itself', () => {
  run(`api_assign('${N(1).id}','rahul@suraasa.com','2026-11-01')`);
  run(`api_assign('${N(2).id}','priya@suraasa.com','2026-11-01')`);
  run(`api_assign('${N(3).id}','amit@suraasa.com','2026-11-01')`);
  for (let k = 0; k < 4; k++) run('Calls.sync()');
  R.setNow('2026-11-26T07:05:00+05:30');
  const c = run('Monitoring.openCycle("SYSTEM")');
  assert.strictEqual(c.source, 'API'); assert.strictEqual(c.status, 'CLOSED');
  const checks = R.rows('Checks').filter(x => x.cycleId === '2026-11-26');
  assert.strictEqual(checks.length, 8); assert(checks.every(x => x.source === 'API' && x.sourceStatus === 'OK'));
});

console.log('Connectivity-drop diagnosis + auto-swap');
t('spam caused the drop -> number replaced automatically, rep told why and the new number', () => {
  run("api_saveSetting('SPAM_ACTION','AUTO_SWAP')");
  tc['+919811000001'] = { spam: true, name: 'Teacher Jobs', type: 'Telemarketer' }; // turned spam after this morning's check
  const first = run('Pool.candidates(null)')[0];
  tc[first.phone] = { spam: true, name: 'Spam Risk' }; // the first replacement candidate turned spam too
  slack.length = 0; repsMsgs.length = 0;
  run('Health.computeAll("SYSTEM")');
  const d = run('Diagnose.run("SYSTEM")');
  assert.strictEqual(d.diagnosed, 2, JSON.stringify(d)); assert.strictEqual(d.spam, 1); assert.strictEqual(d.notSpam, 1);

  const old = N(1);
  assert.strictEqual(old.allocationStatus, 'Quarantined');
  assert.strictEqual(old.diagnosisCause, 'Spam on Truecaller');
  const neu = R.rows('Numbers').find(n => n.repEmail === 'rahul@suraasa.com' && n.allocationStatus === 'Assigned');
  assert(neu && neu.phone !== old.phone);
  assert.notStrictEqual(neu.phone, first.phone, 'spam candidate skipped by live check');
  assert.strictEqual(byId(first.id).allocationStatus, 'Quarantined', 'spam candidate left the pool');
  assert(R.rows('Checks').some(c => c.source === 'API_REPLACEMENT_CHECK' && c.phone === neu.phone && c.result === 'FALSE'));

  assert.strictEqual(repsMsgs.length, 1);
  const msg = repsMsgs[0].blocks[0].text.text;
  assert(msg.includes('<@U01RAHUL>'));
  assert(msg.includes(old.phone) && msg.includes(neu.phone));
  assert(msg.includes('Teacher Jobs') && msg.includes('Telemarketing'));
  assert(/Why we checked:\* Connectivity dropped from 30% to 10%/.test(msg), msg);
  assert(msg.includes('FreJun dialer'));
  assert(titles().includes('🤖 Spam Number Replaced Automatically'));
  assert(hist(old, 'NUMBER_SWAPPED').some(h => h.source === 'AUTO_SWAP'));
  assert(hist(neu, 'REP_NOTIFIED').length === 1);
  assert.strictEqual(rep('rahul').autoSwapDates, '2026-11-26');
  assert(R.rows('Remediation').some(c => c.numberId === old.id), 'remediation case opened');
});

t('drop NOT caused by spam -> number kept, likely cause reported (carrier failures)', () => {
  const n = N(2);
  assert.strictEqual(n.allocationStatus, 'Assigned'); assert.strictEqual(n.repEmail, 'priya@suraasa.com');
  assert.strictEqual(n.diagnosisCause, 'Carrier / network failures');
  assert(/Not spam \(checked just now\)/.test(n.diagnosisDetail));
  assert(titles().includes('📉 Connectivity Drop — Number NOT Changed'));
  assert(!repsMsgs.some(m => m.text.startsWith('Priya')));
  assert.strictEqual(N(3).diagnosisAt, '', 'steady number not diagnosed');
  run('Health.computeAll("SYSTEM")');
  assert.strictEqual(N(2).healthStatus, 'Under Review');
  assert(N(2).riskSignals.includes('SHARP_DROP'));
});

t('a number is diagnosed at most once per DIAG_RECHECK_HOURS', () => {
  assert.strictEqual(run('Diagnose.run("SYSTEM")').diagnosed, 0);
});

t('per-rep limit: further spam on the same rep pauses auto-swap and escalates', () => {
  run("api_saveSetting('SWAP_LIMIT_PER_REP','1')");
  const cur = R.rows('Numbers').find(n => n.repEmail === 'rahul@suraasa.com' && n.allocationStatus === 'Assigned');
  tc[cur.phone] = { spam: true, name: 'Spam Likely' };
  slack.length = 0; repsMsgs.length = 0;
  const r = run(`api_checkTruecallerNow('${cur.id}')`);
  assert.strictEqual(r.outcome, 'NEW_SPAM'); assert(/PAUSED/.test(r.poolAction));
  assert.strictEqual(byId(cur.id).allocationStatus, 'Assigned', 'kept until Sales Ops reviews');
  assert(/Auto-swap paused/.test(byId(cur.id).actionRequired));
  assert(titles().includes('⏸️ Auto-swap Paused — Calling Practice Review'));
  assert.strictEqual(repsMsgs.length, 0);
});

t('no clean number -> KEEP (default): rep keeps the number, Sales Ops alerted', () => {
  run("api_saveSetting('SWAP_LIMIT_PER_REP','5')");
  R.rows('Numbers').filter(n => n.allocationStatus === 'Available').forEach(n => run(`Pool.quarantine('${n.id}','Test','SYSTEM')`));
  tc['+919811000003'] = { spam: true, name: 'Fraud', type: 'scam' };
  slack.length = 0;
  const r = run(`api_checkTruecallerNow('${N(3).id}')`);
  assert(/No clean number available/.test(r.poolAction), r.poolAction);
  assert.strictEqual(N(3).allocationStatus, 'Assigned');
  assert.strictEqual(N(3).spamCategory, 'Scam / Fraud');
  assert(titles().includes('🆘 Spam Number — No Clean Replacement'));
});

t('without the API: stale verification -> urgent manual check, number not changed', () => {
  run("api_saveSetting('TRUECALLER_SOURCE','MANUAL')");
  const n = N(2);
  run(`Db.update('Numbers','${n.id}',{lastVerifiedAt:'2026-11-10 07:00:00', lastKnownSpamStatus:'FALSE', diagnosisAt:''})`);
  const d = run(`api_diagnose('${n.id}')`).diagnosis;
  assert.strictEqual(d.cause, 'NEEDS_VERIFICATION');
  assert.strictEqual(N(2).allocationStatus, 'Assigned');
  assert(/URGENT/.test(N(2).actionRequired));
});

t('rep notice is retried through the queue when the reps webhook is down', () => {
  run("api_saveSetting('TRUECALLER_SOURCE','API')");
  run(`Pool.release('${N(5).id}','SYSTEM',true)`);
  run(`api_submitCheck('${N(5).id}', {result:'FALSE'})`);
  repsDown = true; repsMsgs.length = 0;
  tc['+919811000002'] = { spam: true, name: 'Spam', type: 'spam' };
  run(`api_checkTruecallerNow('${N(2).id}')`);
  assert.strictEqual(N(2).allocationStatus, 'Quarantined');
  const q = R.rows('Queue').filter(x => x.opType === 'SLACK_POST' && x.status === 'PENDING');
  assert.strictEqual(q.length, 1);
  repsDown = false;
  R.advance(30);
  run('queueJob()');
  assert.strictEqual(repsMsgs.length, 1);
  assert(repsMsgs[0].blocks[0].text.text.includes('<@U02PRIYA>'));
});

t('hourly job runs the whole chain without errors', () => {
  R.setNow('2026-11-26T15:05:00+05:30');
  run('hourlyJob()');
  const runs = R.rows('RunLog');
  const last = runs.filter(r => r.job === 'HOURLY').pop();
  assert(!last || last.status !== 'FAILED', last && last.details);
  assert(runs.some(r => r.job === 'DIAGNOSE'));
  assert(runs.some(r => r.job === 'TRUECALLER_API'));
});

console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ' total'));
