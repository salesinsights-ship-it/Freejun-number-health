/**
 * History.gs — append-only audit log. Nothing here is ever updated or deleted.
 */
var EVENT = {
  REGISTERED: 'REGISTERED',
  PLATFORM_MAPPED: 'PLATFORM_MAPPED',
  REP_ASSIGNED: 'REP_ASSIGNED',
  REP_REASSIGNED: 'REP_REASSIGNED',
  REP_UNASSIGNED: 'REP_UNASSIGNED',
  ALLOCATION_STATUS_CHANGED: 'ALLOCATION_STATUS_CHANGED',
  PORTAL_NAME_CHANGED: 'PORTAL_NAME_CHANGED',
  FREJUN_NAME_OBSERVED: 'FREJUN_NAME_OBSERVED',
  SUPERDASH_NAME_CHANGED: 'SUPERDASH_NAME_CHANGED',
  TRUECALLER_NAME_CHANGED: 'TRUECALLER_NAME_CHANGED',
  SPAM_STATUS_CHANGED: 'SPAM_STATUS_CHANGED',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  FREJUN_RENAME_QUEUED: 'FREJUN_RENAME_QUEUED',
  FREJUN_RENAME_ATTEMPT: 'FREJUN_RENAME_ATTEMPT',
  FREJUN_RENAME_CONFIRMED: 'FREJUN_RENAME_CONFIRMED',
  FREJUN_RENAME_FAILED: 'FREJUN_RENAME_FAILED',
  FREJUN_ASSIGNMENT_MISMATCH: 'FREJUN_ASSIGNMENT_MISMATCH',
  RETRY: 'RETRY',
  MANUAL_OVERRIDE: 'MANUAL_OVERRIDE',
  REMEDIATION_UPDATED: 'REMEDIATION_UPDATED',
  EXPORT: 'EXPORT',
  FREJUN_ASSIGN_QUEUED: 'FREJUN_ASSIGN_QUEUED',
  FREJUN_ASSIGN_ATTEMPT: 'FREJUN_ASSIGN_ATTEMPT',
  FREJUN_ASSIGN_CONFIRMED: 'FREJUN_ASSIGN_CONFIRMED',
  FREJUN_ASSIGN_FAILED: 'FREJUN_ASSIGN_FAILED',
  QUARANTINED: 'QUARANTINED',
  RETURNED_TO_POOL: 'RETURNED_TO_POOL',
  NUMBER_SWAPPED: 'NUMBER_SWAPPED',
  HEALTH_STATUS_CHANGED: 'HEALTH_STATUS_CHANGED',
  CONNECTIVITY_ALERT: 'CONNECTIVITY_ALERT',
  REMEDIATION_CASE_OPENED: 'REMEDIATION_CASE_OPENED',
  CONNECTIVITY_DIAGNOSIS: 'CONNECTIVITY_DIAGNOSIS',
  AUTO_SWAP_PAUSED: 'AUTO_SWAP_PAUSED',
  REP_NOTIFIED: 'REP_NOTIFIED'
};

var History = {
  log: function (n, eventType, prev, next, opts) {
    opts = opts || {};
    Db.insert('History', [{
      eventId: Util.uid('E'),
      timestamp: Util.now(),
      numberId: n ? n.id : '',
      phone: n ? n.phone : '',
      eventType: eventType,
      previousValue: History._v(prev),
      newValue: History._v(next),
      source: opts.source || 'APP',
      apiResponse: Util.truncate(opts.api || '', 1000),
      actionStatus: opts.status || 'SUCCESS',
      actor: actorOrSystem(opts.actor)
    }]);
  },
  _v: function (v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'object' ? JSON.stringify(v) : String(v);
  },
  forNumber: function (numberId, limit) {
    var rows = Db.filter('History', function (h) { return h.numberId === numberId; });
    rows.sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : -1; });
    return rows.slice(0, limit || 300);
  }
};
