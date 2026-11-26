/**
 * Pool.gs — number lifecycle: Available pool -> Assigned -> (spam) Quarantined -> rest -> Available.
 *
 * Because FreJun cannot rename numbers, control is exercised through assignment (FreJun assign API):
 * a spam number is taken away from the rep and a clean, freshly verified number is given instead.
 */
var Pool = {
  /** Clean replacement candidates for a number (same telephony platform). */
  candidates: function (forNumber) {
    var minVerified = Util.daysAgo(getSettingInt('REPLACEMENT_MAX_VERIFY_AGE_DAYS') || 2);
    return Db.filter('Numbers', function (c) {
      if (forNumber && c.id === forNumber.id) return false;
      if (c.allocationStatus !== 'Available') return false;
      if (c.spamStatus !== SPAM.FALSE || !c.lastVerifiedAt || c.lastVerifiedAt < minVerified) return false;
      if (!Util.inScope(c)) return false;
      return true;
    }).sort(function (a, b) {
      if (a.everSpam !== b.everSpam) return a.everSpam === 'TRUE' ? 1 : -1; // never-spam numbers first
      return a.lastVerifiedAt < b.lastVerifiedAt ? 1 : -1;
    });
  },

  summary: function () {
    var all = Db.filter('Numbers', Util.inScope);
    var clean = Pool.candidates(null);
    var restDue = all.filter(function (n) { return n.allocationStatus === 'Quarantined'; });
    return {
      cleanAvailable: clean.length,
      availableUnverified: all.filter(function (n) { return n.allocationStatus === 'Available' && n.spamStatus !== SPAM.FALSE; }).length,
      availableStale: all.filter(function (n) { return n.allocationStatus === 'Available' && n.spamStatus === SPAM.FALSE; }).length - clean.length,
      assigned: all.filter(function (n) { return n.allocationStatus === 'Assigned'; }).length,
      spamWithReps: all.filter(function (n) { return n.allocationStatus === 'Assigned' && Util.isEffectivelySpam(n); }).length,
      quarantined: restDue.length,
      resting: restDue.filter(function (n) { return n.quarantineUntil; }).length,
      suspended: all.filter(function (n) { return n.allocationStatus === 'Suspended'; }).length,
      minAvailable: getSettingInt('POOL_MIN_AVAILABLE')
    };
  },

  /** Take a number out of circulation (unassigning it in the portal and FreJun). */
  quarantine: function (numberId, reason, actor, source) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (n.allocationStatus === 'Quarantined') return { changed: false, number: n };
    if (n.allocationStatus === 'Assigned') n = Allocation.unassign(numberId, actor, source || 'QUARANTINE').number;
    var prev = n.allocationStatus;
    var untilDate = (!Util.isEffectivelySpam(n) && n.lastKnownSpamStatus === SPAM.FALSE && n.everSpam === 'TRUE') ? Pool.restDate() : '';
    n = Numbers.save(n, {
      allocationStatus: 'Quarantined', quarantineReason: reason || 'Spam', quarantineUntil: untilDate,
      actionRequired: Numbers.clearAction(Numbers.clearAction(n.actionRequired, 'Swap'), 'spam number still in use')
    }, actor);
    History.log(n, EVENT.QUARANTINED, prev, 'Quarantined — ' + (reason || 'Spam'), { source: source || 'APP', actor: actor });
    History.log(n, EVENT.ALLOCATION_STATUS_CHANGED, prev, 'Quarantined', { source: source || 'APP', actor: actor });
    return { changed: true, number: n };
  },

  restDate: function () {
    return Util.fmt(new Date(Date.now() + (getSettingInt('REST_DAYS') || 14) * 86400000), 'yyyy-MM-dd');
  },

  /** Return a quarantined number to the Available pool. Needs a current NOT SPAM result unless forced. */
  release: function (numberId, actor, force, source) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (n.allocationStatus !== 'Quarantined') throw new Error(n.phone + ' is not quarantined');
    if (!force && n.spamStatus !== SPAM.FALSE) throw new Error(n.phone + ' needs a current NOT SPAM verification before it can return to the pool');
    n = Numbers.save(n, { allocationStatus: 'Available', quarantineReason: '', quarantineUntil: '' }, actor);
    History.log(n, EVENT.RETURNED_TO_POOL, 'Quarantined', 'Available', { source: source || 'APP', actor: actor, status: force ? 'FORCED' : 'SUCCESS' });
    History.log(n, EVENT.ALLOCATION_STATUS_CHANGED, 'Quarantined', 'Available', { source: source || 'APP', actor: actor });
    return { changed: true, number: n };
  },

  /** Hourly: rested numbers that are still verified clean go back to the pool. */
  releaseDue: function () {
    var today = Util.today();
    var released = [];
    Db.filter('Numbers', function (n) {
      return n.allocationStatus === 'Quarantined' && n.quarantineUntil && n.quarantineUntil <= today && n.spamStatus === SPAM.FALSE;
    }).forEach(function (n) {
      Pool.release(n.id, 'SYSTEM', false, 'REST_COMPLETE');
      released.push(n.phone);
    });
    if (released.length) {
      Slack.post('NOTIFY_SWAP', '♻️ Numbers returned to the pool', [
        ['Numbers', released.join(', ')],
        ['Why', 'Rested ' + getSettingInt('REST_DAYS') + ' days after spam cleared, still verified not spam']
      ]);
    }
    return released;
  },

  /**
   * Replace a spam (or any assigned) number with a clean one for the same rep.
   * replacementId optional (best candidate otherwise); quarantineOnly skips the replacement.
   */
  swap: function (numberId, replacementId, actor, opts) {
    opts = opts || {};
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (n.allocationStatus !== 'Assigned') throw new Error(n.phone + ' is not assigned to anyone');
    var repEmail = n.repEmail, repName = n.repName;
    var cand = null;
    if (!opts.quarantineOnly) {
      var list = Pool.candidates(n);
      cand = replacementId ? list.filter(function (c) { return c.id === replacementId; })[0] : list[0];
      if (!cand) throw new Error(replacementId ? 'That number is no longer a clean, verified available number' : 'No clean, verified number available in the pool for ' + n.platform);
    }
    var src = opts.source || 'SPAM_SWAP';
    var reason = Util.isEffectivelySpam(n) ? Pool.spamReason(n) : (opts.reason || 'Swapped out');
    Pool.quarantine(n.id, reason, actor, src);
    var res = null;
    if (cand) {
      res = Allocation.assign(cand.id, repEmail, Util.today(), actor, src);
      History.log(Numbers.byId(n.id), EVENT.NUMBER_SWAPPED, n.phone, 'Replaced by ' + cand.phone + ' for ' + repName, { source: src, actor: actor, api: opts.trigger || '' });
      History.log(Numbers.byId(cand.id), EVENT.NUMBER_SWAPPED, n.phone, cand.phone + ' given to ' + repName, { source: src, actor: actor });
    }
    var old = Numbers.byId(n.id), neu = cand ? Numbers.byId(cand.id) : null;
    if (neu && opts.notifyRep !== false) Slack.repNotice(repEmail, repName, old, neu, reason, opts.trigger || '');
    Slack.post('NOTIFY_SWAP', cand ? (src === 'AUTO_SWAP' ? '🤖 Spam Number Replaced Automatically' : '🔁 Spam Number Replaced') : '🚫 Number Quarantined', [
      ['Representative', repName],
      ['Removed number', '`' + old.phone + '`'],
      ['Reason', reason],
      ['Trigger', opts.trigger || ''],
      ['New number', neu ? '`' + neu.phone + '`' : 'None — quarantine only'],
      ['New portal name', neu ? neu.allocationName : ''],
      ['FreJun access', Queue.pushAvailable(old) ? 'Removal + assignment pushed to FreJun' : 'FreJun push not enabled — update FreJun manually'],
      ['By', actorOrSystem(actor)]
    ]);
    Pool.checkLow();
    return { removed: old, replacement: neu, assign: res ? { push: res.push, warning: res.warning } : null };
  },

  spamReason: function (n) {
    return 'Spam on Truecaller' + (n.truecallerName ? ' (shows as "' + n.truecallerName + '")' : '') + (n.spamCategory ? ', category: ' + n.spamCategory : '');
  },

  /** Context for the next automatic swap (set by Diagnose so the notice says why the check ran). */
  context: null,

  /* ---------- per-rep auto-swap limit ---------- */
  repSwaps: function (repEmail) {
    var rep = Db.get('Reps', String(repEmail || '').toLowerCase());
    var since = Util.dateAdd(Util.today(), -(getSettingInt('SWAP_LIMIT_DAYS') || 30));
    return String(rep && rep.autoSwapDates || '').split(',').filter(function (d) { return d && d >= since; });
  },

  noteRepSwap: function (repEmail) {
    var rep = Db.get('Reps', String(repEmail || '').toLowerCase());
    if (!rep) return;
    var keep = Pool.repSwaps(repEmail).concat([Util.today()]);
    Db.update('Reps', rep.email, { autoSwapDates: keep.join(','), updatedAt: Util.now() });
  },

  /**
   * Pick a replacement that is clean right now. With the API source (and SWAP_VERIFY_REPLACEMENT)
   * each candidate is re-checked live; one that turns out to be spam is quarantined by the normal rules.
   */
  verifiedCandidate: function (n) {
    var live = Truecaller.isActive() && getSettingBool('SWAP_VERIFY_REPLACEMENT');
    var list = Pool.candidates(n);
    for (var i = 0; i < list.length && i < 4; i++) {
      if (!live) return { candidate: list[i], verified: 'Last verified ' + list[i].lastVerifiedAt.slice(0, 16) };
      var r = Truecaller.checkNumber(list[i].id, 'SYSTEM', 'API_REPLACEMENT_CHECK');
      var c = Numbers.byId(list[i].id);
      if (r.looked && r.lookup.sourceStatus === 'OK' && c.spamStatus === SPAM.FALSE && c.allocationStatus === 'Available') {
        return { candidate: c, verified: 'Verified not spam on Truecaller just now' };
      }
    }
    return { candidate: null, verified: list.length ? 'No candidate passed a live Truecaller check' : 'No clean, verified number in the pool' };
  },

  /** AUTO_SWAP: replace a spam number for its rep, within the guardrails. Returns a short status text. */
  autoSwap: function (n, actor, trigger) {
    n = Numbers.byId(n.id);
    if (n.allocationStatus !== 'Assigned') return 'Not assigned — nothing to swap';
    if (!Util.isEffectivelySpam(n)) return 'Not spam — number kept';
    var limit = getSettingInt('SWAP_LIMIT_PER_REP');
    var used = Pool.repSwaps(n.repEmail);
    if (limit > 0 && used.length >= limit) {
      Numbers.save(n, { actionRequired: Numbers.addAction(n.actionRequired, 'Auto-swap paused: ' + n.repName + ' already had ' + used.length + ' automatic swaps in ' + getSettingInt('SWAP_LIMIT_DAYS') + ' days — review calling practice, then swap manually') }, actor);
      History.log(Numbers.byId(n.id), EVENT.AUTO_SWAP_PAUSED, used.length + ' swaps', 'Limit ' + limit + ' reached', { source: 'AUTO_SWAP', actor: actor, status: 'PAUSED' });
      Slack.swapPaused(n, used, limit);
      return 'Auto-swap PAUSED for ' + n.repName + ' (' + used.length + ' automatic swaps in ' + getSettingInt('SWAP_LIMIT_DAYS') + ' days) — Sales Ops to review calling practice';
    }
    var pick = Pool.verifiedCandidate(n);
    if (!pick.candidate) {
      var mode = getSetting('SWAP_NO_CANDIDATE') || 'KEEP';
      if (mode === 'QUARANTINE') {
        Pool.swap(n.id, null, actor, { quarantineOnly: true, source: 'AUTO_SWAP', trigger: trigger });
        Slack.noCandidate(Numbers.byId(n.id), pick.verified, 'Number taken away from the rep (SWAP_NO_CANDIDATE = QUARANTINE)');
        return 'No clean number available — spam number quarantined, rep has no number until one is added';
      }
      var m = Numbers.byId(n.id);
      Numbers.save(m, { actionRequired: Numbers.addAction(m.actionRequired, 'Swap needed: no clean number available for ' + m.repName) }, actor);
      Slack.noCandidate(m, pick.verified, 'Rep keeps the spam number until a clean number is available');
      return 'No clean number available — ' + m.repName + ' keeps the number for now; Sales Ops alerted';
    }
    var out = Pool.swap(n.id, pick.candidate.id, actor, { source: 'AUTO_SWAP', trigger: trigger });
    Pool.noteRepSwap(n.repEmail);
    return 'Replaced automatically with ' + out.replacement.phone + ' (' + pick.verified + '); ' + n.repName + ' notified in the reps group';
  },

  /** Called for every NEW spam detection. Returns a short text for the Slack alert. */
  handleNewSpam: function (n, actor) {
    var mode = getSetting('SPAM_ACTION') || 'PROPOSE_SWAP';
    if (mode === 'ALERT_ONLY') return 'Alert only (SPAM_ACTION)';
    if (n.allocationStatus === 'Available') {
      Pool.quarantine(n.id, 'Spam on Truecaller', actor, 'MONITORING');
      return 'Removed from the available pool (quarantined)';
    }
    if (n.allocationStatus !== 'Assigned') return 'Already ' + n.allocationStatus;
    if (mode === 'AUTO_SWAP') {
      var trig = Pool.context && Pool.context.numberId === n.id ? Pool.context.trigger : 'Truecaller check';
      return Pool.autoSwap(n, 'SYSTEM', trig);
    }
    var cands = Pool.candidates(n);
    var m2 = Numbers.byId(n.id);
    Numbers.save(m2, { actionRequired: Numbers.addAction(m2.actionRequired, 'Review: spam number still in use by ' + m2.repName + ' — pause or swap after review') }, actor);
    return 'Flagged for review in portal: still assigned to ' + m2.repName + ' (remediation case opened; ' + cands.length + ' clean number' + (cands.length === 1 ? '' : 's') + ' available if a swap is approved)';
  },

  /** Slack once a day when the clean pool runs low. */
  checkLow: function (force) {
    var min = getSettingInt('POOL_MIN_AVAILABLE');
    if (!min) return;
    var clean = Pool.candidates(null).length;
    if (clean >= min && !force) return;
    var props = PropertiesService.getScriptProperties();
    var today = Util.today();
    if (props.getProperty('POOL_LOW_ALERTED') === today) return;
    if (clean >= min) return;
    props.setProperty('POOL_LOW_ALERTED', today);
    var s = Pool.summary();
    Slack.post('NOTIFY_SWAP', '📉 Clean Number Pool Low', [
      ['Clean, verified available', String(clean) + ' (minimum ' + min + ')'],
      ['Available but unverified/stale', String(s.availableUnverified + s.availableStale)],
      ['Quarantined', String(s.quarantined)],
      ['Spam numbers still with reps', String(s.spamWithReps)],
      ['Next step', 'Verify available numbers in Daily Check, or procure new numbers']
    ]);
  }
};
