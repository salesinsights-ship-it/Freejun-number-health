/* ===== Demo seed: builds 3 weeks of realistic history using the real code paths (DEMO ONLY) ===== */
function __demoAt(ymd, hhmm) { DEMO.now = RealDate.parse(ymd + 'T' + hhmm + ':00+05:30'); }
function __demoCheckDay(ymd, coverage, actor) {
  var prev = DEMO.user; DEMO.user = actor || 'checker@suraasa.com';
  var list = Db.filter('Numbers', function (n) { return Util.inScope(n) && n.allocationStatus !== 'Suspended'; });
  list.forEach(function (n, i) {
    if (coverage < 1 && (i * 37) % 100 >= coverage * 100) return; // skip a spread of numbers, not just the last ones
    var t = SIM.tcOn(n.phone.replace('+91', ''), ymd);
    if (!t) return;
    api_submitCheck(n.id, { result: t.spam ? 'TRUE' : 'FALSE', truecallerName: t.name, spamCategory: t.spam ? t.category : '' });
  });
  DEMO.user = prev;
}
function __demoSeed() {
  __demoAt('2026-11-18', '06:30');
  setup();
  ['operator@suraasa.com:OPERATOR', 'checker@suraasa.com:CHECKER', 'viewer@suraasa.com:VIEWER'].forEach(function (x) { var p = x.split(':'); addOrUpdateUser(p[0], p[1], true, 'demo'); });
  setSecret('SLACK_WEBHOOK_URL', 'https://hooks.slack.com/services/DEMO/DEMO/DEMO');
  setSecret('FREJUN_API_KEY', 'demo_frejun_key_0001');
  setSetting('FREJUN_ENABLED', 'TRUE');
  setSetting('CALL_BACKFILL_DAYS', '21');
  setSetting('REMEDIATION_OWNER', 'salesops@suraasa.com');
  setSetting('DIAG_ENABLED', 'FALSE'); // history is built in manual mode; automation is switched on at the end
  SIM.REPS.forEach(function (r) { Allocation.upsertRep({ email: r[0], fullName: r[1] + ' ' + r[2], team: 'Setters', slackUserId: 'U0' + r[1].toUpperCase() + '1' }, 'admin@suraasa.com', 'APP'); });
  FreJun.sync('SYSTEM');
  // Real assignment dates (the import would normally carry these)
  Db.filter('Numbers', function (n) { return n.allocationStatus === 'Assigned'; }).forEach(function (n, i) {
    Allocation.assign(n.id, n.repEmail, '2026-10-' + __pad(5 + (i % 20)), 'admin@suraasa.com', 'IMPORT');
    var m = Numbers.byId(n.id); Numbers.save(m, { actionRequired: Numbers.clearAction(m.actionRequired, 'Assignment date set') }, 'SYSTEM');
  });
  ['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23'].forEach(function (d) {
    __demoAt(d, '07:05'); hourlyJob();
    __demoCheckDay(d, d === '2026-11-21' ? 0.8 : 1);
    __demoAt(d, '12:05'); hourlyJob();
  });
  __demoAt('2026-11-24', '07:05'); hourlyJob();
  for (var k = 0; k < 6; k++) Calls.sync();
  Health.computeAll('SYSTEM');
  // One case already in progress
  var c = Db.find('Remediation', function (x) { return x.status === 'Open' && x.phone === '+919811010555'; });
  if (c) Remediation.update(c.caseId, { status: 'Request Submitted', submissionChannel: 'Truecaller support / dispute form', reference: 'TC-48213', practiceReview: 'Reviewed script and calling hours with the rep' }, 'operator@suraasa.com');
  __demoCheckDay('2026-11-24', 0.7);
  __demoAt('2026-11-24', '09:40'); hourlyJob();
  Health.computeAll('SYSTEM');
  DEMO.slack = [];
  // ---- v3: switch on full automation (simulated authorised Truecaller API + auto-swap) ----
  setSecret('SLACK_REPS_WEBHOOK_URL', 'https://hooks.slack.com/services/DEMO/REPS/DEMO');
  setSetting('TRUECALLER_API_PROVIDER', 'DEMO — simulated authorised Truecaller API (no real lookups)');
  setSetting('TRUECALLER_API_URL', 'https://tc-partner.demo/v1/lookup?number={phone}');
  setSecret('TRUECALLER_API_KEY', 'demo_truecaller_key');
  setSetting('TRUECALLER_SOURCE', 'API');
  setSetting('TC_RECHECK_HOURS', '2');
  setSetting('SPAM_ACTION', 'AUTO_SWAP');
  setSetting('DIAG_ENABLED', 'TRUE');
  __demoAt('2026-11-24', '10:05'); hourlyJob();
  DEMO.user = 'admin@suraasa.com';
}
