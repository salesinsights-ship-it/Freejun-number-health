/**
 * Api.gs — web app entry point and the functions the browser calls via google.script.run.
 * Every function checks the caller's role. Secrets are write-only from the browser.
 */
function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  return t.evaluate()
    .setTitle('Number Health — Suraasa')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

/** Read wrapper */
function _read(minRole, fn) {
  var u = requireRole(minRole);
  return JSON.parse(JSON.stringify(fn(u)));
}
/** Write wrapper: role check + global lock */
function _write(minRole, fn) {
  var u = requireRole(minRole);
  return JSON.parse(JSON.stringify(withLock(function () {
    var out = fn(u);
    Jobs.flush(u.email); // push queued FreJun/Slack work now rather than at the next trigger
    return out;
  })));
}

function _strip(n) { delete n._row; return n; }

/* ---------- Bootstrap / dashboard ---------- */

function api_bootstrap() {
  var email = currentUserEmail();
  var role = getUserRole(email);
  if (!role) return { authorised: false, email: email };
  return {
    authorised: true, email: email, role: role, version: APP.VERSION,
    enums: { platforms: ['FreJun'], allocation: ALLOCATION_STATUSES, categories: SPAM_CATEGORIES, remediation: REMEDIATION_STATUSES, roles: ROLES,
      health: HEALTH_STATUSES, trends: TRENDS, caseStatuses: CASE_STATUSES, channels: SUBMISSION_CHANNELS },
    source: getSetting('TRUECALLER_SOURCE'),
    tcApi: Truecaller.isActive(),
    spamAction: getSetting('SPAM_ACTION'),
    frejunConnected: FreJun.configured(),
    slackConfigured: !!getSecret('SLACK_WEBHOOK_URL'),
    cutoffHour: getSettingInt('CHECK_CUTOFF_HOUR'),
    monitorHour: getSettingInt('MONITOR_HOUR'),
    channel: getSetting('SLACK_CHANNEL_LABEL')
  };
}

function api_dashboard() {
  return _read('VIEWER', function () {
    var nums = Db.filter('Numbers', Util.inScope);
    var windowStart = Util.daysAgo(getSettingInt('NEW_SPAM_WINDOW_DAYS') || 7);
    var spam = nums.filter(Util.isEffectivelySpam);
    var isNew = function (n) { return n.lastSpamDetectedAt && n.lastSpamDetectedAt >= windowStart; };
    var k = {
      total: nums.length,
      active: nums.filter(function (n) { return n.allocationStatus !== 'Suspended'; }).length,
      assigned: nums.filter(function (n) { return n.allocationStatus === 'Assigned'; }).length,
      available: nums.filter(function (n) { return n.allocationStatus === 'Available'; }).length,
      suspended: nums.filter(function (n) { return n.allocationStatus === 'Suspended'; }).length,
      spam: spam.length,
      newSpam: spam.filter(isNew).length,
      previousSpam: spam.filter(function (n) { return !isNew(n); }).length,
      cleared: nums.filter(function (n) { return n.everSpam === 'TRUE' && !Util.isEffectivelySpam(n) && n.spamStatus === SPAM.FALSE; }).length,
      unknown: nums.filter(function (n) { return n.spamStatus === SPAM.UNKNOWN; }).length,
      failures: nums.filter(function (n) { return n.spamStatus === SPAM.UNKNOWN && n.lastCheckAttemptAt; }).length,
      neverVerified: nums.filter(function (n) { return !n.lastKnownSpamStatus; }).length,
      spamSuperdash: spam.filter(function (n) { return Util.isSuperdash(n.platform); }).length,
      spamFrejun: spam.filter(function (n) { return Util.isFrejun(n.platform); }).length,
      superdash: nums.filter(function (n) { return Util.isSuperdash(n.platform); }).length,
      frejun: nums.filter(function (n) { return Util.isFrejun(n.platform); }).length,
      actions: nums.filter(function (n) { return n.actionRequired; }).length,
      openOps: Queue.listOpen().length,
      failedOps: Db.filter('Queue', function (q) { return q.status === 'FAILED'; }).length,
      quarantined: nums.filter(function (n) { return n.allocationStatus === 'Quarantined'; }).length,
      spamWithReps: nums.filter(function (n) { return n.allocationStatus === 'Assigned' && Util.isEffectivelySpam(n); }).length,
      cleanPool: Pool.candidates(null).length,
      poolMin: getSettingInt('POOL_MIN_AVAILABLE'),
      underReview: nums.filter(function (n) { return n.healthStatus === 'Under Review'; }).length,
      actionRequired: nums.filter(function (n) { return n.healthStatus === 'Action Required'; }).length,
      resolutionPending: nums.filter(function (n) { return n.healthStatus === 'Resolution Pending'; }).length,
      healthy: nums.filter(function (n) { return n.healthStatus === 'Healthy'; }).length,
      declining: nums.filter(function (n) { return n.connectivityTrend === 'Declining'; }).length,
      connectivityAlerts: nums.filter(function (n) { return n.connectivityAlertState === 'ALERT'; }).length,
      unknownReputation: nums.filter(function (n) { return n.reputationHealth === 'Unknown' || !n.reputationHealth; }).length,
      awaitingRemediation: nums.filter(function (n) { return Util.isEffectivelySpam(n) && (n.remediationStatus === 'Pending' || !n.remediationStatus); }).length,
      openCases: Db.filter('Remediation', function (c) { return ['Open', 'Request Submitted', 'Awaiting Response'].indexOf(c.status) >= 0; }).length
    };
    var cycle = Db.get('Cycles', Util.today());
    var recent = Db.all('History').sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : -1; })
      .filter(function (h) { return ['SPAM_STATUS_CHANGED', 'REP_ASSIGNED', 'REP_REASSIGNED', 'TRUECALLER_NAME_CHANGED', 'FREJUN_RENAME_CONFIRMED', 'FREJUN_RENAME_FAILED', 'VERIFICATION_FAILED'].indexOf(h.eventType) >= 0; })
      .slice(0, 15);
    return {
      kpi: k, cycle: cycle ? _strip(cycle) : null, recent: recent.map(_strip),
      windowDays: getSettingInt('NEW_SPAM_WINDOW_DAYS') || 7,
      lastSync: (Jobs.recentRuns(50).filter(function (r) { return r.job === 'FREJUN_SYNC'; })[0] || null),
      integrations: { frejun: FreJun.configured(), slack: !!getSecret('SLACK_WEBHOOK_URL'), source: getSetting('TRUECALLER_SOURCE'), calls: FreJun.configured() && getSettingBool('CALLS_SYNC_ENABLED'), webhook: getSettingBool('WEBHOOK_ENABLED') },
      dataQuality: Calls.dataQuality()
    };
  });
}

/* ---------- Numbers ---------- */

function api_numbers() {
  return _read('VIEWER', function () { return Db.filter('Numbers', Util.inScope).map(_strip); });
}

function api_number(id) {
  return _read('VIEWER', function () {
    var n = Numbers.byId(id);
    if (!n) throw new Error('Number not found');
    return {
      number: _strip(n),
      history: History.forNumber(id, 300).map(_strip),
      checks: Db.filter('Checks', function (c) { return c.numberId === id; }).sort(function (a, b) { return a.checkedAt < b.checkedAt ? 1 : -1; }).slice(0, 60).map(_strip),
      ops: Db.filter('Queue', function (q) { return q.numberId === id; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; }).slice(0, 30).map(_strip),
      cases: Db.filter('Remediation', function (c) { return c.numberId === id; }).map(_strip),
      daily: Db.filter('DailyStats', function (r) { return r.numberId === id && r.date >= Util.dateAdd(Util.today(), -30); }).sort(function (a, b) { return a.date < b.date ? -1 : 1; }).map(_strip),
      desiredFrejunName: Numbers.desiredFrejunName(n)
    };
  });
}

function api_registerNumber(fields) {
  return _write('OPERATOR', function (u) {
    var r = Numbers.register(fields, u.email, 'APP');
    if (!r.ok) throw new Error(r.error);
    return _strip(r.number);
  });
}

function api_importNumbers(rows, updateExisting) {
  return _write('OPERATOR', function (u) {
    if (!Array.isArray(rows) || !rows.length) throw new Error('No rows to import');
    if (rows.length > 2000) throw new Error('Import at most 2,000 rows at a time');
    return Numbers.importRows(rows, !!updateExisting, u.email);
  });
}

function api_editNumber(id, patch) {
  return _write('OPERATOR', function (u) { return _strip(Numbers.editFields(id, patch, u.email)); });
}

/* ---------- Allocation ---------- */

function api_reps() { return _read('VIEWER', function () { return Db.all('Reps').map(_strip); }); }

function api_upsertRep(rep) {
  return _write('OPERATOR', function (u) { return _strip(Allocation.upsertRep(rep, u.email, 'APP')); });
}

function api_assign(id, repEmail, ymd, force) {
  return _write('OPERATOR', function (u) {
    var r = Allocation.assign(id, repEmail, ymd, u.email, 'APP', { force: !!force });
    r.number = _strip(r.number); delete r.frejun.number; return r;
  });
}

function api_unassign(id) {
  return _write('OPERATOR', function (u) { var r = Allocation.unassign(id, u.email, 'APP'); r.number = _strip(r.number); return r; });
}

function api_setAllocationStatus(id, status) {
  return _write('OPERATOR', function (u) { var r = Allocation.setStatus(id, status, u.email, 'APP'); r.number = _strip(r.number); return r; });
}

function api_restoreAllocationName(id) {
  return _write('OPERATOR', function (u) { var r = Monitoring.restoreAllocationName(id, u.email); delete r.number; return r; });
}

/* ---------- Pool: quarantine, swap, return ---------- */

function api_pool() {
  return _read('VIEWER', function () {
    var nums = Db.all('Numbers');
    return {
      summary: Pool.summary(),
      spamWithReps: nums.filter(function (n) { return n.allocationStatus === 'Assigned' && Util.isEffectivelySpam(n); }).map(_strip),
      quarantined: nums.filter(function (n) { return n.allocationStatus === 'Quarantined'; }).map(_strip),
      cleanPool: Pool.candidates(null).map(_strip),
      settings: { spamAction: getSetting('SPAM_ACTION'), restDays: getSettingInt('REST_DAYS'), renameMode: getSetting('FREJUN_RENAME_MODE'), push: getSettingBool('FREJUN_PUSH_ASSIGNMENTS') && FreJun.configured() }
    };
  });
}

function api_swapCandidates(id) {
  return _read('OPERATOR', function () {
    var n = Numbers.byId(id);
    if (!n) throw new Error('Number not found');
    return Pool.candidates(n).slice(0, 50).map(_strip);
  });
}

function api_swap(id, replacementId, quarantineOnly) {
  return _write('OPERATOR', function (u) {
    var r = Pool.swap(id, replacementId || null, u.email, { quarantineOnly: !!quarantineOnly });
    return { removed: _strip(r.removed), replacement: r.replacement ? _strip(r.replacement) : null, assign: r.assign };
  });
}

function api_quarantine(id, reason) {
  return _write('OPERATOR', function (u) { var r = Pool.quarantine(id, reason || 'Manual quarantine', u.email, 'APP'); r.number = _strip(r.number); return r; });
}

function api_release(id, force) {
  return _write('OPERATOR', function (u) { var r = Pool.release(id, u.email, !!force, 'APP'); r.number = _strip(r.number); return r; });
}

/**
 * Bulk actions from All Numbers.
 * action: MARK_SPAM | MARK_NOT_SPAM | QUARANTINE | RETURN_TO_POOL | UNASSIGN | SUSPEND | SWAP
 * params: { note, truecallerName, spamCategory }
 */
function api_bulk(ids, action, params) {
  return _write('OPERATOR', function (u) {
    if (!Array.isArray(ids) || !ids.length) throw new Error('Select at least one number');
    if (ids.length > 200) throw new Error('At most 200 numbers per bulk action');
    params = params || {};
    var out = { ok: 0, failed: [] };
    ids.forEach(function (id) {
      try {
        var n = Numbers.byId(id);
        if (!n) throw new Error('not found');
        switch (action) {
          case 'MARK_SPAM': Monitoring.recordCheck(id, { result: SPAM.TRUE, truecallerName: params.truecallerName, spamCategory: params.spamCategory, error: params.note || 'Bulk mark from portal' }, u.email, 'MANUAL_OVERRIDE'); break;
          case 'MARK_NOT_SPAM': Monitoring.recordCheck(id, { result: SPAM.FALSE, error: params.note || 'Bulk mark from portal' }, u.email, 'MANUAL_OVERRIDE'); break;
          case 'QUARANTINE': Pool.quarantine(id, params.note || 'Manual quarantine', u.email, 'BULK'); break;
          case 'RETURN_TO_POOL': Pool.release(id, u.email, false, 'BULK'); break;
          case 'UNASSIGN': Allocation.unassign(id, u.email, 'BULK'); break;
          case 'SUSPEND': Allocation.setStatus(id, 'Suspended', u.email, 'BULK'); break;
          case 'SWAP': Pool.swap(id, null, u.email); break;
          default: throw new Error('Unknown action ' + action);
        }
        out.ok++;
      } catch (e) {
        var m = Numbers.byId(id);
        out.failed.push((m ? m.phone : id) + ': ' + e.message);
      }
    });
    return out;
  });
}

/* ---------- Daily check (Truecaller, manual source) ---------- */

function api_checkList() {
  return _read('CHECKER', function () {
    var cycle = Db.get('Cycles', Util.today());
    var latest = cycle ? Monitoring.latestChecks(cycle.cycleId) : {};
    var list = Monitoring.dueNumbers().map(function (n) {
      var c = latest[n.id];
      return {
        id: n.id, phone: n.phone, platform: n.platform, repName: n.repName,
        truecallerName: n.truecallerName, lastKnown: n.lastKnownSpamStatus, spamCategory: n.spamCategory,
        lastVerifiedAt: n.lastVerifiedAt, healthStatus: n.healthStatus, riskSignals: n.riskSignals,
        priority: /POTENTIAL_SPAM|CONNECTIVITY_DROP/.test(n.riskSignals || '') ? 0 : !n.lastKnownSpamStatus ? 1 : n.lastKnownSpamStatus === 'TRUE' ? 2 : 3,
        today: c ? { result: c.result, by: c.checkedBy, at: c.checkedAt, status: c.sourceStatus } : null
      };
    }).sort(function (a, b) { return a.priority - b.priority || (a.phone < b.phone ? -1 : 1); });
    return { cycle: cycle ? _strip(cycle) : null, list: list, source: getSetting('TRUECALLER_SOURCE'), cutoffHour: getSettingInt('CHECK_CUTOFF_HOUR') };
  });
}

function api_openCycle() { return _write('CHECKER', function (u) { return _strip(Monitoring.openCycle(u.email)); }); }

function api_submitCheck(id, input) {
  return _write('CHECKER', function (u) {
    var r = Monitoring.recordCheck(id, input, u.email, input && input.override ? 'MANUAL_OVERRIDE' : 'MANUAL');
    return { outcome: r.outcome, nameChanged: !!r.nameChanged, frejunStatus: r.frejunStatus || '', poolAction: r.poolAction || '', number: _strip(Numbers.byId(id)) };
  });
}

function api_importChecks(rows) {
  return _write('OPERATOR', function (u) { return Monitoring.importChecks(rows || [], u.email); });
}

function api_finaliseCycle() {
  return _write('OPERATOR', function (u) {
    var c = Db.get('Cycles', Util.today());
    if (!c) throw new Error('No cycle open today');
    return _strip(Monitoring.finaliseCycle(c.cycleId, u.email));
  });
}

/* ---------- Exports ---------- */

function api_exportPreview(filters, mode) { return _read('OPERATOR', function () { return Exports.preview(filters, mode); }); }

function api_export(filters, mode, format) {
  return _write('OPERATOR', function (u) { return Exports.run(filters, mode, format, u.email); });
}

function api_exportHistory() { return _read('VIEWER', function () { return Exports.history().map(_strip); }); }

/* ---------- History / queue ---------- */

function api_history(f) {
  return _read('VIEWER', function () {
    f = f || {};
    var q = String(f.q || '').toLowerCase();
    var rows = Db.filter('History', function (h) {
      if (f.eventType && h.eventType !== f.eventType) return false;
      if (f.from && h.timestamp.slice(0, 10) < f.from) return false;
      if (f.to && h.timestamp.slice(0, 10) > f.to) return false;
      if (q && (h.phone + ' ' + h.previousValue + ' ' + h.newValue + ' ' + h.actor).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : -1; });
    return { total: rows.length, rows: rows.slice(0, 500).map(_strip), eventTypes: Object.keys(EVENT) };
  });
}

function api_queue() {
  return _read('VIEWER', function () {
    return Db.all('Queue').sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; }).slice(0, 300).map(_strip);
  });
}

function api_retry(opId) { return _write('OPERATOR', function (u) { return Queue.retry(opId, u.email); }); }

function api_confirmManual(opId) { return _write('OPERATOR', function (u) { return _strip(Queue.confirmManually(opId, u.email)); }); }

function api_verifyNow() { return _write('OPERATOR', function (u) { return FreJun.sync(u.email); }); }

/* ---------- Number health, connectivity, analytics ---------- */

function api_health() {
  return _read('VIEWER', function () {
    return { numbers: Db.filter('Numbers', Util.inScope).map(_strip), statuses: HEALTH_STATUSES, trends: TRENDS,
      thresholds: { minCalls: getSettingInt('MIN_CALLS_7D'), review: getSettingInt('DECLINE_REVIEW_PCT'), alert: getSettingInt('DECLINE_ALERT_PCT'), poorRatio: getSetting('POOR_VS_FLEET_RATIO'), freshDays: getSettingInt('REPUTATION_FRESH_DAYS'), weights: getSetting('CONNECTIVITY_WEIGHTS'), overall: getSetting('OVERALL_WEIGHTS') } };
  });
}

function api_connectivity() {
  return _read('VIEWER', function () {
    var m = Calls.metricsAll();
    var rows = Db.filter('Numbers', Util.inScope).map(function (n) {
      var x = m[n.id];
      var pick = function (w) { return x ? { eligible: x[w].eligible, answered: x[w].answered, connected: x[w].connected, unanswered: x[w].unanswered, failed: x[w].failed, outbound: x[w].outbound, excluded: x[w].excluded, durationSec: x[w].durationSec, avgDurationSec: x[w].avgDurationSec, answerRate: x[w].answerRate, failedPct: x[w].failedPct, uniqueContactDays: x[w].uniqueContactDays } : null; };
      return { id: n.id, phone: n.phone, repName: n.repName, repEmail: n.repEmail, allocationStatus: n.allocationStatus, healthStatus: n.healthStatus, trend: n.connectivityTrend, connectivityHealth: n.connectivityHealth, spamStatus: n.spamStatus, lastKnownSpamStatus: n.lastKnownSpamStatus, everSpam: n.everSpam,
        today: pick('today'), yesterday: pick('yesterday'), cur7: pick('cur7'), prev7: pick('prev7'), d30: pick('d30') };
    });
    return { rows: rows, dataQuality: Calls.dataQuality(), definitions: {
      eligible: 'Outbound attempts with status ANSWERED, NO_ANSWER, BUSY or FAILED (see STATUS_MAP). Excluded: not-initiated (FreJun-side), blocked/DND/DNCR, in-progress, unmapped.',
      answerRate: 'Answered ÷ eligible outbound attempts × 100',
      connected: 'Answered calls lasting at least ' + getSettingInt('CONNECTED_MIN_SECONDS') + ' s',
      windows: '7-day = the 7 completed days before today; previous 7-day = the 7 days before that; 30-day = 30 completed days. Today is shown separately (partial).',
      unique: 'Unique contacts are counted per day; multi-day figures are the sum of daily unique contacts.' } };
  });
}

/** Charts for Overview. filters: { from, to, rep } */
function api_analytics(f) {
  return _read('VIEWER', function () {
    f = f || {};
    var to = f.to || Util.dateAdd(Util.today(), -1), from = f.from || Util.dateAdd(Util.today(), -30);
    var nums = Db.filter('Numbers', function (n) { return Util.inScope(n) && (!f.rep || n.repEmail === f.rep); });
    var ids = {}; nums.forEach(function (n) { ids[n.id] = n; });
    var fleet = {};
    Db.filter('DailyStats', function (r) { return ids[r.numberId] && r.date >= from && r.date <= to; }).forEach(function (r) {
      var d = fleet[r.date] || (fleet[r.date] = { date: r.date, eligible: 0, answered: 0 });
      d.eligible += Number(r.eligible || 0); d.answered += Number(r.answered || 0);
    });
    var fleetDaily = Object.keys(fleet).sort().map(function (k) { var d = fleet[k]; d.rate = Util.pct(d.answered, d.eligible); return d; });
    var spamTrend = {};
    Db.filter('History', function (h) { return h.eventType === 'SPAM_STATUS_CHANGED' && ids[h.numberId] && h.timestamp.slice(0, 10) >= from && h.timestamp.slice(0, 10) <= Util.today(); }).forEach(function (h) {
      var d = h.timestamp.slice(0, 10), t = spamTrend[d] || (spamTrend[d] = { date: d, detected: 0, cleared: 0 });
      if (h.newValue === 'Spam') t.detected++;
      else if (h.previousValue === 'Spam' && h.newValue === 'Not spam') t.cleared++;
    });
    var byRep = {}, byNumber = {};
    nums.forEach(function (n) { if (Util.isEffectivelySpam(n)) { var k = n.repName || 'Unassigned'; byRep[k] = (byRep[k] || 0) + 1; } });
    Db.filter('History', function (h) { return h.eventType === 'SPAM_STATUS_CHANGED' && h.newValue === 'Spam' && ids[h.numberId]; }).forEach(function (h) { byNumber[h.phone] = (byNumber[h.phone] || 0) + 1; });
    var dist = {}; nums.forEach(function (n) { var s = n.healthStatus || 'Unknown'; dist[s] = (dist[s] || 0) + 1; });
    return {
      from: from, to: to, fleetDaily: fleetDaily,
      spamTrend: Object.keys(spamTrend).sort().map(function (k) { return spamTrend[k]; }),
      numberRates: nums.filter(function (n) { return n.answerRate7d !== ''; }).map(function (n) { return { phone: n.phone, rep: n.repName, rate7: Number(n.answerRate7d), ratePrev7: n.answerRatePrev7d === '' ? null : Number(n.answerRatePrev7d), trend: n.connectivityTrend, health: n.healthStatus }; }).sort(function (a, b) { return a.rate7 - b.rate7; }),
      spamByRep: Object.keys(byRep).map(function (k) { return { rep: k, count: byRep[k] }; }).sort(function (a, b) { return b.count - a.count; }),
      spamByNumber: Object.keys(byNumber).map(function (k) { return { phone: k, detections: byNumber[k] }; }).sort(function (a, b) { return b.detections - a.detections; }).slice(0, 15),
      healthDist: HEALTH_STATUSES.map(function (s) { return { status: s, count: dist[s] || 0 }; }),
      reps: Allocation.activeReps().map(function (r) { return { email: r.email, name: r.fullName }; })
    };
  });
}

function api_syncCalls() { return _write('OPERATOR', function (u) { var s = Calls.sync(); var h = Health.computeAll(u.email); return { calls: s, health: h }; }); }
function api_recomputeHealth() { return _write('OPERATOR', function (u) { return Health.computeAll(u.email); }); }

/* ---------- Remediation ---------- */

function api_remediation() {
  return _read('VIEWER', function () {
    return { cases: Remediation.list().map(_strip), statuses: CASE_STATUSES, channels: SUBMISSION_CHANNELS, defaultOwner: getSetting('REMEDIATION_OWNER') };
  });
}

function api_updateCase(caseId, patch) {
  return _write('OPERATOR', function (u) { return _strip(Remediation.update(caseId, patch, u.email)); });
}

function api_openCase(numberId) {
  return _write('OPERATOR', function (u) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (!Util.isEffectivelySpam(n)) throw new Error('Cases are opened for numbers verified as spam');
    return _strip(Remediation.open(n, 'MANUAL', u.email));
  });
}

/* ---------- Webhooks ---------- */

function api_setupWebhook(webhookDeploymentUrl) {
  return _write('ADMIN', function (u) {
    var url = String(webhookDeploymentUrl || '').trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(url)) throw new Error('Paste the /exec URL of the separate webhook deployment (access: Anyone)');
    if (!getSecret('WEBHOOK_TOKEN')) setSecret('WEBHOOK_TOKEN', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
    var callback = url + '?token=' + getSecret('WEBHOOK_TOKEN');
    var r = FreJun.createWebhook(callback, 'call.summary');
    Jobs.log('WEBHOOK_SETUP', r.ok ? 'OK' : 'FAILED', u.email + ': ' + (r.ok ? 'registered call.summary' : r.error));
    return { ok: r.ok, message: r.ok ? 'Webhook registered for call.summary. Turn on WEBHOOK_ENABLED.' : r.error, manualCallbackUrl: r.ok ? '' : callback };
  });
}

/* ---------- Exports (re-download) ---------- */

function api_exportModes() { return _read('VIEWER', function () { return Object.keys(EXPORT_MODES).map(function (k) { return { mode: k, label: EXPORT_MODES[k].label }; }); }); }

function api_downloadExport(exportId) {
  return _write('OPERATOR', function (u) {
    var r = Exports.download(exportId);
    History.log(null, EVENT.EXPORT, '', 'Re-downloaded ' + r.filename, { actor: u.email });
    return r;
  });
}

/* ---------- Integration settings (admin) ---------- */

function api_settings() {
  return _read('ADMIN', function () {
    return {
      settings: DEFAULT_SETTINGS.map(function (s) { return { key: s[0], value: getSetting(s[0]), description: s[2] }; }),
      secrets: Object.keys(SECRET_KEYS).map(describeSecret),
      users: Db.all('Users').map(_strip),
      triggers: ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); }),
      runs: Jobs.recentRuns(40).map(_strip),
      appUrl: Slack.appUrl(),
      integrations: [
        { name: 'Number Management Portal', status: 'LIVE', note: 'This app is the portal and the Number Master source of truth.' },
        { name: 'FreJun', status: FreJun.configured() ? 'CONNECTED' : 'PENDING CREDENTIALS', note: 'Reads numbers and users; pushes assign/unassign (verified by read-back). Names are kept in the portal — FreJun publishes no rename API.' },
        { name: 'FreJun call logs', status: FreJun.configured() && getSettingBool('CALLS_SYNC_ENABLED') ? 'CONNECTED' : 'PENDING CREDENTIALS', note: 'GET /integrations/calls/ hourly; number-level metrics. Call-analytics endpoint is per user only, so it is not used for number health.' },
        { name: 'FreJun webhooks', status: getSettingBool('WEBHOOK_ENABLED') ? 'CONNECTED' : 'OFF', note: 'call.summary into an inbox (token-checked; Apps Script cannot read the signature header). Polling stays the source of truth.' },
        { name: 'FreJun rename', status: 'NOT SUPPORTED', note: 'No rename endpoint in the FreJun API — the portal is the name of record.' },
        { name: 'Truecaller', status: Truecaller.isActive() ? 'CONNECTED (API)' : getSetting('TRUECALLER_SOURCE') === 'API' ? 'PENDING CREDENTIALS' : 'MANUAL SOURCE', note: Truecaller.isActive() ? 'Authorised API: ' + getSetting('TRUECALLER_API_PROVIDER') + '. Daily cycle, new numbers, replacement checks and connectivity-drop diagnosis use it.' : 'Results come from the Daily Check until an authorised Truecaller API is configured (URL, key, provider).' },
        { name: 'Auto-swap', status: getSetting('SPAM_ACTION') === 'AUTO_SWAP' ? 'ON' : 'OFF', note: 'Spam number replaced automatically for the rep (limit ' + getSettingInt('SWAP_LIMIT_PER_REP') + ' per ' + getSettingInt('SWAP_LIMIT_DAYS') + ' days per rep). Connectivity drops without spam never change the number.' },
        { name: 'Slack', status: getSecret('SLACK_WEBHOOK_URL') ? 'CONNECTED' : 'PENDING CREDENTIALS', note: 'Incoming webhook for ' + getSetting('SLACK_CHANNEL_LABEL') },
        { name: 'Slack — reps group', status: getSecret('SLACK_REPS_WEBHOOK_URL') ? 'CONNECTED' : getSecret('SLACK_WEBHOOK_URL') ? 'USING MAIN CHANNEL' : 'PENDING CREDENTIALS', note: 'Number-change notices to representatives (@mention when the Slack member ID is set on the rep).' }
      ]
    };
  });
}

var _BOOL_SETTINGS = ['NOTIFY_REPS', 'DIAG_ENABLED', 'TC_CHECK_NEW_NUMBERS', 'SWAP_VERIFY_REPLACEMENT', 'NOTIFY_CONNECTIVITY', 'CALLS_SYNC_ENABLED', 'WEBHOOK_ENABLED', 'FREJUN_ENABLED', 'FREJUN_AUTO_ASSIGN', 'FREJUN_PUSH_ASSIGNMENTS', 'FREJUN_ASSIGN_INBOUND', 'ENFORCE_QUARANTINE', 'NOTIFY_SWAP', 'NOTIFY_NEW_SPAM', 'NOTIFY_CLEARED', 'NOTIFY_ALLOCATION', 'NOTIFY_NAME_CHANGE', 'NOTIFY_FAILURE', 'NOTIFY_DAILY_SUMMARY', 'NOTIFY_CHECK_OPEN'];
var _HOUR_SETTINGS = ['MONITOR_HOUR', 'CHECK_CUTOFF_HOUR', 'BACKUP_HOUR'];

function api_saveSetting(key, value) {
  return _write('ADMIN', function (u) {
    value = String(value === null || value === undefined ? '' : value).trim();
    if (_BOOL_SETTINGS.indexOf(key) >= 0) { value = value.toUpperCase(); if (['TRUE', 'FALSE'].indexOf(value) < 0) throw new Error(key + ' must be TRUE or FALSE'); }
    if (_HOUR_SETTINGS.indexOf(key) >= 0 && !(/^\d{1,2}$/.test(value) && +value <= 23)) throw new Error(key + ' must be an hour 0-23');
    if (key === 'MONITOR_HOUR' && +value >= getSettingInt('CHECK_CUTOFF_HOUR')) throw new Error('MONITOR_HOUR must be before CHECK_CUTOFF_HOUR');
    if (key === 'CHECK_CUTOFF_HOUR' && +value <= getSettingInt('MONITOR_HOUR')) throw new Error('CHECK_CUTOFF_HOUR must be after MONITOR_HOUR');
    if (key === 'TRUECALLER_SOURCE') {
      if (['MANUAL', 'API'].indexOf(value) < 0) throw new Error('Source must be MANUAL or API');
      if (value === 'API' && !Truecaller.configured()) throw new Error('Configure the Truecaller API first: TRUECALLER_API_PROVIDER, TRUECALLER_API_URL and the TRUECALLER_API_KEY secret');
    }
    if (key === 'TRUECALLER_API_URL' && value) { var pr = Truecaller.urlProblem(value); if (pr) throw new Error(pr); }
    if (key === 'TRUECALLER_API_METHOD' && ['GET', 'POST'].indexOf(value.toUpperCase()) < 0) throw new Error('Method must be GET or POST');
    if (key === 'TRUECALLER_API_BODY' && value && !Util.safeJson(value.replace(/\{phone(_digits|_local)?\}/g, '0'), null)) throw new Error('POST body must be JSON');
    if (key === 'SWAP_NO_CANDIDATE' && ['KEEP', 'QUARANTINE'].indexOf(value) < 0) throw new Error('Must be KEEP or QUARANTINE');
    if (['SWAP_LIMIT_PER_REP', 'SWAP_LIMIT_DAYS', 'TC_MAX_CHECKS_PER_RUN', 'TC_RECHECK_HOURS', 'DIAG_FLOOR_RATE', 'DIAG_DROP_PCT', 'DIAG_BASELINE_MIN_RATE', 'DIAG_MIN_CALLS', 'DIAG_RECHECK_HOURS'].indexOf(key) >= 0 && !/^\d{1,4}$/.test(value)) throw new Error(key + ' must be a whole number');
    if (key === 'FREJUN_NAME_PRIORITY' && ['SPAM_FIRST', 'ALLOCATION_FIRST'].indexOf(value) < 0) throw new Error('Priority must be SPAM_FIRST or ALLOCATION_FIRST');
    if (key === 'FREJUN_RENAME_MODE' && ['OFF', 'MANUAL_TASK', 'API'].indexOf(value) < 0) throw new Error('Rename mode must be OFF, MANUAL_TASK or API');
    if (key === 'SPAM_ACTION' && ['ALERT_ONLY', 'PROPOSE_SWAP', 'AUTO_SWAP'].indexOf(value) < 0) throw new Error('Spam action must be ALERT_ONLY, PROPOSE_SWAP or AUTO_SWAP');
    if (key === 'CALL_DURATION_UNIT' && ['seconds', 'milliseconds'].indexOf(value) < 0) throw new Error('Unit must be seconds or milliseconds');
    if (['STATUS_MAP', 'CONNECTIVITY_WEIGHTS', 'OVERALL_WEIGHTS'].indexOf(key) >= 0) { var j = Util.safeJson(value, null); if (!j || typeof j !== 'object') throw new Error(key + ' must be valid JSON'); }
    if (key === 'POOR_VS_FLEET_RATIO' && !(Number(value) > 0 && Number(value) < 1)) throw new Error('Ratio must be between 0 and 1');
    if (key === 'FREJUN_AUTH_SCHEME' && ['Api-Key', 'Bearer'].indexOf(value) < 0) throw new Error('Auth scheme must be Api-Key or Bearer');
    if (key === 'FREJUN_ENABLED' && value === 'TRUE' && !getSecret('FREJUN_API_KEY')) throw new Error('Save the FreJun API key first');
    var old = getSetting(key);
    setSetting(key, value);
    Jobs.log('SETTINGS', 'OK', u.email + ' changed ' + key + ': "' + old + '" -> "' + value + '"');
    return { key: key, value: value };
  });
}

function api_saveSecret(key, value) {
  return _write('ADMIN', function (u) {
    setSecret(key, value);
    Jobs.log('SECRETS', 'OK', u.email + (value ? ' updated ' : ' cleared ') + key);
    return describeSecret(key);
  });
}

function api_testTruecaller(phone) { return _read('ADMIN', function () { return Truecaller.test(phone); }); }

/** Diagnose one number's connectivity now (checks Truecaller live when the API is on). */
function api_diagnose(id) {
  return _write('OPERATOR', function (u) {
    var n = Numbers.byId(id);
    if (!n) throw new Error('Number not found');
    var d = Diagnose.one(n, null, null, u.email);
    Health.computeAll(u.email);
    return { diagnosis: d, number: _strip(Numbers.byId(id)) };
  });
}

/** Live Truecaller check of one number (API source only). */
function api_checkTruecallerNow(id) {
  return _write('OPERATOR', function (u) {
    if (!Truecaller.isActive()) throw new Error('The Truecaller API is not on — use the Daily Check');
    var r = Truecaller.checkNumber(id, u.email, 'API_MANUAL');
    return { looked: r.looked, outcome: r.outcome || '', lookup: { sourceStatus: r.lookup.sourceStatus, result: r.lookup.result, error: r.lookup.error || '' }, poolAction: r.poolAction || '', number: _strip(Numbers.byId(id)) };
  });
}

function api_testFrejun() { return _read('ADMIN', function () { return FreJun.testConnection(); }); }

function api_testSlack() {
  return _read('ADMIN', function (u) {
    var r = Slack.sendRaw({ text: '✅ Number Health test message from ' + u.email + ' — Slack is connected.' });
    return { ok: r.ok, message: r.ok ? 'Test message posted' : r.error };
  });
}

function api_saveUser(email, role, active) {
  return _write('ADMIN', function (u) { addOrUpdateUser(email, role, active, u.email); return Db.all('Users').map(_strip); });
}

function api_installTriggers() { return _write('ADMIN', function () { return installTriggers(); }); }

function api_runHourlyNow() {
  requireRole('ADMIN');
  hourlyJob();
  return { ok: true };
}
