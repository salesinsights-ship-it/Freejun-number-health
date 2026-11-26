/**
 * Number Health Management System (NHMS)
 * Config.gs — schema, settings and secrets.
 *
 * The Google Sheet this script is bound to is the database (single source of truth).
 * Every tab below is created by setup(). Column headers are human-readable labels;
 * code refers to columns by key.
 */

var APP = {
  NAME: 'Number Health Management System',
  TZ: 'Asia/Kolkata',
  VERSION: '3.0.0'
};

/** Tab schemas: [key, Header label]. Order = column order. */
var SCHEMA = {
  Numbers: [
    ['id', 'Number ID'],
    ['phone', 'Phone Number'],
    ['platform', 'Telephony Platform'],
    ['portalName', 'Current Portal Name'],
    ['frejunName', 'Current FreJun Name'],
    ['superdashName', 'Current Superdash Name'],
    ['truecallerName', 'Truecaller Name'],
    ['spamStatus', 'Truecaller Spam Status'],
    ['lastKnownSpamStatus', 'Last Verified Spam Status'],
    ['spamCategory', 'Spam Category'],
    ['everSpam', 'Ever Marked Spam'],
    ['firstSpamDetectedAt', 'First Spam Detection Date'],
    ['lastSpamDetectedAt', 'Latest Spam Detection Date'],
    ['spamClearedAt', 'Spam Cleared Date'],
    ['repEmail', 'Assigned Representative Email'],
    ['repName', 'Assigned Representative'],
    ['assignmentDate', 'Assignment Date'],
    ['allocationName', 'Allocation Name'],
    ['allocationStatus', 'Number Allocation Status'],
    ['assignmentSource', 'Assignment Source'],
    ['quarantineReason', 'Quarantine Reason'],
    ['quarantineUntil', 'Return-to-Pool Date'],
    ['frejunPushStatus', 'FreJun Assignment Sync'],
    ['frejunUserId', 'FreJun Assigned User ID'],
    ['frejunCreatedAt', 'FreJun Number Created'],
    ['lastSyncedAt', 'Last FreJun Sync'],
    ['frejunNumberId', 'FreJun Virtual Number ID'],
    ['frejunObservedUser', 'FreJun Observed Outbound User'],
    ['frejunTargetName', 'FreJun Target Name'],
    ['frejunSyncStatus', 'FreJun Name Sync Status'],
    ['lastVerifiedAt', 'Last Verified Date'],
    ['lastCheckAttemptAt', 'Last Check Attempt'],
    ['consecutiveFailures', 'Consecutive Verification Failures'],
    ['lastStatusChangeAt', 'Last Status Change Date'],
    ['lastNameChangeAt', 'Last Name Change Date'],
    ['lastUpdatedBy', 'Last Updated By'],
    ['actionRequired', 'Action Required'],
    ['integrationStatus', 'Integration Status'],
    ['remediationStatus', 'Remediation Status'],
    ['remediationCaseId', 'Remediation Case ID'],
    ['healthStatus', 'Health Status'],
    ['healthScore', 'Overall Health Score'],
    ['reputationHealth', 'Reputation Health'],
    ['connectivityHealth', 'Connectivity Health'],
    ['connectivityScore', 'Connectivity Score'],
    ['connectivityTrend', 'Connectivity Trend'],
    ['riskSignals', 'Risk Signals'],
    ['healthReasons', 'Health Explanation'],
    ['answerRateToday', 'Answer Rate Today (so far)'],
    ['answerRateYesterday', 'Daily Answer Rate (yesterday)'],
    ['answerRate7d', '7-Day Answer Rate'],
    ['answerRatePrev7d', 'Previous 7-Day Answer Rate'],
    ['answerRate30d', '30-Day Answer Rate'],
    ['calls7d', 'Eligible Outbound Calls (7d)'],
    ['callsPrev7d', 'Eligible Outbound Calls (prev 7d)'],
    ['connectivityAlertState', 'Connectivity Alert State'],
    ['diagnosisCause', 'Connectivity Drop — Likely Cause'],
    ['diagnosisDetail', 'Connectivity Drop — Evidence'],
    ['diagnosisAt', 'Connectivity Drop — Diagnosed At'],
    ['healthUpdatedAt', 'Health Updated At'],
    ['remarks', 'Remarks'],
    ['createdAt', 'Created At'],
    ['updatedAt', 'Updated At']
  ],
  Reps: [
    ['email', 'Email'],
    ['fullName', 'Full Name'],
    ['frejunUserId', 'FreJun User ID'],
    ['slackUserId', 'Slack Member ID'],
    ['autoSwapDates', 'Auto-swap Dates'],
    ['team', 'Team'],
    ['active', 'Active'],
    ['source', 'Source'],
    ['updatedAt', 'Updated At']
  ],
  Cycles: [
    ['cycleId', 'Cycle (Date)'],
    ['source', 'Data Source'],
    ['status', 'Status'],
    ['openedAt', 'Opened At'],
    ['closedAt', 'Closed At'],
    ['total', 'Numbers Due'],
    ['verified', 'Verified'],
    ['failed', 'Failed / Not Checked'],
    ['remindersSent', 'Reminders Sent'],
    ['summaryPosted', 'Summary Posted'],
    ['stats', 'Stats JSON']
  ],
  Checks: [
    ['checkId', 'Check ID'],
    ['cycleId', 'Cycle'],
    ['numberId', 'Number ID'],
    ['phone', 'Phone Number'],
    ['result', 'Result (TRUE/FALSE/UNKNOWN)'],
    ['truecallerName', 'Truecaller Name'],
    ['spamCategory', 'Spam Category'],
    ['source', 'Source'],
    ['sourceStatus', 'Source Response Status'],
    ['outcome', 'Outcome'],
    ['checkedBy', 'Checked By'],
    ['checkedAt', 'Verification Timestamp'],
    ['error', 'Note / Error']
  ],
  History: [
    ['eventId', 'Event ID'],
    ['timestamp', 'Timestamp'],
    ['numberId', 'Number ID'],
    ['phone', 'Phone Number'],
    ['eventType', 'Event Type'],
    ['previousValue', 'Previous Value'],
    ['newValue', 'New Value'],
    ['source', 'Source'],
    ['apiResponse', 'API Response / Error'],
    ['actionStatus', 'Action Status'],
    ['actor', 'Actor']
  ],
  Queue: [
    ['opId', 'Operation ID'],
    ['createdAt', 'Created At'],
    ['numberId', 'Number ID'],
    ['phone', 'Phone Number'],
    ['opType', 'Operation'],
    ['payload', 'Payload JSON'],
    ['status', 'Status'],
    ['attempts', 'Attempts'],
    ['maxAttempts', 'Max Attempts'],
    ['nextAttemptAt', 'Next Attempt At'],
    ['lastAttemptAt', 'Last Attempt At'],
    ['lastError', 'Last Error'],
    ['completedAt', 'Completed At'],
    ['alerted', 'Failure Alerted']
  ],
  Exports: [
    ['exportId', 'Export ID'],
    ['timestamp', 'Exported At'],
    ['user', 'User'],
    ['format', 'Format'],
    ['mode', 'Mode'],
    ['filters', 'Filters JSON'],
    ['recordCount', 'Record Count'],
    ['filename', 'Filename'],
    ['fileId', 'Retained File ID'],
    ['retainedUntil', 'Retained Until']
  ],
  DailyStats: [
    ['key', 'Key (date|number)'],
    ['date', 'Date'],
    ['numberId', 'Number ID'],
    ['phone', 'Phone Number'],
    ['source', 'Source'],
    ['outbound', 'Outbound Calls'],
    ['eligible', 'Eligible Outbound Attempts'],
    ['answered', 'Answered'],
    ['connected', 'Connected (>= min duration)'],
    ['notAnswered', 'Not Answered'],
    ['busy', 'Busy'],
    ['failed', 'Failed (carrier/network)'],
    ['excluded', 'Excluded (platform/blocked/in progress/unmapped)'],
    ['inbound', 'Inbound Calls'],
    ['durationSec', 'Outbound Duration (s)'],
    ['answeredDurationSec', 'Answered Duration (s)'],
    ['uniqueContacts', 'Unique Contacts'],
    ['topCaller', 'Main Caller (FreJun user)'],
    ['unmapped', 'Unmapped Statuses'],
    ['complete', 'Day Complete'],
    ['computedAt', 'Computed At']
  ],
  WebhookInbox: [
    ['rowId', 'Row ID'],
    ['receivedAt', 'Received At'],
    ['event', 'Event'],
    ['callId', 'Call ID'],
    ['virtualNumber', 'Virtual Number'],
    ['status', 'Call Status'],
    ['callType', 'Call Type'],
    ['startTime', 'Start Time'],
    ['durationMs', 'Duration (ms)'],
    ['answerTime', 'Answer Time'],
    ['creator', 'Call Creator'],
    ['candidate', 'Contact Number']
  ],
  Remediation: [
    ['caseId', 'Case ID'],
    ['numberId', 'Number ID'],
    ['phone', 'Phone Number'],
    ['status', 'Case Status'],
    ['owner', 'Owner'],
    ['openedAt', 'Opened At'],
    ['detectedAt', 'Spam Detected At'],
    ['evidence', 'Evidence / Source'],
    ['repAtDetection', 'Representative at Detection'],
    ['submittedAt', 'Correction Request Submitted'],
    ['submissionChannel', 'Submission Channel'],
    ['reference', 'Reference / Ticket'],
    ['responseAt', 'Response Received'],
    ['response', 'Response'],
    ['practiceReview', 'Calling Practice Review'],
    ['resolvedAt', 'Resolved At'],
    ['reviewAfter', 'Post-resolution Review Due'],
    ['reviewOutcome', 'Review Outcome'],
    ['notes', 'Notes'],
    ['updatedAt', 'Updated At'],
    ['updatedBy', 'Updated By']
  ],
  Users: [
    ['email', 'Email'],
    ['role', 'Role'],
    ['active', 'Active'],
    ['addedBy', 'Added By'],
    ['addedAt', 'Added At']
  ],
  Settings: [
    ['key', 'Key'],
    ['value', 'Value'],
    ['description', 'Description']
  ],
  RunLog: [
    ['runId', 'Run ID'],
    ['job', 'Job'],
    ['startedAt', 'Started At'],
    ['finishedAt', 'Finished At'],
    ['status', 'Status'],
    ['details', 'Details']
  ]
};

var PRIMARY_KEYS = {
  Numbers: 'id', Reps: 'email', Cycles: 'cycleId', Checks: 'checkId', History: 'eventId',
  Queue: 'opId', Exports: 'exportId', Users: 'email', Settings: 'key', RunLog: 'runId',
  DailyStats: 'key', WebhookInbox: 'rowId', Remediation: 'caseId'
};

/** Enumerations */
var PLATFORMS = ['Superdash', 'FreJun', 'Both'];
var ALLOCATION_STATUSES = ['Available', 'Assigned', 'Quarantined', 'Suspended'];
var SPAM = { TRUE: 'TRUE', FALSE: 'FALSE', UNKNOWN: 'UNKNOWN' };
var ROLES = ['ADMIN', 'OPERATOR', 'CHECKER', 'VIEWER'];
var SPAM_CATEGORIES = ['Spam (generic)', 'Telemarketing', 'Sales', 'Scam / Fraud', 'Nuisance', 'Other'];
var REMEDIATION_STATUSES = ['Pending', 'Submitted', 'Resolved', 'Closed'];
var CASE_STATUSES = ['Open', 'Request Submitted', 'Awaiting Response', 'Resolved', 'Closed - Unresolved'];
var SUBMISSION_CHANNELS = ['Truecaller support / dispute form', 'Truecaller for Business (Verified Business)', 'Telecom operator / FreJun support', 'Other'];
var HEALTH_STATUSES = ['Healthy', 'Under Review', 'Action Required', 'Resolution Pending', 'Resolved', 'Unknown'];
var TRENDS = ['Improving', 'Stable', 'Declining', 'Insufficient data'];

/** Non-secret settings with defaults (stored in the Settings tab, editable in the app). */
var DEFAULT_SETTINGS = [
  ['DEFAULT_COUNTRY_CODE', '91', 'Country code added to numbers entered without one'],
  ['MONITOR_HOUR', '7', 'Hour (IST, 0-23) the daily monitoring cycle opens'],
  ['CHECK_CUTOFF_HOUR', '12', 'Hour (IST) the cycle closes; unchecked numbers become UNKNOWN'],
  ['REMINDER_HOURS', '9,11', 'Hours (IST) to post a Slack reminder if the check is incomplete (manual-source retry policy)'],
  ['UNKNOWN_ALERT_AFTER', '2', 'Consecutive failed/unchecked cycles before a persistent-failure Slack alert'],
  ['NEW_SPAM_WINDOW_DAYS', '7', 'A spam detection counts as "new" on dashboards for this many days'],
  ['TRUECALLER_SOURCE', 'MANUAL', 'MANUAL (daily check screen / CSV) or API (an authorised Truecaller API configured below — official or approved-partner only)'],
  ['TRUECALLER_API_PROVIDER', '', 'Required for the API source: who provides the Truecaller API and under which agreement (e.g. "Truecaller for Business — contract ref ..."). Unofficial lookup or scraping services must not be used'],
  ['TRUECALLER_API_URL', '', 'Lookup URL; {phone} = +91..., {phone_digits} = 91..., {phone_local} = 10 digits. Example: https://api.example.com/v1/lookup?number={phone}'],
  ['TRUECALLER_API_METHOD', 'GET', 'GET or POST'],
  ['TRUECALLER_API_BODY', '', 'POST body template (JSON), e.g. {"number":"{phone}"} — leave blank for GET'],
  ['TRUECALLER_API_AUTH_HEADER', 'Authorization', 'Header that carries the key'],
  ['TRUECALLER_API_AUTH_PREFIX', 'Bearer ', 'Text before the key in that header (blank if none)'],
  ['TC_PATH_SPAM', 'data.spam', 'Dot path to the spam flag in the JSON response'],
  ['TC_SPAM_TRUE_VALUES', 'true,1,yes,spam', 'Values of the spam flag that mean SPAM (case-insensitive)'],
  ['TC_PATH_SCORE', '', 'Optional dot path to a spam score (e.g. data.spamScore)'],
  ['TC_SPAM_SCORE_MIN', '', 'Optional: score at or above this means SPAM (used only if TC_PATH_SCORE is set)'],
  ['TC_PATH_NAME', 'data.name', 'Dot path to the caller name shown on Truecaller'],
  ['TC_PATH_CATEGORY', 'data.spamType', 'Dot path to the spam category/reason'],
  ['TC_RECHECK_HOURS', '6', 'Re-check numbers that made calls today when their last Truecaller check is older than this many hours (0 = only the daily run, new numbers and connectivity drops). Mind your API quota'],
  ['TC_MAX_CHECKS_PER_RUN', '40', 'Maximum API lookups per hourly run (protects API quota)'],
  ['TC_CHECK_NEW_NUMBERS', 'TRUE', 'Check a number on Truecaller as soon as it appears in FreJun, before it enters the pool'],
  ['SWAP_LIMIT_PER_REP', '2', 'Auto-swaps allowed per representative within SWAP_LIMIT_DAYS; after that, auto-swap pauses for that rep and Sales Ops reviews calling practice'],
  ['SWAP_LIMIT_DAYS', '30', 'Window for SWAP_LIMIT_PER_REP'],
  ['SWAP_VERIFY_REPLACEMENT', 'TRUE', 'Before giving a replacement, check it live on Truecaller (API source only)'],
  ['SWAP_NO_CANDIDATE', 'KEEP', 'If no clean number is available: KEEP (rep keeps the spam number, Sales Ops alerted) or QUARANTINE (take it away anyway)'],
  ['DIAG_ENABLED', 'TRUE', 'Diagnose sharp connectivity drops automatically'],
  ['DIAG_FLOOR_RATE', '12', 'Trigger when the recent answer rate (yesterday + today) is at or below this % ...'],
  ['DIAG_DROP_PCT', '50', '... or has fallen by at least this % relative to the previous 7 days'],
  ['DIAG_BASELINE_MIN_RATE', '20', 'Only when the previous 7-day answer rate was at least this % (e.g. 30% -> 9%)'],
  ['DIAG_MIN_CALLS', '30', 'Minimum eligible attempts in the recent window to diagnose'],
  ['DIAG_MIN_Z', '2.5', 'How clear the drop must be statistically (two-proportion z-score). 2.5 avoids reacting to a few unlucky calls; lower = more sensitive'],
  ['DIAG_RECHECK_HOURS', '24', 'Re-diagnose the same number at most this often'],
  ['NOTIFY_REPS', 'TRUE', 'Slack: tell the representative in the reps group when their number is changed'],
  ['FREJUN_ENABLED', 'FALSE', 'TRUE once the FreJun API key is saved and the connection test passes'],
  ['FREJUN_BASE_URL', 'https://api.frejun.com/api/v2', 'FreJun Dialer API base URL; the number-management reference uses /api/v2/integrations/...'],
  ['FREJUN_AUTH_SCHEME', 'Api-Key', 'Api-Key or Bearer'],
  ['FREJUN_AUTO_ASSIGN', 'TRUE', 'When the outbound user on a FreJun number changes, assign the number to that rep here'],
  ['FREJUN_RENAME_MODE', 'OFF', 'OFF: the portal is the name of record and FreJun names are not touched (FreJun has no rename API). MANUAL_TASK: queue rename tasks for someone to do in the FreJun dashboard. API: use FREJUN_RENAME_PATH'],
  ['FREJUN_PUSH_ASSIGNMENTS', 'TRUE', 'Push portal assignments to FreJun via the assign/unassign API (sets the rep as outbound user)'],
  ['FREJUN_ASSIGN_INBOUND', 'TRUE', 'Also set/remove the rep as inbound user so callbacks reach the current owner'],
  ['ENFORCE_QUARANTINE', 'TRUE', 'If someone assigns a quarantined/suspended number in FreJun, the portal removes that user again'],
  ['SPAM_ACTION', 'PROPOSE_SWAP', 'On confirmed spam: ALERT_ONLY, PROPOSE_SWAP (one-click swap after review) or AUTO_SWAP (replace automatically, within SWAP_LIMIT_PER_REP; flagged number is quarantined, a remediation case opens)'],
  ['REST_DAYS', '14', 'Days a cleared number rests in quarantine before returning to the pool'],
  ['REPLACEMENT_MAX_VERIFY_AGE_DAYS', '2', 'A replacement number must have a NOT SPAM result no older than this'],
  ['POOL_MIN_AVAILABLE', '5', 'Slack alert when clean, verified available numbers drop below this'],
  ['NOTIFY_SWAP', 'TRUE', 'Slack: spam number swapped / quarantined / returned to pool / pool low'],
  ['FREJUN_RENAME_PATH', '', 'Only for FREJUN_RENAME_MODE = API, if FreJun ever provides a rename endpoint, e.g. /integrations/virtual-numbers/{virtual_number_id}/'],
  ['FREJUN_RENAME_METHOD', 'PATCH', 'HTTP method for the rename endpoint, if one is configured'],
  ['FREJUN_NAME_PRIORITY', 'SPAM_FIRST', 'SPAM_FIRST: a spam number is named with its Truecaller name on FreJun even if assigned. ALLOCATION_FIRST: rep name always wins'],
  ['QUEUE_MAX_ATTEMPTS', '5', 'Retries before an operation is marked FAILED and alerted'],
  ['QUEUE_BASE_DELAY_MIN', '5', 'First retry delay in minutes (doubles each attempt)'],
  ['NOTIFY_NEW_SPAM', 'TRUE', 'Slack: new spam detection'],
  ['NOTIFY_CLEARED', 'TRUE', 'Slack: spam classification cleared'],
  ['NOTIFY_ALLOCATION', 'TRUE', 'Slack: number assigned / reassigned'],
  ['NOTIFY_NAME_CHANGE', 'TRUE', 'Slack: Truecaller name change on a spam number'],
  ['NOTIFY_FAILURE', 'TRUE', 'Slack: integration / verification failures'],
  ['NOTIFY_DAILY_SUMMARY', 'TRUE', 'Slack: daily monitoring summary'],
  ['NOTIFY_CHECK_OPEN', 'TRUE', 'Slack: daily check opened (manual source)'],
  ['SLACK_CHANNEL_LABEL', '#frejun-number-health', 'Display only — the channel is set by the webhook'],
  ['NOTIFY_CONNECTIVITY', 'TRUE', 'Slack: connectivity deterioration crosses the alert threshold'],
  ['CALLS_SYNC_ENABLED', 'TRUE', 'Pull FreJun call logs (GET /integrations/calls/) every hour to compute number-level connectivity'],
  ['CALL_BACKFILL_DAYS', '30', 'Days of call history to backfill (3 older days per hourly run)'],
  ['FREJUN_PAGE_SIZE', '100', 'Call-log page size (FreJun does not publish a maximum)'],
  ['CALL_DURATION_UNIT', 'seconds', 'Unit of call_duration in FreJun call logs: seconds or milliseconds (not documented — confirm with Test connection sample)'],
  ['OUTBOUND_CALL_TYPES', 'outbound,outgoing', 'call_type values (contains, case-insensitive) treated as outbound'],
  ['INBOUND_CALL_TYPES', 'inbound,incoming', 'call_type values (contains, case-insensitive) treated as inbound'],
  ['CONNECTED_MIN_SECONDS', '10', 'An answered call counts as Connected when it lasts at least this many seconds'],
  ['STATUS_MAP', '{"answered":"ANSWERED","ongoing..":"ANSWERED","ongoing":"ANSWERED","completed":"ANSWERED","not-answered":"NO_ANSWER","user-not-answered":"NO_ANSWER","no-answer":"NO_ANSWER","user-busy":"BUSY","busy":"BUSY","not_available":"FAILED","not-available":"FAILED","not-reachable":"FAILED","user-not-available":"FAILED","not-initiated":"EXCLUDED_PLATFORM","blocked":"EXCLUDED_BLOCKED","dnd":"EXCLUDED_BLOCKED","dncr":"EXCLUDED_BLOCKED","call-initiating...":"EXCLUDED_IN_PROGRESS","call-initiating":"EXCLUDED_IN_PROGRESS"}', 'FreJun call status -> category. ANSWERED, NO_ANSWER, BUSY, FAILED count as eligible attempts; EXCLUDED_* do not. Unknown statuses are excluded and reported as unmapped'],
  ['STATS_RETENTION_DAYS', '180', 'Daily per-number call statistics kept for this many days'],
  ['MIN_CALLS_7D', '30', 'Minimum eligible outbound attempts in each 7-day window before connectivity is scored (below = Low activity)'],
  ['DECLINE_REVIEW_PCT', '15', 'Relative drop in 7-day answer rate (vs previous 7 days) that marks the trend Declining'],
  ['DECLINE_ALERT_PCT', '30', 'Relative drop that triggers a connectivity alert and Under Review'],
  ['POOR_VS_FLEET_RATIO', '0.6', 'Poor connectivity = 7-day answer rate below this fraction of the fleet median'],
  ['VOLUME_CHANGE_PCT', '50', 'Change in 7-day call volume (either direction) flagged as unusual'],
  ['FAILED_PCT_BAD', '20', 'Failed-call share (%) that scores 0 on the failed-call component'],
  ['REPUTATION_FRESH_DAYS', '2', 'A NOT SPAM result older than this makes reputation Unknown (not Clean)'],
  ['CONNECTIVITY_WEIGHTS', '{"answerRate":50,"trend":30,"failed":20}', 'Connectivity score weights (components without data are left out, not guessed)'],
  ['OVERALL_WEIGHTS', '{"reputation":50,"connectivity":50}', 'Overall score weights when both indicators are known'],
  ['HEALTH_REVIEW_SCORE', '50', 'Overall/connectivity score below this -> Under Review'],
  ['RESOLVED_DISPLAY_DAYS', '14', 'Days a number shows Resolved after spam clears'],
  ['REMEDIATION_OWNER', '', 'Default Sales Ops owner (email) for new remediation cases'],
  ['REMEDIATION_REVIEW_DAYS', '14', 'Days after resolution to review reputation and connectivity again'],
  ['WEBHOOK_ENABLED', 'FALSE', 'Accept FreJun webhooks (needs a second "Anyone" deployment; see guide)'],
  ['EXPORT_RETAIN_DAYS', '90', 'Keep a copy of each export in Drive for re-download for this many days (0 = do not retain)'],
  ['EXPORT_FOLDER_ID', '', 'Filled automatically on first retained export'],
  ['BACKUP_HOUR', '2', 'Hour (IST) of the daily Sheet backup'],
  ['BACKUP_KEEP', '14', 'Number of daily backups to keep'],
  ['BACKUP_FOLDER_ID', '', 'Filled automatically on first backup']
];

/** Secrets live only in Script Properties — never in the Sheet, never sent to the browser. */
var SECRET_KEYS = {
  FREJUN_API_KEY: 'FreJun API key (Settings > Developer in FreJun)',
  FREJUN_ACTING_EMAIL: 'FreJun user email used as the acting user (optional; must have the "manage numbers" permission)',
  SLACK_WEBHOOK_URL: 'Slack Incoming Webhook URL for #frejun-number-health',
  TRUECALLER_API_KEY: 'Key for the authorised Truecaller API (used with the TRUECALLER_API_* settings)',
  SLACK_REPS_WEBHOOK_URL: 'Incoming Webhook for the representatives group (number-change notices). Falls back to SLACK_WEBHOOK_URL',
  FREJUN_CLIENT_ID: 'FreJun OAuth app Client ID (only to register webhooks via API)',
  FREJUN_CLIENT_SECRET: 'FreJun OAuth app Client Secret (only to register webhooks via API)',
  WEBHOOK_TOKEN: 'Secret token in the webhook URL (generated by the app)'
};

var _settingsCache = null;

function getSetting(key) {
  if (!_settingsCache) {
    _settingsCache = {};
    DEFAULT_SETTINGS.forEach(function (s) { _settingsCache[s[0]] = s[1]; });
    Db.all('Settings').forEach(function (r) { _settingsCache[r.key] = String(r.value); });
  }
  return _settingsCache[key] !== undefined ? _settingsCache[key] : '';
}

function getSettingBool(key) { return String(getSetting(key)).toUpperCase() === 'TRUE'; }
function getSettingInt(key) { var n = parseInt(getSetting(key), 10); return isNaN(n) ? 0 : n; }
function getSettingList(key) {
  return String(getSetting(key)).split(',').map(function (s) { return s.trim(); }).filter(String);
}

function setSetting(key, value) {
  var known = DEFAULT_SETTINGS.filter(function (s) { return s[0] === key; })[0];
  if (!known) throw new Error('Unknown setting: ' + key);
  Db.upsert('Settings', { key: key, value: String(value), description: known[2] });
  _settingsCache = null;
}

function getSecret(key) {
  return PropertiesService.getScriptProperties().getProperty(key) || '';
}

function setSecret(key, value) {
  if (!SECRET_KEYS[key]) throw new Error('Unknown secret: ' + key);
  var props = PropertiesService.getScriptProperties();
  if (value === '' || value === null) props.deleteProperty(key);
  else props.setProperty(key, String(value).trim());
}

/** Safe description of a secret for the UI: never the value. */
function describeSecret(key) {
  var v = getSecret(key);
  return { key: key, label: SECRET_KEYS[key], configured: !!v, hint: v ? '••••' + v.slice(-4) : '' };
}
