// Builds demo/index.html: the real app UI + the real .gs backend running in the browser on simulated services.
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'apps-script');
const read = f => fs.readFileSync(path.join(src, f), 'utf8');
const gsOrder = ['Config.gs', 'Db.gs', 'Util.gs', 'Auth.gs', 'History.gs', 'Numbers.gs', 'Allocation.gs', 'Pool.gs', 'Queue.gs', 'Slack.gs', 'Monitoring.gs', 'Truecaller.gs', 'FreJun.gs', 'Calls.gs', 'Health.gs', 'Diagnose.gs', 'Remediation.gs', 'Exports.gs', 'Jobs.gs', 'Api.gs'];
const gs = gsOrder.map(f => `/* ---- ${f} ---- */\n` + read(f)).join('\n;\n');
const xlsx = fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js'), 'utf8');
// U+FFFD appears literally inside the library's string tables; write it as a JS escape so the page is clean UTF-8.
const xlsxSafe = xlsx.split('\uFFFD').join('\\ufffd');
const runtime = fs.readFileSync(path.join(__dirname, 'src', 'runtime.js'), 'utf8');
const sim = fs.readFileSync(path.join(__dirname, 'src', 'sim.js'), 'utf8');
const seed = fs.readFileSync(path.join(__dirname, 'src', 'seed.js'), 'utf8');
const panel = fs.readFileSync(path.join(__dirname, 'src', 'panel.html'), 'utf8');

const backend = `
window.__BE = (function (RealDate) {
${runtime}
${sim}
${gs}
${seed}
  var seeded = false;
  function ensure() { if (!seeded) { seeded = true; __demoSeed(); } }
  function invoke(name, args) {
    if (!/^api_[A-Za-z]+$/.test(name)) throw new Error('Unknown function ' + name);
    ensure();
    var fn = eval(name);
    if (typeof fn !== 'function') throw new Error('Unknown function ' + name);
    return fn.apply(null, args || []);
  }
  function demo(action) {
    ensure();
    var d = SIM.ymdOf(DEMO.now);
    if (action === 'hour') { DEMO.now += 3600000; hourlyJob(); queueJob(); }
    else if (action === 'noon') { var noon = RealDate.parse(d + 'T12:05:00+05:30'); if (DEMO.now < noon) DEMO.now = noon; hourlyJob(); }
    else if (action === 'day') { DEMO.now = RealDate.parse(SIM.ymdOf(DEMO.now + 86400000) + 'T07:05:00+05:30'); hourlyJob(); }
    return true;
  }
  function clock() { return Utilities.formatDate(new Date(), 'IST', 'dd MMM yyyy, HH:mm') + ' IST'; }
  return { invoke: invoke, demo: demo, clock: clock, DEMO: DEMO, SIM: SIM, ensure: ensure };
})(window.Date);
window.google = { script: { get run() {
  var ok = null, err = null;
  var p = new Proxy({}, { get: function (_, k) {
    if (k === 'withSuccessHandler') return function (f) { ok = f; return p; };
    if (k === 'withFailureHandler') return function (f) { err = f; return p; };
    return function () { var args = Array.prototype.slice.call(arguments);
      setTimeout(function () {
        var out;
        try { out = window.__BE.invoke(k, args); out = out === undefined ? undefined : JSON.parse(JSON.stringify(out)); }
        catch (e) { console.error(k, e); if (err) err(e); return; }
        if (ok) ok(out);
      }, 0); };
  } });
  return p;
} } };
`;

let html = read('Index.html');
const put = (h, marker, text) => { const i = h.indexOf(marker); if (i < 0) throw new Error('marker missing: ' + marker); return h.slice(0, i) + text + h.slice(i + marker.length); };
html = put(html, `<?!= include('Styles'); ?>`, read('Styles.html'));
html = put(html, `<script src="https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js"></script>`, '<script>' + xlsxSafe.split('</script').join('<\\/script') + '</script>\n<title>FreJun Number Health — Test Preview</title>');
html = put(html, `Loading Number Health…`, `Building the test preview (3 weeks of simulated FreJun data)…`);
html = put(html, `  <?!= include('App'); ?>`, '<script>' + backend.split('</script').join('<\\/script') + '</script>\n' + read('App.html'));
html = put(html, `  <?!= include('Views'); ?>`, read('Views.html') + '\n' + panel);
if (/<\?!=/.test(html)) throw new Error('unresolved include');
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
console.log('preview/index.html', (html.length / 1024).toFixed(0) + ' KB');
