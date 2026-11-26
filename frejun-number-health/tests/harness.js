// Minimal Apps Script runtime mock for running NHMS .gs files in Node.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function makeRuntime(opts = {}) {
  const sheets = {};
  let clock = opts.now ? new Date(opts.now).getTime() : Date.now();
  const fetchLog = [];
  const fetchHandlers = [];

  class Range {
    constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr, nc }); }
    getValues() {
      const out = [];
      for (let i = 0; i < this.nr; i++) {
        const row = [];
        for (let j = 0; j < this.nc; j++) {
          const v = (this.sh.data[this.r - 1 + i] || [])[this.c - 1 + j];
          row.push(v === undefined ? '' : v);
        }
        out.push(row);
      }
      return out;
    }
    setValues(vals) {
      if (vals.length !== this.nr || vals[0].length !== this.nc) throw new Error(`setValues dims ${vals.length}x${vals[0].length} != ${this.nr}x${this.nc}`);
      for (let i = 0; i < this.nr; i++) {
        this.sh.data[this.r - 1 + i] = this.sh.data[this.r - 1 + i] || [];
        for (let j = 0; j < this.nc; j++) {
          const v = vals[i][j];
          if (typeof v !== 'string') throw new Error('Non-string written to sheet: ' + JSON.stringify(v));
          this.sh.data[this.r - 1 + i][this.c - 1 + j] = v;
        }
      }
      return this;
    }
    setNumberFormat() { return this; }
    setFontWeight() { return this; }
    setBackground() { return this; }
  }
  class Sheet {
    constructor(name) { this.name = name; this.data = []; }
    getName() { return this.name; }
    setName(n) { delete sheets[this.name]; this.name = n; sheets[n] = this; return this; }
    getLastRow() { let l = 0; this.data.forEach((r, i) => { if (r && r.some(v => v !== '' && v !== undefined)) l = i + 1; }); return l; }
    getMaxRows() { return Math.max(1000, this.data.length); }
    getMaxColumns() { return 40; }
    insertColumnsAfter() {}
    getRange(r, c, nr = 1, nc = 1) { return new Range(this, r, c, nr, nc); }
    setFrozenRows() {}
  }
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = new Sheet(n)),
    getSheets: () => Object.values(sheets),
    getId: () => 'SSID'
  };
  const props = {};
  const pad = n => String(n).padStart(2, '0');
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function formatDate(d, tz, fmt) {
    const ist = new Date(d.getTime() + 330 * 60000);
    const y = ist.getUTCFullYear(), M = ist.getUTCMonth(), D = ist.getUTCDate(), H = ist.getUTCHours(), m = ist.getUTCMinutes(), s = ist.getUTCSeconds();
    return fmt.replace(/yyyy|yy|MMM|MM|dd|HH|H|mm|ss/g, t => ({ yyyy: y, yy: String(y).slice(2), MMM: MON[M], MM: pad(M + 1), dd: pad(D), HH: pad(H), H: String(H), mm: pad(m), ss: pad(s) }[t]));
  }
  let uuid = 0;
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(clock); else super(...a); }
    static now() { return clock; }
  }
  const ctx = {
    console, JSON, Math, Object, Array, String, Number, Boolean, RegExp, Error, parseInt, isNaN, encodeURIComponent,
    Date: FakeDate,
    SpreadsheetApp: { getActive: () => ss },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; }
    }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }), getDocumentLock: () => ({ waitLock() {}, tryLock() { return true; }, releaseLock() {} }) },
    ContentService: { MimeType: { TEXT: 'text' }, createTextOutput: t => ({ setMimeType() { return t; } }) },
    Utilities: { formatDate, getUuid: () => require('crypto').randomUUID(), sleep: () => {},
      base64Encode: x => Buffer.from(x).toString('base64'),
      parseCsv: text => { const rows = []; let row = [], f = '', q = false; for (let i = 0; i < text.length; i++) { const c = text[i];
        if (q) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') q = false; else f += c; }
        else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\r') {} else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else f += c; }
        row.push(f); rows.push(row); return rows; } },
    Session: { getActiveUser: () => ({ getEmail: () => ctx.__user }), getEffectiveUser: () => ({ getEmail: () => 'owner@suraasa.com' }) },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/APP/exec' }), getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyHours: () => ({ create() {} }), everyMinutes: () => ({ create() {} }) }) }), deleteTrigger() {} },
    UrlFetchApp: { fetch: (url, o) => {
      fetchLog.push({ url, o });
      for (const h of fetchHandlers) { const r = h(url, o); if (r) return { getResponseCode: () => r.code, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) }; }
      return { getResponseCode: () => 404, getContentText: () => 'no handler' };
    } },
    DriveApp: (() => { const files = {}; let k = 0; const mkFolder = id => ({ getId: () => id, createFile: (name, content) => { const fid = 'F' + (++k); files[fid] = { name, content, trashed: false }; return { getId: () => fid }; } });
      return { _files: files, createFolder: () => mkFolder('FOLDER1'), getFolderById: id => mkFolder(id),
        getFileById: id => { if (!files[id]) throw new Error('no file'); return { getBlob: () => ({ getDataAsString: () => files[id].content }), setTrashed: v => { files[id].trashed = v; } }; } }; })(),
    __user: 'owner@suraasa.com'
  };
  vm.createContext(ctx);
  const src = path.join(__dirname, '..', 'apps-script');
  const order = ['Config.gs', 'Db.gs', 'Util.gs', 'Auth.gs', 'History.gs', 'Numbers.gs', 'Allocation.gs', 'Pool.gs', 'Queue.gs', 'Slack.gs', 'Monitoring.gs', 'Truecaller.gs', 'FreJun.gs', 'Calls.gs', 'Health.gs', 'Diagnose.gs', 'Remediation.gs', 'Exports.gs', 'Jobs.gs', 'Api.gs'];
  // Top-level `var` declarations become context globals; concatenate so they share scope.
  const code = order.map(f => fs.readFileSync(path.join(src, f), 'utf8')).join('\n;\n');
  vm.runInContext(code, ctx, { filename: 'nhms.gs' });
  return {
    ctx, sheets, props, fetchLog, fetchHandlers,
    setNow: t => { clock = new RealDate(t).getTime(); },
    advance: mins => { clock += mins * 60000; },
    run: expr => vm.runInContext(expr, ctx),
    rows: tab => vm.runInContext(`Db.reset(); Db.all(${JSON.stringify(tab)})`, ctx)
  };
}
module.exports = { makeRuntime };
