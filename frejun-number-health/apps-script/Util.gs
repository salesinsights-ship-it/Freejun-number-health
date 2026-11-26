/**
 * Util.gs — dates (IST), ids, phone normalisation, naming convention.
 */
var Util = {
  fmt: function (d, pattern) {
    return Utilities.formatDate(d, APP.TZ, pattern || 'yyyy-MM-dd HH:mm:ss');
  },
  now: function () { return Util.fmt(new Date()); },
  today: function () { return Util.fmt(new Date(), 'yyyy-MM-dd'); },
  hourIST: function () { return parseInt(Util.fmt(new Date(), 'H'), 10); },

  /** 'yyyy-MM-dd' or 'yyyy-MM-dd HH:mm:ss' (IST) -> Date */
  parse: function (s) {
    if (!s) return null;
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return null;
    var iso = m[1] + '-' + m[2] + '-' + m[3] + 'T' + (m[4] || '00') + ':' + (m[5] || '00') + ':' + (m[6] || '00') + '+05:30';
    return new Date(iso);
  },

  addMinutes: function (mins) { return Util.fmt(new Date(Date.now() + mins * 60000)); },
  daysAgo: function (days) { return Util.fmt(new Date(Date.now() - days * 86400000)); },

  uid: function (prefix) {
    return (prefix || '') + Utilities.getUuid().replace(/-/g, '').slice(0, 12).toUpperCase();
  },

  /**
   * Normalise to E.164 (+<country><number>). Returns { ok, phone, error }.
   * Rules: keep a leading "+"; "00" prefix -> "+"; a single leading 0 (trunk prefix)
   * is replaced by the default country code; 10-digit numbers get the default code.
   */
  normalisePhone: function (raw) {
    var cc = String(getSetting('DEFAULT_COUNTRY_CODE') || '91').replace(/\D/g, '');
    var s = String(raw === null || raw === undefined ? '' : raw).trim();
    if (!s) return { ok: false, error: 'Empty phone number' };
    // Sheets/Excel sometimes hand us 9.19876543210E+11 or a trailing .0
    if (/^\d+(\.0+)?$/.test(s)) s = s.replace(/\.0+$/, '');
    if (/e\+/i.test(s) && !isNaN(Number(s))) s = Number(s).toFixed(0);
    var plus = s.charAt(0) === '+';
    var digits = s.replace(/\D/g, '');
    if (!digits) return { ok: false, error: 'No digits in "' + raw + '"' };
    var out;
    if (plus) out = digits;
    else if (digits.indexOf('00') === 0) out = digits.slice(2);
    else if (digits.length === 10) out = cc + digits;
    else if (digits.charAt(0) === '0') out = cc + digits.replace(/^0+/, '');
    else if (digits.indexOf(cc) === 0 && digits.length >= cc.length + 8) out = digits;
    else return { ok: false, error: 'Cannot tell the country code for "' + raw + '" — add a + prefix' };
    if (out.length < 8 || out.length > 15) return { ok: false, error: 'Invalid length for "' + raw + '"' };
    return { ok: true, phone: '+' + out };
  },

  /** "Rahul Sharma - 24 Nov 2026" from a 'yyyy-MM-dd' date */
  allocationName: function (fullName, ymd) {
    var d = Util.parse(ymd);
    if (!d) throw new Error('Invalid assignment date: ' + ymd);
    return String(fullName).replace(/\s+/g, ' ').trim() + ' - ' + Util.fmt(d, 'dd MMM yyyy');
  },

  safeJson: function (s, fallback) {
    try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; }
  },

  truncate: function (s, n) {
    s = String(s === undefined || s === null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  },

  /** Active scope is FreJun only; Superdash-only records are kept but not monitored or shown. */
  inScope: function (n) { return n.platform === 'FreJun' || n.platform === 'Both'; },
  dateAdd: function (ymd, days) { var d = Util.parse(ymd); return Util.fmt(new Date(d.getTime() + days * 86400000), 'yyyy-MM-dd'); },
  pct: function (num, den) { return den > 0 ? Math.round(1000 * num / den) / 10 : null; },

  isFrejun: function (platform) { return platform === 'FreJun' || platform === 'Both'; },
  isSuperdash: function (platform) { return platform === 'Superdash' || platform === 'Both'; },

  /** Last verified status is spam (UNKNOWN days do not flip a spam number back to safe). */
  isEffectivelySpam: function (n) {
    return n.spamStatus === SPAM.TRUE || (n.spamStatus === SPAM.UNKNOWN && n.lastKnownSpamStatus === SPAM.TRUE);
  }
};
