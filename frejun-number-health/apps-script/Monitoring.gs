/**
 * Monitoring.gs — daily Truecaller spam monitoring (Scenarios A–D).
 *
 * Truecaller data source is pluggable (TruecallerSource). Today the only authorised source
 * available is MANUAL: a checker looks each number up in the Truecaller app and records the
 * result on the Daily Check screen (or uploads a CSV). Everything downstream is automatic.
 * An unchecked or failed verification is UNKNOWN — never treated as "not spam".
 */
var OUTCOME = { NEW_SPAM: 'NEW_SPAM', STILL_SPAM: 'STILL_SPAM', CLEARED: 'CLEARED', NOT_SPAM: 'NOT_SPAM', FAILED: 'FAILED' };

var TruecallerSource = {
  current: function () {
    var name = getSetting('TRUECALLER_SOURCE') || 'MANUAL';
    if (name === 'API') return TruecallerSource.api;
    return TruecallerSource.manual;
  },

  /** Results arrive from people via submitCheck() / importChecks(). */
  manual: { name: 'MANUAL', automated: false },

  /**
   * Authorised Truecaller API (Truecaller.gs). Contract: check(number) ->
   * { sourceStatus: 'OK'|'FAILED'|'NOT_CONFIGURED'|'SKIPPED', result: 'TRUE'|'FALSE'|'UNKNOWN', truecallerName, spamCategory, error }
   * Anything other than OK is recorded as UNKNOWN — nothing is ever reported as safe without a real answer.
   */
  api: {
    name: 'API',
    automated: true,
    check: function (n) { return Truecaller.lookupWithRetry(n.phone); }
  }
};

var Monitoring = {
  dueNumbers: function () {
    return Db.filter('Numbers', function (n) { return n.allocationStatus !== 'Suspended' && Util.inScope(n); });
  },

  getCycle: function (cycleId) { return Db.get('Cycles', cycleId || Util.today()); },

  /** Open today's cycle (idempotent). Called by the scheduler at MONITOR_HOUR or from the UI. */
  openCycle: function (actor) {
    var id = Util.today();
    var existing = Db.get('Cycles', id);
    if (existing) return existing;
    var src = TruecallerSource.current();
    if (src.automated && !Truecaller.configured()) {
      Jobs.log('MONITOR_OPEN', 'WARN', 'TRUECALLER_SOURCE is API but the API is not configured — falling back to the manual Daily Check');
      src = TruecallerSource.manual;
    }
    var due = Monitoring.dueNumbers();
    var cycle = {
      cycleId: id, source: src.name, status: 'OPEN', openedAt: Util.now(), closedAt: '',
      total: String(due.length), verified: '0', failed: '0', remindersSent: '0', summaryPosted: 'FALSE', stats: ''
    };
    Db.insert('Cycles', cycle);
    Jobs.log('MONITOR_OPEN', 'OK', id + ' opened with ' + due.length + ' numbers, source ' + src.name);
    if (src.automated) {
      Monitoring.runAutomated(id, src);
      return Monitoring.finaliseCycle(id, actor);
    }
    Slack.checkOpen(Db.get('Cycles', id), false);
    return Db.get('Cycles', id);
  },

  /** Automated source with bounded in-run retries (exponential backoff). */
  runAutomated: function (cycleId, src) {
    // Retries/backoff happen inside src.check (Truecaller.lookupWithRetry).
    Monitoring.dueNumbers().forEach(function (n) {
      var r;
      try { r = src.check(n); } catch (e) { r = { sourceStatus: 'FAILED', error: e.message }; }
      if (r.sourceStatus !== 'OK') { r.result = SPAM.UNKNOWN; if (r.sourceStatus !== 'NOT_CONFIGURED') r.sourceStatus = 'FAILED'; }
      Monitoring.recordCheck(n.id, r, 'SYSTEM', src.name, cycleId);
    });
  },

  /**
   * Record one verification result (manual check screen, CSV import or automated source).
   * input: { result: 'TRUE'|'FALSE'|'UNKNOWN', truecallerName, spamCategory, error, sourceStatus }
   */
  recordCheck: function (numberId, input, actor, source, cycleId) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    var result = String(input.result || '').toUpperCase();
    if ([SPAM.TRUE, SPAM.FALSE, SPAM.UNKNOWN].indexOf(result) < 0) throw new Error('Result must be TRUE, FALSE or UNKNOWN');
    if (result === SPAM.TRUE && input.spamCategory && SPAM_CATEGORIES.indexOf(input.spamCategory) < 0) throw new Error('Invalid spam category');
    var sourceStatus = input.sourceStatus || (result === SPAM.UNKNOWN ? 'FAILED' : 'OK');
    var cycle = cycleId ? Db.get('Cycles', cycleId) : Db.get('Cycles', Util.today());
    var cid = cycle && cycle.status === 'OPEN' ? cycle.cycleId : 'ADHOC-' + Util.today();
    var already = Db.find('Checks', function (c) { return c.cycleId === cid && c.numberId === numberId && c.sourceStatus === 'OK'; });

    var res = Monitoring.processResult(n, {
      result: result, sourceStatus: sourceStatus,
      truecallerName: String(input.truecallerName || '').replace(/\s+/g, ' ').trim(),
      spamCategory: input.spamCategory || '', error: input.error || ''
    }, actor, already ? source + '_CORRECTION' : source);

    Db.insert('Checks', {
      checkId: Util.uid('C'), cycleId: cid, numberId: n.id, phone: n.phone,
      result: sourceStatus === 'OK' ? result : SPAM.UNKNOWN,
      truecallerName: input.truecallerName || '', spamCategory: input.spamCategory || '',
      source: source, sourceStatus: sourceStatus,
      outcome: res.outcome + (res.nameChanged ? '+NAME_CHANGED' : ''),
      checkedBy: actorOrSystem(actor), checkedAt: Util.now(), error: input.error || ''
    });
    if (cycle && cid === cycle.cycleId) Monitoring.refreshCycleCounts(cid);
    return res;
  },

  /** Core comparison against the last successfully verified state. */
  processResult: function (n, r, actor, source) {
    var now = Util.now();
    var prev = n.lastKnownSpamStatus; // '' = never verified
    var patch = { lastCheckAttemptAt: now };

    // Scenario D — verification failure: UNKNOWN, keep last verified status separately.
    if (r.sourceStatus !== 'OK' || r.result === SPAM.UNKNOWN) {
      patch.spamStatus = SPAM.UNKNOWN;
      patch.consecutiveFailures = String((parseInt(n.consecutiveFailures || '0', 10) || 0) + 1);
      patch.actionRequired = Numbers.addAction(n.actionRequired, 'Truecaller verification failed / not checked');
      n = Numbers.save(n, patch, actor);
      History.log(n, EVENT.VERIFICATION_FAILED, Slack.label(prev), SPAM.UNKNOWN,
        { source: source, actor: actor, api: r.error || r.sourceStatus, status: 'FAILED' });
      return { outcome: OUTCOME.FAILED, number: n };
    }

    var isSpam = r.result === SPAM.TRUE;
    var newName = r.truecallerName;
    var prevName = n.truecallerName;
    var nameChanged = !!newName && !!prevName && newName !== prevName; // first capture is not a change
    var nameCaptured = !!newName && !prevName;

    patch.spamStatus = r.result;
    patch.lastKnownSpamStatus = r.result;
    patch.lastVerifiedAt = now;
    patch.consecutiveFailures = '0';
    patch.actionRequired = Numbers.clearAction(Numbers.clearAction(n.actionRequired, 'Truecaller'), 'Awaiting first');
    if (newName) patch.truecallerName = newName;
    if (nameChanged || nameCaptured) patch.lastNameChangeAt = now;
    if (isSpam && r.spamCategory) patch.spamCategory = r.spamCategory;

    var outcome;
    if (isSpam && prev !== SPAM.TRUE) {
      outcome = OUTCOME.NEW_SPAM; // Scenario A
      patch.everSpam = 'TRUE';
      if (!n.firstSpamDetectedAt) patch.firstSpamDetectedAt = now;
      patch.lastSpamDetectedAt = now;
      patch.lastStatusChangeAt = now;
      if (n.quarantineUntil) patch.quarantineUntil = ''; // spam again during rest: restart the clock later
      if (!newName && !prevName) patch.actionRequired = Numbers.addAction(patch.actionRequired, 'Truecaller name missing — add it on the next check');
    } else if (isSpam) {
      outcome = OUTCOME.STILL_SPAM; // Scenario B
    } else if (prev === SPAM.TRUE) {
      outcome = OUTCOME.CLEARED; // Scenario C
      patch.spamClearedAt = now;
      patch.lastStatusChangeAt = now;
      if (n.allocationStatus === 'Quarantined') patch.quarantineUntil = Pool.restDate();
    } else {
      outcome = OUTCOME.NOT_SPAM;
      if (prev === '') patch.lastStatusChangeAt = now;
    }

    n = Numbers.save(n, patch, actor);

    if (outcome === OUTCOME.NEW_SPAM || outcome === OUTCOME.CLEARED || prev === '') {
      History.log(n, EVENT.SPAM_STATUS_CHANGED, prev ? Slack.label(prev) : 'Never verified', Slack.label(r.result),
        { source: source, actor: actor, api: r.spamCategory ? 'Category: ' + r.spamCategory : '' });
    }
    if (nameChanged || nameCaptured) History.log(n, EVENT.TRUECALLER_NAME_CHANGED, prevName, newName, { source: source, actor: actor, api: nameCaptured ? 'First Truecaller name captured' : '' });

    n = Numbers.applyPortalName(n, actor, source);
    var frejunStatus = '';

    if (outcome === OUTCOME.NEW_SPAM) {
      var fj = Numbers.reconcileFrejun(n, 'MONITORING', actor);
      n = fj.number || Numbers.byId(n.id);
      frejunStatus = Monitoring.frejunText(n, fj);
      Remediation.open(n, source, actor);
      var poolAction = Pool.handleNewSpam(Numbers.byId(n.id), actor);
      n = Numbers.byId(n.id);
      Slack.newSpam(n, prev, frejunStatus, poolAction);
    } else if (outcome === OUTCOME.STILL_SPAM && nameChanged) {
      var fj2 = Numbers.reconcileFrejun(n, 'MONITORING', actor);
      n = fj2.number || Numbers.byId(n.id);
      frejunStatus = Monitoring.frejunText(n, fj2);
      Slack.nameChange(n, prevName, frejunStatus);
    } else if (outcome === OUTCOME.STILL_SPAM && nameCaptured) {
      // Name was missing at detection; now known -> queue the spam rename (no extra alert).
      var fj3 = Numbers.reconcileFrejun(n, 'MONITORING', actor);
      n = fj3.number || Numbers.byId(n.id);
      frejunStatus = Monitoring.frejunText(n, fj3);
    } else if (outcome === OUTCOME.CLEARED) {
      // Spam-driven renames no longer needed; allocation metadata is left untouched.
      Queue.openRenamesFor(n.id).forEach(function (q) {
        if (Util.safeJson(q.payload, {}).context === 'MONITORING') Db.update('Queue', q.opId, { status: 'SUPERSEDED', completedAt: Util.now(), lastError: 'Spam cleared' });
      });
      var patch2 = { actionRequired: Numbers.clearAction(n.actionRequired, 'FreJun') };
      if (getSetting('FREJUN_RENAME_MODE') !== 'OFF' && Util.isFrejun(n.platform) && n.allocationName && n.frejunName && n.frejunName !== n.allocationName) {
        patch2.actionRequired = Numbers.addAction(patch2.actionRequired, 'Spam cleared: FreJun still shows "' + n.frejunName + '" — restore allocation name?');
      }
      n = Numbers.save(n, patch2, actor);
      Remediation.onCleared(n, actor);
      n = Numbers.byId(n.id);
      Slack.cleared(n, prev);
    }
    return { outcome: outcome, nameChanged: nameChanged, number: n, frejunStatus: frejunStatus, poolAction: typeof poolAction === 'undefined' ? '' : poolAction };
  },

  frejunText: function (n, fj) {
    if (!Util.isFrejun(n.platform)) return 'Not on FreJun';
    if (fj.status === 'IN_SYNC') return 'Already matches';
    if (fj.status === 'OFF') return 'Name kept in portal (FreJun names not changed)';
    if (fj.status === 'QUEUED') return 'Rename via API queued';
    if (fj.status === 'PENDING_MANUAL') return 'Pending — rename to "' + fj.target + '" in FreJun dashboard (no rename API)';
    if (!n.truecallerName) return 'Not renamed — Truecaller name missing';
    return 'No change';
  },

  /** Spam cleared and the user chose to put the allocation name back on FreJun. */
  restoreAllocationName: function (numberId, actor) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (Util.isEffectivelySpam(n)) throw new Error('Number is still spam');
    n = Numbers.save(n, { actionRequired: Numbers.clearAction(n.actionRequired, 'Spam cleared') }, actor);
    return Numbers.reconcileFrejun(n, 'ALLOCATION', actor);
  },

  refreshCycleCounts: function (cycleId) {
    var latest = Monitoring.latestChecks(cycleId);
    var ok = 0, failed = 0;
    Object.keys(latest).forEach(function (id) { if (latest[id].sourceStatus === 'OK') ok++; else failed++; });
    Db.update('Cycles', cycleId, { verified: String(ok), failed: String(failed) });
  },

  /** numberId -> most recent check in the cycle */
  latestChecks: function (cycleId) {
    var map = {};
    Db.filter('Checks', function (c) { return c.cycleId === cycleId; }).forEach(function (c) {
      if (!map[c.numberId] || map[c.numberId].checkedAt <= c.checkedAt) map[c.numberId] = c;
    });
    return map;
  },

  /** Close the cycle: unchecked numbers -> UNKNOWN (Scenario D), persistent-failure alert, daily summary. */
  finaliseCycle: function (cycleId, actor) {
    var cycle = Db.get('Cycles', cycleId);
    if (!cycle) throw new Error('No cycle ' + cycleId);
    if (cycle.status === 'CLOSED') return cycle;
    var latest = Monitoring.latestChecks(cycleId);
    Monitoring.dueNumbers().forEach(function (n) {
      if (!latest[n.id]) Monitoring.recordCheck(n.id, { result: SPAM.UNKNOWN, sourceStatus: 'NOT_CHECKED', error: 'Not checked before the ' + getSetting('CHECK_CUTOFF_HOUR') + ':00 cut-off' }, 'SYSTEM', cycle.source, cycleId);
    });
    latest = Monitoring.latestChecks(cycleId);

    // Persistent failures: alert once when a streak reaches the threshold.
    var threshold = getSettingInt('UNKNOWN_ALERT_AFTER') || 2;
    var persistent = Monitoring.dueNumbers().filter(function (n) { return parseInt(n.consecutiveFailures || '0', 10) === threshold; });
    if (persistent.length) {
      Slack.failure({
        phone: persistent.length === 1 ? persistent[0].phone : '',
        platform: 'Truecaller (' + cycle.source + ')',
        operation: 'Spam verification — ' + persistent.length + ' number(s) unverified for ' + threshold + ' consecutive cycles',
        error: persistent.map(function (n) { return n.phone; }).slice(0, 40).join(', '),
        retries: threshold
      });
    }

    var stats = Monitoring.cycleStats(cycleId, latest, cycle);
    Db.update('Cycles', cycleId, {
      status: 'CLOSED', closedAt: Util.now(), verified: String(stats.verified), failed: String(stats.failed), stats: JSON.stringify(stats)
    });
    Monitoring.refreshCycleCounts(cycleId);
    var r = Slack.dailySummary(stats);
    Pool.checkLow();
    Db.update('Cycles', cycleId, { summaryPosted: r.ok && !r.skipped ? 'TRUE' : (r.skipped ? 'SKIPPED' : 'FAILED') });
    Jobs.log('MONITOR_CLOSE', 'OK', cycleId + ': ' + JSON.stringify(stats));
    return Db.get('Cycles', cycleId);
  },

  cycleStats: function (cycleId, latest, cycle) {
    var all = Db.filter('Checks', function (c) { return c.cycleId === cycleId; });
    var count = function (pred) { return all.filter(pred).length; };
    var verified = 0, failed = 0;
    Object.keys(latest).forEach(function (id) { if (latest[id].sourceStatus === 'OK') verified++; else failed++; });
    var openRenames = Db.filter('Queue', function (q) { return q.opType === 'FREJUN_RENAME' && (q.status === 'PENDING_MANUAL' || q.status === 'PENDING' || q.status === 'AWAITING_CONFIRMATION'); }).length;
    var failedOps = Db.filter('Queue', function (q) { return q.status === 'FAILED'; }).length;
    var newSpam = count(function (c) { return c.outcome.indexOf(OUTCOME.NEW_SPAM) === 0; });
    var cleared = count(function (c) { return c.outcome.indexOf(OUTCOME.CLEARED) === 0; });
    var nameChanges = count(function (c) { return c.outcome.indexOf('NAME_CHANGED') >= 0; });
    return {
      cycleId: cycleId,
      source: cycle.source,
      total: parseInt(cycle.total, 10),
      verified: verified,
      failed: failed,
      spam: Db.filter('Numbers', function (n) { return Util.inScope(n) && Util.isEffectivelySpam(n); }).length,
      newSpam: newSpam,
      cleared: cleared,
      nameChanges: nameChanges,
      portalUpdates: newSpam + cleared + nameChanges,
      cleanPool: Pool.candidates(null).length,
      deteriorating: Db.filter('Numbers', function (n) { return Util.inScope(n) && n.connectivityAlertState === 'ALERT'; }).length,
      requiringAction: Db.filter('Numbers', function (n) { return Util.inScope(n) && (n.healthStatus === 'Action Required' || n.healthStatus === 'Under Review'); }).length,
      failedApi: Db.filter('RunLog', function (r) { return r.status === 'FAILED' && r.startedAt.slice(0, 10) === Util.today(); }).length + failedOps,
      spamWithReps: Db.filter('Numbers', function (n) { return n.allocationStatus === 'Assigned' && Util.isEffectivelySpam(n); }).length,
      quarantined: Db.filter('Numbers', function (n) { return n.allocationStatus === 'Quarantined'; }).length,
      frejunPending: openRenames,
      updateFailures: failedOps
    };
  },

  /** Bulk result upload (e.g. a CSV prepared from the Truecaller app, or a Truecaller Business portal export). */
  importChecks: function (rows, actor) {
    var report = { recorded: 0, errors: [] };
    rows.forEach(function (r, i) {
      try {
        var np = Util.normalisePhone(r.phone);
        if (!np.ok) throw new Error(np.error);
        var n = Numbers.byPhone(np.phone);
        if (!n) throw new Error(np.phone + ' is not registered');
        var v = String(r.spam || '').trim().toUpperCase();
        var result = ['TRUE', 'YES', 'SPAM', 'Y', '1'].indexOf(v) >= 0 ? SPAM.TRUE :
          ['FALSE', 'NO', 'NOT SPAM', 'N', '0'].indexOf(v) >= 0 ? SPAM.FALSE :
          ['UNKNOWN', 'FAILED', 'NA', 'N/A'].indexOf(v) >= 0 ? SPAM.UNKNOWN : null;
        if (!result) throw new Error('Spam value "' + r.spam + '" not understood (use TRUE / FALSE / UNKNOWN)');
        Monitoring.recordCheck(n.id, { result: result, truecallerName: r.truecallerName, spamCategory: r.spamCategory, error: result === SPAM.UNKNOWN ? 'Marked unknown in upload' : '' }, actor, 'MANUAL_UPLOAD');
        report.recorded++;
      } catch (e) {
        report.errors.push('Row ' + (i + 2) + ': ' + e.message);
      }
    });
    return report;
  }
};
