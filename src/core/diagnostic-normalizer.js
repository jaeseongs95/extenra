'use strict';

/**
 * Vendor-Independent Zero-Dependency Structured Host Diagnostic Normalizer (v4.1.0 — SOLID #0).
 *
 * Enforces Fail-Closed Allowlist error classification across Desktop Main, Desktop Isolated
 * World 998, and Remote Web without Node built-ins or external dependencies.
 * Captures all required primordial references at module load time so shared-realm prototype
 * tampering cannot leak raw text or hijack returned properties.
 */

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectPrototype = Object.prototype;
const _ObjectToString = Function.prototype.call.bind(Object.prototype.toString);
const _FunctionCall = Function.prototype.call.bind(Function.prototype.call);
const _DOMExceptionPrototype = typeof DOMException === 'function' ? DOMException.prototype : null;
const _domExNameDesc = _DOMExceptionPrototype ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionPrototype, 'name') : null;
const _domExNameGetter =
  _domExNameDesc && typeof _domExNameDesc.get === 'function'
    ? Function.prototype.call.bind(_domExNameDesc.get)
    : null;
const _domExMessageDesc = _DOMExceptionPrototype
  ? _ObjectGetOwnPropertyDescriptor(_DOMExceptionPrototype, 'message')
  : null;
const _domExMessageGetter =
  _domExMessageDesc && typeof _domExMessageDesc.get === 'function'
    ? Function.prototype.call.bind(_domExMessageDesc.get)
    : null;
const _String = String;
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _RegExpTest = Function.prototype.call.bind(RegExp.prototype.test);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

const STRICT_DIAGNOSTIC_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HTTP_STATUS_IN_CODE_RE = /_HTTP_([1-5][0-9]{2})$/;
const RAW_HTTP_STATUS_RE = /\b(?:http[ \t]+status|status(?:[ \t]+code)?|http)(?:[ \t]*[:=][ \t]*|[ \t]+)([45][0-9]{2})\b/i;

const RAW_AUTH_HINT_RE = /\b(?:unauthorized|unauthenticated|auth(?:entication|orization)?\s+required|oauth|invalid_token|token\s+expired|access\s+denied|forbidden)\b/i;
const RAW_RATE_LIMIT_RE = /\b(?:rate\s*limit(?:ed)?|too\s+many\s+requests|quota\s+exceeded)\b/i;
const RAW_TIMEOUT_RE = /\b(?:timed?\s*out|etimedout|deadline\s+exceeded|abort(?:ed|error))\b/i;
const RAW_NETWORK_RE = /\b(?:econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|fetch\s+failed|network\s+error|socket\s+hang\s+up|dns|tls|certificate|connect(?:ion)?\s+(?:refused|reset|failed|closed))\b/i;
const RAW_PROCESS_RE = /\b(?:enoent|eacces|eperm|spawn|exited|crashed|process\s+(?:closed|terminated|unavailable)|not\s+running)\b/i;
const RAW_VALIDATION_RE = /\b(?:invalid\s+(?:json|config|argument|request|url|parameter)|syntaxerror|bad\s+request|malformed|unprocessable)\b/i;
const RAW_UPSTREAM_RE = /\b(?:internal\s+server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+timeout|upstream)\b/i;

const DEFAULT_FALLBACK_CODE = 'ERR_UNKNOWN';
const DEFAULT_MAX_SUMMARY_LENGTH = 160;
const MIN_SUMMARY_LENGTH = 32;
const MAX_SUMMARY_LENGTH = 240;
const MAX_INSPECT_TEXT_LEN = 4096;

const DIAGNOSTIC_CATEGORIES = _ObjectFreeze([
  'auth',
  'network',
  'timeout',
  'validation',
  'permission',
  'conflict',
  'filesystem',
  'unavailable',
  'rate_limit',
  'internal',
]);

const CATEGORY_MAP = _ObjectCreate(null);
for (let i = 0; i < DIAGNOSTIC_CATEGORIES.length; i += 1) {
  CATEGORY_MAP[DIAGNOSTIC_CATEGORIES[i]] = true;
}

/**
 * @typedef {'auth' | 'network' | 'timeout' | 'validation' | 'permission' | 'conflict' | 'filesystem' | 'unavailable' | 'rate_limit' | 'internal'} HostDiagnosticCategory
 */

/**
 * @typedef {object} HostDiagnostic
 * @property {string} code
 * @property {HostDiagnosticCategory} category
 * @property {number | null} httpStatus
 * @property {boolean} retryable
 * @property {string} safeSummary
 */

/**
 * @typedef {object} SanitizedError
 * @property {string} code
 * @property {string} reason
 * @property {HostDiagnosticCategory} category
 * @property {number | null} httpStatus
 * @property {boolean} retryable
 * @property {string} safeSummary
 */

function defineDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = false;
  desc.configurable = false;
  _ObjectDefineProperty(target, key, desc);
}

function makeMeta(category, retryable, safeSummary) {
  const m = _ObjectCreate(null);
  m.category = category;
  m.retryable = retryable;
  m.safeSummary = safeSummary;
  return _ObjectFreeze(m);
}

const CATEGORY_DEFAULT_SUMMARY = _ObjectCreate(null);
CATEGORY_DEFAULT_SUMMARY.auth = 'Authentication is required or credentials were rejected.';
CATEGORY_DEFAULT_SUMMARY.network = 'Network request failed.';
CATEGORY_DEFAULT_SUMMARY.timeout = 'The operation timed out or was aborted.';
CATEGORY_DEFAULT_SUMMARY.validation = 'The request or input did not pass validation.';
CATEGORY_DEFAULT_SUMMARY.permission = 'The operation is not permitted by host policy.';
CATEGORY_DEFAULT_SUMMARY.conflict = 'A state or version conflict prevented completion.';
CATEGORY_DEFAULT_SUMMARY.filesystem = 'A host filesystem operation failed.';
CATEGORY_DEFAULT_SUMMARY.unavailable = 'The requested host capability or service is unavailable.';
CATEGORY_DEFAULT_SUMMARY.rate_limit = 'Rate limit exceeded. Retry later.';
CATEGORY_DEFAULT_SUMMARY.internal = 'An internal host error occurred.';

const EXACT_CODE_CATALOG = _ObjectCreate(null);
// Auth / OAuth / Trust
EXACT_CODE_CATALOG.ERR_AUTH_REQUIRED = makeMeta('auth', false, 'Authentication is required.');
EXACT_CODE_CATALOG.ERR_MCP_AUTH_REQUIRED = makeMeta('auth', false, 'Authentication required for this server.');
EXACT_CODE_CATALOG.ERR_OAUTH_URL_MISSING = makeMeta('auth', false, 'OAuth sign-in URL was not provided by the host.');
EXACT_CODE_CATALOG.ERR_OAUTH_INVALID_URL = makeMeta('validation', false, 'OAuth sign-in URL failed host URL validation.');
EXACT_CODE_CATALOG.ERR_REMOTE_AUTH_REQUIRED = makeMeta('auth', false, 'Remote host bridge authentication is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_PAIRING_REQUIRED = makeMeta('auth', false, 'Remote host bridge pairing is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_TOKEN_INVALID = makeMeta('auth', false, 'Remote host bridge token is invalid or expired.');

// Network / SSRF / Timeout
EXACT_CODE_CATALOG.ERR_NET_ABORTED = makeMeta('timeout', true, 'Network request was aborted.');
EXACT_CODE_CATALOG.ERR_NET_TIMEOUT = makeMeta('timeout', true, 'Network request timed out.');
EXACT_CODE_CATALOG.ERR_TIMEOUT = makeMeta('timeout', true, 'Operation timed out.');
EXACT_CODE_CATALOG.ERR_NET_DNS_RESOLUTION_FAILED = makeMeta('network', true, 'DNS lookup failed for the target host.');
EXACT_CODE_CATALOG.ERR_NET_DNS_NO_RECORDS = makeMeta('network', true, 'DNS lookup returned no usable IP addresses.');
EXACT_CODE_CATALOG.ERR_NET_PRIVATE_IP_BLOCKED = makeMeta('permission', false, 'Target resolved to a blocked private or reserved IP address.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_TOO_LARGE = makeMeta('validation', false, 'Network response exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_REQUEST_BODY_TOO_LARGE = makeMeta('validation', false, 'Network request body exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_ERROR = makeMeta('network', true, 'Network response stream failed.');
EXACT_CODE_CATALOG.ERR_NET_REQUEST_FAILED = makeMeta('network', true, 'Network request could not be completed.');
EXACT_CODE_CATALOG.ERR_NET_NOT_DECLARED = makeMeta('permission', false, 'Network permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_NET_UNAVAILABLE = makeMeta('unavailable', true, 'Host network broker is unavailable.');
EXACT_CODE_CATALOG.ERR_NET_HOST_FORBIDDEN = makeMeta('permission', false, 'Target host is blocked by host security policy.');
EXACT_CODE_CATALOG.ERR_NET_HOST_NOT_ALLOWED = makeMeta('permission', false, 'Target host is not in the addon allowlist.');
EXACT_CODE_CATALOG.ERR_NET_METHOD_FORBIDDEN = makeMeta('permission', false, 'HTTP method is not allowed by host network policy.');
EXACT_CODE_CATALOG.ERR_NET_LOOPBACK_PORT_NOT_ALLOWED = makeMeta('permission', false, 'Loopback port is not allowed by the addon manifest.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_FORBIDDEN = makeMeta('permission', false, 'HTTP redirect target was blocked by host policy.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_LIMIT = makeMeta('network', false, 'Maximum number of HTTP redirects exceeded.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE = makeMeta('permission', false, 'Cross-origin redirect with sensitive headers was blocked.');
EXACT_CODE_CATALOG.ERR_NET_INVALID_URL = makeMeta('validation', false, 'Request URL failed strict host URL validation.');
EXACT_CODE_CATALOG.ERR_NET_URL_SYNTAX_FORBIDDEN = makeMeta('validation', false, 'Request URL contains forbidden syntax or control characters.');
EXACT_CODE_CATALOG.ERR_NET_URL_USERINFO_FORBIDDEN = makeMeta('validation', false, 'Embedded credentials in URLs are not allowed.');
EXACT_CODE_CATALOG.ERR_NET_URL_FRAGMENT_FORBIDDEN = makeMeta('validation', false, 'URL fragments are not allowed in brokered requests.');
EXACT_CODE_CATALOG.ERR_NET_URL_MATRIX_FORBIDDEN = makeMeta('validation', false, 'Matrix path parameters are not allowed in brokered requests.');
EXACT_CODE_CATALOG.ERR_MCP_CONNECTION_FAILED = makeMeta('network', true, 'Failed to connect to the server.');
EXACT_CODE_CATALOG.ERR_MCP_TIMEOUT = makeMeta('timeout', true, 'Server request timed out.');
EXACT_CODE_CATALOG.ERR_MCP_RATE_LIMITED = makeMeta('rate_limit', true, 'Server rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_MCP_PROCESS_UNAVAILABLE = makeMeta('unavailable', true, 'Server process is unavailable.');
EXACT_CODE_CATALOG.ERR_MCP_PROTOCOL_ERROR = makeMeta('validation', false, 'Server configuration or protocol error.');
EXACT_CODE_CATALOG.ERR_MCP_UPSTREAM_UNAVAILABLE = makeMeta('unavailable', true, 'Upstream server is temporarily unavailable.');
EXACT_CODE_CATALOG.ERR_MCP_RUNTIME_ERROR = makeMeta('internal', false, 'Server reported a runtime error.');

// Config Bridge
EXACT_CODE_CATALOG.ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED = makeMeta(
  'validation',
  false,
  'Configuration file is corrupt and must be recovered in the Desktop application.'
);
EXACT_CODE_CATALOG.ERR_CONFIG_CAS_CONFLICT = makeMeta('conflict', true, 'Configuration changed concurrently. Reload and retry.');
EXACT_CODE_CATALOG.ERR_CONFIG_LOCK_BUSY = makeMeta('conflict', true, 'Configuration lock is currently busy. Retry shortly.');
EXACT_CODE_CATALOG.ERR_CONFIG_INVALID_JSON = makeMeta('validation', false, 'Configuration file does not contain valid JSON.');
EXACT_CODE_CATALOG.ERR_CONFIG_MUST_BE_OBJECT = makeMeta('validation', false, 'Configuration root value must be a JSON object.');
EXACT_CODE_CATALOG.ERR_CONFIG_UNSAFE_PROTO_KEY = makeMeta('validation', false, 'Configuration contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_CONFIG_HARDLINK_FORBIDDEN = makeMeta('permission', false, 'Hardlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked parent directories are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_READ_ONLY = makeMeta('permission', false, 'Configuration scope is read-only.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_DECLARED = makeMeta('permission', false, 'Configuration scope is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_SUPPORTED = makeMeta('unavailable', false, 'Configuration scope is not supported by this host.');
EXACT_CODE_CATALOG.ERR_CONFIG_BRIDGE_UNAVAILABLE = makeMeta('unavailable', true, 'Host configuration bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_NOT_SUPPORTED = makeMeta('unavailable', false, 'Requested configuration action is not supported.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_FAILED = makeMeta('internal', true, 'Configuration action failed.');
EXACT_CODE_CATALOG.ERR_CONFIG_NO_BACKUPS_AVAILABLE = makeMeta('filesystem', false, 'No configuration backups are available.');
EXACT_CODE_CATALOG.ERR_CONFIG_FILE_TOO_LARGE = makeMeta('validation', false, 'Configuration file exceeds the maximum allowed byte limit.');

// Settings Bridge
EXACT_CODE_CATALOG.ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN = makeMeta(
  'permission',
  false,
  'Plaintext secrets are forbidden in settingsBridge payloads.'
);
EXACT_CODE_CATALOG.ERR_SETTINGS_UNSAFE_PROTO_KEY = makeMeta('validation', false, 'Settings payload contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_SETTINGS_HARDLINK_FORBIDDEN = makeMeta('permission', false, 'Hardlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SYMLINK_FORBIDDEN = makeMeta('permission', false, 'Symlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_FILE_TOO_LARGE = makeMeta('validation', false, 'Settings file exceeds the maximum allowed byte limit.');
EXACT_CODE_CATALOG.ERR_SETTINGS_BRIDGE_UNAVAILABLE = makeMeta('unavailable', true, 'Host settings bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SAVE_UNAVAILABLE = makeMeta('unavailable', true, 'Host settings save operation is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_WRITE_FAILED = makeMeta('filesystem', true, 'Failed to write settings file.');
EXACT_CODE_CATALOG.ERR_SETTINGS_READ_FAILED = makeMeta('filesystem', true, 'Failed to read settings file.');

// Secrets / Ports / Updates / Remote / Host Dialog
EXACT_CODE_CATALOG.ERR_SECRETS_READ_NOT_ALLOWED = makeMeta('permission', false, 'Reading secret values is disallowed by addon manifest policy.');
EXACT_CODE_CATALOG.ERR_SECRETS_NOT_DECLARED = makeMeta('permission', false, 'Secrets permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_SECRETS_UNAVAILABLE = makeMeta('unavailable', true, 'Host secrets store is unavailable.');
EXACT_CODE_CATALOG.ERR_PORT_ROTATE_COOLDOWN = makeMeta('rate_limit', true, 'Port rotation is cooling down. Retry shortly.');
EXACT_CODE_CATALOG.ERR_PORT_TARGET_NOT_ALLOWED = makeMeta('permission', false, 'Loopback port target is not permitted by the addon manifest.');
EXACT_CODE_CATALOG.ERR_UPDATE_DESKTOP_ONLY = makeMeta('unavailable', false, 'Self-updates are only available on the Desktop host.');
EXACT_CODE_CATALOG.ERR_UPDATE_USER_GESTURE_REQUIRED = makeMeta('permission', false, 'A direct user gesture is required to request an update.');
EXACT_CODE_CATALOG.ERR_UPDATE_STATUS_FAILED = makeMeta('unavailable', true, 'Failed to retrieve update status.');
EXACT_CODE_CATALOG.ERR_UPDATE_CHECK_FAILED = makeMeta('network', true, 'Failed to check for updates.');
EXACT_CODE_CATALOG.ERR_PLUGIN_UPDATE_FAILED = makeMeta('internal', true, 'Addon update operation failed.');
EXACT_CODE_CATALOG.ERR_UPDATE_RATE_LIMITED = makeMeta('rate_limit', true, 'Update check rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_DISPOSED = makeMeta('unavailable', false, 'Remote host bridge has been disposed.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_NOT_CONNECTED = makeMeta('unavailable', true, 'Remote host bridge is not connected.');
EXACT_CODE_CATALOG.ERR_REMOTE_REQUEST_FAILED = makeMeta('network', true, 'Remote host bridge request failed.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE = makeMeta('unavailable', false, 'Host bridge pairing dialog is unavailable.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_FAILED = makeMeta('internal', false, 'Failed to open host bridge dialog.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_TIMEOUT = makeMeta('timeout', true, 'Host configuration refresh timed out.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_REQUEST_FAILED = makeMeta('network', true, 'Host configuration refresh request failed.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_UNSUPPORTED = makeMeta('unavailable', false, 'Host configuration refresh is not supported for this scope.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_LS_UNAVAILABLE = makeMeta('unavailable', true, 'Host language server endpoint is unavailable.');
EXACT_CODE_CATALOG.ERR_RATE_LIMITED = makeMeta('rate_limit', true, 'Rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_PERMISSION_DENIED = makeMeta('permission', false, 'Permission denied.');
EXACT_CODE_CATALOG.ERR_CONFLICT = makeMeta('conflict', true, 'Resource conflict occurred.');
EXACT_CODE_CATALOG.ERR_INVALID_REQUEST = makeMeta('validation', false, 'Request parameters are invalid.');
EXACT_CODE_CATALOG.ERR_SERVICE_UNAVAILABLE = makeMeta('unavailable', true, 'Service is temporarily unavailable.');
EXACT_CODE_CATALOG.ERR_UNKNOWN = makeMeta('internal', false, 'An unexpected host error occurred.');

const SYS_ERR_CODE_MAP = _ObjectCreate(null);
SYS_ERR_CODE_MAP.ECONNREFUSED = 'ERR_NET_CONNECTION_REFUSED';
SYS_ERR_CODE_MAP.ECONNRESET = 'ERR_NET_CONNECTION_RESET';
SYS_ERR_CODE_MAP.ENOTFOUND = 'ERR_NET_DNS_RESOLUTION_FAILED';
SYS_ERR_CODE_MAP.EAI_AGAIN = 'ERR_NET_DNS_RESOLUTION_FAILED';
SYS_ERR_CODE_MAP.ETIMEDOUT = 'ERR_NET_TIMEOUT';
SYS_ERR_CODE_MAP.EHOSTUNREACH = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.ENETUNREACH = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.EPIPE = 'ERR_NET_REQUEST_FAILED';
SYS_ERR_CODE_MAP.ABORT_ERR = 'ERR_NET_ABORTED';
SYS_ERR_CODE_MAP.ENOENT = 'ERR_FS_NOT_FOUND';
SYS_ERR_CODE_MAP.EACCES = 'ERR_FS_PERMISSION_DENIED';
SYS_ERR_CODE_MAP.EPERM = 'ERR_FS_PERMISSION_DENIED';
SYS_ERR_CODE_MAP.EEXIST = 'ERR_FS_ALREADY_EXISTS';
SYS_ERR_CODE_MAP.ENOSPC = 'ERR_FS_NO_SPACE';
SYS_ERR_CODE_MAP.EMFILE = 'ERR_FS_TOO_MANY_OPEN_FILES';

function clampSummaryLength(raw) {
  if (!_NumberIsInteger(raw)) return DEFAULT_MAX_SUMMARY_LENGTH;
  return _MathMax(MIN_SUMMARY_LENGTH, _MathMin(MAX_SUMMARY_LENGTH, raw));
}

function normalizeHttpStatus(raw) {
  if (raw === null || raw === undefined) return null;
  const n = _Number(raw);
  if (_NumberIsInteger(n) && n >= 100 && n <= 599) return n;
  return null;
}

/**
 * Checks whether a value is a strict closed diagnostic code (`/^[A-Z][A-Z0-9_]{1,63}$/`).
 *
 * @param {unknown} code
 * @returns {boolean}
 */
function isStrictDiagnosticCode(code) {
  return typeof code === 'string' && _RegExpTest(STRICT_DIAGNOSTIC_CODE_RE, code);
}

/**
 * Extracts a strict closed base reason code, stripping any dynamic `:suffix` payload.
 *
 * @param {unknown} reason
 * @returns {string | null}
 */
function extractBaseReasonCode(reason) {
  if (typeof reason !== 'string') return null;
  const trimmed = _StringTrim(reason);
  if (!trimmed) return null;
  const colonIdx = _StringIndexOf(trimmed, ':');
  const candidate = colonIdx > 0 ? _StringSlice(trimmed, 0, colonIdx) : trimmed;
  if (_RegExpTest(STRICT_DIAGNOSTIC_CODE_RE, candidate)) {
    return candidate;
  }
  return null;
}

function classifyByHttpStatus(status) {
  if (status === 401) return { code: 'ERR_AUTH_REQUIRED', category: 'auth', retryable: false };
  if (status === 403) return { code: 'ERR_PERMISSION_DENIED', category: 'permission', retryable: false };
  if (status === 408 || status === 504) return { code: 'ERR_TIMEOUT', category: 'timeout', retryable: true };
  if (status === 409 || status === 412) return { code: 'ERR_CONFLICT', category: 'conflict', retryable: true };
  if (status === 429) return { code: 'ERR_RATE_LIMITED', category: 'rate_limit', retryable: true };
  if (status >= 400 && status < 500) return { code: 'ERR_INVALID_REQUEST', category: 'validation', retryable: false };
  if (status >= 500 && status <= 599) return { code: 'ERR_SERVICE_UNAVAILABLE', category: 'unavailable', retryable: true };
  return null;
}

function inferMetaFromCode(code, httpStatus) {
  if (_ObjectHasOwn(EXACT_CODE_CATALOG, code)) {
    return EXACT_CODE_CATALOG[code];
  }
  if (httpStatus !== null) {
    const byStatus = classifyByHttpStatus(httpStatus);
    if (byStatus) {
      return makeMeta(byStatus.category, byStatus.retryable, CATEGORY_DEFAULT_SUMMARY[byStatus.category]);
    }
  }
  if (_StringIndexOf(code, 'TIMEOUT') !== -1 || _StringIndexOf(code, 'ABORTED') !== -1) {
    return makeMeta('timeout', true, CATEGORY_DEFAULT_SUMMARY.timeout);
  }
  if (_StringIndexOf(code, 'RATE_LIMIT') !== -1 || _StringIndexOf(code, 'COOLDOWN') !== -1) {
    return makeMeta('rate_limit', true, CATEGORY_DEFAULT_SUMMARY.rate_limit);
  }
  if (_StringIndexOf(code, 'AUTH') !== -1 || _StringIndexOf(code, 'TOKEN') !== -1 || _StringIndexOf(code, 'PAIRING') !== -1) {
    return makeMeta('auth', false, CATEGORY_DEFAULT_SUMMARY.auth);
  }
  if (_StringIndexOf(code, 'CONFLICT') !== -1 || _StringIndexOf(code, 'BUSY') !== -1 || _StringIndexOf(code, 'LOCK') !== -1) {
    return makeMeta('conflict', true, CATEGORY_DEFAULT_SUMMARY.conflict);
  }
  if (
    _StringIndexOf(code, 'FORBIDDEN') !== -1 ||
    _StringIndexOf(code, 'DENIED') !== -1 ||
    _StringIndexOf(code, 'NOT_ALLOWED') !== -1 ||
    _StringIndexOf(code, 'NOT_DECLARED') !== -1 ||
    _StringIndexOf(code, 'READ_ONLY') !== -1 ||
    _StringIndexOf(code, 'SYMLINK') !== -1 ||
    _StringIndexOf(code, 'HARDLINK') !== -1 ||
    _StringIndexOf(code, 'TRUST') !== -1 ||
    _StringIndexOf(code, 'UNTRUSTED') !== -1 ||
    _StringIndexOf(code, 'GESTURE') !== -1
  ) {
    return makeMeta('permission', false, CATEGORY_DEFAULT_SUMMARY.permission);
  }
  if (
    _StringIndexOf(code, 'INVALID') !== -1 ||
    _StringIndexOf(code, 'TOO_LARGE') !== -1 ||
    _StringIndexOf(code, 'PROTO_KEY') !== -1 ||
    _StringIndexOf(code, 'MUST_BE_') !== -1 ||
    _StringIndexOf(code, 'MISSING') !== -1 ||
    _StringIndexOf(code, 'MALFORMED') !== -1 ||
    _StringIndexOf(code, 'CHECKSUM') !== -1 ||
    _StringIndexOf(code, 'DIGEST') !== -1 ||
    _StringIndexOf(code, 'SCHEMA') !== -1
  ) {
    return makeMeta('validation', false, CATEGORY_DEFAULT_SUMMARY.validation);
  }
  if (
    _StringIndexOf(code, 'UNAVAILABLE') !== -1 ||
    _StringIndexOf(code, 'UNSUPPORTED') !== -1 ||
    _StringIndexOf(code, 'NOT_SUPPORTED') !== -1 ||
    _StringIndexOf(code, 'DISPOSED') !== -1 ||
    _StringIndexOf(code, 'NOT_CONNECTED') !== -1 ||
    _StringIndexOf(code, 'DESKTOP_ONLY') !== -1 ||
    _StringIndexOf(code, 'NOT_FOUND') !== -1
  ) {
    return makeMeta('unavailable', true, CATEGORY_DEFAULT_SUMMARY.unavailable);
  }
  if (
    _StringStartsWith(code, 'ERR_FS_') ||
    _StringIndexOf(code, 'WRITE_FAILED') !== -1 ||
    _StringIndexOf(code, 'READ_FAILED') !== -1 ||
    _StringIndexOf(code, 'STAT_FAILED') !== -1 ||
    _StringIndexOf(code, 'REALPATH') !== -1 ||
    _StringIndexOf(code, 'BACKUP') !== -1
  ) {
    return makeMeta('filesystem', true, CATEGORY_DEFAULT_SUMMARY.filesystem);
  }
  if (_StringStartsWith(code, 'ERR_NET_') || _StringIndexOf(code, 'REQUEST_FAILED') !== -1 || _StringIndexOf(code, 'REMOTE_') !== -1) {
    return makeMeta('network', true, CATEGORY_DEFAULT_SUMMARY.network);
  }
  return makeMeta('internal', false, CATEGORY_DEFAULT_SUMMARY.internal);
}

function buildFrozenDiagnostic(code, category, httpStatus, retryable, safeSummary, maxSummaryLength) {
  const validCat = typeof category === 'string' && CATEGORY_MAP[category] ? category : 'internal';
  const rawSummary = typeof safeSummary === 'string' && safeSummary ? safeSummary : CATEGORY_DEFAULT_SUMMARY[validCat];
  const clampedSummary = rawSummary.length > maxSummaryLength ? _StringSlice(rawSummary, 0, maxSummaryLength) : rawSummary;
  const out = {};
  defineDataProp(out, 'code', code);
  defineDataProp(out, 'category', validCat);
  defineDataProp(out, 'httpStatus', httpStatus);
  defineDataProp(out, 'retryable', !!retryable);
  defineDataProp(out, 'safeSummary', clampedSummary);
  return _ObjectFreeze(out);
}

function readSafeErrorStringProp(input, prop, capturedDomExGetter) {
  if (_ObjectHasOwn(input, prop)) {
    return typeof input[prop] === 'string' ? input[prop] : null;
  }
  let proto = null;
  try {
    proto = _ObjectGetPrototypeOf(input);
  } catch (_err) {
    return null;
  }
  let depth = 0;
  let isDomExceptionInstance = false;
  while (proto !== null && proto !== _ObjectPrototype && depth < 8) {
    if (_DOMExceptionPrototype && proto === _DOMExceptionPrototype) {
      isDomExceptionInstance = true;
      break;
    }
    const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    if (desc) {
      if (typeof desc.value === 'string') {
        return desc.value;
      }
      if (typeof desc.get === 'function' && _ObjectToString(input) === '[object DOMException]') {
        try {
          const val = _FunctionCall(desc.get, input);
          if (typeof val === 'string') return val;
        } catch (_getterErr) {
          return null;
        }
      }
      return null;
    }
    try {
      proto = _ObjectGetPrototypeOf(proto);
    } catch (_protoErr) {
      return null;
    }
    depth += 1;
  }
  if (isDomExceptionInstance && capturedDomExGetter) {
    try {
      const val = capturedDomExGetter(input);
      if (typeof val === 'string') return val;
    } catch (_domErr) {
      return null;
    }
  }
  return null;
}

function resolveFallbackCode(opts) {
  if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'fallbackCode')) {
    const candidate = opts.fallbackCode;
    if (isStrictDiagnosticCode(candidate)) return candidate;
  }
  return DEFAULT_FALLBACK_CODE;
}

function resolveMaxSummaryLen(opts) {
  if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'maxSummaryLength')) {
    return clampSummaryLength(opts.maxSummaryLength);
  }
  return DEFAULT_MAX_SUMMARY_LENGTH;
}

/**
 * Normalizes a host reason string, structured diagnostic, or error into a frozen `HostDiagnostic`
 * containing strictly closed allowlisted codes and summaries (zero raw text echo).
 *
 * @param {unknown} input
 * @param {{ fallbackCode?: string, maxSummaryLength?: number, httpStatus?: number | null }} [opts]
 * @returns {HostDiagnostic}
 */
function normalizeHostDiagnostic(input, opts) {
  const fallbackCode = resolveFallbackCode(opts);
  const maxSummaryLength = resolveMaxSummaryLen(opts);
  let explicitHttpStatus =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'httpStatus')
      ? normalizeHttpStatus(opts.httpStatus)
      : null;

  let code = null;
  let explicitCategory = null;
  let explicitRetryable = null;

  if (typeof input === 'string') {
    code = extractBaseReasonCode(input);
  } else if (input && typeof input === 'object') {
    if (_ObjectHasOwn(input, 'httpStatus') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.httpStatus);
    }
    if (_ObjectHasOwn(input, 'status') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.status);
    }
    if (_ObjectHasOwn(input, 'statusCode') && explicitHttpStatus === null) {
      explicitHttpStatus = normalizeHttpStatus(input.statusCode);
    }

    if (_ObjectHasOwn(input, 'code') && typeof input.code === 'string') {
      const upper = _StringToUpperCase(_StringTrim(input.code));
      if (_ObjectHasOwn(SYS_ERR_CODE_MAP, upper)) {
        code = SYS_ERR_CODE_MAP[upper];
      } else {
        code = extractBaseReasonCode(input.code);
      }
    }
    if (!code && _ObjectHasOwn(input, 'reason') && typeof input.reason === 'string') {
      code = extractBaseReasonCode(input.reason);
    }
    if (!code) {
      const errName = readSafeErrorStringProp(input, 'name', _domExNameGetter);
      if (errName === 'AbortError') code = 'ERR_NET_ABORTED';
      else if (errName === 'TimeoutError') code = 'ERR_NET_TIMEOUT';
    }
    if (!code) {
      const errMessage = readSafeErrorStringProp(input, 'message', _domExMessageGetter);
      if (errMessage) {
        const candidate = extractBaseReasonCode(errMessage);
        if (candidate && (_StringStartsWith(candidate, 'ERR_') || _ObjectHasOwn(EXACT_CODE_CATALOG, candidate))) {
          code = candidate;
        }
      }
    }
    if (_ObjectHasOwn(input, 'category') && typeof input.category === 'string' && CATEGORY_MAP[input.category]) {
      explicitCategory = input.category;
    }
    if (_ObjectHasOwn(input, 'retryable') && typeof input.retryable === 'boolean') {
      explicitRetryable = input.retryable;
    }
  }

  if (code && explicitHttpStatus === null) {
    const httpMatch = _RegExpExec(HTTP_STATUS_IN_CODE_RE, code);
    if (httpMatch) {
      explicitHttpStatus = normalizeHttpStatus(_Number(httpMatch[1]));
    }
  }

  if (!code && explicitHttpStatus !== null) {
    const byStatus = classifyByHttpStatus(explicitHttpStatus);
    if (byStatus) {
      code = byStatus.code;
    }
  }

  const finalCode = code || fallbackCode;
  const meta = inferMetaFromCode(finalCode, explicitHttpStatus);
  const finalCategory = explicitCategory || meta.category;
  const finalRetryable = explicitRetryable !== null ? explicitRetryable : meta.retryable;

  return buildFrozenDiagnostic(
    finalCode,
    finalCategory,
    explicitHttpStatus,
    finalRetryable,
    meta.safeSummary,
    maxSummaryLength
  );
}

/**
 * Fail-Closed Allowlist error normalizer for `ctx.security.sanitizeError(err, opts?)`.
 * Never echoes raw free-text error messages, secrets, URLs, or local paths.
 *
 * @param {unknown} err
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {SanitizedError}
 */
function sanitizeError(err, opts) {
  let target = err;
  if (err && typeof err === 'object' && _ObjectHasOwn(err, 'diagnostic') && err.diagnostic && typeof err.diagnostic === 'object') {
    target = err.diagnostic;
  }
  const diag = normalizeHostDiagnostic(target, opts);
  const out = {};
  defineDataProp(out, 'code', diag.code);
  defineDataProp(out, 'reason', diag.code);
  defineDataProp(out, 'category', diag.category);
  defineDataProp(out, 'httpStatus', diag.httpStatus);
  defineDataProp(out, 'retryable', diag.retryable);
  defineDataProp(out, 'safeSummary', diag.safeSummary);
  return _ObjectFreeze(out);
}

/**
 * Classifies untrusted raw host/runtime error text (e.g., server state error strings) into a
 * strictly allowlisted `HostDiagnostic` without echoing any substring of the raw text.
 *
 * @param {unknown} rawText
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {HostDiagnostic | null}
 */
function classifyRawRuntimeError(rawText, opts) {
  if (typeof rawText !== 'string') return null;
  const trimmed = _StringTrim(rawText);
  if (!trimmed) return null;
  const bounded = trimmed.length > MAX_INSPECT_TEXT_LEN ? _StringSlice(trimmed, 0, MAX_INSPECT_TEXT_LEN) : trimmed;
  const maxSummaryLength = resolveMaxSummaryLen(opts);
  const fallbackCode =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'fallbackCode') && isStrictDiagnosticCode(opts.fallbackCode)
      ? opts.fallbackCode
      : 'ERR_MCP_RUNTIME_ERROR';

  // If raw text is already a pure strict ERR_* code, normalize directly.
  const exactCode = extractBaseReasonCode(bounded);
  if (exactCode && _StringStartsWith(exactCode, 'ERR_')) {
    return normalizeHostDiagnostic(exactCode, { fallbackCode, maxSummaryLength });
  }

  let detectedHttp = null;
  const httpMatch = _RegExpExec(RAW_HTTP_STATUS_RE, bounded);
  if (httpMatch) {
    detectedHttp = normalizeHttpStatus(_Number(httpMatch[1]));
  }

  if (_RegExpTest(RAW_AUTH_HINT_RE, bounded) || detectedHttp === 401 || detectedHttp === 403) {
    return normalizeHostDiagnostic('ERR_MCP_AUTH_REQUIRED', {
      httpStatus: detectedHttp === 401 || detectedHttp === 403 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_RATE_LIMIT_RE, bounded) || detectedHttp === 429) {
    return normalizeHostDiagnostic('ERR_MCP_RATE_LIMITED', {
      httpStatus: detectedHttp === 429 ? 429 : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_TIMEOUT_RE, bounded) || detectedHttp === 504 || detectedHttp === 408) {
    return normalizeHostDiagnostic('ERR_MCP_TIMEOUT', {
      httpStatus: detectedHttp === 504 || detectedHttp === 408 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_NETWORK_RE, bounded)) {
    return normalizeHostDiagnostic('ERR_MCP_CONNECTION_FAILED', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_UPSTREAM_RE, bounded) || (detectedHttp !== null && detectedHttp >= 500)) {
    return normalizeHostDiagnostic('ERR_MCP_UPSTREAM_UNAVAILABLE', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_PROCESS_RE, bounded)) {
    return normalizeHostDiagnostic('ERR_MCP_PROCESS_UNAVAILABLE', {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpTest(RAW_VALIDATION_RE, bounded) || detectedHttp === 400 || detectedHttp === 422) {
    return normalizeHostDiagnostic('ERR_MCP_PROTOCOL_ERROR', {
      httpStatus: detectedHttp === 400 || detectedHttp === 422 ? detectedHttp : null,
      maxSummaryLength,
    });
  }

  return normalizeHostDiagnostic(fallbackCode, {
    httpStatus: detectedHttp,
    maxSummaryLength,
  });
}

/**
 * Produces a freshly constructed, deeply frozen `HostDiagnostic` copy safe to return across
 * untrusted renderer realms, or `null` when input is nullish.
 *
 * @param {unknown} diag
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {HostDiagnostic | null}
 */
function deepFreezeDiagnostic(diag, opts) {
  if (diag === null || diag === undefined) return null;
  return normalizeHostDiagnostic(diag, opts);
}

/**
 * Returns a safe closed reason string (or fallback) guaranteed to contain no raw error text.
 *
 * @param {unknown} rawReason
 * @param {string} [fallbackCode='ERR_UNKNOWN']
 * @returns {string}
 */
function normalizeSafeReasonCode(rawReason, fallbackCode = DEFAULT_FALLBACK_CODE) {
  const safeFallback = isStrictDiagnosticCode(fallbackCode) ? fallbackCode : DEFAULT_FALLBACK_CODE;
  const extracted = extractBaseReasonCode(rawReason);
  return extracted || safeFallback;
}

module.exports = {
  DIAGNOSTIC_CATEGORIES,
  STRICT_DIAGNOSTIC_CODE_RE,
  DEFAULT_FALLBACK_CODE,
  DEFAULT_MAX_SUMMARY_LENGTH,
  isStrictDiagnosticCode,
  extractBaseReasonCode,
  normalizeHostDiagnostic,
  sanitizeError,
  classifyRawRuntimeError,
  deepFreezeDiagnostic,
  normalizeSafeReasonCode,
};
