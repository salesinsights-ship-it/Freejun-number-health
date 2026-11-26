/**
 * Truecaller.gs — automated spam lookups through an AUTHORISED Truecaller API.
 *
 * The endpoint is configured, not hard-coded, because the exact API depends on what Suraasa
 * signs up for (Truecaller for Business / an approved partner). Settings: TRUECALLER_API_*,
 * TC_PATH_* (where the answer sits in the JSON), secret TRUECALLER_API_KEY, and the
 * TRUECALLER_API_PROVIDER attestation (who provides it, under which agreement).
 *
 * Honesty rules:
 *  - Any failure (network, HTTP error, missing field, quota) is UNKNOWN, never "not spam".
 *  - "Not spam" is only returned when the response contains the spam field and it is false.
 *  - Unofficial lookup / scraping services are refused by the provider attestation and a host blocklist.
 */
var Truecaller = {
  /** Hosts of known unofficial lookup/scraping services; never allowed. */
  BLOCKED_HOSTS: ['truecaller-api', 'rapidapi.com', 'scraper', 'apify', 'search5-noneu.truecaller.com', 'search5.truecaller.com', 'asia-search.truecaller.com'],

  _budget: null,

  configured: function () {
    return !!(getSetting('TRUECALLER_API_URL') && getSecret('TRUECALLER_API_KEY') && getSetting('TRUECALLER_API_PROVIDER'));
  },

  /** Validate the endpoint before it is saved or used. Returns '' when fine, else the reason. */
  urlProblem: function (url) {
    url = String(url || '').trim();
    if (!url) return 'Lookup URL is empty';
    if (!/^https:\/\//i.test(url)) return 'The lookup URL must use https://';
    if (url.indexOf('{phone') < 0 && !getSetting('TRUECALLER_API_BODY')) return 'The URL (or POST body) must contain {phone}, {phone_digits} or {phone_local}';
    var host = (url.match(/^https:\/\/([^\/?#]+)/i) || [])[1] || '';
    var low = host.toLowerCase();
    for (var i = 0; i < Truecaller.BLOCKED_HOSTS.length; i++) {
      if (low.indexOf(Truecaller.BLOCKED_HOSTS[i]) >= 0) return 'Host "' + host + '" is an unofficial or consumer endpoint — only an authorised Truecaller API can be used';
    }
    return '';
  },

  fill: function (tpl, phone) {
    var digits = String(phone).replace(/\D/g, '');
    var local = digits.length > 10 ? digits.slice(-10) : digits;
    return String(tpl)
      .replace(/\{phone_digits\}/g, encodeURIComponent(digits))
      .replace(/\{phone_local\}/g, encodeURIComponent(local))
      .replace(/\{phone\}/g, encodeURIComponent(phone));
  },

  fillBody: function (tpl, phone) {
    var digits = String(phone).replace(/\D/g, '');
    var local = digits.length > 10 ? digits.slice(-10) : digits;
    return String(tpl).replace(/\{phone_digits\}/g, digits).replace(/\{phone_local\}/g, local).replace(/\{phone\}/g, phone);
  },

  /** Read "a.b.0.c" from an object. Returns undefined when any step is missing. */
  path: function (obj, p) {
    if (!p) return undefined;
    var cur = obj;
    var parts = String(p).split('.');
    for (var i = 0; i < parts.length; i++) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  },

  /** Free-text category from the API -> one of SPAM_CATEGORIES. */
  mapCategory: function (raw) {
    var s = String(raw || '').toLowerCase();
    if (!s) return 'Spam (generic)';
    for (var i = 0; i < SPAM_CATEGORIES.length; i++) if (SPAM_CATEGORIES[i].toLowerCase() === s) return SPAM_CATEGORIES[i];
    if (/scam|fraud/.test(s)) return 'Scam / Fraud';
    if (/telemarket|tele-market|marketing|promo/.test(s)) return 'Telemarketing';
    if (/sales|offer|course|job/.test(s)) return 'Sales';
    if (/nuisance|harass|annoy/.test(s)) return 'Nuisance';
    if (/spam/.test(s)) return 'Spam (generic)';
    return 'Other';
  },

  /** Interpret a parsed JSON response with the TC_PATH_* settings. */
  interpret: function (json) {
    var spamVal = Truecaller.path(json, getSetting('TC_PATH_SPAM'));
    var scorePath = getSetting('TC_PATH_SCORE');
    var scoreVal = scorePath ? Truecaller.path(json, scorePath) : undefined;
    var minScore = getSetting('TC_SPAM_SCORE_MIN');
    var trueValues = String(getSetting('TC_SPAM_TRUE_VALUES') || 'true').toLowerCase().split(',').map(function (v) { return v.trim(); });
    var name = Truecaller.path(json, getSetting('TC_PATH_NAME'));
    var catRaw = Truecaller.path(json, getSetting('TC_PATH_CATEGORY'));

    var isSpam = null;
    if (spamVal !== undefined && spamVal !== null && spamVal !== '') isSpam = trueValues.indexOf(String(spamVal).toLowerCase()) >= 0;
    if (scoreVal !== undefined && scoreVal !== null && scoreVal !== '' && minScore !== '' && !isNaN(Number(scoreVal))) {
      var byScore = Number(scoreVal) >= Number(minScore);
      isSpam = isSpam === null ? byScore : (isSpam || byScore);
    }
    if (isSpam === null) {
      return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, error: 'Response has no spam field at "' + getSetting('TC_PATH_SPAM') + '"' + (scorePath ? ' or score at "' + scorePath + '"' : '') + ' — treated as UNKNOWN' };
    }
    var out = {
      sourceStatus: 'OK',
      result: isSpam ? SPAM.TRUE : SPAM.FALSE,
      truecallerName: typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '',
      spamCategory: isSpam ? Truecaller.mapCategory(catRaw) : '',
      categoryRaw: catRaw === undefined || catRaw === null ? '' : String(catRaw),
      score: scoreVal === undefined ? '' : String(scoreVal)
    };
    var notes = [];
    if (out.categoryRaw && isSpam) notes.push('API category: ' + out.categoryRaw);
    if (out.score !== '') notes.push('Score: ' + out.score);
    out.error = notes.join(' · ');
    return out;
  },

  /** One live lookup. Contract matches TruecallerSource: never throws. */
  lookup: function (phone) {
    if (!Truecaller.configured()) return { sourceStatus: 'NOT_CONFIGURED', result: SPAM.UNKNOWN, error: 'Truecaller API not configured (URL, key and provider are required)' };
    var url = getSetting('TRUECALLER_API_URL');
    var problem = Truecaller.urlProblem(url);
    if (problem) return { sourceStatus: 'NOT_CONFIGURED', result: SPAM.UNKNOWN, error: problem };
    if (Truecaller._budget !== null) {
      if (Truecaller._budget <= 0) return { sourceStatus: 'SKIPPED', result: SPAM.UNKNOWN, error: 'Lookup budget for this run used up (TC_MAX_CHECKS_PER_RUN)' };
      Truecaller._budget--;
    }
    var method = String(getSetting('TRUECALLER_API_METHOD') || 'GET').toUpperCase();
    var headers = { Accept: 'application/json' };
    var h = getSetting('TRUECALLER_API_AUTH_HEADER') || 'Authorization';
    headers[h] = (getSetting('TRUECALLER_API_AUTH_PREFIX') || '') + getSecret('TRUECALLER_API_KEY');
    var opts = { method: method.toLowerCase(), headers: headers, muteHttpExceptions: true };
    if (method === 'POST') {
      opts.contentType = 'application/json';
      opts.payload = Truecaller.fillBody(getSetting('TRUECALLER_API_BODY') || '{"number":"{phone}"}', phone);
    }
    var code, body;
    try {
      var res = UrlFetchApp.fetch(Truecaller.fill(url, phone), opts);
      code = res.getResponseCode();
      body = res.getContentText();
    } catch (e) {
      return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, retryable: true, error: 'Truecaller API network error: ' + e.message };
    }
    if (code === 401 || code === 403) return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, retryable: false, error: 'Truecaller API HTTP ' + code + ' — key rejected or not permitted: ' + Util.truncate(body, 200) };
    if (code === 429) return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, retryable: true, error: 'Truecaller API rate limit (HTTP 429)' };
    if (code < 200 || code >= 300) return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, retryable: code >= 500, error: 'Truecaller API HTTP ' + code + ': ' + Util.truncate(body, 200) };
    var json;
    try { json = JSON.parse(body); } catch (e) { return { sourceStatus: 'FAILED', result: SPAM.UNKNOWN, retryable: false, error: 'Truecaller API returned non-JSON: ' + Util.truncate(body, 120) }; }
    var out = Truecaller.interpret(json);
    out.raw = Util.truncate(body, 800);
    return out;
  },

  /** Lookup with bounded retries (exponential backoff) for transient failures. */
  lookupWithRetry: function (phone) {
    var tries = 0, r;
    var max = Math.min(getSettingInt('QUEUE_MAX_ATTEMPTS') || 3, 3);
    do {
      tries++;
      r = Truecaller.lookup(phone);
      if (r.sourceStatus === 'OK' || !r.retryable) break;
      Utilities.sleep(Math.min(1000 * Math.pow(2, tries), 6000));
    } while (tries < max);
    r.tries = tries;
    return r;
  },

  /** Live-check one portal number and run it through the normal monitoring rules (A–D). */
  checkNumber: function (numberId, actor, source) {
    var n = Numbers.byId(numberId);
    if (!n) throw new Error('Number not found');
    var r = Truecaller.lookupWithRetry(n.phone);
    if (r.sourceStatus === 'NOT_CONFIGURED' || r.sourceStatus === 'SKIPPED') return { looked: false, lookup: r, number: n };
    var res = Monitoring.recordCheck(n.id, r, actor || 'SYSTEM', source || 'API', null);
    return { looked: true, lookup: r, outcome: res.outcome, poolAction: res.poolAction || '', number: Numbers.byId(n.id) };
  },

  isActive: function () { return getSetting('TRUECALLER_SOURCE') === 'API' && Truecaller.configured(); },

  /**
   * Hourly, event-driven lookups (in addition to the daily cycle):
   *  1. new numbers seen in FreJun that were never verified,
   *  2. numbers that made calls today and whose last check is older than TC_RECHECK_HOURS (if set).
   */
  hourly: function () {
    if (!Truecaller.isActive()) return { skipped: true };
    Truecaller._budget = getSettingInt('TC_MAX_CHECKS_PER_RUN') || 40;
    var done = { newNumbers: 0, active: 0, spam: 0 };
    var nums = Db.filter('Numbers', function (n) { return Util.inScope(n) && n.allocationStatus !== 'Suspended'; });
    if (getSettingBool('TC_CHECK_NEW_NUMBERS')) {
      nums.filter(function (n) { return !n.lastVerifiedAt && !n.lastCheckAttemptAt; }).forEach(function (n) {
        if (Truecaller._budget <= 0) return;
        var r = Truecaller.checkNumber(n.id, 'SYSTEM', 'API_NEW_NUMBER');
        if (r.looked) { done.newNumbers++; if (r.lookup.result === SPAM.TRUE) done.spam++; }
      });
    }
    var hrs = getSettingInt('TC_RECHECK_HOURS');
    if (hrs > 0) {
      var cutoff = Util.fmt(new Date(Date.now() - hrs * 3600000));
      var calledToday = {};
      Db.filter('DailyStats', function (r) { return r.date === Util.today() && Number(r.outbound || 0) > 0; }).forEach(function (r) { calledToday[r.numberId] = 1; });
      nums.filter(function (n) { return calledToday[n.id] && (!n.lastCheckAttemptAt || n.lastCheckAttemptAt < cutoff); })
        .sort(function (a, b) { return (a.lastCheckAttemptAt || '') < (b.lastCheckAttemptAt || '') ? -1 : 1; })
        .forEach(function (n) {
          if (Truecaller._budget <= 0) return;
          var r = Truecaller.checkNumber(n.id, 'SYSTEM', 'API_ACTIVE');
          if (r.looked) { done.active++; if (r.lookup.result === SPAM.TRUE) done.spam++; }
        });
    }
    Truecaller._budget = null;
    Jobs.log('TRUECALLER_API', 'OK', JSON.stringify(done));
    return done;
  },

  /** Settings-screen test: shows exactly what the system would conclude, without saving anything. */
  test: function (phone) {
    var np = Util.normalisePhone(phone);
    if (!np.ok) throw new Error('Enter a valid phone number');
    var r = Truecaller.lookup(np.phone);
    return {
      phone: np.phone,
      conclusion: r.sourceStatus === 'OK' ? (r.result === SPAM.TRUE ? 'SPAM' : 'NOT SPAM') : 'UNKNOWN',
      sourceStatus: r.sourceStatus, truecallerName: r.truecallerName || '', spamCategory: r.spamCategory || '',
      categoryRaw: r.categoryRaw || '', score: r.score || '', error: r.error || '', raw: r.raw || ''
    };
  }
};
