/**
 * Auth.gs — role-based access control using Google identity.
 * Deploy the web app as "Execute as: Me", "Who has access: Anyone within <your domain>",
 * so Session.getActiveUser() returns the signed-in Suraasa account.
 *
 * Roles (highest first):
 *   ADMIN    — everything incl. Integration Settings and Users
 *   OPERATOR — allocation, edits, manual overrides, exports, retries, daily check
 *   CHECKER  — daily Truecaller check + read
 *   VIEWER   — read only
 */
var ROLE_LEVEL = { ADMIN: 4, OPERATOR: 3, CHECKER: 2, VIEWER: 1 };

function currentUserEmail() {
  var e = '';
  try { e = Session.getActiveUser().getEmail(); } catch (err) { e = ''; }
  return String(e || '').toLowerCase();
}

/** Triggers run as the owner; label them as SYSTEM in audit logs. */
function actorOrSystem(actor) { return actor || 'SYSTEM'; }

function getUserRole(email) {
  if (!email) return null;
  var u = Db.get('Users', email.toLowerCase());
  if (!u || String(u.active).toUpperCase() !== 'TRUE') return null;
  return ROLE_LEVEL[u.role] ? u.role : null;
}

/** Throws unless the caller holds at least `minRole`. Returns { email, role }. */
function requireRole(minRole) {
  var email = currentUserEmail();
  var role = getUserRole(email);
  if (!role) throw new Error('Access denied: ' + (email || 'unknown user') + ' is not registered in this app. Ask an admin to add you.');
  if (ROLE_LEVEL[role] < ROLE_LEVEL[minRole]) throw new Error('Access denied: this action needs ' + minRole + ' (you are ' + role + ').');
  return { email: email, role: role };
}

function addOrUpdateUser(email, role, active, addedBy) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Invalid email');
  if (!ROLE_LEVEL[role]) throw new Error('Invalid role');
  var existing = Db.get('Users', email);
  if (existing && existing.role === 'ADMIN' && (role !== 'ADMIN' || !active)) {
    var admins = Db.filter('Users', function (u) { return u.role === 'ADMIN' && String(u.active).toUpperCase() === 'TRUE'; });
    if (admins.length <= 1) throw new Error('Cannot remove the last active admin.');
  }
  Db.upsert('Users', {
    email: email, role: role, active: active ? 'TRUE' : 'FALSE',
    addedBy: existing ? existing.addedBy : addedBy, addedAt: existing ? existing.addedAt : Util.now()
  });
}
