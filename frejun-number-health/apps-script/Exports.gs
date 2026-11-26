/**
 * Exports.gs — FreJun spam & number-health exports.
 * The server selects rows (filters applied server-side) and logs every export; the browser builds
 * the .xlsx/.csv with phone numbers as text. A CSV copy can be retained in Drive (owner-only) so a
 * previous export can be downloaded again through the app (role-checked), never via a public link.
 */
var SPAM_COLUMNS = [
  ['phone', 'Phone Number'],
  ['repName', 'Assigned Representative'],
  ['assignmentDate', 'Assignment Date'],
  ['truecallerName', 'Truecaller Name'],
  ['_spamStatus', 'Spam Status'],
  ['spamCategory', 'Spam Category'],
  ['firstSpamDetectedAt', 'First Detection Date'],
  ['lastVerifiedAt', 'Last Verified Date'],
  ['answerRate7d', 'Seven-Day Answer Rate (%)'],
  ['answerRatePrev7d', 'Previous Seven-Day Answer Rate (%)'],
  ['connectivityTrend', 'Connectivity Trend'],
  ['healthStatus', 'Health Status'],
  ['remediationStatus', 'Remediation Status'],
  ['portalName', 'Current Portal Name'],
  ['frejunName', 'Current FreJun Name'],
  ['allocationStatus', 'Number Allocation Status'],
  ['remarks', 'Remarks']
];
var HEALTH_COLUMNS = SPAM_COLUMNS.slice(0, 13).concat([
  ['healthScore', 'Overall Health Score'],
  ['reputationHealth', 'Reputation Health'],
  ['connectivityHealth', 'Connectivity Health'],
  ['connectivityScore', 'Connectivity Score'],
  ['answerRateYesterday', 'Daily Answer Rate (yesterday, %)'],
  ['answerRate30d', 'Thirty-Day Answer Rate (%)'],
  ['calls7d', 'Eligible Outbound Attempts (7d)'],
  ['callsPrev7d', 'Eligible Outbound Attempts (prev 7d)'],
  ['riskSignals', 'Risk Signals'],
  ['healthReasons', 'Health Explanation'],
  ['allocationStatus', 'Number Allocation Status'],
  ['frejunNumberId', 'FreJun Number ID'],
  ['remarks', 'Remarks']
]);

var EXPORT_MODES = {
  SPAM_ALL: { label: 'All spam numbers', prefix: 'FreJun_Spam_Numbers_', cols: 'SPAM' },
  SPAM_NEW: { label: 'Newly detected spam (since last export)', prefix: 'FreJun_New_Spam_Numbers_', cols: 'SPAM' },
  SPAM_DECLINING: { label: 'Spam numbers with declining connectivity', prefix: 'FreJun_Spam_Declining_Connectivity_', cols: 'SPAM' },
  UNDER_REVIEW: { label: 'All numbers under review', prefix: 'FreJun_Numbers_Under_Review_', cols: 'HEALTH' },
  HEALTH_REPORT: { label: 'Full number health report', prefix: 'FreJun_Number_Health_Report_', cols: 'HEALTH' }
};
var LEGACY_MODES = { FULL: 'SPAM_ALL', FILTERED: 'SPAM_ALL', NEW_SINCE_LAST: 'SPAM_NEW', MASTER: 'HEALTH_REPORT' };

var Exports = {
  mode: function (m) { m = LEGACY_MODES[m] || m; if (!EXPORT_MODES[m]) throw new Error('Invalid export mode'); return m; },

  verification: function (n) {
    if (!n.lastKnownSpamStatus) return 'NEVER';
    return n.spamStatus !== SPAM.UNKNOWN && n.lastVerifiedAt >= Util.daysAgo(getSettingInt('REPUTATION_FRESH_DAYS') || 2) ? 'FRESH' : 'STALE';
  },

  /**
   * filters: { dateFrom, dateTo (first detection), rep, spamStatus: TRUE|FALSE|UNKNOWN|CLEARED, health,
   *            trend, remediation, verification: FRESH|STALE|NEVER }
   */
  select: function (filters, mode) {
    mode = Exports.mode(mode);
    filters = filters || {};
    var rows = Db.filter('Numbers', Util.inScope);
    if (mode === 'SPAM_ALL' || mode === 'SPAM_NEW' || mode === 'SPAM_DECLINING') rows = rows.filter(function (n) { return n.everSpam === 'TRUE' || Util.isEffectivelySpam(n); });
    if (mode === 'SPAM_NEW') {
      var since = Exports.lastExportAt('SPAM_NEW');
      rows = rows.filter(function (n) { return Util.isEffectivelySpam(n) && n.lastSpamDetectedAt && (!since || n.lastSpamDetectedAt > since); });
    }
    if (mode === 'SPAM_DECLINING') rows = rows.filter(function (n) { return Util.isEffectivelySpam(n) && n.connectivityTrend === 'Declining'; });
    if (mode === 'UNDER_REVIEW') rows = rows.filter(function (n) { return n.healthStatus === 'Under Review'; });
    return rows.filter(function (n) {
      var d = (n.firstSpamDetectedAt || '').slice(0, 10);
      if (filters.dateFrom && (!d || d < filters.dateFrom)) return false;
      if (filters.dateTo && (!d || d > filters.dateTo)) return false;
      if (filters.rep && n.repEmail !== String(filters.rep).toLowerCase()) return false;
      if (filters.spamStatus === 'CLEARED' && !(n.spamStatus === SPAM.FALSE && n.everSpam === 'TRUE')) return false;
      if (['TRUE', 'FALSE', 'UNKNOWN'].indexOf(filters.spamStatus) >= 0 && n.spamStatus !== filters.spamStatus) return false;
      if (filters.health && n.healthStatus !== filters.health) return false;
      if (filters.trend && n.connectivityTrend !== filters.trend) return false;
      if (filters.remediation && n.remediationStatus !== filters.remediation) return false;
      if (filters.verification && Exports.verification(n) !== filters.verification) return false;
      if (filters.allocationStatus && n.allocationStatus !== filters.allocationStatus) return false;
      return true;
    }).sort(function (a, b) { return (b.firstSpamDetectedAt || '') < (a.firstSpamDetectedAt || '') ? -1 : 1; });
  },

  lastExportAt: function (mode) {
    var last = '';
    Db.filter('Exports', function (e) { return (LEGACY_MODES[e.mode] || e.mode) === mode; }).forEach(function (e) { if (e.timestamp > last) last = e.timestamp; });
    return last;
  },

  statusLabel: function (n) {
    if (n.spamStatus === SPAM.UNKNOWN) return 'UNKNOWN (last verified: ' + (n.lastKnownSpamStatus || 'never') + ')';
    if (n.spamStatus === SPAM.FALSE && n.everSpam === 'TRUE') return 'FALSE (cleared ' + (n.spamClearedAt || '').slice(0, 10) + ')';
    return n.spamStatus;
  },

  preview: function (filters, mode) {
    mode = Exports.mode(mode);
    return { count: Exports.select(filters, mode).length, since: mode === 'SPAM_NEW' ? Exports.lastExportAt('SPAM_NEW') : '', label: EXPORT_MODES[mode].label };
  },

  run: function (filters, mode, format, actor) {
    if (['xlsx', 'csv'].indexOf(format) < 0) throw new Error('Format must be xlsx or csv');
    mode = Exports.mode(mode);
    var since = mode === 'SPAM_NEW' ? Exports.lastExportAt('SPAM_NEW') : '';
    var rows = Exports.select(filters || {}, mode);
    var exportedAt = Util.now();
    var cols = EXPORT_MODES[mode].cols === 'HEALTH' ? HEALTH_COLUMNS : SPAM_COLUMNS;
    var headers = cols.map(function (c) { return c[1]; }).concat(['Exported At (IST)']);
    var data = rows.map(function (n) {
      return cols.map(function (c) { return c[0] === '_spamStatus' ? Exports.statusLabel(n) : String(n[c[0]] === undefined ? '' : n[c[0]]); }).concat([exportedAt]);
    });
    var filename = EXPORT_MODES[mode].prefix + Util.today() + '.' + format;
    var f = JSON.stringify(mode === 'SPAM_NEW' ? Object.assign({ since: since || 'first export' }, filters || {}) : (filters || {}));
    var exp = { exportId: Util.uid('X'), timestamp: exportedAt, user: actor, format: format, mode: mode, filters: f, recordCount: String(data.length), filename: filename, fileId: '', retainedUntil: '' };
    var keep = getSettingInt('EXPORT_RETAIN_DAYS');
    if (keep > 0) {
      try {
        exp.fileId = Exports.retain(filename.replace(/\.xlsx$/, '.csv'), headers, data);
        exp.retainedUntil = Util.dateAdd(Util.today(), keep);
      } catch (e) { Jobs.log('EXPORT_RETAIN', 'FAILED', e.message); }
    }
    Db.insert('Exports', exp);
    History.log(null, EVENT.EXPORT, '', filename + ' (' + data.length + ' records)', { actor: actor, api: f });
    return { headers: headers, rows: data, filename: filename, count: data.length, exportedAt: exportedAt, mode: mode, label: EXPORT_MODES[mode].label, filters: f, since: since, retained: !!exp.fileId };
  },

  folder: function () {
    var id = getSetting('EXPORT_FOLDER_ID');
    var folder = null;
    try { folder = id ? DriveApp.getFolderById(id) : null; } catch (e) { folder = null; }
    if (!folder) { folder = DriveApp.createFolder('FreJun Number Health — Exports (restricted)'); setSetting('EXPORT_FOLDER_ID', folder.getId()); }
    return folder;
  },

  csv: function (headers, rows) {
    var q = function (v) { v = String(v === null || v === undefined ? '' : v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return [headers].concat(rows).map(function (r) { return r.map(q).join(','); }).join('\r\n');
  },

  retain: function (name, headers, rows) {
    var file = Exports.folder().createFile(name, Exports.csv(headers, rows), 'text/csv');
    return file.getId();
  },

  /** Re-download a retained export (rows rebuilt from the stored CSV). */
  download: function (exportId) {
    var e = Db.get('Exports', exportId);
    if (!e || !e.fileId) throw new Error('This export was not retained');
    if (e.retainedUntil && e.retainedUntil < Util.today()) throw new Error('This export is past its retention date');
    var text = DriveApp.getFileById(e.fileId).getBlob().getDataAsString();
    var all = Utilities.parseCsv(text);
    return { headers: all[0], rows: all.slice(1), filename: e.filename, count: all.length - 1, exportedAt: e.timestamp, mode: e.mode, filters: e.filters };
  },

  purgeExpired: function () {
    var today = Util.today(), n = 0;
    Db.filter('Exports', function (e) { return e.fileId && e.retainedUntil && e.retainedUntil < today; }).forEach(function (e) {
      try { DriveApp.getFileById(e.fileId).setTrashed(true); } catch (err) { /* already gone */ }
      Db.update('Exports', e.exportId, { fileId: '' });
      n++;
    });
    return n;
  },

  history: function () {
    return Db.all('Exports').sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : -1; }).slice(0, 200);
  }
};
