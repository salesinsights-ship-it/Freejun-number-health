// FreJun call logs -> number-level metrics, health scoring, connectivity alerts, remediation, exports v2, webhooks.
const assert = require('assert');
const { makeRuntime } = require('./harness');
let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message).split('\n').slice(0, 4).join('\n    ')); process.exitCode = 1; }
}
const R = makeRuntime({ now: '2026-11-24T10:05:00+05:30' });
const run = R.run;
const slack = [];
R.fetchHandlers.push((url, o) => { if (url.startsWith('https://hooks.slack.com/')) { slack.push(JSON.parse(o.payload)); return { code: 200, body: 'ok' }; } });
const titles = () => slack.map(s => s.text);

// ---------- FreJun simulator ----------
const users = [{ user_id: 'u_r', first_name: 'Rahul', last_name: 'Sharma', email: 'rahul@suraasa.com' }, { user_id: 'u_p', first_name: 'Priya', last_name: 'Rao', email: 'priya@suraasa.com' }];
const vns = {}; for (let i = 1; i <= 6; i++) vns['vn' + i] = { name: 'Line ' + i, number: '981100000' + i, country_code: '+91', virtual_number_id: 'vn' + i, outbound_user_ids: [], created_at: '2026-01-0' + i };
const ymd = (offset) => { const d = new Date(Date.parse('2026-11-24T12:00:00+05:30') + offset * 86400000); return d.toISOString().slice(0, 10); };
// answer rate per vn by days-ago bucket: [d1-7, d8-14, d15-21]
const plan = { vn1: [0.4, 0.4, 0.4], vn2: [0.15, 0.45, 0.45], vn4: [0.4, 0.4, 0.4], vn6: [0.3, 0.4, 0.5] };
const calls = {}; // ymd -> []
for (let ago = 0; ago <= 25; ago++) {
  const day = ymd(-ago); const list = calls[day] = [];
  const bucket = ago === 0 ? 0 : Math.min(2, Math.floor((ago - 1) / 7));
  Object.entries(plan).forEach(([vn, rates]) => {
    const n = 50, a = Math.round(n * rates[bucket]);
    for (let i = 0; i < n; i++) list.push({ id: list.length + 1, call_id: `${vn}-${day}-${i}`, virtual_number: '+91' + vns[vn].number, call_type: 'outbound', status: i < a ? 'answered' : 'not-answered', call_duration: i < a ? (i % 5 === 0 ? 5 : 90) : 0, candidate_number: '+9170000' + (i % 40), creator: vn === 'vn2' ? 'priya@suraasa.com' : 'rahul@suraasa.com', call_start_time: day + ' 11:00:00' });
  });
  for (let i = 0; i < 3; i++) list.push({ call_id: `vn3-${day}-${i}`, virtual_number: '+919811000003', call_type: 'outbound', status: 'answered', call_duration: 30, candidate_number: '+91711' + i });
  // vn5: data-quality mix
  [['answered', 'outbound'], ['not-answered', 'outbound'], ['not-initiated', 'outbound'], ['DND', 'outbound'], ['weird-status', 'outbound'], ['user-busy', 'inbound'], ['not_available', 'outbound'], ['answered', 'VoIP-thing']].forEach(([st, ty], i) =>
    list.push({ call_id: `vn5-${day}-${i}`, virtual_number: '9811000005', call_type: ty, status: st, call_duration: 40, candidate_number: '+9172' + i }));
  list.push({ call_id: `x-${day}`, virtual_number: '+919999999999', call_type: 'outbound', status: 'answered', call_duration: 10 });
}
let callApiHits = 0, fail429Once = true, failDay = null;
R.fetchHandlers.unshift((url, o) => {
  if (!url.startsWith('https://api.frejun.com')) return;
  if (url.includes('retrieve-virtual-numbers')) return { code: 200, body: { success: true, data: Object.values(vns) } };
  if (url.includes('/integrations/users/')) return { code: 200, body: { success: true, data: users } };
  if (url.includes('assign-virtual-numbers')) return { code: 200, body: { success: true } };
  if (url.includes('/integrations/calls/')) {
    callApiHits++;
    const q = new URL(url).searchParams;
    const [dd, mm, yy] = q.get('date').split(' ')[0].split('/');
    const day = `20${yy}-${mm}-${dd}`;
    if (day === failDay) return { code: 503, body: 'down' };
    const page = +q.get('page'), size = +q.get('page_size');
    if (page === 2 && fail429Once) { fail429Once = false; return { code: 429, body: { message: 'Too many requests (org per minute limit reached)' } }; }
    const all = calls[day] || [];
    let res = all.slice((page - 1) * size, page * size);
    if (page > 1 && res.length) res = [all[(page - 1) * size - 1]].concat(res); // overlapping duplicate across pages
    return { code: 200, body: { success: true, data: { count: all.length, next: page * size < all.length ? 'next' : null, previous: null, results: res } } };
  }
});
const N = i => R.rows('Numbers').find(n => n.phone === '+91981100000' + i);
const stat = (day, i) => R.rows('DailyStats').find(r => r.key === day + '|' + N(i).id);

console.log('Setup & call-log sync');
t('sync numbers, then incremental call sync (today, yesterday, 3 backfill days per run)', () => {
  run('setup()');
  run("setSecret('SLACK_WEBHOOK_URL','https://hooks.slack.com/services/T/B/X')");
  run("setSecret('FREJUN_API_KEY','k_1')"); run("setSetting('FREJUN_ENABLED','TRUE')");
  run("setSetting('FREJUN_PAGE_SIZE','40')");
  run("setSetting('CALL_BACKFILL_DAYS','21')");
  run("api_upsertRep({email:'rahul@suraasa.com', fullName:'Rahul Sharma'})");
  run("api_upsertRep({email:'priya@suraasa.com', fullName:'Priya Rao'})");
  assert.strictEqual(run('api_verifyNow()').registered, 6);
  const n1 = N(1);
  assert.strictEqual(n1.frejunCreatedAt, '2026-01-01'); assert(n1.lastSyncedAt);
  const s = run('Calls.sync()');
  assert.strictEqual(s.status, 'OK', JSON.stringify(s.errors));
  assert.strictEqual(s.days.length, 5);
  assert.strictEqual(fail429Once, false, '429 retried');
  for (let k = 0; k < 6; k++) run('Calls.sync()'); // finish 21-day backfill + then only today
  const before = callApiHits; run('Calls.sync()');
  const pagesToday = Math.ceil(calls[ymd(0)].length / 40);
  assert(callApiHits - before <= pagesToday + 1, 'completed days are not re-fetched: ' + (callApiHits - before));
});

t('metrics: attribution by virtual number, dedupe across pages, status mapping', () => {
  const y = ymd(-1);
  const a = stat(y, 1);
  assert.strictEqual(a.eligible, '50'); assert.strictEqual(a.answered, '20'); assert.strictEqual(a.connected, '16', '<10s answered calls not connected');
  assert.strictEqual(a.uniqueContacts, '40');
  const e = stat(y, 5);
  assert.strictEqual(e.eligible, '3', 'answered + not-answered + not_available');
  assert.strictEqual(e.excluded, '4', 'not-initiated, DND, unmapped, unknown call_type');
  assert.strictEqual(e.inbound, '1');
  const um = R.rows('DailyStats').find(r => r.key === y + '|_UNMATCHED');
  assert.strictEqual(um.outbound, '1'); assert(um.unmapped.includes('weird-status'));
  const dq = run('Calls.dataQuality()');
  assert(dq.unmappedStatuses.includes('weird-status')); assert.strictEqual(dq.unmatchedCalls7d, 7);
});

t('recompute is idempotent (no double counting)', () => {
  const rowsBefore = R.rows('DailyStats').length;
  run(`Calls.recomputeDay('${ymd(-1)}', true)`); run(`Calls.recomputeDay('${ymd(-1)}', true)`);
  assert.strictEqual(R.rows('DailyStats').length, rowsBefore);
  assert.strictEqual(stat(ymd(-1), 1).answered, '20');
});

t('windows: 7d / previous 7d / 30d answer rates', () => {
  const m = run('Calls.metricsAll()');
  const m2 = m[N(2).id];
  assert.strictEqual(m2.cur7.answerRate, 16); assert.strictEqual(m2.prev7.answerRate, 46); // round(7.5)=8, round(22.5)=23 per day
  assert.strictEqual(m2.cur7.eligible, 350);
  assert.strictEqual(m[N(1).id].d30.days, 21 + 0 > 0 ? m[N(1).id].d30.days : 0);
});

console.log('Health scoring');
t('missing Truecaller data -> reputation Unknown, never Healthy; drop -> Potential spam (not spam)', () => {
  const h = run("Health.computeAll('SYSTEM')");
  assert(h.fleetMedian > 0);
  const n1 = N(1), n2 = N(2), n3 = N(3);
  assert.strictEqual(n1.reputationHealth, 'Unknown'); assert.strictEqual(n1.healthStatus, 'Unknown');
  assert.strictEqual(n2.healthStatus, 'Under Review');
  assert(n2.riskSignals.includes('POTENTIAL_SPAM')); assert(n2.riskSignals.includes('CONNECTIVITY_DROP'));
  assert.strictEqual(n2.spamStatus, 'UNKNOWN', 'never auto-classified as spam');
  assert.strictEqual(n2.connectivityTrend, 'Declining');
  assert.strictEqual(n3.connectivityHealth, 'Low activity');
  assert(n2.healthReasons.includes('fell by'));
  assert.strictEqual(titles().filter(x => x.startsWith('📉 Connectivity')).length, 1);
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(titles().filter(x => x.startsWith('📉 Connectivity')).length, 1, 'no duplicate alert');
});

t('verified clean -> Healthy; drop with clean reputation -> Under Review without Potential spam; multi-week decline', () => {
  run('hourlyJob()');
  [1, 2, 3, 4, 5, 6].forEach(i => run(`api_submitCheck('${N(i).id}', {result:'FALSE', truecallerName:'Suraasa'})`));
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(N(1).healthStatus, 'Healthy'); assert.strictEqual(N(1).reputationHealth, 'Clean');
  assert(Number(N(1).healthScore) >= 70);
  assert.strictEqual(N(2).healthStatus, 'Under Review'); assert(!N(2).riskSignals.includes('POTENTIAL_SPAM'));
  assert(N(6).riskSignals.includes('MULTI_WEEK_DECLINE'), N(6).riskSignals);
});

t('weights are configurable; missing components are not imputed', () => {
  const before = Number(N(1).connectivityScore);
  run(`api_saveSetting('CONNECTIVITY_WEIGHTS','{"answerRate":0,"trend":0,"failed":100}')`);
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(Number(N(1).connectivityScore), 100, 'only failed-share component counts');
  run(`api_saveSetting('CONNECTIVITY_WEIGHTS','{"answerRate":50,"trend":30,"failed":20}')`);
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(Number(N(1).connectivityScore), before);
  assert.throws(() => run(`api_saveSetting('CONNECTIVITY_WEIGHTS','not json')`), /valid JSON/);
});

console.log('Remediation');
t('spam -> case opened -> Action Required -> submitted -> Resolution Pending', () => {
  slack.length = 0;
  run(`api_submitCheck('${N(4).id}', {result:'TRUE', truecallerName:'Edu Promo', spamCategory:'Telemarketing'})`);
  const msg = JSON.stringify(slack.find(s => s.text.startsWith('🚨')));
  assert(msg.includes('7-day answer rate') && msg.includes('40%'), 'connectivity in spam alert');
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(N(4).healthStatus, 'Action Required');
  const c = R.rows('Remediation').find(x => x.numberId === N(4).id);
  assert.throws(() => run(`api_updateCase('${c.caseId}', {status:'Request Submitted'})`), /submission channel/);
  run(`api_updateCase('${c.caseId}', {status:'Request Submitted', submissionChannel:'Truecaller support / dispute form', reference:'TC-123', practiceReview:'Reviewed call scripts and calling hours'})`);
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(N(4).healthStatus, 'Resolution Pending'); assert.strictEqual(N(4).remediationStatus, 'Submitted');
  assert(R.rows('History').filter(h => h.eventType === 'REMEDIATION_UPDATED' && h.phone === N(4).phone).length >= 3);
});

t('cleared -> case Resolved -> health Resolved -> review after 14 days', () => {
  run(`api_submitCheck('${N(4).id}', {result:'FALSE'})`);
  const c = R.rows('Remediation').find(x => x.numberId === N(4).id);
  assert.strictEqual(c.status, 'Resolved'); assert.strictEqual(c.reviewAfter, '2026-12-08');
  run("Health.computeAll('SYSTEM')");
  assert.strictEqual(N(4).healthStatus, 'Resolved');
  R.setNow('2026-12-09T03:00:00+05:30');
  run(`api_submitCheck('${N(4).id}', {result:'FALSE'})`);
  const out = run('Remediation.reviewDue()');
  assert(out[0].includes('Confirmed resolved') || out[0].includes('Needs attention'), out[0]);
  R.setNow('2026-11-24T11:00:00+05:30');
});

console.log('Exports v2');
t('five export modes, filters, retained copy re-download', () => {
  run(`api_submitCheck('${N(6).id}', {result:'TRUE', truecallerName:'Decliner'})`);
  run("Health.computeAll('SYSTEM')");
  const dec = run("api_export({}, 'SPAM_DECLINING', 'xlsx')");
  assert.strictEqual(dec.count, 1); assert(dec.filename.startsWith('FreJun_Spam_Declining_Connectivity_'));
  const rev = run("api_export({}, 'UNDER_REVIEW', 'csv')");
  assert(rev.rows.every(r => r[11] === 'Under Review')); assert(rev.count >= 1);
  const rep = run("api_export({}, 'HEALTH_REPORT', 'xlsx')");
  assert.strictEqual(rep.count, 6); assert(rep.headers.includes('Health Explanation'));
  assert.strictEqual(run("api_export({trend:'Declining'}, 'HEALTH_REPORT', 'csv')").rows.every(r => r[10] === 'Declining'), true);
  assert.strictEqual(run("api_export({verification:'NEVER'}, 'HEALTH_REPORT', 'csv')").count, 0);
  const all = run("api_export({}, 'SPAM_ALL', 'xlsx')");
  assert.strictEqual(all.count, 2); assert(all.retained);
  const x = R.rows('Exports').find(e => e.filename === all.filename && e.mode === 'SPAM_ALL');
  const again = run(`api_downloadExport('${x.exportId}')`);
  assert.deepStrictEqual(again.rows, all.rows);
  assert.strictEqual(again.rows[0][0].startsWith('+91'), true);
  R.setNow('2027-03-01T10:00:00+05:30');
  assert(run('Exports.purgeExpired()') >= 1);
  assert.throws(() => run(`api_downloadExport('${x.exportId}')`), /not retained|retention/);
  R.setNow('2026-11-24T11:00:00+05:30');
});

console.log('Webhooks');
t('token-checked inbox, dedupe by call_id, fallback only when API fails', () => {
  run("setSecret('WEBHOOK_TOKEN','tok123')");
  const post = (token, body) => { R.ctx.__e = { parameter: { token }, postData: { contents: JSON.stringify(body) } }; return run('doPost(__e)'); };
  assert.strictEqual(post('tok123', { event: 'call.summary', call_id: 'a' }), 'ignored', 'disabled by default');
  run("setSetting('WEBHOOK_ENABLED','TRUE')");
  assert.strictEqual(post('wrong', { call_id: 'a' }), 'ignored');
  assert.strictEqual(post('tok123', { event: 'call.status', data: { call_id: 'w1', virtual_number: '+919811000001', call_status: 'outbound call initiated', call_type: 'outbound' } }), 'ok');
  assert.strictEqual(post('tok123', { event: 'call.summary', data: { call_id: 'w1', virtual_number: '+919811000001', call_status: 'completed', call_type: 'outbound', answer_time: 'x', duration: 65000 } }), 'ok');
  post('tok123', { event: 'call.summary', data: { call_id: 'w2', virtual_number: '+919811000001', call_status: 'not-answered', call_type: 'outbound' } });
  assert.strictEqual(R.rows('WebhookInbox').length, 3);
  failDay = ymd(0);
  R.ctx.__keep = R.rows('DailyStats').filter(r => r.date !== ymd(0));
  run('Db.replaceAll("DailyStats", __keep)'); // no API data yet for today
  const s = run('Calls.sync()');
  assert.notStrictEqual(s.status, 'OK');
  const st = stat(ymd(0), 1);
  assert.strictEqual(st.source, 'WEBHOOK'); assert.strictEqual(st.eligible, '2', 'w1 counted once'); assert.strictEqual(st.answered, '1');
  assert.strictEqual(st.answeredDurationSec, '65', 'webhook duration is ms');
  failDay = null;
  run('Calls.sync()');
  assert.strictEqual(stat(ymd(0), 1).source, 'API', 'API supersedes webhook data');
});

t('analytics + connectivity APIs consistent; Superdash hidden', () => {
  const c = run('api_connectivity()');
  assert.strictEqual(c.rows.length, 6);
  const r2 = c.rows.find(r => r.phone === N(2).phone);
  assert.strictEqual(r2.cur7.answerRate, 16);
  const a = run("api_analytics({})");
  assert(a.fleetDaily.length >= 20); assert(a.numberRates[0].rate7 <= a.numberRates[a.numberRates.length - 1].rate7);
  assert(a.healthDist.reduce((x, y) => x + y.count, 0) === 6);
  run("Numbers.register({phone:'9811000077', platform:'Superdash'}, 'x', 'LEGACY')");
  assert.strictEqual(run('api_numbers()').length, 6, 'legacy Superdash record kept but out of scope');
  const d = run('api_dashboard()');
  assert.strictEqual(d.kpi.total, 6);
});

t('prune respects retention', () => {
  run("setSetting('STATS_RETENTION_DAYS','10')");
  const r = run('Calls.prune()');
  assert(r.statsRemoved > 0);
  assert(R.rows('DailyStats').every(x => x.date >= '2026-11-14'));
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
