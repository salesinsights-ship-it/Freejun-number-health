// Portal-led number management: FreJun assignment push, quarantine, swap, rest, bulk actions.
const assert = require('assert');
const { makeRuntime } = require('./harness');

let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 3).join('\n    ')); process.exitCode = 1; }
}

const R = makeRuntime({ now: '2026-11-24T07:05:00+05:30' });
const run = R.run;
const slack = [];
R.fetchHandlers.push((url, o) => { if (url.startsWith('https://hooks.slack.com/')) { slack.push(JSON.parse(o.payload)); return { code: 200, body: 'ok' }; } });
const titles = () => slack.map(s => s.text);

// ---- FreJun simulator (state changes when the assign API is called) ----
const FJ = {
  users: [
    { user_id: 'u_rahul', first_name: 'Rahul', last_name: 'Sharma', email: 'rahul@suraasa.com' },
    { user_id: 'u_priya', first_name: 'Priya', last_name: 'Rao', email: 'priya@suraasa.com' }
  ],
  vns: {}
};
for (let i = 1; i <= 6; i++) FJ.vns['vn' + i] = { name: 'Line ' + i, number: '981100000' + i, country_code: '+91', virtual_number_id: 'vn' + i, outbound_user_ids: [], inbound_user_id: null };
const assignCalls = [];
R.fetchHandlers.unshift((url, o) => {
  if (!url.startsWith('https://api.frejun.com')) return;
  if (url.includes('retrieve-virtual-numbers')) return { code: 200, body: { success: true, data: Object.values(FJ.vns) } };
  if (url.includes('/integrations/users/')) return { code: 200, body: { success: true, data: FJ.users } };
  if (url.includes('assign-virtual-numbers')) {
    const b = JSON.parse(o.payload); assignCalls.push(b);
    assert.strictEqual(o.method, 'post');
    b.outbound_cvn_ids.forEach(id => {
      const v = FJ.vns[id];
      if (b.operation === 'add' && !v.outbound_user_ids.includes(b.user_id)) v.outbound_user_ids.push(b.user_id);
      if (b.operation === 'remove') v.outbound_user_ids = v.outbound_user_ids.filter(u => u !== b.user_id);
    });
    return { code: 200, body: { success: true, message: 'ok' } };
  }
});
const N = i => R.rows('Numbers').find(n => n.phone === '+91981100000' + i);
const ops = (n, type) => R.rows('Queue').filter(q => q.numberId === n.id && (!type || q.opType === type));

console.log('Setup');
t('defaults: rename OFF, propose swap, push on', () => {
  run('setup()');
  run("setSecret('SLACK_WEBHOOK_URL','https://hooks.slack.com/services/T/B/X')");
  assert.strictEqual(run("getSetting('FREJUN_RENAME_MODE')"), 'OFF');
  assert.strictEqual(run("getSetting('SPAM_ACTION')"), 'PROPOSE_SWAP');
  run("api_upsertRep({email:'rahul@suraasa.com', fullName:'Rahul Sharma'})");
  run("api_upsertRep({email:'priya@suraasa.com', fullName:'Priya Rao'})");
  run("api_upsertRep({email:'nofrejun@suraasa.com', fullName:'Not On FreJun'})");
  run("setSecret('FREJUN_API_KEY','k_123456')"); run("api_saveSetting('FREJUN_ENABLED','TRUE')");
  const s = run('api_verifyNow()');
  assert.strictEqual(s.registered, 6);
  assert.strictEqual(R.rows('Reps').find(r => r.email === 'rahul@suraasa.com').frejunUserId, 'u_rahul');
  run('hourlyJob()');
  R.rows('Numbers').forEach(n => run(`api_submitCheck('${n.id}', {result:'FALSE', truecallerName:'Suraasa'})`));
});

console.log('Assignment push to FreJun');
t('assign in portal -> FreJun outbound user set, confirmed by read-back; no rename task', () => {
  slack.length = 0;
  run(`api_assign('${N(1).id}', 'rahul@suraasa.com', '2026-11-24')`);
  assert.deepStrictEqual(FJ.vns.vn1.outbound_user_ids, ['u_rahul']);
  assert.strictEqual(assignCalls[0].inbound_cvn_ids[0], 'vn1', 'inbound set too');
  const n = N(1);
  assert.strictEqual(n.frejunPushStatus, 'IN_SYNC');
  assert.strictEqual(n.portalName, 'Rahul Sharma - 24 Nov 2026');
  assert.strictEqual(n.frejunSyncStatus, 'PORTAL_NAME_ONLY');
  assert.strictEqual(ops(n, 'FREJUN_RENAME').length, 0, 'no rename work when mode OFF');
  assert.strictEqual(ops(n, 'FREJUN_ASSIGN')[0].status, 'CONFIRMED');
  assert(!n.actionRequired.includes('Rename'));
  assert(JSON.stringify(slack).includes('FreJun assignment pushed'));
});

t('reassign -> remove old rep, add new rep in FreJun; sync does not bounce it back', () => {
  run(`api_assign('${N(1).id}', 'priya@suraasa.com', '2026-11-24')`);
  assert.deepStrictEqual(FJ.vns.vn1.outbound_user_ids, ['u_priya']);
  run('api_verifyNow()');
  const n = N(1);
  assert.strictEqual(n.repEmail, 'priya@suraasa.com');
  assert.strictEqual(ops(n, 'FREJUN_ASSIGN').filter(q => q.status === 'CONFIRMED').length, 3);
});

t('rep missing in FreJun -> push BLOCKED with action, portal still assigned', () => {
  const r = run(`api_assign('${N(2).id}', 'nofrejun@suraasa.com', '2026-11-24')`);
  assert.strictEqual(r.push.status, 'BLOCKED');
  assert(N(2).actionRequired.includes('not found in FreJun'));
  assert.strictEqual(N(2).allocationStatus, 'Assigned');
  run(`api_unassign('${N(2).id}')`);
});

console.log('Spam lifecycle');
t('new spam on assigned number (PROPOSE_SWAP): stays with rep, swap recommended', () => {
  slack.length = 0;
  run(`api_submitCheck('${N(1).id}', {result:'TRUE', truecallerName:'Edu Spam', spamCategory:'Sales'})`);
  const n = N(1);
  assert.strictEqual(n.allocationStatus, 'Assigned');
  assert(n.actionRequired.includes('Review: spam number still in use'));
  const msg = JSON.stringify(slack.find(s => s.text.startsWith('🚨')));
  assert(msg.includes('Flagged for review'), msg);
  assert.strictEqual(R.rows('Remediation').filter(c => c.numberId === n.id && c.status === 'Open').length, 1);
});

t('spam number cannot be assigned; candidates are clean + recently verified only', () => {
  assert.throws(() => run(`api_assign('${N(1).id}', 'rahul@suraasa.com', '2026-11-24')`), /cannot be assigned/);
  run(`api_submitCheck('${N(5).id}', {result:'UNKNOWN', error:'app down'})`);
  const c = run(`api_swapCandidates('${N(1).id}')`).map(x => x.phone);
  assert(!c.includes(N(1).phone)); assert(!c.includes(N(5).phone), 'unknown excluded');
  assert(c.includes(N(2).phone));
});

t('swap: spam number quarantined + removed in FreJun; clean number given to same rep', () => {
  slack.length = 0;
  const r = run(`api_swap('${N(1).id}', '${N(3).id}')`);
  assert.strictEqual(r.replacement.phone, N(3).phone);
  assert.strictEqual(N(1).allocationStatus, 'Quarantined');
  assert(N(1).quarantineReason.includes('Edu Spam'));
  assert.deepStrictEqual(FJ.vns.vn1.outbound_user_ids, []);
  assert.deepStrictEqual(FJ.vns.vn3.outbound_user_ids, ['u_priya']);
  assert.strictEqual(N(3).repEmail, 'priya@suraasa.com');
  assert.strictEqual(N(3).allocationName, 'Priya Rao - 24 Nov 2026');
  assert(!N(1).actionRequired.includes('still in use'));
  assert(titles().includes('🔁 Spam Number Replaced'));
  assert(R.rows('History').filter(h => h.eventType === 'NUMBER_SWAPPED').length === 2);
});

t('quarantined number cannot be assigned; FreJun hand-out is enforced back', () => {
  assert.throws(() => run(`api_assign('${N(1).id}', 'rahul@suraasa.com', '2026-11-24', true)`), /quarantined/);
  FJ.vns.vn1.outbound_user_ids = ['u_rahul']; // someone assigns it in FreJun's dashboard
  run('api_verifyNow()'); run('queueJob()');
  assert.deepStrictEqual(FJ.vns.vn1.outbound_user_ids, [], 'portal removed it again');
  assert.strictEqual(N(1).allocationStatus, 'Quarantined');
  assert(R.rows('History').some(h => h.phone === N(1).phone && h.actionStatus === 'ENFORCED'));
});

t('cleared -> rests REST_DAYS, then returns to pool automatically if still clean', () => {
  slack.length = 0;
  run(`api_submitCheck('${N(1).id}', {result:'FALSE'})`);
  const n = N(1);
  assert.strictEqual(n.allocationStatus, 'Quarantined');
  assert.strictEqual(n.quarantineUntil, '2026-12-08');
  assert(JSON.stringify(slack).includes('2026-12-08'));
  run(`api_release('${n.id}', false)`); // allowed manually: verified NOT SPAM
  assert.strictEqual(N(1).allocationStatus, 'Available');
});

t('manual return to pool needs a NOT SPAM result (unless forced)', () => {
  // N1 was released by the previous manual call; re-quarantine it and test rules
  run(`api_quarantine('${N(1).id}', 'test')`);
  run(`api_submitCheck('${N(1).id}', {result:'UNKNOWN', error:'x'})`);
  assert.throws(() => run(`api_release('${N(1).id}', false)`), /NOT SPAM/);
  run(`api_release('${N(1).id}', true)`);
  assert.strictEqual(N(1).allocationStatus, 'Available');
  assert(R.rows('History').some(h => h.eventType === 'RETURNED_TO_POOL' && h.actionStatus === 'FORCED'));
});

t('hourly releaseDue after rest period', () => {
  run(`api_submitCheck('${N(6).id}', {result:'TRUE', truecallerName:'X'})`); // unassigned -> auto-quarantined
  assert.strictEqual(N(6).allocationStatus, 'Quarantined');
  run(`api_submitCheck('${N(6).id}', {result:'FALSE'})`);
  run('hourlyJob()');
  assert.strictEqual(N(6).allocationStatus, 'Quarantined', 'still resting');
  R.setNow('2026-12-09T08:10:00+05:30');
  run('hourlyJob()'); // opens new cycle; N6 spamStatus is still FALSE from last verified result
  assert.strictEqual(N(6).allocationStatus, 'Available');
  assert(titles().includes('♻️ Numbers returned to the pool'));
});

t('default PROPOSE_SWAP keeps spam number with rep; AUTO_SWAP is opt-in only', () => {
  R.rows('Numbers').forEach(n => run(`api_submitCheck('${n.id}', {result:'FALSE'})`));
  assert.throws(() => run("api_saveSetting('SPAM_ACTION','ROTATE')"), /ALERT_ONLY, PROPOSE_SWAP or AUTO_SWAP/);
  assert.strictEqual(run("getSetting('SPAM_ACTION')"), 'PROPOSE_SWAP');
  run(`api_assign('${N(4).id}', 'rahul@suraasa.com', '2026-12-09')`);
  run(`api_submitCheck('${N(4).id}', {result:'TRUE', truecallerName:'Scam'})`);
  assert.strictEqual(N(4).allocationStatus, 'Assigned', 'stays with rep until a person decides');
  assert(N(4).actionRequired.includes('Review'));
});

t('pool-low alert once per day', () => {
  run("api_saveSetting('POOL_MIN_AVAILABLE','10')");
  delete R.props.POOL_LOW_ALERTED;
  slack.length = 0;
  run('Pool.checkLow()'); run('Pool.checkLow()');
  assert.strictEqual(titles().filter(x => x.startsWith('📉')).length, 1);
});

console.log('Bulk & spam status management');
t('bulk mark not spam / return to pool / mark spam with name', () => {
  const avail = R.rows('Numbers').filter(n => n.allocationStatus === 'Available').slice(0, 2).map(n => n.id);
  assert.strictEqual(run(`api_bulk(${JSON.stringify(avail)}, 'QUARANTINE', {note:'test'})`).ok, 2);
  const q = R.rows('Numbers').filter(n => n.allocationStatus === 'Quarantined').map(n => n.id);
  let r = run(`api_bulk(${JSON.stringify(q)}, 'MARK_NOT_SPAM', {note:'Verified in Truecaller app'})`);
  assert.strictEqual(r.ok, q.length);
  r = run(`api_bulk(${JSON.stringify(q)}, 'RETURN_TO_POOL', {})`);
  assert.strictEqual(r.ok, q.length, JSON.stringify(r.failed));
  assert(R.rows('Checks').some(c => c.source === 'MANUAL_OVERRIDE' && c.error === 'Verified in Truecaller app'));
  const one = R.rows('Numbers').find(n => n.allocationStatus === 'Available');
  r = run(`api_bulk(['${one.id}'], 'MARK_SPAM', {truecallerName:'Bulk Name', spamCategory:'Telemarketing'})`);
  assert.strictEqual(r.ok, 1);
  const m = R.rows('Numbers').find(n => n.id === one.id);
  assert.strictEqual(m.spamStatus, 'TRUE'); assert.strictEqual(m.truecallerName, 'Bulk Name');
  assert.strictEqual(m.allocationStatus, 'Quarantined', 'available spam number leaves pool');
  r = run(`api_bulk(['${one.id}', 'nope'], 'SWAP', {})`);
  assert.strictEqual(r.failed.length, 2);
});

t('bulk swap of spam numbers still with reps', () => {
  run("api_saveSetting('SPAM_ACTION','PROPOSE_SWAP')");
  const withRep = R.rows('Numbers').filter(n => n.allocationStatus === 'Assigned' && n.spamStatus === 'TRUE').map(n => n.id);
  assert(withRep.length >= 1);
  const r = run(`api_bulk(${JSON.stringify(withRep)}, 'SWAP', {})`);
  assert.strictEqual(r.ok, withRep.length, JSON.stringify(r.failed));
  const p = run('api_pool()');
  assert.strictEqual(p.summary.spamWithReps, 0);
});

t('dashboard + pool summary consistent; no failed queue ops', () => {
  const d = run('api_dashboard()');
  const p = run('api_pool()');
  assert.strictEqual(d.kpi.quarantined, p.summary.quarantined);
  assert.strictEqual(d.kpi.cleanPool, p.summary.cleanAvailable);
  assert.strictEqual(R.rows('Queue').filter(q => q.status === 'FAILED').length, 0);
  assert.strictEqual(R.rows('Queue').filter(q => q.opType === 'FREJUN_RENAME').length, 0, 'never queued renames in OFF mode');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
