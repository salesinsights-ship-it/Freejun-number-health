/**
 * Numbers.gs — Number Master: registration, bulk import, edits, naming rules.
 */
var Numbers = {
  byId: function (id) { return Db.get('Numbers', id); },
  byPhone: function (phone) { return Db.find('Numbers', function (n) { return n.phone === phone; }); },

  /** Persist a patch with audit stamps. Returns the merged record. */
  save: function (n, patch, actor) {
    patch.updatedAt = Util.now();
    patch.lastUpdatedBy = actorOrSystem(actor);
    return Db.update('Numbers', n.id, patch);
  },

  /**
   * Register a new number. Returns { ok, number, duplicate, error }.
   * fields: phone, platform, superdashName, frejunName, frejunNumberId, remarks
   */
  register: function (fields, actor, source) {
    var np = Util.normalisePhone(fields.phone);
    if (!np.ok) return { ok: false, error: np.error };
    var existing = Numbers.byPhone(np.phone);
    if (existing) return { ok: false, duplicate: true, number: existing, error: 'Already registered: ' + np.phone };
    var platform = fields.platform || 'FreJun';
    if (PLATFORMS.indexOf(platform) < 0) return { ok: false, error: 'Invalid platform "' + platform + '"' };
    if (platform === 'Superdash' && source !== 'LEGACY') return { ok: false, error: 'Superdash is out of scope — only FreJun numbers are managed' };
    var now = Util.now();
    var n = {
      id: Util.uid('N'),
      phone: np.phone,
      platform: platform,
      portalName: '',
      frejunName: fields.frejunName || '',
      superdashName: fields.superdashName || '',
      truecallerName: '',
      spamStatus: SPAM.UNKNOWN,
      lastKnownSpamStatus: '',
      spamCategory: '',
      everSpam: 'FALSE',
      allocationStatus: 'Available',
      frejunNumberId: fields.frejunNumberId || '',
      frejunSyncStatus: Util.isFrejun(platform) ? 'NOT_SYNCED' : 'N/A',
      consecutiveFailures: '0',
      integrationStatus: Numbers.integrationLabel(platform),
      actionRequired: 'Awaiting first Truecaller verification',
      remediationStatus: '',
      remarks: fields.remarks || '',
      createdAt: now,
      updatedAt: now,
      lastUpdatedBy: actorOrSystem(actor)
    };
    Db.insert('Numbers', n);
    History.log(n, EVENT.REGISTERED, '', n.phone, { source: source || 'APP', actor: actor });
    History.log(n, EVENT.PLATFORM_MAPPED, '', platform, { source: source || 'APP', actor: actor });
    return { ok: true, number: Numbers.byId(n.id) };
  },

  integrationLabel: function (platform) {
    var parts = [];
    if (Util.isFrejun(platform)) parts.push(getSettingBool('FREJUN_ENABLED') ? 'FreJun: awaiting sync' : 'FreJun: API not connected');
    return parts.join(' | ');
  },

  /** Merge a newly seen platform into the existing mapping. */
  mergePlatform: function (current, seen) {
    if (!current) return seen;
    if (current === seen || current === 'Both') return current;
    return 'Both';
  },

  /** Portal (this system) display name. Allocation name wins; unassigned spam numbers show their Truecaller name. */
  portalNameFor: function (n) {
    if (n.allocationStatus === 'Assigned' && n.allocationName) return n.allocationName;
    if (Util.isEffectivelySpam(n) && n.truecallerName) return n.truecallerName;
    return '';
  },

  /**
   * What the number should be called on FreJun, or null if no rule applies.
   * Spam rule: Truecaller name. Allocation rule: "Full Name - DD MMM YYYY".
   * FREJUN_NAME_PRIORITY decides which wins when an assigned number is spam.
   */
  desiredFrejunName: function (n) {
    if (!Util.isFrejun(n.platform)) return null;
    var spam = Util.isEffectivelySpam(n) && !!n.truecallerName;
    var assigned = n.allocationStatus === 'Assigned' && !!n.allocationName;
    if (spam && (getSetting('FREJUN_NAME_PRIORITY') !== 'ALLOCATION_FIRST' || !assigned)) return n.truecallerName;
    if (assigned) return n.allocationName;
    return null;
  },

  /** Recompute portal name; logs a change. Returns the merged record. */
  applyPortalName: function (n, actor, source) {
    var desired = Numbers.portalNameFor(n);
    if (desired === n.portalName) return n;
    var prev = n.portalName;
    n = Numbers.save(n, { portalName: desired, lastNameChangeAt: Util.now() }, actor);
    History.log(n, EVENT.PORTAL_NAME_CHANGED, prev, desired, { source: source, actor: actor });
    return n;
  },

  /**
   * Bring FreJun in line with the naming rules.
   * context 'MONITORING' only ever touches spam numbers (non-spam numbers are never renamed by monitoring).
   * Returns { status: 'N/A'|'IN_SYNC'|'QUEUED', target }.
   */
  reconcileFrejun: function (n, context, actor) {
    var target = Numbers.desiredFrejunName(n);
    if (!target) return { status: 'N/A', number: n };
    if (context === 'MONITORING' && !Util.isEffectivelySpam(n)) return { status: 'N/A', number: n };
    if (getSetting('FREJUN_RENAME_MODE') === 'OFF') {
      // FreJun has no rename API: the portal is the name of record; never queue rename work.
      Queue.supersedeRenames(n.id, 'Rename mode OFF — portal is the name of record');
      n = Numbers.save(n, { frejunTargetName: target, frejunSyncStatus: target === n.frejunName ? 'IN_SYNC' : 'PORTAL_NAME_ONLY', actionRequired: Numbers.clearAction(n.actionRequired, 'Rename on FreJun') }, actor);
      return { status: 'OFF', target: target, number: n };
    }
    if (target === n.frejunName) {
      Queue.supersedeRenames(n.id, 'Name already matches');
      n = Numbers.save(n, { frejunTargetName: target, frejunSyncStatus: 'IN_SYNC', actionRequired: Numbers.clearAction(n.actionRequired, 'FreJun') }, actor);
      return { status: 'IN_SYNC', target: target, number: n };
    }
    var op = Queue.enqueueRename(n, target, context, actor);
    n = Numbers.byId(n.id);
    return { status: op.status, target: target, number: n };
  },

  /** Remove action-required fragments that mention a keyword. */
  clearAction: function (action, keyword) {
    return String(action || '').split(' | ').filter(function (a) { return a && a.indexOf(keyword) < 0; }).join(' | ');
  },
  addAction: function (action, text) {
    var parts = String(action || '').split(' | ').filter(String);
    if (parts.indexOf(text) < 0) parts.push(text);
    return parts.join(' | ');
  },

  /** Editable fields from the UI (manual corrections), all audited. */
  editFields: function (id, patch, actor) {
    var allowed = { platform: 1, superdashName: 1, remarks: 1, actionRequired: 1 }; // remediation status follows its case
    var n = Numbers.byId(id);
    if (!n) throw new Error('Number not found');
    var changes = {};
    Object.keys(patch).forEach(function (k) {
      if (!allowed[k]) throw new Error('Field not editable: ' + k);
      var v = String(patch[k] === null || patch[k] === undefined ? '' : patch[k]).trim();
      if (k === 'platform' && ['FreJun', 'Both'].indexOf(v) < 0) throw new Error('Platform must be FreJun (Superdash is out of scope)');
      if (k === 'remediationStatus' && v && REMEDIATION_STATUSES.indexOf(v) < 0) throw new Error('Invalid remediation status');
      if (v !== n[k]) changes[k] = v;
    });
    if (!Object.keys(changes).length) return n;
    if (changes.platform) {
      changes.integrationStatus = Numbers.integrationLabel(changes.platform);
      if (!Util.isFrejun(changes.platform)) changes.frejunSyncStatus = 'N/A';
    }
    var before = n;
    n = Numbers.save(n, changes, actor);
    Object.keys(changes).forEach(function (k) {
      if (k === 'integrationStatus' || k === 'frejunSyncStatus') return;
      var type = k === 'platform' ? EVENT.PLATFORM_MAPPED : k === 'superdashName' ? EVENT.SUPERDASH_NAME_CHANGED :
        k === 'remediationStatus' ? EVENT.REMEDIATION_UPDATED : EVENT.MANUAL_OVERRIDE;
      History.log(n, type, (k === 'remarks' || k === 'actionRequired' ? k + ': ' : '') + before[k], changes[k], { actor: actor });
    });
    if (changes.superdashName) n = Numbers.save(n, { lastNameChangeAt: Util.now() }, actor);
    return n;
  },

  /**
   * Bulk import (rows already parsed from CSV/XLSX in the browser).
   * row keys: phone, platform, superdashName, frejunName, repEmail, assignmentDate, allocationStatus, remarks
   */
  importRows: function (rows, updateExisting, actor) {
    var report = { created: 0, updated: 0, assigned: 0, duplicatesInFile: [], skippedExisting: [], errors: [] };
    var seen = {};
    rows.forEach(function (r, i) {
      var line = i + 2; // header is line 1
      try {
        var np = Util.normalisePhone(r.phone);
        if (!np.ok) { report.errors.push('Row ' + line + ': ' + np.error); return; }
        if (seen[np.phone]) { report.duplicatesInFile.push('Row ' + line + ': ' + np.phone + ' (same as row ' + seen[np.phone] + ')'); return; }
        seen[np.phone] = line;
        var platform = String(r.platform || '').trim();
        if (platform) {
          var match = PLATFORMS.filter(function (p) { return p.toLowerCase() === platform.toLowerCase(); })[0];
          if (!match) { report.errors.push('Row ' + line + ': invalid platform "' + platform + '"'); return; }
          platform = match;
        }
        var n = Numbers.byPhone(np.phone);
        if (!n) {
          var res = Numbers.register({ phone: np.phone, platform: platform || 'FreJun', superdashName: r.superdashName, frejunName: r.frejunName, remarks: r.remarks }, actor, 'IMPORT');
          if (!res.ok) { report.errors.push('Row ' + line + ': ' + res.error); return; }
          n = res.number;
          report.created++;
        } else if (!updateExisting) {
          report.skippedExisting.push(np.phone); return;
        } else {
          var patch = {};
          if (platform) patch.platform = Numbers.mergePlatform(n.platform, platform);
          if (r.superdashName) patch.superdashName = String(r.superdashName);
          if (r.remarks) patch.remarks = String(r.remarks);
          var p = {};
          Object.keys(patch).forEach(function (k) { if (patch[k] !== n[k]) p[k] = patch[k]; });
          if (Object.keys(p).length) { n = Numbers.editFields(n.id, p, actor); report.updated++; }
        }
        if (r.repEmail) {
          var res2 = Allocation.assign(n.id, r.repEmail, r.assignmentDate || Util.today(), actor, 'IMPORT');
          if (res2.changed) report.assigned++;
        } else if (r.allocationStatus === 'Suspended') {
          Allocation.setStatus(n.id, 'Suspended', actor, 'IMPORT');
        }
      } catch (e) {
        report.errors.push('Row ' + line + ': ' + e.message);
      }
    });
    return report;
  }
};
