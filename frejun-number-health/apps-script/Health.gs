/**
 * Health.gs — Number Health scoring (configurable).
 *
 * Three indicators, kept separate on purpose:
 *   Reputation Health   — evidence only: the last Truecaller verification.
 *                         Spam (confirmed) | Clean | Unknown (never / stale verification). No guessing.
 *   Connectivity Health — algorithmic risk indicator from FreJun call logs (answer rate vs fleet,
 *                         7-day trend, failed-call share). Low volume = "Low activity", not scored.
 *   Overall Health      — status + score; missing data is left out of the score, never imputed.
 * A connectivity decline is never reported as spam: it raises "Potential spam — verify on Truecaller".
 */
var Health = {
  weights: function (key, fallback) {
    var w = Util.safeJson(getSetting(key), null);
    return w && typeof w === 'object' ? w : fallback;
  },

  median: function (arr) {
    if (!arr.length) return null;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  },

  reputation: function (n) {
    var freshFrom = Util.daysAgo(getSettingInt('REPUTATION_FRESH_DAYS') || 2);
    if (n.lastKnownSpamStatus === SPAM.TRUE) {
      return { label: 'Spam (confirmed)', score: 0, evidence: true,
        reason: 'Truecaller shows spam' + (n.truecallerName ? ' ("' + n.truecallerName + '")' : '') + ', last verified ' + (n.lastVerifiedAt || '').slice(0, 10) + '.' };
    }
    if (n.lastKnownSpamStatus === SPAM.FALSE && n.lastVerifiedAt >= freshFrom && n.spamStatus === SPAM.FALSE) {
      return { label: 'Clean', score: 100, reason: 'Verified not spam on ' + n.lastVerifiedAt.slice(0, 10) + '.' };
    }
    if (n.lastKnownSpamStatus === SPAM.FALSE) {
      return { label: 'Unknown', score: null, reason: 'Reputation unknown: last NOT SPAM result is from ' + (n.lastVerifiedAt || '').slice(0, 10) + ' (older than ' + getSettingInt('REPUTATION_FRESH_DAYS') + ' days) or today\'s check failed.' };
    }
    return { label: 'Unknown', score: null, reason: 'Reputation unknown: never verified on Truecaller.' };
  },

  connectivity: function (m, fleetMedian) {
    var minCalls = getSettingInt('MIN_CALLS_7D') || 30;
    var res = { label: 'Low activity', score: null, trend: 'Insufficient data', reasons: [], signals: [], alert: false, decline: null, volumeChange: null };
    if (!m || m.cur7.eligible < minCalls) {
      res.reasons.push('Low calling activity: ' + (m ? m.cur7.eligible : 0) + ' eligible outbound attempts in the last 7 days (minimum ' + minCalls + ' to score).');
      res.signals.push('LOW_ACTIVITY');
      return res;
    }
    var cur = m.cur7.answerRate, prevOk = m.prev7.eligible >= minCalls, prev = prevOk ? m.prev7.answerRate : null;
    var w = Health.weights('CONNECTIVITY_WEIGHTS', { answerRate: 50, trend: 30, failed: 20 });
    var comps = [];
    if (fleetMedian && fleetMedian > 0) comps.push({ w: w.answerRate, v: Math.min(100, 100 * cur / fleetMedian) });
    if (prevOk && prev > 0) {
      var change = (cur - prev) / prev; // relative
      res.decline = Math.round(-change * 1000) / 10;
      comps.push({ w: w.trend, v: change >= 0 ? 100 : Math.max(0, 100 + change * 200) }); // -50% or worse = 0
    }
    var badFail = getSettingInt('FAILED_PCT_BAD') || 20;
    comps.push({ w: w.failed, v: Math.max(0, 100 - 100 * (m.cur7.failedPct || 0) / badFail) });
    var tw = comps.reduce(function (a, c) { return a + c.w; }, 0);
    res.score = tw ? Math.round(comps.reduce(function (a, c) { return a + c.w * c.v; }, 0) / tw) : null;
    res.label = res.score >= 70 ? 'Good' : res.score >= 50 ? 'Fair' : 'Poor';

    var reviewPct = getSettingInt('DECLINE_REVIEW_PCT') || 15, alertPct = getSettingInt('DECLINE_ALERT_PCT') || 30;
    if (res.decline === null) res.trend = 'Insufficient data';
    else if (res.decline >= reviewPct) res.trend = 'Declining';
    else if (res.decline <= -reviewPct) res.trend = 'Improving';
    else res.trend = 'Stable';

    res.reasons.push('7-day answer rate ' + cur + '% on ' + m.cur7.eligible + ' attempts' + (prev !== null ? ' vs ' + prev + '% the previous 7 days (' + (res.decline > 0 ? '-' : '+') + Math.abs(res.decline) + '% relative)' : '') + (fleetMedian ? '; fleet median ' + fleetMedian + '%' : '') + '.');
    if (res.decline !== null && res.decline >= alertPct) { res.alert = true; res.signals.push('CONNECTIVITY_DROP'); res.reasons.push('Answer rate fell by ' + res.decline + '% — above the ' + alertPct + '% alert threshold.'); }
    var ratio = Number(getSetting('POOR_VS_FLEET_RATIO')) || 0.6;
    var poorNow = fleetMedian && cur < fleetMedian * ratio;
    var poorPrev = fleetMedian && prevOk && prev < fleetMedian * ratio;
    if (poorNow) { res.signals.push('POOR_CONNECTIVITY'); res.reasons.push('Poor connectivity: below ' + Math.round(ratio * 100) + '% of the fleet median.'); }
    if (poorNow && poorPrev) { res.signals.push('CONSISTENTLY_POOR'); res.reasons.push('Consistently poor for two consecutive weeks.'); }
    if (m.prior7.eligible >= minCalls && prevOk && m.prior7.answerRate > prev && prev > cur && res.decline >= 5) {
      res.signals.push('MULTI_WEEK_DECLINE'); res.reasons.push('Declining three weeks in a row (' + m.prior7.answerRate + '% → ' + prev + '% → ' + cur + '%).');
    }
    if (m.prev7.eligible > 0) {
      res.volumeChange = Math.round(1000 * (m.cur7.eligible - m.prev7.eligible) / m.prev7.eligible) / 10;
      if (Math.abs(res.volumeChange) >= (getSettingInt('VOLUME_CHANGE_PCT') || 50)) { res.signals.push('VOLUME_SHIFT'); res.reasons.push('Unusual call volume change: ' + (res.volumeChange > 0 ? '+' : '') + res.volumeChange + '% vs previous 7 days.'); }
    }
    if ((m.cur7.failedPct || 0) >= badFail / 2) res.reasons.push('Failed-call share ' + m.cur7.failedPct + '%.');
    return res;
  },

  /** Compute and persist health for every in-scope number. Returns summary counts. */
  computeAll: function (actor) {
    var metrics = Calls.metricsAll();
    var minCalls = getSettingInt('MIN_CALLS_7D') || 30;
    var nums = Db.filter('Numbers', function (n) { return Util.inScope(n); });
    var rates = nums.map(function (n) { var m = metrics[n.id]; return m && m.cur7.eligible >= minCalls ? m.cur7.answerRate : null; }).filter(function (v) { return v !== null; });
    var fleetMedian = rates.length >= 3 ? Health.median(rates) : null;
    var ow = Health.weights('OVERALL_WEIGHTS', { reputation: 50, connectivity: 50 });
    var reviewScore = getSettingInt('HEALTH_REVIEW_SCORE') || 50;
    var resolvedFrom = Util.daysAgo(getSettingInt('RESOLVED_DISPLAY_DAYS') || 14);
    var summary = { computed: 0, statusChanges: 0, alerts: 0, fleetMedian: fleetMedian, byStatus: {} };

    nums.forEach(function (n) {
      var m = metrics[n.id];
      var rep = Health.reputation(n);
      var con = Health.connectivity(m, fleetMedian);
      var signals = con.signals.slice();
      var reasons = [rep.reason].concat(con.reasons);
      if (rep.evidence) signals.unshift('CONFIRMED_SPAM');
      if (rep.label === 'Unknown') signals.push('UNKNOWN_REPUTATION');
      if (!rep.evidence && (con.alert || signals.indexOf('CONSISTENTLY_POOR') >= 0) && rep.label !== 'Clean') {
        signals.push('POTENTIAL_SPAM');
        reasons.push('Potential spam (risk indicator, not a classification): connectivity dropped while reputation is unverified — verify on Truecaller.');
      }
      var sharpDrop = n.diagnosisAt && n.diagnosisAt >= Util.daysAgo(1) && !rep.evidence;
      if (sharpDrop) {
        signals.push('SHARP_DROP');
        reasons.push('Sharp drop in the last 2 days, diagnosed ' + n.diagnosisAt.slice(0, 16) + ': ' + n.diagnosisCause + '.');
      }
      var score = null;
      if (rep.score !== null && con.score !== null) score = Math.round((ow.reputation * rep.score + ow.connectivity * con.score) / (ow.reputation + ow.connectivity));
      else if (rep.score !== null) score = rep.score; else if (con.score !== null) score = con.score;

      var kase = n.remediationCaseId ? Db.get('Remediation', n.remediationCaseId) : null;
      var status;
      if (rep.evidence) {
        status = kase && ['Request Submitted', 'Awaiting Response'].indexOf(kase.status) >= 0 ? 'Resolution Pending' : 'Action Required';
        reasons.push(status === 'Resolution Pending' ? 'Correction request submitted (' + kase.status + ').' : 'Remediation needed: no correction request submitted yet.');
      } else if (n.spamClearedAt && n.spamClearedAt >= resolvedFrom && n.lastKnownSpamStatus === SPAM.FALSE) {
        status = 'Resolved'; reasons.push('Spam cleared on ' + n.spamClearedAt.slice(0, 10) + '.');
      } else if (rep.label === 'Unknown' && con.score === null) {
        status = 'Unknown';
      } else if (sharpDrop || signals.indexOf('POTENTIAL_SPAM') >= 0 || con.alert || signals.indexOf('CONSISTENTLY_POOR') >= 0 || (con.score !== null && con.score < reviewScore)) {
        status = 'Under Review';
      } else if (rep.label === 'Unknown') {
        status = 'Unknown'; reasons.push('Connectivity looks fine, but health cannot be confirmed without a current Truecaller verification.');
      } else {
        status = 'Healthy';
      }

      var patch = {
        healthStatus: status, healthScore: score === null ? '' : score,
        reputationHealth: rep.label, connectivityHealth: con.label, connectivityScore: con.score === null ? '' : con.score,
        connectivityTrend: con.trend, riskSignals: signals.join(', '), healthReasons: reasons.join(' '),
        answerRateToday: m && m.today.answerRate !== null ? m.today.answerRate : '',
        answerRateYesterday: m && m.yesterday.answerRate !== null ? m.yesterday.answerRate : '',
        answerRate7d: m && m.cur7.answerRate !== null ? m.cur7.answerRate : '',
        answerRatePrev7d: m && m.prev7.answerRate !== null ? m.prev7.answerRate : '',
        answerRate30d: m && m.d30.answerRate !== null ? m.d30.answerRate : '',
        calls7d: m ? m.cur7.eligible : 0, callsPrev7d: m ? m.prev7.eligible : 0,
        connectivityAlertState: con.alert ? 'ALERT' : 'OK'
      };
      var changed = Object.keys(patch).filter(function (k) { return String(patch[k]) !== String(n[k]); });
      summary.computed++;
      summary.byStatus[status] = (summary.byStatus[status] || 0) + 1;
      if (!changed.length) return;
      patch.healthUpdatedAt = Util.now();
      var prevStatus = n.healthStatus, prevAlert = n.connectivityAlertState;
      n = Db.update('Numbers', n.id, patch);
      if (prevStatus !== status) {
        summary.statusChanges++;
        History.log(n, EVENT.HEALTH_STATUS_CHANGED, prevStatus || '—', status + (score !== null ? ' (score ' + score + ')' : ''), { source: 'HEALTH', actor: actor, api: Util.truncate(reasons.join(' '), 900) });
      }
      if (con.alert && prevAlert !== 'ALERT') {
        summary.alerts++;
        History.log(n, EVENT.CONNECTIVITY_ALERT, (m.prev7.answerRate) + '%', (m.cur7.answerRate) + '% (-' + con.decline + '%)', { source: 'HEALTH', actor: actor, status: 'ALERT' });
        Slack.connectivity(n, m, con);
      }
    });
    Jobs.log('HEALTH', 'OK', JSON.stringify(summary));
    return summary;
  }
};
