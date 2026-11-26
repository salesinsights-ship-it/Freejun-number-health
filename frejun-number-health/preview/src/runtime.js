/* ===== Browser stand-ins for Google Apps Script services (DEMO ONLY) =====
 * The real .gs code runs unchanged on top of these. Everything is in memory: reload = fresh demo.
 */
var DEMO = { now: RealDate.parse('2026-11-24T08:40:00+05:30'), user: 'admin@suraasa.com', slack: [], fetchLog: [] };
// RealDate is passed in by the wrapper (a local "var Date" would otherwise shadow it during hoisting)
var Date = (function () {
  function FakeDate() {
    var a = Array.prototype.slice.call(arguments);
    if (!(this instanceof FakeDate)) return new RealDate(DEMO.now).toString();
    var d = a.length === 0 ? new RealDate(DEMO.now) : new (Function.prototype.bind.apply(RealDate, [null].concat(a)))();
    Object.setPrototypeOf(d, FakeDate.prototype);
    return d;
  }
  FakeDate.prototype = Object.create(RealDate.prototype);
  FakeDate.prototype.constructor = FakeDate;
  FakeDate.now = function () { return DEMO.now; };
  FakeDate.parse = RealDate.parse;
  FakeDate.UTC = RealDate.UTC;
  return FakeDate;
})();

var __sheets = {};
function __Range(sh, r, c, nr, nc) { this.sh = sh; this.r = r; this.c = c; this.nr = nr; this.nc = nc; }
__Range.prototype.getValues = function () {
  var out = [];
  for (var i = 0; i < this.nr; i++) { var row = [], src = this.sh.data[this.r - 1 + i] || []; for (var j = 0; j < this.nc; j++) { var v = src[this.c - 1 + j]; row.push(v === undefined ? '' : v); } out.push(row); }
  return out;
};
__Range.prototype.setValues = function (vals) {
  for (var i = 0; i < this.nr; i++) { var row = this.sh.data[this.r - 1 + i] = this.sh.data[this.r - 1 + i] || []; for (var j = 0; j < this.nc; j++) row[this.c - 1 + j] = vals[i][j]; }
  return this;
};
__Range.prototype.setNumberFormat = function () { return this; };
__Range.prototype.setFontWeight = function () { return this; };
__Range.prototype.setBackground = function () { return this; };
function __Sheet(name) { this.name = name; this.data = []; }
__Sheet.prototype.getName = function () { return this.name; };
__Sheet.prototype.setName = function (n) { delete __sheets[this.name]; this.name = n; __sheets[n] = this; return this; };
__Sheet.prototype.getLastRow = function () { for (var i = this.data.length - 1; i >= 0; i--) { var r = this.data[i]; if (r && r.some(function (v) { return v !== '' && v !== undefined; })) return i + 1; } return 0; };
__Sheet.prototype.getMaxRows = function () { return Math.max(1000, this.data.length); };
__Sheet.prototype.getMaxColumns = function () { return 60; };
__Sheet.prototype.insertColumnsAfter = function () {};
__Sheet.prototype.getRange = function (r, c, nr, nc) { return new __Range(this, r, c, nr || 1, nc || 1); };
__Sheet.prototype.setFrozenRows = function () {};

var SpreadsheetApp = { getActive: function () { return { getSheetByName: function (n) { return __sheets[n] || null; }, insertSheet: function (n) { return (__sheets[n] = new __Sheet(n)); }, getSheets: function () { return Object.keys(__sheets).map(function (k) { return __sheets[k]; }); }, getId: function () { return 'DEMO'; } }; } };
var __props = {};
var PropertiesService = { getScriptProperties: function () { return { getProperty: function (k) { return k in __props ? __props[k] : null; }, setProperty: function (k, v) { __props[k] = String(v); }, deleteProperty: function (k) { delete __props[k]; } }; } };
var __lock = { waitLock: function () {}, tryLock: function () { return true; }, releaseLock: function () {} };
var LockService = { getScriptLock: function () { return __lock; }, getDocumentLock: function () { return __lock; } };
var ContentService = { MimeType: { TEXT: 'text' }, createTextOutput: function (t) { return { setMimeType: function () { return t; } }; } };
var __MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function __pad(n) { return (n < 10 ? '0' : '') + n; }
var Utilities = {
  formatDate: function (d, tz, fmt) {
    var ist = new RealDate(d.getTime() + 330 * 60000);
    var y = ist.getUTCFullYear(), M = ist.getUTCMonth(), D = ist.getUTCDate(), H = ist.getUTCHours(), m = ist.getUTCMinutes(), s = ist.getUTCSeconds();
    var map = { yyyy: y, yy: String(y).slice(2), MMM: __MON[M], MM: __pad(M + 1), dd: __pad(D), HH: __pad(H), H: String(H), mm: __pad(m), ss: __pad(s) };
    return fmt.replace(/yyyy|yy|MMM|MM|dd|HH|H|mm|ss/g, function (t) { return map[t]; });
  },
  getUuid: function () { return (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + String(Math.random()).slice(2)); },
  sleep: function () {},
  base64Encode: function (x) { return btoa(x); },
  parseCsv: function (text) {
    var rows = [], row = [], f = '', q = false;
    for (var i = 0; i < text.length; i++) { var c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\r') {} else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else f += c; }
    row.push(f); rows.push(row); return rows;
  }
};
var Session = { getActiveUser: function () { return { getEmail: function () { return DEMO.user; } }; }, getEffectiveUser: function () { return { getEmail: function () { return 'admin@suraasa.com'; } }; } };
var __triggers = [];
var ScriptApp = {
  getService: function () { return { getUrl: function () { return 'https://script.google.com/macros/s/DEMO/exec'; } }; },
  getProjectTriggers: function () { return __triggers.map(function (h) { return { getHandlerFunction: function () { return h; } }; }); },
  deleteTrigger: function () { __triggers = []; },
  newTrigger: function (h) { var t = { timeBased: function () { return t; }, everyHours: function () { return t; }, everyMinutes: function () { return t; }, create: function () { if (__triggers.indexOf(h) < 0) __triggers.push(h); } }; return t; }
};
var __files = {}, __fk = 0;
var DriveApp = {
  createFolder: function () { return DriveApp.getFolderById('FOLDER'); },
  getFolderById: function (id) { return { getId: function () { return id; }, createFile: function (name, content) { var fid = 'F' + (++__fk); __files[fid] = { name: name, content: content }; return { getId: function () { return fid; } }; }, getFiles: function () { return { hasNext: function () { return false; } }; } }; },
  getFileById: function (id) { if (!__files[id]) throw new Error('File not found'); return { getBlob: function () { return { getDataAsString: function () { return __files[id].content; } }; }, setTrashed: function () { delete __files[id]; }, makeCopy: function () {} }; }
};
var UrlFetchApp = {
  fetch: function (url, o) {
    var r = SIM.handle(url, o || {});
    DEMO.fetchLog.unshift({ at: Utilities.formatDate(new Date(), 'IST', 'dd MMM HH:mm'), method: (o && o.method || 'get').toUpperCase(), url: url.replace('https://api.frejun.com', 'FreJun ').replace('https://tc-partner.demo', 'Truecaller API '), code: r.code });
    if (DEMO.fetchLog.length > 200) DEMO.fetchLog.length = 200;
    var body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return { getResponseCode: function () { return r.code; }, getContentText: function () { return body; } };
  }
};
var HtmlService = {};
