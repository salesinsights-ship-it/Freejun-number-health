/**
 * Allocation.gs — representatives and number allocation.
 * Naming convention on assignment: "<Representative Full Name> - DD MMM YYYY".
 */
var Allocation = {
  upsertRep: function (rep, actor, source) {
    var email = String(rep.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Invalid rep email: ' + rep.email);
    var fullName = String(rep.fullName || '').replace(/\s+/g, ' ').trim();
    if (rep.slackUserId && !/^[UW][A-Z0-9]{6,}$/i.test(String(rep.slackUserId).trim())) throw new Error('Slack member ID looks wrong (it starts with U or W, e.g. U04ABC123). Find it in the rep\'s Slack profile > ⋮ > Copy member ID');
    if (!fullName) throw new Error('Full name is required for ' + email);
    var existing = Db.get('Reps', email);
    Db.upsert('Reps', {
      email: email,
      fullName: fullName,
      frejunUserId: rep.frejunUserId || (existing ? existing.frejunUserId : ''),
      slackUserId: rep.slackUserId !== undefined ? String(rep.slackUserId || '').trim().toUpperCase() : (existing ? existing.slackUserId : ''),
      autoSwapDates: existing ? existing.autoSwapDates : '',
      team: rep.team !== undefined ? rep.team : (existing ? existing.team : ''),
      active: rep.active === false || String(rep.active).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE',
      source: existing ? existing.source : (source || 'APP'),
      updatedAt: Util.now()
    });
    return Db.get('Reps', email);
  },

  activeReps: function () {
    return Db.filter('Reps', function (r) { return String(r.active).toUpperCase() === 'TRUE'; })
      .sort(function (a, b) { return a.fullName < b.fullName ? -1 : 1; });
  },

  /**
   * Assign (or reassign) a number to a representative.
   * Returns { changed, number, frejun, warning }.
   */
  assign: function (numberId, repEmail, ymd, actor, source, opts) {
    opts = opts || {};
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    var email = String(repEmail || '').trim().toLowerCase();
    var rep = Db.get('Reps', email);
    if (!rep) throw new Error('Representative ' + email + ' is not in the Reps list. Add them first (full name is needed for naming).');
    if (String(rep.active).toUpperCase() !== 'TRUE') throw new Error('Representative ' + rep.fullName + ' is inactive.');
    if (n.allocationStatus === 'Suspended') throw new Error(n.phone + ' is suspended. Make it Available before assigning.');
    if (n.allocationStatus === 'Quarantined') throw new Error(n.phone + ' is quarantined (' + (n.quarantineReason || 'spam') + '). Return it to the pool first.');
    if (Util.isEffectivelySpam(n) && !opts.force) throw new Error(n.phone + ' is marked spam on Truecaller — it cannot be assigned. Quarantine it and assign a clean number instead.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) throw new Error('Assignment date must be YYYY-MM-DD');

    var name = Util.allocationName(rep.fullName, ymd);
    if (n.allocationStatus === 'Assigned' && n.repEmail === email && n.allocationName === name) {
      return { changed: false, number: n, frejun: { status: n.frejunSyncStatus } };
    }

    var prevOwner = n.repEmail ? (n.repName + ' <' + n.repEmail + '> since ' + n.assignmentDate) : '';
    var prevEmail = n.allocationStatus === 'Assigned' ? n.repEmail : '';
    var isReassign = !!n.repEmail && n.repEmail !== email && n.allocationStatus === 'Assigned';
    var prevStatus = n.allocationStatus;
    source = source || 'APP';

    n = Numbers.save(n, {
      repEmail: email,
      repName: rep.fullName,
      assignmentDate: ymd,
      allocationName: name,
      allocationStatus: 'Assigned',
      assignmentSource: source
    }, actor);

    History.log(n, isReassign ? EVENT.REP_REASSIGNED : EVENT.REP_ASSIGNED, prevOwner,
      rep.fullName + ' <' + email + '> from ' + ymd, { source: source, actor: actor });
    if (prevStatus !== 'Assigned') History.log(n, EVENT.ALLOCATION_STATUS_CHANGED, prevStatus, 'Assigned', { source: source, actor: actor });

    n = Numbers.applyPortalName(n, actor, source);
    var fj = Numbers.reconcileFrejun(n, 'ALLOCATION', actor);
    n = fj.number || Numbers.byId(n.id);

    // Control access in FreJun by assignment (works via API), independent of names.
    var push = { status: 'SKIPPED' };
    if (prevEmail && prevEmail !== email) Queue.enqueueAssign(n, prevEmail, 'remove', actor, source);
    if (prevEmail !== email) push = Queue.enqueueAssign(Numbers.byId(n.id), email, 'add', actor, source);
    n = Numbers.byId(n.id);

    var warning = '';
    if (!n.lastKnownSpamStatus || n.spamStatus === SPAM.UNKNOWN) warning = n.phone + ' has no current Truecaller verification — check it in today\'s Daily Check.';
    if (Util.isEffectivelySpam(n)) {
      warning = n.phone + ' is currently marked spam on Truecaller.';
      if (getSetting('FREJUN_NAME_PRIORITY') !== 'ALLOCATION_FIRST' && Util.isFrejun(n.platform)) {
        warning += ' Its FreJun name stays as the Truecaller name until spam is cleared (FREJUN_NAME_PRIORITY = SPAM_FIRST).';
      }
    }

    Slack.allocation(n, {
      previousOwner: isReassign ? prevOwner : '',
      portalStatus: 'Updated',
      frejunStatus: Allocation.frejunStatusText(n, fj) + ' · Access: ' + Allocation.pushText(push)
    });
    return { changed: true, number: n, frejun: fj, push: push, warning: warning };
  },

  pushText: function (push) {
    if (push.status === 'QUEUED') return 'FreJun assignment pushed (confirming)';
    if (push.status === 'BLOCKED') return 'Not pushed — ' + push.reason;
    return 'Portal only';
  },

  frejunStatusText: function (n, fj) {
    if (!Util.isFrejun(n.platform)) return 'Not on FreJun';
    if (fj.status === 'IN_SYNC') return 'Already matches';
    if (fj.status === 'OFF') return 'Name kept in portal (FreJun names not changed)';
    if (fj.status === 'QUEUED') return 'Rename via API queued';
    if (fj.status === 'PENDING_MANUAL') return 'Pending — rename in FreJun dashboard to "' + fj.target + '" (no rename API)';
    if (fj.status === 'N/A') return 'No FreJun change (spam name has priority)';
    return fj.status;
  },

  unassign: function (numberId, actor, source) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (n.allocationStatus !== 'Assigned') return { changed: false, number: n };
    var prevOwner = n.repName + ' <' + n.repEmail + '> since ' + n.assignmentDate;
    var prevEmail = n.repEmail;
    n = Numbers.save(n, { repEmail: '', repName: '', assignmentDate: '', allocationName: '', allocationStatus: 'Available', assignmentSource: source || 'APP' }, actor);
    Queue.enqueueAssign(n, prevEmail, 'remove', actor, source);
    n = Numbers.byId(n.id);
    History.log(n, EVENT.REP_UNASSIGNED, prevOwner, '', { source: source, actor: actor });
    History.log(n, EVENT.ALLOCATION_STATUS_CHANGED, 'Assigned', 'Available', { source: source, actor: actor });
    n = Numbers.applyPortalName(n, actor, source);
    return { changed: true, number: n };
  },

  /** Available <-> Suspended. Assigning is done with assign(). */
  setStatus: function (numberId, status, actor, source) {
    if (status === 'Quarantined') return Pool.quarantine(numberId, 'Manual quarantine', actor, source);
    if (['Available', 'Suspended'].indexOf(status) < 0) throw new Error('Use assign() to assign; status must be Available, Quarantined or Suspended');
    var cur = Numbers.byId(numberId);
    if (cur && cur.allocationStatus === 'Quarantined' && status === 'Available') return Pool.release(numberId, actor, false, source);
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    if (n.allocationStatus === 'Assigned') n = Allocation.unassign(numberId, actor, source).number;
    if (n.allocationStatus === status) return { changed: false, number: n };
    var prev = n.allocationStatus;
    n = Numbers.save(n, { allocationStatus: status }, actor);
    History.log(n, EVENT.ALLOCATION_STATUS_CHANGED, prev, status, { source: source, actor: actor });
    return { changed: true, number: n };
  }
};
