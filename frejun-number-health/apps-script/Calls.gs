/**
 * Calls.gs — number-level call metrics from FreJun call logs (+ optional webhooks).
 *
 * Source of truth: GET /api/v2/integrations/calls/ (paginated, date range "DD/MM/YY HH:MM:SS").
 * Each call record carries `virtual_number`, so every call is attributed to the number it was
 * dialled from — never inferred from the representative. FreJun's call-analytics endpoint is
 * per user only, so it is NOT used for number-level metrics.
 *
 * Idempotency: a day is always recomputed from the complete set of that day's calls, de-duplicated
 * by call_id, and its DailyStats rows are overwritten. Re-running never double counts, and late
 * status changes are picked up. Webhook events (if enabled) are de-duplicated by call_id and only
 * used for a day the API could not provide.
 *
 * Status mapping (STATUS_MAP setting, editable):
 *   ANSWERED   answered, ongoing..                      -> eligible, answered
 *   NO_ANSWER  not-answered, user-not-answered          -> eligible
 *   BUSY       user-busy, busy                          -> eligible
 *   FAILED     not_available, not-reachable, ...        -> eligible (carrier/network failure)
 *   EXCLUDED_PLATFORM  not-initiated (FreJun-side failure)          -> not eligible
 *   EXCLUDED_BLOCKED   blocked, DND, DNCR (compliance block)        -> not eligible
 *   EXCLUDED_IN_PROGRESS call-initiating...                         -> not eligible
 *   anything else -> excluded and reported as "unmapped" so an admin can map it.
 * Answer rate = answered / eligible outbound attempts x 100.
 */
var Calls = {
  statusMap: function () {
    var m = Util.safeJson(getSetting('STATUS_MAP'), {});
    var out = {};
    Object.keys(m).forEach(function (k) { out[String(k).toLowerCase().trim()] = m[k]; });
    return out;
  },

  direction: function (callType) {
    var t = String(callType || '').toLowerCase();
    var has = function (key) { return getSettingList(key).some(function (v) { return v && t.indexOf(v.toLowerCase()) >= 0; }); };
    if (has('OUTBOUND_CALL_TYPES')) return 'OUT';
    if (has('INBOUND_CALL_TYPES')) return 'IN';
    return 'UNKNOWN';
  },

  /** Normalise a FreJun call-log record or webhook payload. */
  normalise: function (r, source) {
    var dur = Number(r.call_duration !== undefined ? r.call_duration : r.duration);
    if (isNaN(dur)) dur = 0;
    // Webhook durations are documented in milliseconds; call-log unit is configurable.
    var ms = source === 'WEBHOOK' || getSetting('CALL_DURATION_UNIT') === 'milliseconds';
    var status = String(r.status || r.call_status || '').toLowerCase().trim();
    var answeredHint = !!r.answer_time;
    return {
      callId: String(r.call_id || r.id || ''),
      vn: String(r.virtual_number || ''),
      status: status,
      dir: Calls.direction(r.call_type),
      start: String(r.call_start_time || r.start_time || ''),
      durationSec: ms ? Math.round(dur / 1000) : Math.round(dur),
      contact: String(r.candidate_number || ''),
      creator: String(r.creator || r.call_creator || '').toLowerCase(),
      answeredHint: answeredHint
    };
  },

  category: function (c, map) {
    if (map[c.status]) return map[c.status];
    if (c.answeredHint) return 'ANSWERED';
    return 'UNMAPPED';
  },

  /** Fetch every call for one IST day, all pages, de-duplicated by call_id. */
  fetchDay: function (ymd) {
    var d = Util.parse(ymd);
    var day = Util.fmt(d, 'dd/MM/yy');
    var size = getSettingInt('FREJUN_PAGE_SIZE') || 100;
    var byId = {}, page = 1, reported = null, guard = 0;
    while (guard++ < 500) {
      var path = '/integrations/calls/?date=' + encodeURIComponent(day + ' 00:00:00') + '&date_end=' + encodeURIComponent(day + ' 23:59:59') + '&page=' + page + '&page_size=' + size;
      var r = FreJun.request('get', path);
      if (!r.ok) return { ok: false, error: r.error };
      var data = r.json && r.json.data;
      var results = data && Array.isArray(data.results) ? data.results : (Array.isArray(data) ? data : null);
      if (!results) return { ok: false, error: 'Unexpected call-log response shape: ' + Util.truncate(r.raw, 200) };
      if (data.count !== undefined) reported = data.count;
      results.forEach(function (raw) {
        var c = Calls.normalise(raw, 'API');
        if (c.callId) byId[c.callId] = c;
      });
      if (!results.length || !data.next) break;
      page++;
    }
    var calls = Object.keys(byId).map(function (k) { return byId[k]; });
    return { ok: true, calls: calls, reported: reported, pages: page };
  },

  /** Aggregate normalised calls into per-number stats for a day. */
  aggregate: function (calls) {
    var map = Calls.statusMap();
    var phoneIndex = {};
    Db.all('Numbers').forEach(function (n) { phoneIndex[n.phone] = n; });
    var minConn = getSettingInt('CONNECTED_MIN_SECONDS');
    var per = {}, unmatched = { calls: 0, numbers: {} }, unmapped = {};
    calls.forEach(function (c) {
      var np = c.vn ? Util.normalisePhone(c.vn) : { ok: false };
      var n = np.ok ? phoneIndex[np.phone] : null;
      if (!n) { unmatched.calls++; unmatched.numbers[c.vn || '(blank)'] = 1; return; }
      var s = per[n.id] || (per[n.id] = { numberId: n.id, phone: n.phone, outbound: 0, eligible: 0, answered: 0, connected: 0, notAnswered: 0, busy: 0, failed: 0, excluded: 0, inbound: 0, durationSec: 0, answeredDurationSec: 0, contacts: {}, callers: {}, unmapped: {} });
      if (c.dir === 'IN') { s.inbound++; return; }
      if (c.dir === 'UNKNOWN') { s.excluded++; s.unmapped['call_type:' + 'unknown'] = (s.unmapped['call_type:unknown'] || 0) + 1; return; }
      s.outbound++;
      s.durationSec += c.durationSec;
      if (c.contact) s.contacts[c.contact] = 1;
      if (c.creator) s.callers[c.creator] = (s.callers[c.creator] || 0) + 1;
      var cat = Calls.category(c, map);
      if (cat === 'ANSWERED') { s.eligible++; s.answered++; s.answeredDurationSec += c.durationSec; if (c.durationSec >= minConn) s.connected++; }
      else if (cat === 'NO_ANSWER') { s.eligible++; s.notAnswered++; }
      else if (cat === 'BUSY') { s.eligible++; s.busy++; }
      else if (cat === 'FAILED') { s.eligible++; s.failed++; }
      else { s.excluded++; if (cat === 'UNMAPPED') { s.unmapped[c.status || '(blank)'] = (s.unmapped[c.status || '(blank)'] || 0) + 1; unmapped[c.status || '(blank)'] = 1; } }
    });
    return { per: per, unmatched: unmatched, unmapped: Object.keys(unmapped) };
  },

  /** Overwrite DailyStats for a day (idempotent). */
  writeDay: function (ymd, agg, source, complete) {
    var now = Util.now();
    var seen = {};
    Object.keys(agg.per).forEach(function (id) {
      var s = agg.per[id];
      var top = Object.keys(s.callers).sort(function (a, b) { return s.callers[b] - s.callers[a]; })[0] || '';
      Db.upsert('DailyStats', {
        key: ymd + '|' + id, date: ymd, numberId: id, phone: s.phone, source: source,
        outbound: s.outbound, eligible: s.eligible, answered: s.answered, connected: s.connected, notAnswered: s.notAnswered,
        busy: s.busy, failed: s.failed, excluded: s.excluded, inbound: s.inbound, durationSec: s.durationSec,
        answeredDurationSec: s.answeredDurationSec, uniqueContacts: Object.keys(s.contacts).length, topCaller: top,
        unmapped: Object.keys(s.unmapped).length ? JSON.stringify(s.unmapped) : '', complete: complete ? 'TRUE' : 'FALSE', computedAt: now
      });
      seen[id] = 1;
    });
    // Numbers that had rows for this day but no calls in the fresh data: zero them (never leave stale counts).
    Db.filter('DailyStats', function (r) { return r.date === ymd && !seen[r.numberId] && r.numberId !== '_UNMATCHED'; }).forEach(function (r) {
      Db.update('DailyStats', r.key, { source: source, outbound: 0, eligible: 0, answered: 0, connected: 0, notAnswered: 0, busy: 0, failed: 0, excluded: 0, inbound: 0, durationSec: 0, answeredDurationSec: 0, uniqueContacts: 0, topCaller: '', unmapped: '', complete: complete ? 'TRUE' : 'FALSE', computedAt: now });
    });
    Db.upsert('DailyStats', {
      key: ymd + '|_UNMATCHED', date: ymd, numberId: '_UNMATCHED', phone: Object.keys(agg.unmatched.numbers).slice(0, 20).join(' '), source: source,
      outbound: agg.unmatched.calls, eligible: 0, answered: 0, connected: 0, notAnswered: 0, busy: 0, failed: 0, excluded: 0, inbound: 0,
      durationSec: 0, answeredDurationSec: 0, uniqueContacts: 0, topCaller: '', unmapped: agg.unmapped.join(','), complete: complete ? 'TRUE' : 'FALSE', computedAt: now
    });
  },

  dayStatus: function (ymd) {
    var r = Db.find('DailyStats', function (x) { return x.key === ymd + '|_UNMATCHED'; });
    return r ? { source: r.source, complete: r.complete === 'TRUE', computedAt: r.computedAt } : null;
  },

  recomputeDay: function (ymd, complete) {
    var f = Calls.fetchDay(ymd);
    if (!f.ok) return f;
    var agg = Calls.aggregate(f.calls);
    Calls.writeDay(ymd, agg, 'API', complete);
    return { ok: true, date: ymd, calls: f.calls.length, reported: f.reported, unmatched: agg.unmatched.calls, unmapped: agg.unmapped };
  },

  /**
   * Hourly: today (partial), yesterday once it is over, and backfill up to 3 older days per run.
   * Incremental: completed days are never fetched again.
   */
  sync: function () {
    if (!FreJun.configured() || !getSettingBool('CALLS_SYNC_ENABLED')) return { status: 'NOT_CONFIGURED' };
    var today = Util.today(), out = { status: 'OK', days: [] , errors: [] };
    var todo = [{ d: today, complete: false }];
    var y = Util.dateAdd(today, -1);
    var ys = Calls.dayStatus(y);
    if (!ys || !ys.complete || ys.source !== 'API') todo.push({ d: y, complete: true });
    var back = getSettingInt('CALL_BACKFILL_DAYS') || 0, added = 0;
    for (var i = 2; i <= back && added < 3; i++) {
      var d = Util.dateAdd(today, -i), st = Calls.dayStatus(d);
      if (!st || !st.complete || st.source !== 'API') { todo.push({ d: d, complete: true }); added++; }
    }
    todo.forEach(function (t) {
      var r = Calls.recomputeDay(t.d, t.complete);
      if (r.ok) out.days.push(r);
      else {
        out.errors.push(t.d + ': ' + r.error);
        if (getSettingBool('WEBHOOK_ENABLED')) Calls.fromInbox(t.d); // fallback for days the API could not provide
      }
    });
    if (out.errors.length) out.status = out.days.length ? 'PARTIAL' : 'FAILED';
    var props = PropertiesService.getScriptProperties();
    if (out.status === 'FAILED') {
      var fails = parseInt(props.getProperty('CALLS_SYNC_FAILS') || '0', 10) + 1;
      props.setProperty('CALLS_SYNC_FAILS', String(fails));
      if (fails === 3) Slack.failure({ platform: 'FreJun', operation: 'Call-log sync (3 consecutive failures)', error: out.errors.join('\n'), retries: fails });
    } else props.setProperty('CALLS_SYNC_FAILS', '0');
    props.setProperty('CALLS_LAST_SYNC', Util.now());
    Jobs.log('CALLS_SYNC', out.status, JSON.stringify({ days: out.days.map(function (d) { return d.date + ':' + d.calls; }), errors: out.errors }));
    return out;
  },

  /** Webhook fallback: rebuild a day from inbox events (latest event per call_id wins). */
  fromInbox: function (ymd) {
    var day = Util.parse(ymd);
    var byId = {};
    Db.filter('WebhookInbox', function (r) { return r.receivedAt.slice(0, 10) === ymd; }).forEach(function (r) {
      var c = Calls.normalise({ call_id: r.callId, virtual_number: r.virtualNumber, call_status: r.status, call_type: r.callType, start_time: r.startTime, duration: r.durationMs, answer_time: r.answerTime, candidate_number: r.candidate, call_creator: r.creator }, 'WEBHOOK');
      if (c.callId) byId[c.callId] = c;
    });
    var calls = Object.keys(byId).map(function (k) { return byId[k]; });
    if (!calls.length || !day) return { ok: false, error: 'No webhook events for ' + ymd };
    var st = Calls.dayStatus(ymd);
    if (st && st.source === 'API') return { ok: false, error: 'API data already present' };
    Calls.writeDay(ymd, Calls.aggregate(calls), 'WEBHOOK', false);
    return { ok: true, calls: calls.length };
  },

  prune: function () {
    var keepFrom = Util.dateAdd(Util.today(), -(getSettingInt('STATS_RETENTION_DAYS') || 180));
    var all = Db.all('DailyStats');
    var keep = all.filter(function (r) { return r.date >= keepFrom; });
    if (keep.length !== all.length) Db.replaceAll('DailyStats', keep);
    var inboxFrom = Util.dateAdd(Util.today(), -3);
    var inbox = Db.all('WebhookInbox');
    var keepIn = inbox.filter(function (r) { return r.receivedAt.slice(0, 10) >= inboxFrom; });
    if (keepIn.length !== inbox.length) Db.replaceAll('WebhookInbox', keepIn);
    return { statsRemoved: all.length - keep.length, inboxRemoved: inbox.length - keepIn.length };
  },

  /* ---------- metrics (read side) ---------- */

  /** Sum DailyStats for one number over [from, to] (inclusive, yyyy-MM-dd). */
  sumWindow: function (rows, from, to) {
    var t = { eligible: 0, answered: 0, connected: 0, notAnswered: 0, busy: 0, failed: 0, outbound: 0, excluded: 0, inbound: 0, durationSec: 0, answeredDurationSec: 0, uniqueContactDays: 0, days: 0 };
    rows.forEach(function (r) {
      if (r.date < from || r.date > to) return;
      ['eligible', 'answered', 'connected', 'notAnswered', 'busy', 'failed', 'outbound', 'excluded', 'inbound', 'durationSec', 'answeredDurationSec'].forEach(function (k) { t[k] += Number(r[k] || 0); });
      t.uniqueContactDays += Number(r.uniqueContacts || 0);
      t.days++;
    });
    t.answerRate = Util.pct(t.answered, t.eligible);
    t.connectRate = Util.pct(t.connected, t.eligible);
    t.failedPct = Util.pct(t.failed, t.eligible);
    t.unanswered = t.notAnswered + t.busy;
    t.avgDurationSec = t.answered ? Math.round(t.answeredDurationSec / t.answered) : null;
    return t;
  },

  /** All windows for every number: { numberId: metrics }. Windows use completed days (yesterday backwards). */
  metricsAll: function () {
    var today = Util.today(), y = Util.dateAdd(today, -1);
    var byNum = {};
    Db.all('DailyStats').forEach(function (r) { if (r.numberId !== '_UNMATCHED') (byNum[r.numberId] = byNum[r.numberId] || []).push(r); });
    var out = {};
    Object.keys(byNum).forEach(function (id) {
      var rows = byNum[id];
      out[id] = {
        today: Calls.sumWindow(rows, today, today),
        yesterday: Calls.sumWindow(rows, y, y),
        cur7: Calls.sumWindow(rows, Util.dateAdd(today, -7), y),
        prev7: Calls.sumWindow(rows, Util.dateAdd(today, -14), Util.dateAdd(today, -8)),
        prior7: Calls.sumWindow(rows, Util.dateAdd(today, -21), Util.dateAdd(today, -15)),
        d30: Calls.sumWindow(rows, Util.dateAdd(today, -30), y)
      };
    });
    return out;
  },

  dataQuality: function () {
    var since = Util.dateAdd(Util.today(), -6); // 7 days including today
    var um = Db.filter('DailyStats', function (r) { return r.numberId === '_UNMATCHED' && r.date >= since; });
    var unmapped = {};
    um.forEach(function (r) { String(r.unmapped || '').split(',').filter(String).forEach(function (s) { unmapped[s] = 1; }); });
    return {
      unmatchedCalls7d: um.reduce(function (a, r) { return a + Number(r.outbound || 0); }, 0),
      unmatchedSample: um.map(function (r) { return r.phone; }).join(' ').split(' ').filter(String).slice(0, 10),
      unmappedStatuses: Object.keys(unmapped),
      lastSync: PropertiesService.getScriptProperties().getProperty('CALLS_LAST_SYNC') || '',
      daysWithData: um.length,
      sources: um.map(function (r) { return r.date + ':' + r.source; })
    };
  }
};

/**
 * FreJun webhook receiver (deploy a second web-app deployment with access "Anyone" for this).
 * Apps Script cannot read request headers, so FreJun's frejun-signature header cannot be checked here;
 * instead the callback URL carries a secret token (?token=...). Events only land in an inbox; API
 * polling stays the source of truth, so a forged event can never overwrite API-sourced metrics.
 */
function doPost(e) {
  var reply = function (txt) { return ContentService.createTextOutput(txt).setMimeType(ContentService.MimeType.TEXT); };
  try {
    var token = getSecret('WEBHOOK_TOKEN');
    if (!getSettingBool('WEBHOOK_ENABLED') || !token || !e || !e.parameter || e.parameter.token !== token) return reply('ignored');
    var body = Util.safeJson(e.postData && e.postData.contents, null);
    if (!body) return reply('bad payload');
    var p = body.data && typeof body.data === 'object' ? body.data : body;
    if (!p.call_id) return reply('no call_id');
    var lock = LockService.getDocumentLock();
    if (!lock.tryLock(10000)) return reply('busy');
    var sh = Db.sheet('WebhookInbox');
    var row = [Util.uid('W'), Util.now(), String(body.event || p.event || ''), String(p.call_id), String(p.virtual_number || ''), String(p.call_status || p.status || ''),
      String(p.call_type || ''), String(p.start_time || ''), String(p.duration || ''), String(p.answer_time || ''), String(p.call_creator || '').toLowerCase(), String(p.candidate_number || '')];
    var r = sh.getLastRow() + 1;
    try { sh.getRange(r, 1, 1, row.length).setNumberFormat('@').setValues([row]); } finally { lock.releaseLock(); }
    return reply('ok');
  } catch (err) {
    console.error('webhook error: ' + err.message);
    return reply('error');
  }
}
