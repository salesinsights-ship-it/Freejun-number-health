/**
 * Slack.gs — Incoming Webhook notifications for #frejun-number-health and the reps group.
 * Alerts are sent only on state transitions (callers decide), so unchanged statuses never re-alert.
 */
var Slack = {
  appUrl: function () {
    try { return ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  },

  sendRaw: function (payload, urlOverride) {
    var url = urlOverride || getSecret('SLACK_WEBHOOK_URL');
    if (!url) return { ok: false, retryable: false, error: 'Slack webhook not configured' };
    try {
      var res = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json',
        payload: JSON.stringify(payload), muteHttpExceptions: true
      });
      var code = res.getResponseCode();
      var body = res.getContentText();
      if (code >= 200 && code < 300) return { ok: true, raw: body };
      return { ok: false, retryable: code === 429 || code >= 500, error: 'Slack HTTP ' + code + ': ' + Util.truncate(body, 300) };
    } catch (e) {
      return { ok: false, retryable: true, error: 'Slack network error: ' + e.message };
    }
  },

  /** Respect notification preferences; queue retryable failures. */
  post: function (settingKey, title, fields, footer) {
    if (settingKey && !getSettingBool(settingKey)) return { ok: true, skipped: true };
    var blocks = [{ type: 'header', text: { type: 'plain_text', text: title, emoji: true } }];
    var pairs = fields.filter(function (f) { return f && f[1] !== undefined && f[1] !== null && String(f[1]) !== ''; });
    for (var i = 0; i < pairs.length; i += 10) {
      blocks.push({ type: 'section', fields: pairs.slice(i, i + 10).map(function (f) { return { type: 'mrkdwn', text: '*' + f[0] + '*\n' + String(f[1]) }; }) });
    }
    var url = Slack.appUrl();
    var ctx = (footer ? footer + '  ·  ' : '') + (url ? '<' + url + '|Open Number Health>' : APP.NAME);
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: ctx }] });
    var payload = { text: title, blocks: blocks };
    var r = Slack.sendRaw(payload);
    if (!r.ok && r.retryable) Queue.enqueueSlack(payload, r.error);
    if (!r.ok && !r.retryable) Jobs.log('SLACK', 'FAILED', r.error + ' | ' + title);
    return r;
  },

  /**
   * Number-change notice for the representative, posted in the reps group
   * (SLACK_REPS_WEBHOOK_URL, falling back to the main channel). Mentions the rep when their Slack ID is known.
   */
  repNotice: function (repEmail, repName, oldN, newN, reason, trigger) {
    if (!getSettingBool('NOTIFY_REPS')) return { ok: true, skipped: true };
    var rep = Db.get('Reps', String(repEmail || '').toLowerCase());
    var who = rep && rep.slackUserId ? '<@' + rep.slackUserId + '>' : '*' + (repName || repEmail) + '*';
    var lines = [
      who + ' — your calling number has been changed.',
      '• *Old number:* `' + oldN.phone + '` — ' + reason + '.',
      trigger && trigger !== 'Truecaller check' ? '• *Why we checked:* ' + trigger + '.' : '',
      !/Connectivity/.test(trigger || '') && (oldN.answerRatePrev7d !== '' || oldN.answerRate7d !== '') ? '• *Connectivity on the old number:* ' + (oldN.answerRatePrev7d !== '' ? oldN.answerRatePrev7d + '%' : 'n/a') + ' (previous week) → ' + (oldN.answerRate7d !== '' ? oldN.answerRate7d + '%' : 'n/a') + ' (last 7 days)' + (oldN.answerRateToday !== '' ? ', ' + oldN.answerRateToday + '% today' : '') : '',
      '• *Your new number:* `' + newN.phone + '` (portal name: ' + newN.allocationName + ')',
      '• *What to do:* in the FreJun dialer, select `' + newN.phone + '` as your calling number before your next call. The old number has been removed from your account.'
    ].filter(String);
    var payload = { text: (repName || repEmail) + ': your calling number changed to ' + newN.phone, blocks: [{ type: 'section', text: { type: 'mrkdwn', text: lines.join('\n') } }] };
    var url = getSecret('SLACK_REPS_WEBHOOK_URL') || getSecret('SLACK_WEBHOOK_URL');
    var r = Slack.sendRaw(payload, url);
    if (!r.ok && r.retryable) Queue.enqueueSlack(payload, r.error, url === getSecret('SLACK_WEBHOOK_URL') ? '' : 'REPS');
    History.log(newN, EVENT.REP_NOTIFIED, oldN.phone, 'Slack notice to ' + (repName || repEmail) + (rep && rep.slackUserId ? ' (@mention)' : ' (no Slack ID — name only)'), { source: 'SLACK', status: r.ok ? 'SUCCESS' : (r.retryable ? 'QUEUED' : 'FAILED'), api: r.error || '' });
    return r;
  },

  swapPaused: function (n, dates, limit) {
    return Slack.post('NOTIFY_SWAP', '⏸️ Auto-swap Paused — Calling Practice Review', [
      ['Representative', n.repName],
      ['Spam number (still in use)', '`' + n.phone + '`'],
      ['Reason', Pool.spamReason(n)],
      ['Automatic swaps already', dates.length + ' in ' + getSettingInt('SWAP_LIMIT_DAYS') + ' days (limit ' + limit + '): ' + dates.join(', ')],
      ['Why paused', 'Repeated spam flags on the same rep usually come from calling practice (volume, lists, repeat dials). Swapping again would only burn another number.'],
      ['Next step', 'Sales Ops: review the rep\'s calling pattern, then swap manually from the portal if appropriate']
    ]);
  },

  noCandidate: function (n, why, what) {
    return Slack.post('NOTIFY_SWAP', '🆘 Spam Number — No Clean Replacement', [
      ['Representative', n.repName || 'Unassigned'],
      ['Spam number', '`' + n.phone + '`'],
      ['Reason', Pool.spamReason(n)],
      ['Replacement', why],
      ['What happened', what],
      ['Next step', 'Add or verify numbers in the pool (FreJun account + Daily Check / API)']
    ]);
  },

  diagnosis: function (n, d) {
    return Slack.post('NOTIFY_CONNECTIVITY', d.spam ? '📉➡️🚨 Connectivity Drop — Cause: Spam' : '📉 Connectivity Drop — Number NOT Changed', [
      ['Phone number', '`' + n.phone + '`'],
      ['Representative', n.repName || 'Unassigned'],
      ['Answer rate', d.baselineRate + '% (previous 7 days) → ' + d.recentRate + '% (yesterday + today, ' + d.recentEligible + ' attempts)'],
      ['Truecaller', d.truecaller],
      ['Likely cause', d.causeLabel],
      ['Evidence', d.evidence],
      ['Action', d.action]
    ]);
  },

  ts: function () { return Util.fmt(new Date(), 'dd MMM yyyy, HH:mm') + ' IST'; },
  label: function (s) { return s === SPAM.TRUE ? 'Spam' : s === SPAM.FALSE ? 'Not spam' : s === SPAM.UNKNOWN ? 'Unknown' : (s || 'Never verified'); },

  newSpam: function (n, prevStatus, frejunStatus, poolAction) {
    return Slack.post('NOTIFY_NEW_SPAM', '🚨 New Spam Number Detected', [
      ['Phone number', '`' + n.phone + '`'],
      ['Assigned representative', n.repName || 'Unassigned'],
      ['Assignment date', n.assignmentDate],
      ['Truecaller name', n.truecallerName || '—'],
      ['Spam category', n.spamCategory],
      ['Previous spam status', Slack.label(prevStatus)],
      ['Current spam status', 'Spam'],
      ['Detection timestamp', Slack.ts()],
      ['7-day answer rate', n.answerRate7d !== '' ? n.answerRate7d + '%' : 'n/a'],
      ['Previous 7-day answer rate', n.answerRatePrev7d !== '' ? n.answerRatePrev7d + '%' : 'n/a'],
      ['FreJun name update', frejunStatus],
      ['Number Management Portal', 'Updated'],
      ['Portal action', poolAction]
    ]);
  },

  cleared: function (n, prevStatus) {
    return Slack.post('NOTIFY_CLEARED', '✅ Spam Classification Cleared', [
      ['Phone number', '`' + n.phone + '`'],
      ['Previous status', Slack.label(prevStatus)],
      ['Current status', 'Not spam'],
      ['Verification timestamp', Slack.ts()],
      ['Assigned representative', n.repName || 'Unassigned'],
      ['Returns to pool', n.allocationStatus === 'Quarantined' && n.quarantineUntil ? n.quarantineUntil + ' (after rest, if still not spam)' : ''],
      ['FreJun name', getSetting('FREJUN_RENAME_MODE') !== 'OFF' && n.frejunName && n.allocationName && n.frejunName !== n.allocationName ? 'Still "' + n.frejunName + '" — restore to allocation name from the app if needed' : '']
    ]);
  },

  allocation: function (n, o) {
    return Slack.post('NOTIFY_ALLOCATION', '📞 Number Assigned to Representative', [
      ['Phone number', '`' + n.phone + '`'],
      ['Representative', n.repName],
      ['Assignment date', Util.fmt(Util.parse(n.assignmentDate), 'dd MMM yyyy')],
      ['New name', n.allocationName],
      ['Previous owner', o.previousOwner || '—'],
      ['Portal update', o.portalStatus],
      ['FreJun update', o.frejunStatus]
    ]);
  },

  nameChange: function (n, prevName, frejunStatus) {
    return Slack.post('NOTIFY_NAME_CHANGE', '✏️ Truecaller Name Changed (Spam Number)', [
      ['Phone number', '`' + n.phone + '`'],
      ['Previous Truecaller name', prevName || '—'],
      ['New Truecaller name', n.truecallerName],
      ['Platform', n.platform],
      ['FreJun update', frejunStatus],
      ['Timestamp', Slack.ts()]
    ]);
  },

  failure: function (o) {
    return Slack.post('NOTIFY_FAILURE', '⚠️ Telephony Integration Failure', [
      ['Phone number', o.phone ? '`' + o.phone + '`' : '—'],
      ['Platform', o.platform],
      ['Failed operation', o.operation],
      ['Error response', '```' + Util.truncate(o.error, 600) + '```'],
      ['Retry count', String(o.retries)],
      ['Timestamp', Slack.ts()]
    ]);
  },

  connectivity: function (n, m, con) {
    return Slack.post('NOTIFY_CONNECTIVITY', '📉 Connectivity Deterioration', [
      ['Phone number', '`' + n.phone + '`'],
      ['Representative', n.repName || 'Unassigned'],
      ['Current 7-day answer rate', m.cur7.answerRate + '%'],
      ['Previous 7-day answer rate', m.prev7.answerRate + '%'],
      ['Change', '-' + con.decline + '% (relative)'],
      ['Eligible calls (current / previous 7d)', m.cur7.eligible + ' / ' + m.prev7.eligible],
      ['Reputation', n.reputationHealth || 'Unknown'],
      ['Note', 'Risk indicator only — not a spam classification. Verify on Truecaller.']
    ]);
  },

  checkOpen: function (cycle, isReminder) {
    var remaining = parseInt(cycle.total, 10) - parseInt(cycle.verified || '0', 10);
    return Slack.post('NOTIFY_CHECK_OPEN', isReminder ? '⏰ Daily Truecaller check still incomplete' : '📋 Daily Truecaller check is open', [
      ['Cycle', cycle.cycleId],
      ['Numbers to check', String(isReminder ? remaining + ' of ' + cycle.total + ' left' : cycle.total)],
      ['Closes at', getSetting('CHECK_CUTOFF_HOUR') + ':00 IST — unchecked numbers become UNKNOWN'],
      ['How', 'Open the app → Daily Check, search each number in Truecaller, tap the result']
    ]);
  },

  dailySummary: function (s) {
    return Slack.post('NOTIFY_DAILY_SUMMARY', '📊 Daily Number Health Summary — ' + s.cycleId, [
      ['Total numbers monitored', s.total],
      ['Successfully verified', s.verified],
      ['Spam numbers', s.spam],
      ['Newly detected spam', s.newSpam],
      ['Spam classifications cleared', s.cleared],
      ['Truecaller name changes', s.nameChanges],
      ['Failed / unchecked verifications', s.failed],
      ['Numbers with successful verification', s.verified],
      ['Successful portal updates', s.portalUpdates],
      ['FreJun renames pending', s.frejunPending],
      ['Failed portal / FreJun updates', s.updateFailures],
      ['Numbers with deteriorating connectivity', s.deteriorating],
      ['Numbers requiring action', s.requiringAction],
      ['Failed API requests (today)', s.failedApi],
      ['Spam numbers still with reps', s.spamWithReps],
      ['Clean numbers in pool', s.cleanPool],
      ['Quarantined', s.quarantined]
    ], 'Source: ' + s.source);
  }
};
