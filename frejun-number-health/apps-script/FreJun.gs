/**
 * FreJun.gs — FreJun Dialer API connector.
 *
 * Verified against FreJun's published Dialer API docs (frejun.com/docs/dialer/api-reference/virtual-number-management, checked 24 Nov 2026):
 *   Full paths are /api/v2/integrations/... ; both endpoints need the "manage numbers" permission.
 *   GET  /integrations/retrieve-virtual-numbers/   -> data[]: name, number, country_code, virtual_number_id,
 *                                                     inbound_user_id, outbound_user_ids[]
 *   GET  /integrations/users/                       -> data[]: user_id, first_name, last_name, email, virtual_numbers[]
 *   Auth: "Authorization: Api-Key <key>" (or OAuth Bearer). Optional ?email= sets the acting user.
 *   Rate limits: 200 requests/min and 10,000/day per endpoint; 429 when exceeded.
 * There is NO documented endpoint to rename a virtual number. Renames are therefore manual tasks,
 * confirmed when this sync reads the new `name` back. FREJUN_RENAME_PATH can enable an API later.
 */
var FreJun = {
  configured: function () { return getSettingBool('FREJUN_ENABLED') && !!getSecret('FREJUN_API_KEY'); },

  request: function (method, path, body, authOverride) {
    var key = getSecret('FREJUN_API_KEY');
    if (!key && !authOverride) return { ok: false, retryable: false, error: 'FreJun API key not configured' };
    var base = String(getSetting('FREJUN_BASE_URL')).replace(/\/+$/, '');
    var url = base + path;
    var acting = getSecret('FREJUN_ACTING_EMAIL');
    if (acting) url += (url.indexOf('?') >= 0 ? '&' : '?') + 'email=' + encodeURIComponent(acting);
    var scheme = getSetting('FREJUN_AUTH_SCHEME') === 'Bearer' ? 'Bearer ' : 'Api-Key ';
    var opts = { method: method, muteHttpExceptions: true, headers: { Authorization: authOverride || (scheme + key) }, contentType: 'application/json' };
    if (body) opts.payload = JSON.stringify(body);
    var last;
    for (var attempt = 1; attempt <= 3; attempt++) {
      try {
        var res = UrlFetchApp.fetch(url, opts);
        var code = res.getResponseCode();
        var raw = res.getContentText();
        var json = Util.safeJson(raw, null);
        if (code >= 200 && code < 300) {
          if (json && json.success === false) return { ok: false, retryable: false, code: code, raw: raw, error: 'FreJun: ' + (json.message || 'success=false') };
          return { ok: true, code: code, json: json, raw: Util.truncate(raw, 500) };
        }
        last = { ok: false, code: code, raw: raw, retryable: code === 429 || code >= 500, error: 'FreJun HTTP ' + code + ': ' + Util.truncate(raw, 300) };
        if (!last.retryable) return last;
      } catch (e) {
        last = { ok: false, retryable: true, error: 'FreJun network error: ' + e.message };
      }
      if (attempt < 3) Utilities.sleep(1000 * Math.pow(2, attempt));
    }
    return last;
  },

  listNumbers: function () {
    var r = FreJun.request('get', '/integrations/retrieve-virtual-numbers/');
    if (!r.ok) return r;
    if (!r.json || !Array.isArray(r.json.data)) return { ok: false, retryable: false, error: 'Unexpected FreJun response shape (no data[]): ' + r.raw };
    return { ok: true, data: r.json.data };
  },

  listUsers: function () {
    var r = FreJun.request('get', '/integrations/users/');
    if (!r.ok) return r;
    if (!r.json || !Array.isArray(r.json.data)) return { ok: false, retryable: false, error: 'Unexpected FreJun users response (no data[]): ' + r.raw };
    return { ok: true, data: r.json.data };
  },

  /** POST /integrations/assign-virtual-numbers/ — operation 'add' | 'remove'. */
  assignNumber: function (userId, virtualNumberId, operation, inbound) {
    var body = { user_id: userId, operation: operation, outbound_cvn_ids: [virtualNumberId] };
    if (inbound) body.inbound_cvn_ids = [virtualNumberId];
    return FreJun.request('post', '/integrations/assign-virtual-numbers/', body);
  },

  /**
   * Register a webhook (POST /integrations/create-webhook/). FreJun requires OAuth app credentials here:
   * Authorization: Bearer base64(client_id:client_secret). One event per webhook; we use call.summary.
   */
  createWebhook: function (callbackUrl, event) {
    var id = getSecret('FREJUN_CLIENT_ID'), secret = getSecret('FREJUN_CLIENT_SECRET');
    if (!id || !secret) return { ok: false, error: 'Save FREJUN_CLIENT_ID and FREJUN_CLIENT_SECRET (FreJun > Settings > Developer > your app) first, or create the webhook in FreJun manually' };
    var auth = 'Bearer ' + Utilities.base64Encode(id + ':' + secret);
    return FreJun.request('post', '/integrations/create-webhook/', { event: event || 'call.summary', callback_url: callbackUrl }, auth);
  },

  /** Only used if FreJun provides a rename endpoint and FREJUN_RENAME_PATH is set. */
  renameNumber: function (virtualNumberId, name) {
    var path = String(getSetting('FREJUN_RENAME_PATH') || '').trim();
    if (!path) return { ok: false, retryable: false, error: 'No FreJun rename endpoint configured (FreJun publishes none)' };
    var r = FreJun.request(String(getSetting('FREJUN_RENAME_METHOD') || 'PATCH').toLowerCase(), path.replace('{virtual_number_id}', encodeURIComponent(virtualNumberId)), { name: name });
    return r;
  },

  /** Integration Settings > Test connection. Does not change any data. */
  testConnection: function () {
    var r = FreJun.listNumbers();
    if (!r.ok) {
      var hint = '';
      if (r.code === 404) hint = ' — try switching FREJUN_BASE_URL between /api/v1 and /api/v2';
      if (r.code === 401) hint = ' — check the API key and FREJUN_AUTH_SCHEME';
      if (r.code === 403) hint = ' — the acting FreJun user needs the "manage numbers" permission';
      return { ok: false, message: r.error + hint };
    }
    var u = FreJun.listUsers();
    return {
      ok: true,
      message: 'Connected. ' + r.data.length + ' virtual numbers' + (u.ok ? ', ' + u.data.length + ' users' : ' (users endpoint failed: ' + u.error + ')') + '.',
      sample: r.data.slice(0, 3).map(function (v) { return { name: v.name, number: v.number, outbound_users: (v.outbound_user_ids || []).length }; })
    };
  },

  phoneOf: function (vn) {
    var num = String(vn.number || '');
    if (num.charAt(0) === '+') return Util.normalisePhone(num);
    var digits = num.replace(/\D/g, '');
    var cc = String(vn.country_code || '').replace(/\D/g, '');
    if (cc && digits.indexOf(cc) !== 0 && digits.length <= 10) return Util.normalisePhone('+' + cc + digits.replace(/^0+/, ''));
    return Util.normalisePhone(digits);
  },

  /**
   * Hourly sync: register new FreJun numbers, map platforms, read back names (confirming renames),
   * and detect outbound-user changes as assignments. Returns a summary.
   */
  sync: function (actor) {
    if (!FreJun.configured()) return { status: 'NOT_CONFIGURED', message: 'FreJun API not connected' };
    var nums = FreJun.listNumbers();
    var users = nums.ok ? FreJun.listUsers() : null;
    var props = PropertiesService.getScriptProperties();
    if (!nums.ok || !users.ok) {
      var err = (!nums.ok ? nums : users).error;
      var fails = parseInt(props.getProperty('FREJUN_SYNC_FAILS') || '0', 10) + 1;
      props.setProperty('FREJUN_SYNC_FAILS', String(fails));
      Jobs.log('FREJUN_SYNC', 'FAILED', err);
      if (fails === 3) Slack.failure({ platform: 'FreJun', operation: 'Hourly sync (3 consecutive failures)', error: err, retries: fails });
      return { status: 'FAILED', message: err };
    }
    props.setProperty('FREJUN_SYNC_FAILS', '0');

    var userMap = {};
    users.data.forEach(function (u) {
      userMap[u.user_id] = { email: String(u.email || '').toLowerCase(), name: [u.first_name, u.last_name].filter(Boolean).join(' ').trim(), id: u.user_id };
      var rep = userMap[u.user_id].email && Db.get('Reps', userMap[u.user_id].email);
      if (rep && rep.frejunUserId !== u.user_id) Db.update('Reps', rep.email, { frejunUserId: u.user_id, updatedAt: Util.now() });
    });

    var s = { status: 'OK', seen: 0, registered: 0, confirmed: 0, nameChanges: 0, assignments: 0, mismatches: 0, notFound: 0, errors: [] };
    var seenIds = {};
    var stamp = 'FreJun: synced ' + Util.fmt(new Date(), 'dd MMM HH:mm');

    nums.data.forEach(function (vn) {
      try {
        s.seen++;
        var np = FreJun.phoneOf(vn);
        if (!np.ok) { s.errors.push('FreJun number "' + vn.number + '": ' + np.error); return; }
        var n = Numbers.byPhone(np.phone);
        if (!n) {
          var reg = Numbers.register({ phone: np.phone, platform: 'FreJun', frejunName: vn.name || '', frejunNumberId: vn.virtual_number_id }, actor, 'FREJUN_SYNC');
          if (!reg.ok) { s.errors.push(reg.error); return; }
          n = reg.number; s.registered++;
        }
        seenIds[n.id] = true;
        var patch = { frejunNumberId: vn.virtual_number_id || n.frejunNumberId, integrationStatus: stamp, lastSyncedAt: Util.now(),
          frejunCreatedAt: vn.created_at || n.frejunCreatedAt || '', frejunUserId: (vn.outbound_user_ids || []).join(',') };
        if (!Util.isFrejun(n.platform)) {
          patch.platform = Numbers.mergePlatform(n.platform, 'FreJun');
          History.log(n, EVENT.PLATFORM_MAPPED, n.platform, patch.platform, { source: 'FREJUN_SYNC', actor: actor });
        }
        var observedName = String(vn.name || '');
        if (observedName !== n.frejunName) {
          History.log(n, EVENT.FREJUN_NAME_OBSERVED, n.frejunName, observedName, { source: 'FREJUN_SYNC', actor: actor, api: 'retrieve-virtual-numbers' });
          patch.frejunName = observedName;
          patch.lastNameChangeAt = Util.now();
          s.nameChanges++;
        }
        n = Numbers.save(n, patch, actor);

        // Read-back confirmation of pending renames.
        if (n.frejunTargetName && observedName === n.frejunTargetName && n.frejunSyncStatus !== 'IN_SYNC') {
          Queue.confirmFromObservation(n, observedName);
          n = Numbers.save(n, { frejunSyncStatus: 'IN_SYNC', actionRequired: Numbers.clearAction(n.actionRequired, 'FreJun') }, actor);
          History.log(n, EVENT.FREJUN_RENAME_CONFIRMED, '', observedName, { source: 'FREJUN_SYNC', actor: actor, api: 'Verified by retrieve-virtual-numbers', status: 'CONFIRMED' });
          s.confirmed++;
        } else if (n.frejunTargetName && observedName !== n.frejunTargetName && n.frejunSyncStatus === 'IN_SYNC') {
          n = Numbers.save(n, { frejunSyncStatus: 'DRIFTED', actionRequired: Numbers.addAction(n.actionRequired, 'FreJun name changed outside the app (rule expects "' + n.frejunTargetName + '")') }, actor);
        } else if (!n.frejunTargetName && n.frejunSyncStatus === 'NOT_SYNCED') {
          n = Numbers.save(n, { frejunSyncStatus: 'IN_SYNC' }, actor);
        }

        s.assignConfirmed = (s.assignConfirmed || 0) + Queue.confirmAssignments(n, vn.outbound_user_ids || [], actor);
        n = Numbers.byId(n.id);
        FreJun._detectAssignment(n, vn, userMap, actor, s);
      } catch (e) {
        s.errors.push(String(vn.number) + ': ' + e.message);
      }
    });

    Db.filter('Numbers', function (n) { return Util.isFrejun(n.platform) && !seenIds[n.id]; }).forEach(function (n) {
      s.notFound++;
      if (n.frejunSyncStatus !== 'NOT_ON_FREJUN') {
        Numbers.save(n, { frejunSyncStatus: 'NOT_ON_FREJUN', integrationStatus: 'FreJun: not found in account (' + Util.fmt(new Date(), 'dd MMM HH:mm') + ')', actionRequired: Numbers.addAction(n.actionRequired, 'FreJun: number not found in account — check platform mapping') }, actor);
      }
    });

    if (s.errors.length) s.status = 'PARTIAL';
    Jobs.log('FREJUN_SYNC', s.status, JSON.stringify(s));
    return s;
  },

  _detectAssignment: function (n, vn, userMap, actor, s) {
    var out = vn.outbound_user_ids || [];
    var observed = out.length === 0 ? '' : out.length === 1 ? (userMap[out[0]] ? userMap[out[0]].email : 'UNKNOWN_USER:' + out[0]) : 'MULTIPLE:' + out.length;
    var prevObserved = n.frejunObservedUser;
    if (observed === prevObserved) return;
    n = Numbers.save(n, { frejunObservedUser: observed }, actor);
    if (!observed || observed.indexOf('UNKNOWN_USER') === 0) return;
    if (observed.indexOf('MULTIPLE') === 0) {
      Numbers.save(n, { actionRequired: Numbers.addAction(n.actionRequired, 'FreJun: ' + out.length + ' outbound users — choose the representative here') }, actor);
      return;
    }
    if (observed === n.repEmail || !getSettingBool('FREJUN_AUTO_ASSIGN')) return;

    var u = userMap[out[0]];
    var rep = Db.get('Reps', observed);
    if (!rep) {
      if (!u.name) {
        Numbers.save(n, { actionRequired: Numbers.addAction(n.actionRequired, 'FreJun user ' + observed + ' has no name — add them to Reps') }, actor);
        return;
      }
      rep = Allocation.upsertRep({ email: observed, fullName: u.name, frejunUserId: u.id }, actor, 'FREJUN_SYNC');
    }
    var firstObservation = !prevObserved;
    if ((n.allocationStatus === 'Quarantined' || n.allocationStatus === 'Suspended' || Util.isEffectivelySpam(n)) && getSettingBool('ENFORCE_QUARANTINE') && getSettingBool('FREJUN_PUSH_ASSIGNMENTS')) {
      // Someone handed out a quarantined/suspended/spam number in FreJun: take it back.
      s.enforced = (s.enforced || 0) + 1;
      History.log(n, EVENT.FREJUN_ASSIGNMENT_MISMATCH, n.allocationStatus, observed, { source: 'FREJUN_SYNC', actor: actor, status: 'ENFORCED', api: 'Number is ' + (Util.isEffectivelySpam(n) ? 'spam' : n.allocationStatus) + ' in the portal — removing FreJun user' });
      Queue.enqueueAssign(n, observed, 'remove', actor, 'ENFORCE', u.id);
      return;
    }
    if (n.allocationStatus === 'Quarantined' || n.allocationStatus === 'Suspended' || Util.isEffectivelySpam(n) || (firstObservation && n.repEmail && n.assignmentSource !== 'FREJUN_SYNC')) {
      s.mismatches++;
      History.log(n, EVENT.FREJUN_ASSIGNMENT_MISMATCH, n.repEmail || n.allocationStatus, observed, { source: 'FREJUN_SYNC', actor: actor, status: 'NEEDS_REVIEW' });
      Numbers.save(n, { actionRequired: Numbers.addAction(n.actionRequired, 'FreJun outbound user is ' + observed + ' but portal says ' + (n.repEmail || n.allocationStatus)) }, actor);
      return;
    }
    var res = Allocation.assign(n.id, observed, Util.today(), actor, 'FREJUN_SYNC');
    if (res.changed) {
      s.assignments++;
      if (firstObservation) {
        var m = Numbers.byId(n.id);
        Numbers.save(m, { actionRequired: Numbers.addAction(m.actionRequired, 'Assignment date set to first FreJun sync — correct it if the real date differs') }, actor);
      }
    }
  }
};
