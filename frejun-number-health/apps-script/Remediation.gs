/**
 * Remediation.gs — remediation cases for spam-classified numbers.
 * Legitimate remediation only: request a correction from Truecaller / the operator, review calling
 * practices, re-verify. The system never rotates numbers or changes calling volume to evade a label.
 *
 * Case lifecycle: Open -> Request Submitted -> Awaiting Response -> Resolved | Closed - Unresolved
 * Number remediation status mirrors the case: Pending | Submitted | Resolved | Closed
 */
var Remediation = {
  numberStatusFor: function (caseStatus) {
    return { 'Open': 'Pending', 'Request Submitted': 'Submitted', 'Awaiting Response': 'Submitted', 'Resolved': 'Resolved', 'Closed - Unresolved': 'Closed' }[caseStatus] || 'Pending';
  },

  openCaseFor: function (numberId) {
    return Db.find('Remediation', function (c) { return c.numberId === numberId && ['Open', 'Request Submitted', 'Awaiting Response'].indexOf(c.status) >= 0; });
  },

  /** Called on a new spam detection. Idempotent: one open case per number. */
  open: function (n, source, actor) {
    var existing = Remediation.openCaseFor(n.id);
    if (existing) return existing;
    var now = Util.now();
    var c = {
      caseId: Util.uid('RC'), numberId: n.id, phone: n.phone, status: 'Open',
      owner: getSetting('REMEDIATION_OWNER') || '', openedAt: now, detectedAt: n.lastSpamDetectedAt || now,
      evidence: 'Truecaller: spam' + (n.truecallerName ? ', name "' + n.truecallerName + '"' : '') + (n.spamCategory ? ', category ' + n.spamCategory : '') + ' — recorded by ' + actorOrSystem(actor) + ' via ' + (source || 'MANUAL') + '. 7-day answer rate at detection: ' + (n.answerRate7d !== '' && n.answerRate7d !== undefined ? n.answerRate7d + '%' : 'n/a') + '.',
      repAtDetection: n.repName ? n.repName + ' <' + n.repEmail + '>' : 'Unassigned',
      submittedAt: '', submissionChannel: '', reference: '', responseAt: '', response: '', practiceReview: '',
      resolvedAt: '', reviewAfter: '', reviewOutcome: '', notes: '', updatedAt: now, updatedBy: actorOrSystem(actor)
    };
    Db.insert('Remediation', c);
    Numbers.save(n, { remediationCaseId: c.caseId, remediationStatus: 'Pending' }, actor);
    History.log(n, EVENT.REMEDIATION_CASE_OPENED, '', c.caseId + ' (Open)', { source: source, actor: actor, api: c.evidence });
    return c;
  },

  /** Manual update with audit trail. */
  update: function (caseId, patch, actor) {
    var c = Db.get('Remediation', caseId);
    if (!c) throw new Error('Case not found');
    var allowed = ['status', 'owner', 'submittedAt', 'submissionChannel', 'reference', 'responseAt', 'response', 'practiceReview', 'notes', 'reviewOutcome'];
    var changes = {};
    Object.keys(patch || {}).forEach(function (k) {
      if (allowed.indexOf(k) < 0) throw new Error('Field not editable: ' + k);
      var v = String(patch[k] === null || patch[k] === undefined ? '' : patch[k]).trim();
      if (v !== c[k]) changes[k] = v;
    });
    if (changes.status && CASE_STATUSES.indexOf(changes.status) < 0) throw new Error('Invalid case status');
    if (changes.submissionChannel && SUBMISSION_CHANNELS.indexOf(changes.submissionChannel) < 0) throw new Error('Invalid submission channel');
    ['submittedAt', 'responseAt'].forEach(function (k) { if (changes[k] && !/^\d{4}-\d{2}-\d{2}/.test(changes[k])) throw new Error(k + ' must be a date (YYYY-MM-DD)'); });
    if (!Object.keys(changes).length) return c;
    if (changes.status === 'Request Submitted' && !c.submittedAt && !changes.submittedAt) changes.submittedAt = Util.today();
    if (changes.status === 'Request Submitted' && !(changes.submissionChannel || c.submissionChannel)) throw new Error('Choose the submission channel when marking the request submitted');
    if (changes.status === 'Awaiting Response' && !(c.submittedAt || changes.submittedAt)) throw new Error('Record when the request was submitted first');
    if (changes.status === 'Resolved') { changes.resolvedAt = Util.now(); changes.reviewAfter = Util.dateAdd(Util.today(), getSettingInt('REMEDIATION_REVIEW_DAYS') || 14); changes.reviewOutcome = c.reviewOutcome || 'Pending review'; }
    changes.updatedAt = Util.now(); changes.updatedBy = actor;
    var before = c;
    c = Db.update('Remediation', caseId, changes);
    var n = Numbers.byId(c.numberId);
    if (n) {
      var ns = Remediation.numberStatusFor(c.status);
      if (n.remediationStatus !== ns) Numbers.save(n, { remediationStatus: ns }, actor);
      Object.keys(changes).filter(function (k) { return k !== 'updatedAt' && k !== 'updatedBy'; }).forEach(function (k) {
        History.log(n, EVENT.REMEDIATION_UPDATED, k + ': ' + (before[k] || '—'), k + ': ' + changes[k], { actor: actor, source: 'REMEDIATION', api: caseId });
      });
    }
    return c;
  },

  /** Spam cleared on Truecaller: resolve the open case and schedule a review. */
  onCleared: function (n, actor) {
    var c = Remediation.openCaseFor(n.id);
    if (!c) return null;
    return Remediation.update(c.caseId, { status: 'Resolved', notes: (c.notes ? c.notes + ' | ' : '') + 'Auto-resolved: Truecaller shows not spam (' + Util.today() + ')' }, actorOrSystem(actor));
  },

  /** Daily: review resolved cases whose review date has passed. */
  reviewDue: function () {
    var today = Util.today(), out = [];
    Db.filter('Remediation', function (c) { return c.status === 'Resolved' && c.reviewOutcome === 'Pending review' && c.reviewAfter && c.reviewAfter <= today; }).forEach(function (c) {
      var n = Numbers.byId(c.numberId);
      if (!n) return;
      var outcome = Util.isEffectivelySpam(n) ? 'Regressed — spam again'
        : n.connectivityTrend === 'Declining' ? 'Needs attention — reputation clean but connectivity declining'
        : n.lastKnownSpamStatus === SPAM.FALSE ? 'Confirmed resolved' : 'Inconclusive — reputation not verified';
      Db.update('Remediation', c.caseId, { reviewOutcome: outcome, updatedAt: Util.now(), updatedBy: 'SYSTEM' });
      History.log(n, EVENT.REMEDIATION_UPDATED, 'reviewOutcome: Pending review', 'reviewOutcome: ' + outcome, { source: 'REMEDIATION', api: c.caseId });
      out.push(n.phone + ': ' + outcome);
    });
    return out;
  },

  list: function () {
    return Db.all('Remediation').sort(function (a, b) { return a.openedAt < b.openedAt ? 1 : -1; });
  }
};
