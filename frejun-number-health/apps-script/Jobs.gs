/**
 * Jobs.gs — setup, scheduled jobs, backups and run logging.
 *
 * Triggers (installed by setup() / Integration Settings):
 *   hourlyJob  every hour  — FreJun sync, opens the daily cycle at MONITOR_HOUR, reminders,
 *                            closes the cycle at CHECK_CUTOFF_HOUR, daily backup at BACKUP_HOUR
 *   queueJob   every 10 min — retries queued operations with exponential backoff
 * Schedule changes only need a Settings edit — triggers never need re-creating.
 */

/** Run once from the Apps Script editor after pasting the code. Safe to re-run. */
function setup() {
  var ss = SpreadsheetApp.getActive();
  Object.keys(SCHEMA).forEach(function (tab) {
    var sh = ss.getSheetByName(tab);
    var headers = SCHEMA[tab].map(function (c) { return c[1]; });
    if (!sh) {
      var blank = ss.getSheets().filter(function (s) { return s.getLastRow() === 0 && /^(Sheet1|Sheet 1)$/.test(s.getName()); })[0];
      sh = blank ? blank.setName(tab) : ss.insertSheet(tab);
    }
    if (sh.getMaxColumns() < headers.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length - sh.getMaxColumns());
    sh.getRange(1, 1, sh.getMaxRows(), headers.length).setNumberFormat('@');
    var current = sh.getLastRow() >= 1 ? sh.getRange(1, 1, 1, headers.length).getValues()[0] : [];
    var used = current.filter(String);
    var isPrefix = used.every(function (h, i) { return h === headers[i]; });
    if (current.join('|') !== headers.join('|')) {
      if (sh.getLastRow() > 1 && used.length && !isPrefix) {
        throw new Error('Tab "' + tab + '" has data with different headers. Fix or rename the tab before running setup().');
      }
      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#EEF0FF');
    }
    sh.setFrozenRows(1);
  });
  Db.reset();
  DEFAULT_SETTINGS.forEach(function (s) { if (!Db.get('Settings', s[0])) Db.insert('Settings', { key: s[0], value: s[1], description: s[2] }); });
  var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (me && !Db.get('Users', me)) Db.insert('Users', { email: me, role: 'ADMIN', active: 'TRUE', addedBy: 'setup', addedAt: Util.now() });
  installTriggers();
  Jobs.log('SETUP', 'OK', 'Setup complete (v' + APP.VERSION + '), admin ' + me);
  return 'Setup complete. Admin: ' + me + '. Now deploy as a web app (Deploy > New deployment > Web app).';
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['hourlyJob', 'queueJob'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('hourlyJob').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('queueJob').timeBased().everyMinutes(10).create();
  return ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
}

function hourlyJob() {
  var errors = [];
  withLock(function () {
    var h = Util.hourIST();
    var today = Util.today();

    try { if (FreJun.configured()) FreJun.sync('SYSTEM'); } catch (e) { errors.push('FreJun sync: ' + e.message); }
    try { if (FreJun.configured()) Calls.sync(); } catch (e) { errors.push('Call-log sync: ' + e.message); }
    try { Truecaller.hourly(); } catch (e) { errors.push('Truecaller API: ' + e.message); }
    try { Diagnose.run('SYSTEM'); } catch (e) { errors.push('Diagnose: ' + e.message); }
    try { Health.computeAll('SYSTEM'); } catch (e) { errors.push('Health: ' + e.message); }

    try {
      // Close any stale cycle from a previous day first.
      Db.filter('Cycles', function (c) { return c.status === 'OPEN' && c.cycleId < today; })
        .forEach(function (c) { Monitoring.finaliseCycle(c.cycleId, 'SYSTEM'); });

      var openH = getSettingInt('MONITOR_HOUR'), cutH = getSettingInt('CHECK_CUTOFF_HOUR');
      var cycle = Db.get('Cycles', today);
      if (!cycle && h >= openH && h < cutH) cycle = Monitoring.openCycle('SYSTEM');
      if (cycle && cycle.status === 'OPEN') {
        var sent = String(cycle.remindersSent || '').split(',').filter(String);
        if (h >= cutH) {
          Monitoring.finaliseCycle(today, 'SYSTEM');
        } else if (getSettingList('REMINDER_HOURS').indexOf(String(h)) >= 0 && sent.indexOf(String(h)) < 0 &&
                   parseInt(cycle.verified || '0', 10) < parseInt(cycle.total || '0', 10)) {
          Slack.checkOpen(cycle, true);
          sent.push(String(h));
          Db.update('Cycles', today, { remindersSent: sent.join(',') });
        }
      }
    } catch (e) { errors.push('Monitoring: ' + e.message); }

    try {
      var props = PropertiesService.getScriptProperties();
      if (h === getSettingInt('BACKUP_HOUR') && props.getProperty('LAST_BACKUP') !== today) {
        Jobs.backup();
        props.setProperty('LAST_BACKUP', today);
        Remediation.reviewDue();
        Exports.purgeExpired();
        var docLock = LockService.getDocumentLock(); // webhook receiver appends under this lock
        docLock.waitLock(20000);
        try { Calls.prune(); } finally { docLock.releaseLock(); }
      }
    } catch (e) { errors.push('Backup: ' + e.message); }

    try { Pool.releaseDue(); } catch (e) { errors.push('Pool release: ' + e.message); }

    try { Queue.processDue(); } catch (e) { errors.push('Queue: ' + e.message); }

    if (errors.length) {
      Jobs.log('HOURLY', 'FAILED', errors.join(' || '));
      Slack.failure({ platform: 'Scheduler', operation: 'hourlyJob', error: errors.join('\n'), retries: 0 });
    }
  });
}

function queueJob() {
  withLock(function () {
    var stats = Queue.processDue();
    var awaiting = Db.filter('Queue', function (q) { return q.status === 'AWAITING_CONFIRMATION'; }).length;
    if (awaiting && FreJun.configured()) FreJun.sync('SYSTEM');
    if (stats.attempted) Jobs.log('QUEUE', 'OK', JSON.stringify(stats));
  });
}

var Jobs = {
  /** After a user action: send queued FreJun/Slack ops now and confirm by read-back, instead of waiting for the trigger. */
  flush: function (actor) {
    try {
      var due = Db.filter('Queue', function (q) { return q.status === 'PENDING' && (!q.nextAttemptAt || q.nextAttemptAt <= Util.now()); }).length;
      if (!due) return;
      Queue.processDue();
      if (FreJun.configured() && Db.filter('Queue', function (q) { return q.status === 'AWAITING_CONFIRMATION'; }).length) FreJun.sync(actor);
    } catch (e) { Jobs.log('FLUSH', 'FAILED', e.message); }
  },

  log: function (job, status, details) {
    try {
      Db.insert('RunLog', { runId: Util.uid('R'), job: job, startedAt: Util.now(), finishedAt: Util.now(), status: status, details: Util.truncate(details, 2000) });
    } catch (e) { console.error('RunLog write failed: ' + e.message); }
  },

  /** Daily copy of the whole Sheet into a Drive folder; keeps the newest BACKUP_KEEP copies. */
  backup: function () {
    var ss = SpreadsheetApp.getActive();
    var folderId = getSetting('BACKUP_FOLDER_ID');
    var folder;
    try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
    if (!folder) {
      folder = DriveApp.createFolder('Number Health — Backups');
      setSetting('BACKUP_FOLDER_ID', folder.getId());
    }
    DriveApp.getFileById(ss.getId()).makeCopy('NHMS backup ' + Util.fmt(new Date(), 'yyyy-MM-dd HHmm'), folder);
    var files = [];
    var it = folder.getFiles();
    while (it.hasNext()) files.push(it.next());
    files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    var keep = getSettingInt('BACKUP_KEEP') || 14;
    files.slice(keep).forEach(function (f) { f.setTrashed(true); }); // trashed, recoverable for 30 days
    Jobs.log('BACKUP', 'OK', 'Backup saved; ' + Math.min(files.length, keep) + ' kept');
  },

  recentRuns: function (limit) {
    return Db.all('RunLog').sort(function (a, b) { return a.startedAt < b.startedAt ? 1 : -1; }).slice(0, limit || 30);
  }
};
