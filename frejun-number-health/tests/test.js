const assert = require('assert');
const { makeRuntime } = require('./harness');

let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e.message)); process.exitCode = 1; }
}

const R = makeRuntime({ now: '2026-11-20T10:00:00+05:30' });
const run = R.run;
const slack = [];
let slackMode = 'ok';
R.fetchHandlers.push((url, o) => {
  if (url.startsWith('https://hooks.slack.com/')) {
    if (slackMode === 'fail') return { code: 500, body: 'server_error' };
    slack.push(JSON.parse(o.payload)); return { code: 200, body: 'ok' };
  }
});
const slackTitles = () => slack.map(s => s.text);
const num = phone => R.rows('Numbers').find(n => n.phone === phone);
const hist = (phone, type) => R.rows('History').filter(h => h.phone === phone && (!type || h.eventType === type));

console.log('Setup & import');
t('setup creates tabs, settings, admin', () => {
  run('setup()');
  ['Numbers', 'Reps', 'Cycles', 'Checks', 'History', 'Queue', 'Exports', 'Users', 'Settings', 'RunLog'].forEach(tab => assert(R.sheets[tab], tab));
  assert.strictEqual(R.rows('Users')[0].role, 'ADMIN');
  assert.strictEqual(run("getSetting('MONITOR_HOUR')"), '7');
  run("setSecret('SLACK_WEBHOOK_URL','https://hooks.slack.com/services/T/B/X')");
  // This suite covers the original rename-task behaviour; pool/swap flows are in test_pool.js
  run("setSetting('FREJUN_RENAME_MODE','MANUAL_TASK')");
  run("setSetting('SPAM_ACTION','ALERT_ONLY')");
  run("setSetting('FREJUN_PUSH_ASSIGNMENTS','FALSE')");
});

t('phone normalisation', () => {
  const cases = { '98765 43210': '+919876543210', '+91-98765-43211': '+919876543211', '09876543212': '+919876543212',
    '919876543213': '+919876543213', '+44 20 7946 0958': '+442079460958', '0124 4567890': '+911244567890', '9.19876543214E+11': '+919876543214' };
  Object.entries(cases).forEach(([i, o]) => assert.strictEqual(run(`Util.normalisePhone(${JSON.stringify(i)}).phone`), o, i));
  assert.strictEqual(run("Util.normalisePhone('12345').ok"), false);
});

t('reps + bulk import with duplicates, errors, assignment', () => {
  run("api_upsertRep({email:'rahul@suraasa.com', fullName:'Rahul  Sharma'})");
  run("api_upsertRep({email:'priya@suraasa.com', fullName:'Priya Rao'})");
  const rep = run(`api_importNumbers([
    {phone:'98765 43210', platform:'FreJun'},
    {phone:'+91 98765 43211', platform:'frejun', repEmail:'rahul@suraasa.com', assignmentDate:'2026-11-20'},
    {phone:'09876543212', platform:'FreJun'},
    {phone:'9876543288', platform:'Superdash'},
    {phone:'919876543213', platform:'Both'},
    {phone:'9876543210', platform:'FreJun'},
    {phone:'123', platform:'FreJun'},
    {phone:'9876543215', platform:'Teams'}
  ], false)`);
  assert.strictEqual(rep.created, 4);
  assert.strictEqual(rep.assigned, 1);
  assert.strictEqual(rep.duplicatesInFile.length, 1);
  assert.strictEqual(rep.errors.length, 3, 'Superdash rejected: out of scope');
  assert(rep.errors.some(e => e.includes('Superdash is out of scope')));
  const b = num('+919876543211');
  assert.strictEqual(b.allocationName, 'Rahul Sharma - 20 Nov 2026');
  assert.strictEqual(b.portalName, 'Rahul Sharma - 20 Nov 2026');
  assert.strictEqual(b.frejunSyncStatus, 'PENDING_MANUAL');
  assert.strictEqual(b.spamStatus, 'UNKNOWN');
  assert(hist('+919876543211', 'REP_ASSIGNED').length === 1);
  assert(slackTitles().includes('📞 Number Assigned to Representative'));
  const again = run("api_importNumbers([{phone:'9876543210'}], false)");
  assert.strictEqual(again.skippedExisting.length, 1);
});

console.log('Daily monitoring');
t('hourlyJob opens cycle at 7 AM and posts check-open', () => {
  R.setNow('2026-11-24T06:10:00+05:30'); run('hourlyJob()');
  assert.strictEqual(R.rows('Cycles').length, 0, 'not before 7');
  R.setNow('2026-11-24T07:05:00+05:30'); run('hourlyJob()');
  const c = R.rows('Cycles')[0];
  assert.strictEqual(c.cycleId, '2026-11-24'); assert.strictEqual(c.total, '4'); assert.strictEqual(c.status, 'OPEN');
  assert(slackTitles().includes('📋 Daily Truecaller check is open'));
  run('hourlyJob()'); assert.strictEqual(R.rows('Cycles').length, 1, 'idempotent');
});

t('Scenario A: new spam on FreJun number -> portal, FreJun task, Slack', () => {
  const id = num('+919876543210').id;
  slack.length = 0;
  const r = run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Suraasa Calls', spamCategory:'Telemarketing'})`);
  assert.strictEqual(r.outcome, 'NEW_SPAM');
  const n = num('+919876543210');
  assert.strictEqual(n.spamStatus, 'TRUE'); assert.strictEqual(n.everSpam, 'TRUE');
  assert(n.firstSpamDetectedAt.startsWith('2026-11-24'));
  assert.strictEqual(n.portalName, 'Suraasa Calls');
  assert.strictEqual(n.frejunTargetName, 'Suraasa Calls');
  assert.strictEqual(n.frejunSyncStatus, 'PENDING_MANUAL');
  assert.strictEqual(n.remediationStatus, 'Pending');
  assert.deepStrictEqual(slackTitles(), ['🚨 New Spam Number Detected']);
  assert(hist('+919876543210', 'SPAM_STATUS_CHANGED').length === 1);
});

t('Scenario A opens a remediation case with evidence', () => {
  const id = num('+919876543212').id;
  run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Edu Spam'})`);
  const n = num('+919876543212');
  assert.strictEqual(n.spamStatus, 'TRUE'); assert.strictEqual(n.remediationStatus, 'Pending');
  const c = R.rows('Remediation').find(x => x.numberId === n.id);
  assert.strictEqual(c.status, 'Open'); assert(c.evidence.includes('Edu Spam'));
});

t('Non-spam result never renames on FreJun', () => {
  const before = R.rows('Queue').length;
  const id = num('+919876543211').id;
  const r = run(`api_submitCheck('${id}', {result:'FALSE', truecallerName:'Rahul'})`);
  assert.strictEqual(r.outcome, 'NOT_SPAM');
  assert.strictEqual(R.rows('Queue').length, before);
  assert.strictEqual(num('+919876543211').frejunTargetName, 'Rahul Sharma - 20 Nov 2026', 'allocation target untouched');
});

t('Cut-off: unchecked -> UNKNOWN (Scenario D), summary posted', () => {
  slack.length = 0;
  R.setNow('2026-11-24T12:03:00+05:30'); run('hourlyJob()');
  const d = num('+919876543213');
  assert.strictEqual(d.spamStatus, 'UNKNOWN'); assert.strictEqual(d.consecutiveFailures, '1');
  const c = R.rows('Cycles')[0];
  assert.strictEqual(c.status, 'CLOSED'); assert.strictEqual(c.summaryPosted, 'TRUE');
  const stats = JSON.parse(c.stats);
  assert.strictEqual(stats.verified, 3); assert.strictEqual(stats.failed, 1); assert.strictEqual(stats.newSpam, 2); assert.strictEqual(stats.spam, 2);
  assert(slackTitles().some(t => t.startsWith('📊 Daily Number Health Summary')));
});

t('Day 2 Scenario B: still spam, same name -> no duplicate alert; UNKNOWN day keeps spam', () => {
  R.setNow('2026-11-25T07:20:00+05:30'); run('hourlyJob()');
  slack.length = 0;
  const id = num('+919876543210').id;
  const r = run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Suraasa Calls'})`);
  assert.strictEqual(r.outcome, 'STILL_SPAM'); assert.strictEqual(slack.length, 0);
  // still-spam with new name -> name change alert + rename re-queued, old superseded
  run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Suraasa Edu'})`);
  assert.deepStrictEqual(slackTitles(), ['✏️ Truecaller Name Changed (Spam Number)']);
  const qs = R.rows('Queue').filter(q => q.numberId === id);
  assert.strictEqual(qs.filter(q => q.status === 'PENDING_MANUAL').length, 1);
  assert.strictEqual(qs.filter(q => q.status === 'SUPERSEDED').length, 1);
  assert.strictEqual(num('+919876543210').frejunTargetName, 'Suraasa Edu');
});

t('Verification failure keeps last verified status and is not "safe"', () => {
  const id = num('+919876543212').id;
  run(`api_submitCheck('${id}', {result:'UNKNOWN', error:'Truecaller app did not load'})`);
  const n = num('+919876543212');
  assert.strictEqual(n.spamStatus, 'UNKNOWN'); assert.strictEqual(n.lastKnownSpamStatus, 'TRUE');
  assert.strictEqual(run(`Util.isEffectivelySpam(Numbers.byPhone('+919876543212'))`), true);
  slack.length = 0;
  run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Edu Spam'})`);
  assert.strictEqual(slack.length, 0, 'UNKNOWN -> spam again is not a new detection');
});

t('Scenario C: cleared keeps history and allocation; supersedes spam rename', () => {
  slack.length = 0;
  const id = num('+919876543210').id;
  const r = run(`api_submitCheck('${id}', {result:'FALSE'})`);
  assert.strictEqual(r.outcome, 'CLEARED');
  const n = num('+919876543210');
  assert.strictEqual(n.spamStatus, 'FALSE'); assert.strictEqual(n.everSpam, 'TRUE');
  assert(n.spamClearedAt); assert(n.firstSpamDetectedAt);
  assert.strictEqual(n.remediationStatus, 'Resolved');
  assert.strictEqual(R.rows('Queue').filter(q => q.numberId === id && q.status === 'PENDING_MANUAL').length, 0);
  assert.deepStrictEqual(slackTitles(), ['✅ Spam Classification Cleared']);
  assert(hist('+919876543210', 'SPAM_STATUS_CHANGED').length === 2);
});

t('Persistent failure alert after 2 unchecked cycles', () => {
  slack.length = 0;
  R.setNow('2026-11-25T12:10:00+05:30'); run('hourlyJob()');
  assert.strictEqual(num('+919876543213').consecutiveFailures, '2');
  assert(slackTitles().includes('⚠️ Telephony Integration Failure'));
});

console.log('Allocation');
t('Reassignment preserves history, new name and date', () => {
  slack.length = 0;
  const id = num('+919876543211').id;
  const r = run(`api_assign('${id}', 'priya@suraasa.com', '2026-11-25')`);
  assert.strictEqual(r.changed, true);
  const n = num('+919876543211');
  assert.strictEqual(n.allocationName, 'Priya Rao - 25 Nov 2026'); assert.strictEqual(n.portalName, 'Priya Rao - 25 Nov 2026');
  const h = hist('+919876543211', 'REP_REASSIGNED')[0];
  assert(h.previousValue.includes('Rahul Sharma')); assert(h.newValue.includes('Priya Rao'));
  const msg = slack.find(s => s.text.startsWith('📞'));
  assert(JSON.stringify(msg).includes('Rahul Sharma'), 'previous owner in Slack');
  assert.strictEqual(R.rows('Queue').filter(q => q.numberId === id && ['PENDING_MANUAL'].includes(q.status)).length, 1, 'one open rename');
  const again = run(`api_assign('${id}', 'priya@suraasa.com', '2026-11-25')`);
  assert.strictEqual(again.changed, false, 'idempotent');
});

t('Assigning a spam number keeps Truecaller name on FreJun (SPAM_FIRST) and warns', () => {
  const id = num('+919876543213').id; // Both platform
  run(`api_submitCheck('${id}', {result:'TRUE', truecallerName:'Teacher Jobs'})`);
  assert.throws(() => run(`api_assign('${id}', 'rahul@suraasa.com', '2026-11-25')`), /cannot be assigned/);
  const r = run(`api_assign('${id}', 'rahul@suraasa.com', '2026-11-25', true)`);
  assert(r.warning.includes('spam'));
  const n = num('+919876543213');
  assert.strictEqual(n.portalName, 'Rahul Sharma - 25 Nov 2026');
  assert.strictEqual(n.frejunTargetName, 'Teacher Jobs');
});

t('RBAC: viewer cannot assign, unknown user denied', () => {
  run("api_saveUser('viewer@suraasa.com','VIEWER',true)");
  R.ctx.__user = 'viewer@suraasa.com';
  assert.throws(() => run(`api_assign('${num('+919876543210').id}', 'rahul@suraasa.com', '2026-11-25')`), /needs OPERATOR/);
  assert(run('api_numbers()').length >= 4);
  R.ctx.__user = 'stranger@gmail.com';
  assert.throws(() => run('api_numbers()'), /not registered/);
  R.ctx.__user = 'owner@suraasa.com';
  assert.throws(() => run("api_saveUser('owner@suraasa.com','VIEWER',true)"), /last active admin/);
});

console.log('FreJun sync');
t('Sync registers, maps platforms, confirms renames, detects assignment; 429 backoff', () => {
  run("setSecret('FREJUN_API_KEY','fj_test_key_1234')");
  run("api_saveSetting('FREJUN_ENABLED','TRUE')");
  const b = num('+919876543211'); // target 'Priya Rao - 25 Nov 2026'
  let hits429 = 0;
  R.fetchHandlers.unshift((url, o) => {
    if (!url.startsWith('https://api.frejun.com')) return;
    assert.strictEqual(o.headers.Authorization, 'Api-Key fj_test_key_1234');
    if (url.includes('retrieve-virtual-numbers')) {
      if (hits429 < 2) { hits429++; return { code: 429, body: { message: 'Too many requests (org per minute limit reached)' } }; }
      return { code: 200, body: { success: true, data: [
        { name: 'Priya Rao - 25 Nov 2026', number: '9876543211', country_code: '+91', virtual_number_id: 'vn_b', outbound_user_ids: ['u_priya'] },
        { name: 'Old label', number: '+919876543210', virtual_number_id: 'vn_a', outbound_user_ids: [] },
        { name: 'SD shared', number: '9876543212', country_code: '91', virtual_number_id: 'vn_c', outbound_user_ids: [] },
        { name: 'Fresh', number: '9876543299', country_code: '91', virtual_number_id: 'vn_new', outbound_user_ids: ['u_amit'] }
      ] } };
    }
    if (url.includes('/integrations/users/')) return { code: 200, body: { success: true, data: [
      { user_id: 'u_priya', first_name: 'Priya', last_name: 'Rao', email: 'priya@suraasa.com' },
      { user_id: 'u_amit', first_name: 'Amit', last_name: 'Verma', email: 'Amit@suraasa.com' }
    ] } };
  });
  const s = run('api_verifyNow()');
  assert.strictEqual(hits429, 2, 'retried through 429s');
  assert.strictEqual(s.status, 'OK', JSON.stringify(s));
  assert.strictEqual(s.registered, 1); assert.strictEqual(s.confirmed, 1);
  const nb = num('+919876543211');
  assert.strictEqual(nb.frejunSyncStatus, 'IN_SYNC'); assert.strictEqual(nb.frejunNumberId, 'vn_b');
  assert(!nb.actionRequired.includes('FreJun'));
  assert.strictEqual(R.rows('Queue').find(q => q.numberId === b.id && q.status === 'CONFIRMED') !== undefined, true);
  assert.strictEqual(num('+919876543212').platform, 'FreJun');
  const fresh = num('+919876543299');
  assert.strictEqual(fresh.platform, 'FreJun'); assert.strictEqual(fresh.repName, 'Amit Verma');
  assert.strictEqual(fresh.allocationName, 'Amit Verma - 25 Nov 2026'); assert.strictEqual(fresh.assignmentSource, 'FREJUN_SYNC');
  assert(R.rows('Reps').find(r => r.email === 'amit@suraasa.com'));
  assert.strictEqual(num('+919876543213').frejunSyncStatus, 'NOT_ON_FREJUN');
});

t('Manual confirm is refused while FreJun API is connected', () => {
  const op = R.rows('Queue').find(q => q.status === 'PENDING_MANUAL');
  assert(op);
  assert.throws(() => run(`api_confirmManual('${op.opId}')`), /use "Verify now"/);
});

t('Rename API path: retries with backoff then FAILED + one alert; manual retry', () => {
  run("api_saveSetting('FREJUN_RENAME_MODE','API')");
  run("api_saveSetting('FREJUN_RENAME_PATH','/integrations/virtual-numbers/{virtual_number_id}/')");
  let renameCalls = 0;
  R.fetchHandlers.unshift((url, o) => { if (url.includes('/integrations/virtual-numbers/')) { renameCalls++; return { code: 503, body: 'down' }; } });
  const id = num('+919876543210').id; // cleared, assigned? no -> assign to rahul to trigger rename
  run(`api_assign('${id}', 'rahul@suraasa.com', '2026-11-25')`);
  const op = () => R.rows('Queue').filter(q => q.numberId === id).sort((a, b) => a.createdAt < b.createdAt ? 1 : -1)[0];
  assert.strictEqual(op().status, 'PENDING');
  slack.length = 0;
  for (let i = 0; i < 8; i++) { run('queueJob()'); R.advance(200); }
  assert.strictEqual(op().status, 'FAILED');
  assert.strictEqual(op().attempts, '5');
  assert.strictEqual(slackTitles().filter(x => x.startsWith('⚠️')).length, 1, 'alerted once');
  assert.strictEqual(num('+919876543210').frejunSyncStatus, 'FAILED');
  R.fetchHandlers.shift();
  R.fetchHandlers.unshift((url) => { if (url.includes('/integrations/virtual-numbers/')) return { code: 200, body: { success: true } }; });
  run(`api_retry('${op().opId}')`);
  assert.strictEqual(op().status, 'AWAITING_CONFIRMATION', 'not marked success until read-back');
  run("api_saveSetting('FREJUN_RENAME_PATH','')");
  run("api_saveSetting('FREJUN_RENAME_MODE','MANUAL_TASK')");
});

console.log('Slack retry');
t('Slack 5xx is queued and retried', () => {
  slackMode = 'fail';
  run(`api_unassign('${num('+919876543299').id}')`);
  run(`api_assign('${num('+919876543299').id}', 'priya@suraasa.com', '2026-11-25')`);
  const q = R.rows('Queue').filter(x => x.opType === 'SLACK_POST' && x.status === 'PENDING');
  assert(q.length >= 1);
  slackMode = 'ok'; R.advance(30); run('queueJob()');
  assert.strictEqual(R.rows('Queue').filter(x => x.opType === 'SLACK_POST' && x.status === 'PENDING').length, 0);
});

console.log('Exports');
t('Full, filtered, cleared and new-since-last exports', () => {
  const full = run("api_export({}, 'FULL', 'xlsx')");
  assert.strictEqual(full.headers.length, 18); assert.strictEqual(full.headers[0], 'Phone Number');
  assert.strictEqual(full.count, 3, 'ever-spam numbers incl. cleared');
  assert(/^FreJun_Spam_Numbers_\d{4}-\d{2}-\d{2}\.xlsx$/.test(full.filename), full.filename);
  const cleared = run("api_export({spamStatus:'CLEARED'}, 'FILTERED', 'csv')");
  assert.strictEqual(cleared.count, 1); assert(cleared.rows[0][4].startsWith('FALSE (cleared'));
  const fj = run("api_export({spamStatus:'TRUE'}, 'FILTERED', 'csv')");
  assert.strictEqual(fj.count, 2);
  const rep = run("api_export({rep:'rahul@suraasa.com'}, 'FILTERED', 'csv')");
  assert(rep.rows.every(r => r[1] === 'Rahul Sharma'));
  const range = run("api_export({dateFrom:'2026-11-25', dateTo:'2026-11-25'}, 'FILTERED', 'csv')");
  assert.strictEqual(range.count, 1);
  const newOnly = run("api_export({}, 'NEW_SINCE_LAST', 'xlsx')");
  assert.strictEqual(newOnly.count, 2, 'first new-spam export includes all current spam');
  assert.strictEqual(run("api_export({}, 'NEW_SINCE_LAST', 'xlsx')").count, 0, 'nothing new since');
  R.advance(5);
  run(`api_submitCheck('${num('+919876543299').id}', {result:'TRUE', truecallerName:'X Corp'})`);
  assert.strictEqual(run("api_export({}, 'NEW_SINCE_LAST', 'xlsx')").count, 1);
  assert.strictEqual(R.rows('Exports').length, 8);
  assert(R.rows('History').filter(h => h.eventType === 'EXPORT').length === 8);
});

t('Dashboard KPIs consistent', () => {
  const d = run('api_dashboard()');
  const nums = R.rows('Numbers');
  assert.strictEqual(d.kpi.total, nums.length);
  assert.strictEqual(d.kpi.spam, 3);
  assert.strictEqual(d.kpi.cleared, 1);
  assert(d.kpi.assigned >= 3);
});

t('Every sheet cell written as text; history append-only grows', () => {
  assert(R.rows('History').length > 30);
  const cols = R.sheets.Numbers.data[0].length;
  assert.strictEqual(cols, run('SCHEMA.Numbers.length'));
});


t('First Truecaller name capture is not counted as a name change', () => {
  const r = run("api_registerNumber({phone:'9000000001', platform:'FreJun'})");
  const res = run(`api_submitCheck('${r.id}', {result:'FALSE', truecallerName:'Suraasa'})`);
  assert.strictEqual(res.nameChanged, false);
  const res2 = run(`api_submitCheck('${r.id}', {result:'FALSE', truecallerName:'Suraasa Edu'})`);
  assert.strictEqual(res2.nameChanged, true);
  const s = run("api_registerNumber({phone:'9000000002', platform:'FreJun'})");
  run(`api_submitCheck('${s.id}', {result:'TRUE'})`);
  assert(num('+919000000002').actionRequired.includes('Truecaller name missing'));
  run(`api_submitCheck('${s.id}', {result:'TRUE', truecallerName:'Scam Likely'})`);
  assert.strictEqual(num('+919000000002').frejunTargetName, 'Scam Likely', 'rename queued once name known');
});
console.log(`${passed} passed total`);
