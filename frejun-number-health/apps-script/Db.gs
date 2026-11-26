/**
 * Db.gs — thin repository over the bound Google Sheet.
 * Each tab is read once per execution and cached; writes go straight to the Sheet.
 * All cells are stored as plain text ("@" format) so phone numbers and timestamps
 * are never auto-converted by Sheets.
 */
var Db = (function () {
  var cache = {}; // tab -> { rows: [obj], index: {pk: rowIdx} }

  function ss() { return SpreadsheetApp.getActive(); }

  function sheet(tab) {
    var sh = ss().getSheetByName(tab);
    if (!sh) throw new Error('Missing tab "' + tab + '". Run setup() first.');
    return sh;
  }

  function cols(tab) { return SCHEMA[tab].map(function (c) { return c[0]; }); }

  function load(tab) {
    if (cache[tab]) return cache[tab];
    var sh = sheet(tab);
    var keys = cols(tab);
    var last = sh.getLastRow();
    var rows = [];
    var index = {};
    if (last >= 2) {
      var values = sh.getRange(2, 1, last - 1, keys.length).getValues();
      for (var i = 0; i < values.length; i++) {
        var o = { _row: i + 2 };
        var empty = true;
        for (var k = 0; k < keys.length; k++) {
          var v = values[i][k];
          if (v instanceof Date) v = Util.fmt(v);
          o[keys[k]] = (v === null || v === undefined) ? '' : String(v);
          if (o[keys[k]] !== '') empty = false;
        }
        if (empty) continue;
        rows.push(o);
        var pk = o[PRIMARY_KEYS[tab]];
        if (pk) index[pk] = rows.length - 1;
      }
    }
    cache[tab] = { rows: rows, index: index };
    return cache[tab];
  }

  function toRow(tab, obj) {
    return cols(tab).map(function (k) {
      var v = obj[k];
      if (v === null || v === undefined) return '';
      if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
    });
  }

  function writeRow(tab, rowNum, obj) {
    var n = cols(tab).length;
    var rng = sheet(tab).getRange(rowNum, 1, 1, n);
    rng.setNumberFormat('@');
    rng.setValues([toRow(tab, obj)]);
  }

  function clone(o) {
    var c = {};
    for (var k in o) if (o.hasOwnProperty(k)) c[k] = o[k];
    return c;
  }

  return {
    /** All rows as plain-object copies. */
    all: function (tab) { return load(tab).rows.map(clone); },

    get: function (tab, pk) {
      var t = load(tab);
      var i = t.index[pk];
      return i === undefined ? null : clone(t.rows[i]);
    },

    find: function (tab, pred) {
      var rows = load(tab).rows;
      for (var i = 0; i < rows.length; i++) if (pred(rows[i])) return clone(rows[i]);
      return null;
    },

    filter: function (tab, pred) { return load(tab).rows.filter(pred).map(clone); },

    /** Insert one or many objects (append). */
    insert: function (tab, objs) {
      if (!Array.isArray(objs)) objs = [objs];
      if (!objs.length) return;
      var t = load(tab);
      var sh = sheet(tab);
      var start = Math.max(sh.getLastRow(), 1) + 1;
      if (t.rows.length && t.rows[t.rows.length - 1]._row >= start) start = t.rows[t.rows.length - 1]._row + 1;
      var n = cols(tab).length;
      var values = objs.map(function (o) { return toRow(tab, o); });
      var rng = sh.getRange(start, 1, values.length, n);
      rng.setNumberFormat('@');
      rng.setValues(values);
      var keys = cols(tab);
      values.forEach(function (row, i) {
        var stored = {};
        keys.forEach(function (k, idx) { stored[k] = row[idx]; });
        stored._row = start + i;
        t.rows.push(stored);
        var pk = stored[PRIMARY_KEYS[tab]];
        if (pk) t.index[pk] = t.rows.length - 1;
      });
    },

    /** Update an existing row by primary key with a partial patch. Returns merged object. */
    update: function (tab, pk, patch) {
      var t = load(tab);
      var i = t.index[pk];
      if (i === undefined) throw new Error(tab + ' record not found: ' + pk);
      var merged = t.rows[i];
      for (var k in patch) if (patch.hasOwnProperty(k) && k !== '_row') merged[k] = patch[k] === null || patch[k] === undefined ? '' : (typeof patch[k] === 'boolean' ? (patch[k] ? 'TRUE' : 'FALSE') : (typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : String(patch[k])));
      writeRow(tab, merged._row, merged);
      return clone(merged);
    },

    upsert: function (tab, obj) {
      var pk = obj[PRIMARY_KEYS[tab]];
      if (pk && load(tab).index[pk] !== undefined) return this.update(tab, pk, obj);
      this.insert(tab, obj);
      return this.get(tab, pk);
    },

    /** Replace all data rows of a tab (used for pruning). */
    replaceAll: function (tab, objs) {
      var sh = sheet(tab);
      var n = cols(tab).length;
      var last = sh.getLastRow();
      if (last >= 2) sh.getRange(2, 1, last - 1, n).setValues(Array.apply(null, Array(last - 1)).map(function () { return cols(tab).map(function () { return ''; }); }));
      delete cache[tab];
      if (objs.length) this.insert(tab, objs.map(function (o) { var c = clone(o); delete c._row; return c; }));
      delete cache[tab];
    },

    /** Drop the per-execution cache (used by tests and after external edits). */
    reset: function () { cache = {}; },

    sheet: sheet
  };
})();

/** Serialise all writes across users and triggers. */
function withLock(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    Db.reset(); // re-read inside the lock so we never write over someone else's change
    return fn();
  } finally {
    lock.releaseLock();
  }
}
