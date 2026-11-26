/**
 * Queue.gs — outbound operations with idempotency, exponential backoff and manual retry.
 *
 * Operation statuses:
 *   PENDING               waiting for an API attempt (retried with backoff)
 *   PENDING_MANUAL        no API exists (FreJun rename): a person must do it in the FreJun dashboard;
 *                         confirmed automatically when the FreJun sync reads the new name back
 *   AWAITING_CONFIRMATION API accepted the call; waiting for the sync read-back to confirm
 *   CONFIRMED             verified by API read-back
 *   CONFIRMED_MANUAL      attested by a person while the FreJun API is not connected (not API-verified)
 *   FAILED                retries exhausted or non-retryable error (alerted once; can be retried)
 *   SUPERSEDED            replaced by a newer operation for the same number
 */
var OPEN_STATUSES = ['PENDING', 'PENDING_MANUAL', 'AWAITING_CONFIRMATION', 'FAILED'];

var Queue = {
  openRenamesFor: function (numberId) {
    return Db.filter('Queue', function (q) {
      return q.numberId === numberId && q.opType === 'FREJUN_RENAME' && OPEN_STATUSES.indexOf(q.status) >= 0;
    });
  },

  supersedeRenames: function (numberId, reason, exceptTarget) {
    Queue.openRenamesFor(numberId).forEach(function (q) {
      var p = Util.safeJson(q.payload, {});
      if (exceptTarget && p.target === exceptTarget) return;
      Db.update('Queue', q.opId, { status: 'SUPERSEDED', completedAt: Util.now(), lastError: reason || 'Superseded' });
    });
  },

  renameApiAvailable: function () {
    return getSetting('FREJUN_RENAME_MODE') === 'API' && getSettingBool('FREJUN_ENABLED') && !!String(getSetting('FREJUN_RENAME_PATH')).trim();
  },

  /** Idempotent: an open rename to the same target is reused. */
  enqueueRename: function (n, target, context, actor) {
    var same = Queue.openRenamesFor(n.id).filter(function (q) { return Util.safeJson(q.payload, {}).target === target && q.status !== 'FAILED'; })[0];
    if (same) return { status: same.status === 'PENDING_MANUAL' ? 'PENDING_MANUAL' : 'QUEUED', opId: same.opId };
    Queue.supersedeRenames(n.id, 'Replaced by rename to "' + target + '"');
    var api = Queue.renameApiAvailable();
    var op = {
      opId: Util.uid('Q'),
      createdAt: Util.now(),
      numberId: n.id,
      phone: n.phone,
      opType: 'FREJUN_RENAME',
      payload: JSON.stringify({ target: target, from: n.frejunName, context: context }),
      status: api ? 'PENDING' : 'PENDING_MANUAL',
      attempts: '0',
      maxAttempts: String(getSettingInt('QUEUE_MAX_ATTEMPTS') || 5),
      nextAttemptAt: api ? Util.now() : '',
      alerted: 'FALSE'
    };
    Db.insert('Queue', op);
    var action = 'Rename on FreJun to "' + target + '"';
    Numbers.save(n, {
      frejunTargetName: target,
      frejunSyncStatus: api ? 'RENAME_QUEUED' : 'PENDING_MANUAL',
      actionRequired: Numbers.addAction(Numbers.clearAction(n.actionRequired, 'FreJun'), action)
    }, actor);
    History.log(n, EVENT.FREJUN_RENAME_QUEUED, n.frejunName, target, {
      source: context, actor: actor, status: api ? 'PENDING' : 'PENDING_MANUAL',
      api: api ? 'Queued for FreJun rename API' : 'FreJun publishes no rename API — manual rename in dashboard, verified by sync'
    });
    return { status: api ? 'QUEUED' : 'PENDING_MANUAL', opId: op.opId };
  },

  pushAvailable: function (n) {
    return FreJun.configured() && getSettingBool('FREJUN_PUSH_ASSIGNMENTS') && Util.isFrejun(n.platform);
  },

  /**
   * Queue an assign/unassign of a number to a FreJun user (outbound, and inbound if configured).
   * operation: 'add' | 'remove'. Confirmed only when the sync reads outbound_user_ids back.
   * Returns { status: 'SKIPPED'|'QUEUED'|'BLOCKED', reason }.
   */
  enqueueAssign: function (n, repEmail, operation, actor, context, userIdOverride) {
    if (!Queue.pushAvailable(n)) return { status: 'SKIPPED', reason: 'FreJun push not enabled for this number' };
    var rep = repEmail ? Db.get('Reps', repEmail) : null;
    var userId = userIdOverride || (rep && rep.frejunUserId);
    var problem = !n.frejunNumberId ? 'FreJun virtual number ID unknown — run a FreJun sync first'
      : !userId ? 'Rep ' + repEmail + ' not found in FreJun — add them in FreJun, then run a sync' : '';
    if (problem) {
      Numbers.save(n, { frejunPushStatus: 'BLOCKED', actionRequired: Numbers.addAction(n.actionRequired, 'FreJun assignment not pushed: ' + problem) }, actor);
      History.log(n, EVENT.FREJUN_ASSIGN_FAILED, '', operation + ' ' + (repEmail || userId), { source: context, actor: actor, status: 'BLOCKED', api: problem });
      return { status: 'BLOCKED', reason: problem };
    }
    // Idempotent: drop an identical open op; a newer opposite op for the same user supersedes the old one.
    var open = Db.filter('Queue', function (q) { return q.numberId === n.id && q.opType === 'FREJUN_ASSIGN' && OPEN_STATUSES.indexOf(q.status) >= 0; });
    for (var i = 0; i < open.length; i++) {
      var p0 = Util.safeJson(open[i].payload, {});
      if (p0.userId !== userId) continue;
      if (p0.operation === operation && open[i].status !== 'FAILED') return { status: 'QUEUED', opId: open[i].opId };
      Db.update('Queue', open[i].opId, { status: 'SUPERSEDED', completedAt: Util.now(), lastError: 'Replaced by ' + operation });
    }
    var op = {
      opId: Util.uid('Q'), createdAt: Util.now(), numberId: n.id, phone: n.phone, opType: 'FREJUN_ASSIGN',
      payload: JSON.stringify({ operation: operation, userId: userId, repEmail: repEmail || '', vnId: n.frejunNumberId, inbound: getSettingBool('FREJUN_ASSIGN_INBOUND'), context: context }),
      status: 'PENDING', attempts: '0', maxAttempts: String(getSettingInt('QUEUE_MAX_ATTEMPTS') || 5), nextAttemptAt: Util.now(), alerted: 'FALSE'
    };
    Db.insert('Queue', op);
    Numbers.save(n, { frejunPushStatus: 'QUEUED', actionRequired: Numbers.clearAction(n.actionRequired, 'FreJun assignment not pushed') }, actor);
    History.log(n, EVENT.FREJUN_ASSIGN_QUEUED, '', (operation === 'add' ? 'Assign to ' : 'Remove ') + (repEmail || userId), { source: context, actor: actor, status: 'PENDING' });
    return { status: 'QUEUED', opId: op.opId };
  },

  _doAssign: function (q) {
    var n = Numbers.byId(q.numberId);
    var p = Util.safeJson(q.payload, {});
    if (!n) { Db.update('Queue', q.opId, { status: 'SUPERSEDED', lastError: 'Number deleted' }); return { ok: true }; }
    var attempts = parseInt(q.attempts || '0', 10) + 1;
    var r = FreJun.assignNumber(p.userId, p.vnId, p.operation, p.inbound);
    History.log(n, EVENT.FREJUN_ASSIGN_ATTEMPT, '', p.operation + ' ' + (p.repEmail || p.userId), { source: 'QUEUE', api: r.raw || r.error, status: r.ok ? 'API_ACCEPTED' : 'FAILED' });
    if (!r.ok) return { ok: false, retryable: r.retryable, error: r.error, attempts: attempts };
    Db.update('Queue', q.opId, { status: 'AWAITING_CONFIRMATION', attempts: String(attempts), lastAttemptAt: Util.now(), lastError: '' });
    Numbers.save(n, { frejunPushStatus: 'AWAITING_CONFIRMATION' }, 'SYSTEM');
    return { ok: true };
  },

  /** Sync read-back: confirm assign/remove ops against the number's outbound_user_ids. */
  confirmAssignments: function (n, outboundIds, actor) {
    var confirmed = 0;
    Db.filter('Queue', function (q) { return q.numberId === n.id && q.opType === 'FREJUN_ASSIGN' && q.status === 'AWAITING_CONFIRMATION'; }).forEach(function (q) {
      var p = Util.safeJson(q.payload, {});
      var present = outboundIds.indexOf(p.userId) >= 0;
      if ((p.operation === 'add' && present) || (p.operation === 'remove' && !present)) {
        Db.update('Queue', q.opId, { status: 'CONFIRMED', completedAt: Util.now() });
        History.log(n, EVENT.FREJUN_ASSIGN_CONFIRMED, '', p.operation + ' ' + (p.repEmail || p.userId), { source: 'FREJUN_SYNC', actor: actor, status: 'CONFIRMED', api: 'Verified by retrieve-virtual-numbers' });
        confirmed++;
      }
    });
    var stillOpen = Db.filter('Queue', function (q) { return q.numberId === n.id && q.opType === 'FREJUN_ASSIGN' && OPEN_STATUSES.indexOf(q.status) >= 0; }).length;
    if (confirmed && !stillOpen) Numbers.save(Numbers.byId(n.id), { frejunPushStatus: 'IN_SYNC' }, actor);
    return confirmed;
  },

  enqueueSlack: function (payload, reason, channel) {
    if (channel === 'REPS') payload = { channel: 'REPS', body: payload };
    Db.insert('Queue', {
      opId: Util.uid('Q'), createdAt: Util.now(), numberId: '', phone: '', opType: 'SLACK_POST',
      payload: JSON.stringify(payload), status: 'PENDING', attempts: '1',
      maxAttempts: String(getSettingInt('QUEUE_MAX_ATTEMPTS') || 5),
      nextAttemptAt: Util.addMinutes(Queue.delayMinutes(1)), lastError: Util.truncate(reason, 500), alerted: 'FALSE'
    });
  },

  delayMinutes: function (attempt) {
    var base = getSettingInt('QUEUE_BASE_DELAY_MIN') || 5;
    return base * Math.pow(2, Math.max(0, attempt - 1));
  },

  /** Called by the 10-minute trigger. */
  processDue: function () {
    var now = Util.now();
    var due = Db.filter('Queue', function (q) { return q.status === 'PENDING' && (!q.nextAttemptAt || q.nextAttemptAt <= now); });
    var stats = { attempted: 0, succeeded: 0, failed: 0 };
    due.forEach(function (q) {
      stats.attempted++;
      var res;
      try {
        res = q.opType === 'FREJUN_RENAME' ? Queue._doRename(q) : q.opType === 'FREJUN_ASSIGN' ? Queue._doAssign(q) : Queue._doSlack(q);
      } catch (e) {
        res = { ok: false, retryable: true, error: e.message };
      }
      if (res.ok) { stats.succeeded++; return; }
      stats.failed++;
      Queue._recordFailure(q, res);
    });
    return stats;
  },

  _doRename: function (q) {
    var n = Numbers.byId(q.numberId);
    var p = Util.safeJson(q.payload, {});
    if (!n) { Db.update('Queue', q.opId, { status: 'SUPERSEDED', lastError: 'Number deleted' }); return { ok: true }; }
    if (!n.frejunNumberId) return { ok: false, retryable: true, error: 'FreJun virtual number ID unknown — run a FreJun sync first' };
    var attempts = parseInt(q.attempts || '0', 10) + 1;
    var r = FreJun.renameNumber(n.frejunNumberId, p.target);
    History.log(n, EVENT.FREJUN_RENAME_ATTEMPT, n.frejunName, p.target, { source: 'QUEUE', api: r.raw || r.error, status: r.ok ? 'API_ACCEPTED' : 'FAILED' });
    if (!r.ok) return { ok: false, retryable: r.retryable, error: r.error, attempts: attempts };
    Db.update('Queue', q.opId, { status: 'AWAITING_CONFIRMATION', attempts: String(attempts), lastAttemptAt: Util.now(), lastError: '' });
    Numbers.save(n, { frejunSyncStatus: 'AWAITING_CONFIRMATION' }, 'SYSTEM');
    return { ok: true };
  },

  _doSlack: function (q) {
    var p = Util.safeJson(q.payload, {});
    var r = p.channel === 'REPS' ? Slack.sendRaw(p.body, getSecret('SLACK_REPS_WEBHOOK_URL')) : Slack.sendRaw(p);
    var attempts = parseInt(q.attempts || '0', 10) + 1;
    if (r.ok) { Db.update('Queue', q.opId, { status: 'CONFIRMED', attempts: String(attempts), lastAttemptAt: Util.now(), completedAt: Util.now(), lastError: '' }); return { ok: true }; }
    return { ok: false, retryable: r.retryable, error: r.error, attempts: attempts };
  },

  _recordFailure: function (q, res) {
    var attempts = res.attempts || (parseInt(q.attempts || '0', 10) + 1);
    var max = parseInt(q.maxAttempts || '5', 10);
    var exhausted = !res.retryable || attempts >= max;
    Db.update('Queue', q.opId, {
      attempts: String(attempts),
      lastAttemptAt: Util.now(),
      lastError: Util.truncate(res.error, 500),
      status: exhausted ? 'FAILED' : 'PENDING',
      nextAttemptAt: exhausted ? '' : Util.addMinutes(Queue.delayMinutes(attempts))
    });
    if (!exhausted) return;
    var n = q.numberId ? Numbers.byId(q.numberId) : null;
    if (n && q.opType === 'FREJUN_RENAME') {
      Numbers.save(n, { frejunSyncStatus: 'FAILED', actionRequired: Numbers.addAction(n.actionRequired, 'FreJun rename failed — retry from Number History') }, 'SYSTEM');
      History.log(n, EVENT.FREJUN_RENAME_FAILED, '', Util.safeJson(q.payload, {}).target, { source: 'QUEUE', api: res.error, status: 'FAILED' });
    }
    if (n && q.opType === 'FREJUN_ASSIGN') {
      var pa = Util.safeJson(q.payload, {});
      Numbers.save(n, { frejunPushStatus: 'FAILED', actionRequired: Numbers.addAction(n.actionRequired, 'FreJun ' + (pa.operation === 'add' ? 'assignment' : 'removal') + ' failed — retry from Number History') }, 'SYSTEM');
      History.log(n, EVENT.FREJUN_ASSIGN_FAILED, '', pa.operation + ' ' + (pa.repEmail || pa.userId), { source: 'QUEUE', api: res.error, status: 'FAILED' });
    }
    var fresh = Db.get('Queue', q.opId);
    if (fresh.alerted !== 'TRUE' && q.opType !== 'SLACK_POST') {
      Slack.failure({ phone: q.phone, platform: 'FreJun', operation: q.opType, error: res.error, retries: attempts });
      Db.update('Queue', q.opId, { alerted: 'TRUE' });
    }
  },

  /** Manual retry from the UI. */
  retry: function (opId, actor) {
    var q = Db.get('Queue', opId);
    if (!q) throw new Error('Operation not found');
    if (q.status !== 'FAILED') throw new Error('Only FAILED operations can be retried (this one is ' + q.status + ')');
    Db.update('Queue', opId, { status: 'PENDING', attempts: '0', nextAttemptAt: Util.now(), alerted: 'FALSE', lastError: 'Manual retry by ' + actor });
    var n = q.numberId ? Numbers.byId(q.numberId) : null;
    if (n) History.log(n, EVENT.RETRY, q.opType, 'manual retry', { actor: actor, status: 'PENDING' });
    return Queue.processDue();
  },

  /** FreJun sync observed `name` on the number: confirm a matching rename op. */
  confirmFromObservation: function (n, observedName) {
    var confirmed = null;
    Queue.openRenamesFor(n.id).forEach(function (q) {
      if (Util.safeJson(q.payload, {}).target === observedName) {
        Db.update('Queue', q.opId, { status: 'CONFIRMED', completedAt: Util.now(), lastError: '' });
        confirmed = q;
      }
    });
    return confirmed;
  },

  /**
   * A person attests they renamed it in FreJun. Only allowed while the FreJun API is not
   * connected (otherwise the sync read-back is the confirmation). Recorded as not API-verified.
   */
  confirmManually: function (opId, actor) {
    if (getSettingBool('FREJUN_ENABLED')) throw new Error('FreJun API is connected — use "Verify now" so the rename is confirmed by the API.');
    var q = Db.get('Queue', opId);
    if (!q || q.opType !== 'FREJUN_RENAME' || ['PENDING_MANUAL', 'FAILED'].indexOf(q.status) < 0) throw new Error('Nothing to confirm for this operation');
    var p = Util.safeJson(q.payload, {});
    Db.update('Queue', opId, { status: 'CONFIRMED_MANUAL', completedAt: Util.now(), lastError: 'Attested by ' + actor });
    var n = Numbers.byId(q.numberId);
    var prev = n.frejunName;
    n = Numbers.save(n, { frejunName: p.target, frejunSyncStatus: 'CONFIRMED_MANUAL', lastNameChangeAt: Util.now(), actionRequired: Numbers.clearAction(n.actionRequired, 'FreJun') }, actor);
    History.log(n, EVENT.FREJUN_RENAME_CONFIRMED, prev, p.target, { actor: actor, status: 'CONFIRMED_MANUAL', api: 'Attested manually — not API-verified (FreJun API not connected)' });
    return n;
  },

  listOpen: function () {
    return Db.filter('Queue', function (q) { return OPEN_STATUSES.indexOf(q.status) >= 0; })
      .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
  }
};
