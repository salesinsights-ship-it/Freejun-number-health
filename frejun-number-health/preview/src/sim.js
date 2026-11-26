/* ===== Simulated FreJun account, Truecaller "truth" and Slack (DEMO ONLY) ===== */
var SIM = (function () {
  var REPS = [['rahul@suraasa.com', 'Rahul', 'Sharma'], ['priya@suraasa.com', 'Priya', 'Rao'], ['amit@suraasa.com', 'Amit', 'Verma'], ['neha@suraasa.com', 'Neha', 'Kapoor'], ['vikram@suraasa.com', 'Vikram', 'Singh'], ['sana@suraasa.com', 'Sana', 'Khan']];
  var users = REPS.map(function (r, i) { return { user_id: 'u' + i, first_name: r[1], last_name: r[2], email: r[0] }; });
  var vns = {}, order = [];
  for (var i = 0; i < 24; i++) {
    var id = 'vn' + i;
    vns[id] = { name: 'Sales Line ' + (i + 1), number: '98110' + String(10000 + i * 37).slice(-5), country_code: '+91', virtual_number_id: id, outbound_user_ids: i < 18 ? ['u' + (i % 6)] : [], inbound_user_id: null, created_at: '2026-0' + (1 + i % 9) + '-1' + (i % 9) };
    order.push(id);
  }
  // Truecaller "truth": what the Truecaller app would show. dayFrom = first day (yyyy-mm-dd) the label applies.
  var tc = {};
  order.forEach(function (id, i) { tc[vns[id].number] = { events: [{ from: '2000-01-01', spam: false, name: 'Suraasa', category: '' }] }; });
  function label(i, from, spam, name, cat) { tc[vns['vn' + i].number].events.push({ from: from, spam: spam, name: name, category: cat || '' }); }
  label(11, '2026-11-20', true, 'Teacher Jobs', 'Telemarketing');
  label(15, '2026-11-22', true, 'Edu Calls', 'Telemarketing');
  label(20, '2026-11-23', true, 'Spam Risk', 'Sales');
  label(13, '2026-11-23', true, 'Admission Offers', 'Telemarketing'); // spam drives a sharp connectivity drop
  label(3, '2026-11-25', true, 'Course Offers', 'Telemarketing');   // becomes spam tomorrow
  label(15, '2026-11-27', false, 'Suraasa', '');                    // clears in 3 days
  function tcOn(number, ymd) {
    var t = tc[number]; if (!t) return null;
    var ev = t.events.filter(function (e) { return e.from <= ymd; }).sort(function (a, b) { return a.from < b.from ? -1 : 1; });
    return ev[ev.length - 1];
  }
  function ymdOf(ms) { return new RealDate(ms + 330 * 60000).toISOString().slice(0, 10); }
  function hourOf(ms) { return new RealDate(ms + 330 * 60000).getUTCHours(); }

  // Deterministic pseudo-random per (number, day).
  function rnd(seed) { var x = Math.sin(seed) * 10000; return x - Math.floor(x); }
  function seedOf(str) { var h = 0; for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return h; }
  var ownerHistory = {}; // vnId -> {ymd: userId} snapshot when calls generated
  var cache = {};
  function callsFor(ymd) {
    var today = ymdOf(DEMO.now);
    var key = ymd + (ymd === today ? '@' + hourOf(DEMO.now) : '');
    if (cache[key]) return cache[key];
    var list = [], dayIdx = Math.round((RealDate.parse(ymd + 'T12:00:00+05:30') - RealDate.parse('2026-11-24T12:00:00+05:30')) / 86400000);
    var hourFrac = ymd < today ? 1 : ymd > today ? 0 : Math.max(0, Math.min(1, (hourOf(DEMO.now) - 9) / 10));
    order.forEach(function (id, i) {
      var v = vns[id];
      var owner = ymd < today && ownerHistory[id] && ownerHistory[id][ymd] !== undefined ? ownerHistory[id][ymd] : (v.outbound_user_ids[0] || '');
      if (ymd < today) { ownerHistory[id] = ownerHistory[id] || {}; ownerHistory[id][ymd] = owner; }
      if (!owner) return; // nobody can dial from it
      var t = tcOn(v.number, ymd);
      var base = 0.30 + (i % 7) * 0.035;
      if (i === 7) base = dayIdx >= -7 ? 0.18 : dayIdx >= -14 ? 0.26 : 0.36;  // slow multi-week decline, no Truecaller label
      var failShare = 0.06;
      if (i === 5) { base = dayIdx >= -1 ? 0.05 : 0.36; if (dayIdx >= -1) failShare = 0.45; } // sharp drop from carrier failures, NOT spam
      var rate = t && t.spam ? base * 0.35 : base;
      var n = Math.round((38 + (i % 5) * 6 + rnd(seedOf(id + ymd)) * 8) * hourFrac);
      if (i === 9) n = Math.round(4 * hourFrac); // low activity
      var userEmail = users[+owner.slice(1)].email;
      for (var k = 0; k < n; k++) {
        var r = rnd(seedOf(id + ymd + k));
        var st = r < rate ? 'answered' : r < rate + failShare ? 'not_available' : r < rate + 0.08 ? 'user-busy' : r > 0.985 ? 'not-initiated' : 'not-answered';
        list.push({ id: list.length + 1, call_id: id + '-' + ymd + '-' + k, virtual_number: '+91' + v.number, call_type: 'outbound', status: st, call_duration: st === 'answered' ? (r * 1000 % 7 < 1 ? 6 : 35 + Math.round(r * 997) % 240) : 0, candidate_number: '+9170' + (i * 1000 + (k % 60)), creator: userEmail, call_start_time: ymd + ' ' + __pad(9 + (k % 10)) + ':00:00' });
      }
    });
    cache[key] = list;
    return list;
  }

  function q(url, name) { var m = url.match(new RegExp('[?&]' + name + '=([^&]*)')); return m ? decodeURIComponent(m[1]) : null; }
  function handle(url, o) {
    if (url.indexOf('https://tc-partner.demo/') === 0) {
      if ((o.headers || {}).Authorization !== 'Bearer demo_truecaller_key') return { code: 401, body: { error: 'invalid key' } };
      var num = (q(url, 'number') || '').replace(/^\+91/, '');
      var t = tcOn(num, ymdOf(DEMO.now));
      if (!t) return { code: 200, body: { data: { spam: false, name: null, spamType: null } } };
      return { code: 200, body: { data: { spam: t.spam, name: t.name, spamType: t.spam ? t.category : null } } };
    }
    if (url.indexOf('https://hooks.slack.com/') === 0) {
      var p = JSON.parse(o.payload);
      DEMO.slack.unshift({ at: Utilities.formatDate(new Date(), 'IST', 'dd MMM, HH:mm'), payload: p, channel: url.indexOf('/REPS/') >= 0 ? 'reps' : 'ops' });
      if (typeof window.__demoSlackChanged === 'function') setTimeout(window.__demoSlackChanged, 0);
      return { code: 200, body: 'ok' };
    }
    if (url.indexOf('https://api.frejun.com') !== 0) return { code: 404, body: 'Not found (demo)' };
    if (url.indexOf('retrieve-virtual-numbers') >= 0) return { code: 200, body: { success: true, message: 'ok', data: order.map(function (id) { return vns[id]; }) } };
    if (url.indexOf('/integrations/users/') >= 0) return { code: 200, body: { success: true, message: 'ok', data: users } };
    if (url.indexOf('assign-virtual-numbers') >= 0) {
      var b = JSON.parse(o.payload);
      (b.outbound_cvn_ids || []).forEach(function (id) {
        var v = vns[id]; if (!v) return;
        if (b.operation === 'add') v.outbound_user_ids = [b.user_id];
        else v.outbound_user_ids = v.outbound_user_ids.filter(function (u) { return u !== b.user_id; });
        if (b.inbound_cvn_ids) v.inbound_user_id = b.operation === 'add' ? b.user_id : null;
      });
      delete cache[ymdOf(DEMO.now) + '@' + hourOf(DEMO.now)];
      return { code: 200, body: { success: true, message: 'Updated' } };
    }
    if (url.indexOf('/integrations/calls/') >= 0) {
      var d = q(url, 'date').split(' ')[0].split('/');
      var ymd = '20' + d[2] + '-' + d[1] + '-' + d[0];
      var page = +q(url, 'page'), size = +q(url, 'page_size');
      var all = callsFor(ymd);
      return { code: 200, body: { success: true, message: 'ok', data: { count: all.length, next: page * size < all.length ? 'next' : null, previous: null, results: all.slice((page - 1) * size, page * size) } } };
    }
    if (url.indexOf('create-webhook') >= 0) return { code: 200, body: { success: true, data: { id: 1, event: 'call.summary', active: true } } };
    return { code: 404, body: 'Not found (demo)' };
  }

  function addFrejunUserManually(vnNumber, userId) { order.forEach(function (id) { if (vns[id].number === vnNumber) vns[id].outbound_user_ids = userId ? [userId] : []; }); }
  function markTruecaller(number, spam, name, cat) { var t = tc[number]; if (!t) return; t.events.push({ from: ymdOf(DEMO.now), spam: spam, name: name || (spam ? 'Spam' : 'Suraasa'), category: cat || '' }); }
  return { handle: handle, REPS: REPS, users: users, vns: vns, order: order, tcOn: tcOn, ymdOf: ymdOf, hourOf: hourOf, addFrejunUserManually: addFrejunUserManually, markTruecaller: markTruecaller };
})();
