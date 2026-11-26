/**
 * Diagnose.gs — what to do when a number's connectivity drops sharply (e.g. 30% -> 9%).
 *
 *   1. Check the number on Truecaller now (authorised API), or use its last verification.
 *   2. Spam  -> the number is replaced per SPAM_ACTION (AUTO_SWAP: automatically, within limits)
 *               and the rep is told why and what the new number is.
 *   3. Not spam -> the number is NOT changed. The likely cause is worked out from the call log
 *               (fleet-wide drop, team-wide drop, carrier failures, volume spike, repeat dialling,
 *               busy/rejected spike) and Sales Ops is told.
 *   4. Spam status unknown -> urgent manual verification; the number is not changed on a guess.
 *
 * Windows: "recent" = yesterday + today; "baseline" = the 7 days before that. A drop counts only when it is
 * large (floor or relative drop), on enough calls (DIAG_MIN_CALLS) and statistically clear (DIAG_MIN_Z).
 */
var CAUSES = {
  SPAM: 'Spam on Truecaller',
  NEEDS_VERIFICATION: 'Spam status unknown — needs a Truecaller check',
  FLEET_WIDE: 'Drop across all numbers (not this number)',
  TEAM_WIDE: 'Drop across the team\'s numbers (not this number)',
  CARRIER_FAILURES: 'Carrier / network failures',
  VOLUME_SPIKE: 'Calling volume spike',
  REPEAT_DIALING: 'Repeat dialling of the same contacts',
  BUSY_SPIKE: 'Calls rejected / busy',
  UNEXPLAINED: 'Not spam — no clear cause in the call log'
};

var Diagnose = {
  windows: function () {
    var t = Util.today();
    return { recentFrom: Util.dateAdd(t, -1), recentTo: t, baseFrom: Util.dateAdd(t, -8), baseTo: Util.dateAdd(t, -2) };
  },

  rowsByNumber: function () {
    var by = {};
    Db.all('DailyStats').forEach(function (r) { if (r.numberId !== '_UNMATCHED') (by[r.numberId] = by[r.numberId] || []).push(r); });
    return by;
  },

  /** Is this a sharp drop worth diagnosing? Returns the metrics when it is, else null. */
  trigger: function (rows, w) {
    var recent = Calls.sumWindow(rows || [], w.recentFrom, w.recentTo);
    var base = Calls.sumWindow(rows || [], w.baseFrom, w.baseTo);
    var minCalls = getSettingInt('DIAG_MIN_CALLS') || 20;
    if (recent.eligible < minCalls || base.eligible < minCalls) return null;
    if (base.answerRate === null || recent.answerRate === null) return null;
    if (base.answerRate < (getSettingInt('DIAG_BASELINE_MIN_RATE') || 20)) return null;
    var drop = base.answerRate > 0 ? Math.round((base.answerRate - recent.answerRate) / base.answerRate * 100) : 0;
    var floor = Number(getSetting('DIAG_FLOOR_RATE') || 12);
    var dropMin = getSettingInt('DIAG_DROP_PCT') || 50;
    if (recent.answerRate > floor && drop < dropMin) return null;
    if (recent.answerRate >= base.answerRate) return null;
    // The drop must be statistically clear, so a handful of unlucky calls does not trigger it.
    var z = Diagnose.zScore(base.answered, base.eligible, recent.answered, recent.eligible);
    if (z < (Number(getSetting('DIAG_MIN_Z')) || 2.5)) return null;
    return { recent: recent, base: base, drop: drop, z: Math.round(z * 10) / 10 };
  },

  /** Two-proportion z-score: how clearly the recent answer rate is below the baseline. */
  zScore: function (a1, n1, a2, n2) {
    if (!n1 || !n2) return 0;
    var p1 = a1 / n1, p2 = a2 / n2, p = (a1 + a2) / (n1 + n2);
    var se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
    return se ? (p1 - p2) / se : 0;
  },

  /** Sum several numbers' rows for a window. */
  group: function (byNum, ids, from, to) {
    var rows = [];
    ids.forEach(function (id) { (byNum[id] || []).forEach(function (r) { rows.push(r); }); });
    return Calls.sumWindow(rows, from, to);
  },

  /** Rank non-spam causes from call-log evidence. Returns [{code, evidence}] strongest first. */
  otherCauses: function (n, t, byNum, w) {
    var out = [];
    var minCalls = getSettingInt('DIAG_MIN_CALLS') || 20;
    var rel = function (a, b) { return a !== null && b ? Math.round((b - a) / b * 100) : 0; };

    var others = Object.keys(byNum).filter(function (id) { return id !== n.id; });
    var fr = Diagnose.group(byNum, others, w.recentFrom, w.recentTo), fb = Diagnose.group(byNum, others, w.baseFrom, w.baseTo);
    if (fr.eligible >= minCalls * 3 && fb.answerRate && rel(fr.answerRate, fb.answerRate) >= 40) {
      out.push({ code: 'FLEET_WIDE', evidence: 'All other numbers also fell: ' + fb.answerRate + '% → ' + fr.answerRate + '% (' + fr.eligible + ' attempts). Likely a FreJun/carrier outage, a data issue, or a change in the lead list — not this number.' });
    }

    var rep = Db.get('Reps', String(n.repEmail || '').toLowerCase());
    if (rep && rep.team) {
      var teamIds = Db.filter('Numbers', function (x) {
        if (x.id === n.id || x.allocationStatus !== 'Assigned') return false;
        var r2 = Db.get('Reps', String(x.repEmail || '').toLowerCase());
        return r2 && r2.team === rep.team;
      }).map(function (x) { return x.id; });
      if (teamIds.length) {
        var tr = Diagnose.group(byNum, teamIds, w.recentFrom, w.recentTo), tb = Diagnose.group(byNum, teamIds, w.baseFrom, w.baseTo);
        if (tr.eligible >= minCalls && tb.answerRate && rel(tr.answerRate, tb.answerRate) >= 40 && !out.length) {
          out.push({ code: 'TEAM_WIDE', evidence: 'Other ' + rep.team + ' numbers fell too: ' + tb.answerRate + '% → ' + tr.answerRate + '%. Likely the team\'s lead list or calling slot changed.' });
        }
      }
    }

    var badFail = getSettingInt('FAILED_PCT_BAD') || 20;
    if (t.recent.failedPct !== null && t.recent.failedPct >= badFail && t.recent.failedPct >= (t.base.failedPct || 0) * 2) {
      out.push({ code: 'CARRIER_FAILURES', evidence: 'Failed (carrier/network) calls: ' + (t.base.failedPct || 0) + '% → ' + t.recent.failedPct + '% of attempts. Raise with FreJun support; a spam swap would not fix this.' });
    }

    var perDayR = t.recent.eligible / Math.max(t.recent.days, 1), perDayB = t.base.eligible / Math.max(t.base.days, 1);
    if (perDayB > 0 && perDayR >= perDayB * 2) {
      out.push({ code: 'VOLUME_SPIKE', evidence: 'Attempts per day jumped from ~' + Math.round(perDayB) + ' to ~' + Math.round(perDayR) + '. High-volume bursts lower pickup and raise the risk of spam reports — slow down.' });
    }

    var uniqR = t.recent.outbound ? t.recent.uniqueContactDays / t.recent.outbound : null;
    var uniqB = t.base.outbound ? t.base.uniqueContactDays / t.base.outbound : null;
    if (uniqR !== null && uniqB !== null && uniqR < 0.5 && uniqB >= 0.7) {
      out.push({ code: 'REPEAT_DIALING', evidence: 'Only ' + Math.round(uniqR * 100) + '% of recent calls went to distinct contacts (was ' + Math.round(uniqB * 100) + '%). Repeatedly calling the same people drives rejections and reports.' });
    }

    var busyR = Util.pct(t.recent.busy, t.recent.eligible), busyB = Util.pct(t.base.busy, t.base.eligible);
    if (busyR !== null && busyR >= 15 && busyR >= (busyB || 0) * 2) {
      out.push({ code: 'BUSY_SPIKE', evidence: 'Busy/rejected: ' + (busyB || 0) + '% → ' + busyR + '% of attempts. People are declining calls — check the calling time and list quality; if it persists, re-check spam status.' });
    }
    return out;
  },

  /** Diagnose one number now (also used by "Diagnose now"). */
  one: function (n, t, byNum, actor) {
    var w = Diagnose.windows();
    byNum = byNum || Diagnose.rowsByNumber();
    t = t || (function () {
      var rows = byNum[n.id] || [];
      var recent = Calls.sumWindow(rows, w.recentFrom, w.recentTo), base = Calls.sumWindow(rows, w.baseFrom, w.baseTo);
      return { recent: recent, base: base, drop: base.answerRate ? Math.round((base.answerRate - (recent.answerRate || 0)) / base.answerRate * 100) : 0 };
    })();
    var trigger = 'Connectivity dropped from ' + (t.base.answerRate === null ? 'n/a' : t.base.answerRate + '%') + ' to ' + (t.recent.answerRate === null ? 'n/a' : t.recent.answerRate + '%');
    var d = {
      baselineRate: t.base.answerRate === null ? 'n/a' : t.base.answerRate, recentRate: t.recent.answerRate === null ? 'n/a' : t.recent.answerRate,
      recentEligible: t.recent.eligible, spam: false, truecaller: '', cause: '', causeLabel: '', evidence: '', action: ''
    };
    var mode = getSetting('SPAM_ACTION') || 'PROPOSE_SWAP';
    var spamAction = function (cur, already) {
      if (already) return already;
      if (cur.allocationStatus !== 'Assigned') return 'Number is ' + cur.allocationStatus + ' — nothing to change';
      if (mode === 'AUTO_SWAP') return Pool.autoSwap(cur, actor || 'SYSTEM', trigger);
      if (mode === 'ALERT_ONLY') return 'Alert only (SPAM_ACTION = ALERT_ONLY) — number not changed';
      Numbers.save(cur, { actionRequired: Numbers.addAction(cur.actionRequired, 'Swap recommended: connectivity drop caused by spam') }, actor || 'SYSTEM');
      return 'Swap recommended in the portal (SPAM_ACTION = PROPOSE_SWAP)';
    };

    var verdict = null; // 'SPAM' | 'CLEAN' | 'UNKNOWN'
    if (Truecaller.isActive()) {
      Pool.context = { numberId: n.id, trigger: trigger };
      var r;
      try { r = Truecaller.checkNumber(n.id, actor || 'SYSTEM', 'API_DIAGNOSIS'); } finally { Pool.context = null; }
      var cur = Numbers.byId(n.id);
      if (r.looked && r.lookup.sourceStatus === 'OK') {
        if (r.lookup.result === SPAM.TRUE) {
          verdict = 'SPAM';
          d.truecaller = 'SPAM (checked just now)' + (cur.truecallerName ? ' — shows as "' + cur.truecallerName + '"' : '') + (cur.spamCategory ? ', ' + cur.spamCategory : '');
          d.action = spamAction(cur, r.outcome === OUTCOME.NEW_SPAM ? r.poolAction : '');
        } else {
          verdict = 'CLEAN';
          d.truecaller = 'Not spam (checked just now)';
        }
      } else {
        d.truecaller = 'Live check failed: ' + (r.lookup.error || r.lookup.sourceStatus);
      }
    }
    if (!verdict) {
      var c = Numbers.byId(n.id);
      var fresh = c.lastVerifiedAt && c.lastVerifiedAt >= Util.daysAgo(getSettingInt('REPUTATION_FRESH_DAYS') || 2);
      if (c.lastKnownSpamStatus === SPAM.TRUE) {
        verdict = 'SPAM';
        d.truecaller = (d.truecaller ? d.truecaller + '; ' : '') + 'last verified SPAM on ' + (c.lastVerifiedAt || '').slice(0, 16);
        d.action = spamAction(c, '');
      } else if (c.lastKnownSpamStatus === SPAM.FALSE && fresh) {
        verdict = 'CLEAN';
        d.truecaller = (d.truecaller ? d.truecaller + '; ' : '') + 'last verified not spam on ' + c.lastVerifiedAt.slice(0, 16);
      } else {
        verdict = 'UNKNOWN';
        d.truecaller = (d.truecaller ? d.truecaller + '; ' : '') + (c.lastVerifiedAt ? 'last verification is stale (' + c.lastVerifiedAt.slice(0, 10) + ')' : 'never verified');
      }
    }

    if (verdict === 'SPAM') {
      d.spam = true; d.cause = 'SPAM'; d.causeLabel = CAUSES.SPAM;
      d.evidence = 'Answer rate fell ' + t.drop + '% while the number is flagged as spam.';
    } else if (verdict === 'UNKNOWN') {
      d.cause = 'NEEDS_VERIFICATION'; d.causeLabel = CAUSES.NEEDS_VERIFICATION;
      d.evidence = 'Cannot tell whether spam caused the drop.';
      d.action = 'URGENT: check this number on Truecaller now (Daily Check). Not changed until spam is confirmed.';
      var u = Numbers.byId(n.id);
      Numbers.save(u, { actionRequired: Numbers.addAction(u.actionRequired, 'URGENT: connectivity dropped — verify on Truecaller') }, actor || 'SYSTEM');
    } else {
      var causes = Diagnose.otherCauses(Numbers.byId(n.id), t, byNum, w);
      var top = causes[0] || { code: 'UNEXPLAINED', evidence: 'No fleet, team, carrier, volume or dialling pattern explains it. Keep monitoring; check lead quality and calling times.' };
      d.cause = top.code; d.causeLabel = CAUSES[top.code];
      d.evidence = top.evidence + (causes.length > 1 ? ' Also: ' + causes.slice(1).map(function (x) { return CAUSES[x.code]; }).join('; ') + '.' : '');
      d.action = 'Number NOT changed — the drop is not caused by spam.';
    }

    var after = Numbers.byId(n.id);
    Db.update('Numbers', n.id, { diagnosisCause: d.causeLabel, diagnosisDetail: Util.truncate(d.truecaller + ' | ' + d.evidence + ' | ' + d.action, 900), diagnosisAt: Util.now() });
    History.log(after, EVENT.CONNECTIVITY_DIAGNOSIS, d.baselineRate + '% → ' + d.recentRate + '%', d.causeLabel, { source: 'DIAGNOSE', actor: actor, api: Util.truncate(d.truecaller + ' | ' + d.evidence + ' | ' + d.action, 900), status: d.spam ? 'SPAM' : d.cause });
    Slack.diagnosis(n, d);
    return d;
  },

  /** Hourly: find sharp drops on assigned numbers and diagnose each (at most once per DIAG_RECHECK_HOURS). */
  run: function (actor) {
    if (!getSettingBool('DIAG_ENABLED')) return { skipped: true };
    var w = Diagnose.windows();
    var byNum = Diagnose.rowsByNumber();
    var since = Util.fmt(new Date(Date.now() - (getSettingInt('DIAG_RECHECK_HOURS') || 6) * 3600000));
    var out = { checked: 0, diagnosed: 0, spam: 0, notSpam: 0, unknown: 0 };
    Db.filter('Numbers', function (n) { return Util.inScope(n) && n.allocationStatus === 'Assigned'; }).forEach(function (n) {
      out.checked++;
      if (n.diagnosisAt && n.diagnosisAt >= since) return;
      var t = Diagnose.trigger(byNum[n.id], w);
      if (!t) return;
      var d = Diagnose.one(n, t, byNum, actor || 'SYSTEM');
      out.diagnosed++;
      if (d.spam) out.spam++; else if (d.cause === 'NEEDS_VERIFICATION') out.unknown++; else out.notSpam++;
    });
    Jobs.log('DIAGNOSE', 'OK', JSON.stringify(out));
    return out;
  }
};
