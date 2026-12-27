'use strict';

/**
 * Vendor-Independent Zero-Dependency Structured Host Diagnostic Normalizer (v4.1.0 — SOLID #0).
 *
 * Enforces Fail-Closed Allowlist error classification across Desktop Main, Desktop Isolated
 * World 998, and Remote Web without Node built-ins or external dependencies.
 * Captures all required primordial references at module load time so shared-realm prototype
 * tampering cannot leak raw text or hijack returned properties.
 */

const { DIAGNOSTIC_CATEGORY, CORE_ERROR_CODES } = require('./domain-enums');
const { isRegisteredDiagnosticCode } = require('./diagnostic-code-allowlist');

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectPrototype = Object.prototype;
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
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _RegExpCtor = RegExp;

const STRICT_DIAGNOSTIC_CODE_RE = /^ERR_[A-Z][A-Z0-9_]{1,59}$/;
const STRICT_HTTP_DIAGNOSTIC_CODE_RE = /^ERR_(?:(?:REMOTE_BRIDGE|REMOTE|NET|HOST_REFRESH|UPDATE|GITHUB|MCP)_)?HTTP_[1-5][0-9]{2}$/;
const HTTP_STATUS_IN_CODE_RE = /_HTTP_([1-5][0-9]{2})$/;
const RAW_HTTP_STATUS_RE = /\b(?:http[ \t]+status|status(?:[ \t]+code)?|http)(?:[ \t]*[:=][ \t]*|[ \t]+)([45][0-9]{2})\b/i;

const RAW_AUTH_HINT_RE = /\b(?:unauthorized|unauthenticated|auth(?:entication|orization)?\s+required|oauth|invalid_token|token\s+expired|access\s+denied|forbidden)\b/i;
const RAW_RATE_LIMIT_RE = /\b(?:rate\s*limit(?:ed)?|too\s+many\s+requests|quota\s+exceeded)\b/i;
const RAW_TIMEOUT_RE = /\b(?:timed?\s*out|etimedout|deadline\s+exceeded|abort(?:ed|error))\b/i;
const RAW_NETWORK_RE = /\b(?:econnrefused|econnreset|enotfound|eai_again|ehostunreach|enetunreach|epipe|fetch\s+failed|network\s+error|socket\s+hang\s+up|dns|tls|certificate|connect(?:ion)?\s+(?:refused|reset|failed|closed))\b/i;
const RAW_PROCESS_RE = /\b(?:enoent|eacces|eperm|spawn|exited|crashed|process\s+(?:closed|terminated|unavailable)|not\s+running)\b/i;
const RAW_VALIDATION_RE = /\b(?:invalid\s+(?:json|config|argument|request|url|parameter)|syntaxerror|bad\s+request|malformed|unprocessable)\b/i;
const RAW_UPSTREAM_RE = /\b(?:internal\s+server\s+error|service\s+unavailable|bad\s+gateway|gateway\s+timeout|upstream)\b/i;

const DEFAULT_FALLBACK_CODE = CORE_ERROR_CODES.UNKNOWN;
const DEFAULT_MAX_SUMMARY_LENGTH = 160;
const MIN_SUMMARY_LENGTH = 32;
const MAX_SUMMARY_LENGTH = 240;
const MAX_INSPECT_TEXT_LEN = 4096;

const DIAGNOSTIC_CATEGORIES = _ObjectFreeze([
  DIAGNOSTIC_CATEGORY.AUTH,
  DIAGNOSTIC_CATEGORY.NETWORK,
  DIAGNOSTIC_CATEGORY.TIMEOUT,
  DIAGNOSTIC_CATEGORY.VALIDATION,
  DIAGNOSTIC_CATEGORY.PERMISSION,
  DIAGNOSTIC_CATEGORY.CONFLICT,
  DIAGNOSTIC_CATEGORY.FILESYSTEM,
  DIAGNOSTIC_CATEGORY.UNAVAILABLE,
  DIAGNOSTIC_CATEGORY.RATE_LIMIT,
  DIAGNOSTIC_CATEGORY.INTERNAL,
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

/**
 * Defines data prop.
 *
 * @param {Record<string, unknown>} target
 * @param {string} key
 * @param {unknown} value
 * @returns {void}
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
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.AUTH] = 'Authentication is required or credentials were rejected.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.NETWORK] = 'Network request failed.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.TIMEOUT] = 'The operation timed out or was aborted.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.VALIDATION] = 'The request or input did not pass validation.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.PERMISSION] = 'The operation is not permitted by host policy.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.CONFLICT] = 'A state or version conflict prevented completion.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.FILESYSTEM] = 'A host filesystem operation failed.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.UNAVAILABLE] = 'The requested host capability or service is unavailable.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.RATE_LIMIT] = 'Rate limit exceeded. Retry later.';
CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.INTERNAL] = 'An internal host error occurred.';

const EXACT_CODE_CATALOG = _ObjectCreate(null);
// Auth / OAuth / Trust
EXACT_CODE_CATALOG[CORE_ERROR_CODES.AUTH_REQUIRED] = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'Authentication is required.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_AUTH_REQUIRED] = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'Authentication required for this server.');
EXACT_CODE_CATALOG.ERR_OAUTH_URL_MISSING = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'OAuth sign-in URL was not provided by the host.');
EXACT_CODE_CATALOG.ERR_OAUTH_INVALID_URL = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'OAuth sign-in URL failed host URL validation.');
EXACT_CODE_CATALOG.ERR_REMOTE_AUTH_REQUIRED = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'Remote host bridge authentication is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_PAIRING_REQUIRED = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'Remote host bridge pairing is required.');
EXACT_CODE_CATALOG.ERR_REMOTE_TOKEN_INVALID = makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, 'Remote host bridge token is invalid or expired.');

// Network / SSRF / Timeout
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_ABORTED] = makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, 'Network request was aborted.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_TIMEOUT] = makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, 'Network request timed out.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.TIMEOUT] = makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, 'Operation timed out.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_DNS_RESOLUTION_FAILED] = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'DNS lookup failed for the target host.');
EXACT_CODE_CATALOG.ERR_NET_DNS_NO_RECORDS = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'DNS lookup returned no usable IP addresses.');
EXACT_CODE_CATALOG.ERR_NET_PRIVATE_IP_BLOCKED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Target resolved to a blocked private or reserved IP address.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_TOO_LARGE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Network response exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_REQUEST_BODY_TOO_LARGE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Network request body exceeded the host size limit.');
EXACT_CODE_CATALOG.ERR_NET_RESPONSE_ERROR = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Network response stream failed.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_REQUEST_FAILED] = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Network request could not be completed.');
EXACT_CODE_CATALOG.ERR_NET_NOT_DECLARED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Network permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_NET_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host network broker is unavailable.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_HOST_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Target host is blocked by host security policy.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_HOST_NOT_ALLOWED] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Target host is not in the addon allowlist.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_METHOD_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'HTTP method is not allowed by host network policy.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_LOOPBACK_PORT_NOT_ALLOWED] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Loopback port is not allowed by the addon manifest.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_LOOPBACK_NOT_SUPPORTED] = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Loopback network access is not supported on this host surface.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_LOOPBACK_PORT_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Loopback port is outside the permitted non-privileged range.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_SCHEME_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'URL scheme is not allowed by host network policy.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_HTTPS_REQUIRED] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'HTTPS is required for public network requests.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Only standard HTTPS port 443 is permitted for public requests.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_URL_TOO_LONG] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Request URL exceeded the maximum allowed length.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'HTTP redirect target was blocked by host policy.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_LIMIT = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, false, 'Maximum number of HTTP redirects exceeded.');
EXACT_CODE_CATALOG.ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Cross-origin redirect with sensitive headers was blocked.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_INVALID_URL] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Request URL failed strict host URL validation.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Request URL contains forbidden syntax or control characters.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN] = makeMeta(
  DIAGNOSTIC_CATEGORY.VALIDATION,
  false,
  'Embedded credentials in URLs are not allowed.'
);
EXACT_CODE_CATALOG.ERR_NET_URL_USERINFO_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Embedded credentials in URLs are not allowed.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_URL_FRAGMENT_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'URL fragments are not allowed in brokered requests.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.NET_URL_MATRIX_FORBIDDEN] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Matrix path parameters are not allowed in brokered requests.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.FS_NOT_FOUND] = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, false, 'The requested host file or path was not found.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.FS_PERMISSION_DENIED] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Host filesystem permission denied.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.FS_ALREADY_EXISTS] = makeMeta(DIAGNOSTIC_CATEGORY.CONFLICT, false, 'Target host file or directory already exists.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.FS_NO_SPACE] = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, false, 'Insufficient disk space on host filesystem.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.FS_TOO_MANY_OPEN_FILES] = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, true, 'Host reached the open file descriptor limit.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_CONNECTION_FAILED] = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Failed to connect to the server.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_TIMEOUT] = makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, 'Server request timed out.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_RATE_LIMITED] = makeMeta(DIAGNOSTIC_CATEGORY.RATE_LIMIT, true, 'Server rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_PROCESS_UNAVAILABLE] = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Server process is unavailable.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_PROTOCOL_ERROR] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Server configuration or protocol error.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_UPSTREAM_UNAVAILABLE] = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Upstream server is temporarily unavailable.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.MCP_RUNTIME_ERROR] = makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, false, 'Server reported a runtime error.');

// Config Bridge
EXACT_CODE_CATALOG.ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED = makeMeta(
  DIAGNOSTIC_CATEGORY.VALIDATION,
  false,
  'Configuration file is corrupt and must be recovered in the Desktop application.'
);
EXACT_CODE_CATALOG.ERR_CONFIG_CAS_CONFLICT = makeMeta(DIAGNOSTIC_CATEGORY.CONFLICT, true, 'Configuration changed concurrently. Reload and retry.');
EXACT_CODE_CATALOG.ERR_CONFIG_LOCK_BUSY = makeMeta(DIAGNOSTIC_CATEGORY.CONFLICT, true, 'Configuration lock is currently busy. Retry shortly.');
EXACT_CODE_CATALOG.ERR_CONFIG_INVALID_JSON = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Configuration file does not contain valid JSON.');
EXACT_CODE_CATALOG.ERR_CONFIG_MUST_BE_OBJECT = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Configuration root value must be a JSON object.');
EXACT_CODE_CATALOG.ERR_CONFIG_UNSAFE_PROTO_KEY = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Configuration contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_CONFIG_HARDLINK_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Hardlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SYMLINK_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Symlinked configuration files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Symlinked parent directories are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_READ_ONLY = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Configuration scope is read-only.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_DECLARED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Configuration scope is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_CONFIG_SCOPE_NOT_SUPPORTED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Configuration scope is not supported by this host.');
EXACT_CODE_CATALOG.ERR_CONFIG_BRIDGE_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host configuration bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_NOT_SUPPORTED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Requested configuration action is not supported.');
EXACT_CODE_CATALOG.ERR_CONFIG_ACTION_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, true, 'Configuration action failed.');
EXACT_CODE_CATALOG.ERR_CONFIG_NO_BACKUPS_AVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, false, 'No configuration backups are available.');
EXACT_CODE_CATALOG.ERR_CONFIG_FILE_TOO_LARGE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Configuration file exceeds the maximum allowed byte limit.');

// Settings Bridge
EXACT_CODE_CATALOG[CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN] = makeMeta(
  DIAGNOSTIC_CATEGORY.PERMISSION,
  false,
  'Plaintext secrets are forbidden in settingsBridge payloads.'
);
EXACT_CODE_CATALOG[CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Settings payload contains forbidden prototype keys.');
EXACT_CODE_CATALOG.ERR_SETTINGS_HARDLINK_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Hardlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SYMLINK_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Symlinked settings files are rejected by host security policy.');
EXACT_CODE_CATALOG.ERR_SETTINGS_FILE_TOO_LARGE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Settings file exceeds the maximum allowed byte limit.');
EXACT_CODE_CATALOG.ERR_SETTINGS_BRIDGE_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host settings bridge is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_SAVE_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host settings save operation is unavailable.');
EXACT_CODE_CATALOG.ERR_SETTINGS_WRITE_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, true, 'Failed to write settings file.');
EXACT_CODE_CATALOG.ERR_SETTINGS_READ_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, true, 'Failed to read settings file.');

// Secrets / Ports / Updates / Remote / Host Dialog
EXACT_CODE_CATALOG.ERR_SECRETS_READ_NOT_ALLOWED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Reading secret values is disallowed by addon manifest policy.');
EXACT_CODE_CATALOG.ERR_SECRETS_NOT_DECLARED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Secrets permission is not declared in the addon manifest.');
EXACT_CODE_CATALOG.ERR_SECRETS_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host secrets store is unavailable.');
EXACT_CODE_CATALOG.ERR_SECRETS_EMPTY_VALUE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret value must not be empty.');
EXACT_CODE_CATALOG.ERR_SECRETS_INVALID_KEY = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret key name is invalid.');
EXACT_CODE_CATALOG.ERR_SECRETS_INVALID_VALUE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret value is invalid.');
EXACT_CODE_CATALOG.ERR_SECRETS_VALUE_TOO_LARGE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret value exceeds the maximum allowed byte limit.');
EXACT_CODE_CATALOG.ERR_SECRETS_QUOTA_EXCEEDED = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secrets storage quota exceeded.');
EXACT_CODE_CATALOG.ERR_NET_TOO_MANY_SECRET_HEADERS = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Request exceeded the maximum number of secret headers.');
EXACT_CODE_CATALOG.ERR_NET_SECRET_HEADER_DUPLICATE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Duplicate secret header name is not allowed.');
EXACT_CODE_CATALOG.ERR_NET_INVALID_SECRET_HEADERS = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret headers specification is invalid.');
EXACT_CODE_CATALOG.ERR_NET_SECRET_HEADER_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Secret header name is forbidden by host policy.');
EXACT_CODE_CATALOG.ERR_NET_INVALID_SECRET_HEADER_PREFIX = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret header prefix is invalid.');
EXACT_CODE_CATALOG.ERR_NET_INVALID_SECRET_HEADER_SUFFIX = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Secret header suffix is invalid.');
EXACT_CODE_CATALOG.ERR_SECRET_NOT_FOUND = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Referenced secret key was not found.');
EXACT_CODE_CATALOG.ERR_SECRET_INVALID_HEADER_VALUE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Resolved secret header value contains forbidden characters.');
EXACT_CODE_CATALOG.ERR_INCOMPATIBLE_HOST_SURFACE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Addon does not support the current host surface.');
EXACT_CODE_CATALOG.ERR_PORT_ROTATE_COOLDOWN = makeMeta(DIAGNOSTIC_CATEGORY.RATE_LIMIT, true, 'Port rotation is cooling down. Retry shortly.');
EXACT_CODE_CATALOG.ERR_PORT_TARGET_NOT_ALLOWED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Loopback port target is not permitted by the addon manifest.');
EXACT_CODE_CATALOG.ERR_UPDATE_DESKTOP_ONLY = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Self-updates are only available on the Desktop host.');
EXACT_CODE_CATALOG.ERR_UPDATE_USER_GESTURE_REQUIRED = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'A direct user gesture is required to request an update.');
EXACT_CODE_CATALOG.ERR_UPDATE_STATUS_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Failed to retrieve update status.');
EXACT_CODE_CATALOG.ERR_UPDATE_CHECK_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Failed to check for updates.');
EXACT_CODE_CATALOG.ERR_PLUGIN_UPDATE_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, true, 'Addon update operation failed.');
EXACT_CODE_CATALOG.ERR_UPDATE_RATE_LIMITED = makeMeta(DIAGNOSTIC_CATEGORY.RATE_LIMIT, true, 'Update check rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_DISPOSED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Remote host bridge has been disposed.');
EXACT_CODE_CATALOG.ERR_REMOTE_HOST_NOT_CONNECTED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Remote host bridge is not connected.');
EXACT_CODE_CATALOG.ERR_REMOTE_REQUEST_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Remote host bridge request failed.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Host bridge pairing dialog is unavailable.');
EXACT_CODE_CATALOG.ERR_HOST_BRIDGE_DIALOG_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, false, 'Failed to open host bridge dialog.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_TIMEOUT = makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, 'Host configuration refresh timed out.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_REQUEST_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, 'Host configuration refresh request failed.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_UNSUPPORTED = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, false, 'Host configuration refresh is not supported for this scope.');
EXACT_CODE_CATALOG.ERR_HOST_REFRESH_LS_UNAVAILABLE = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Host language server endpoint is unavailable.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.RATE_LIMITED] = makeMeta(DIAGNOSTIC_CATEGORY.RATE_LIMIT, true, 'Rate limit exceeded. Retry later.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.PERMISSION_DENIED] = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Permission denied.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.CONFLICT] = makeMeta(DIAGNOSTIC_CATEGORY.CONFLICT, true, 'Resource conflict occurred.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.INVALID_REQUEST] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Request parameters are invalid.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.SERVICE_UNAVAILABLE] = makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, true, 'Service is temporarily unavailable.');
EXACT_CODE_CATALOG.ERR_BUS_PAYLOAD_CIRCULAR = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Service bus payload contains a circular reference.');
EXACT_CODE_CATALOG.ERR_BUS_PAYLOAD_NON_SERIALIZABLE = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Service bus payload contains a non-serializable value.');
EXACT_CODE_CATALOG.ERR_BUS_PAYLOAD_TOO_DEEP = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Service bus payload exceeds the maximum nesting depth.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.UI_CONDITION_TOO_COMPLEX] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Declarative UI condition exceeds the maximum node budget.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.JSON_OUTPUT_TOO_LARGE] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'Serialized JSON payload exceeds the maximum output size.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.JSON_MAX_DEPTH_EXCEEDED] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'JSON payload exceeds the maximum nesting depth.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.JSON_MAX_NODES_EXCEEDED] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'JSON payload exceeds the maximum visited node budget.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.JSON_ARRAY_TOO_LARGE] = makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, 'JSON array exceeds the maximum permitted length.');
EXACT_CODE_CATALOG.ERR_LOADER_STAGE_FAILED = makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, true, 'Failed to stage the host loader file safely.');
EXACT_CODE_CATALOG.ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN = makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, 'Restricted addons cannot mount into light DOM without Shadow DOM isolation.');
EXACT_CODE_CATALOG[CORE_ERROR_CODES.UNKNOWN] = makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, false, 'An unexpected host error occurred.');

const SYS_ERR_CODE_MAP = _ObjectCreate(null);
SYS_ERR_CODE_MAP.ECONNREFUSED = CORE_ERROR_CODES.NET_CONNECTION_REFUSED;
SYS_ERR_CODE_MAP.ECONNRESET = CORE_ERROR_CODES.NET_CONNECTION_RESET;
SYS_ERR_CODE_MAP.ENOTFOUND = CORE_ERROR_CODES.NET_DNS_RESOLUTION_FAILED;
SYS_ERR_CODE_MAP.EAI_AGAIN = CORE_ERROR_CODES.NET_DNS_RESOLUTION_FAILED;
SYS_ERR_CODE_MAP.ETIMEDOUT = CORE_ERROR_CODES.NET_TIMEOUT;
SYS_ERR_CODE_MAP.EHOSTUNREACH = CORE_ERROR_CODES.NET_REQUEST_FAILED;
SYS_ERR_CODE_MAP.ENETUNREACH = CORE_ERROR_CODES.NET_REQUEST_FAILED;
SYS_ERR_CODE_MAP.EPIPE = CORE_ERROR_CODES.NET_REQUEST_FAILED;
SYS_ERR_CODE_MAP.ABORT_ERR = CORE_ERROR_CODES.NET_ABORTED;
SYS_ERR_CODE_MAP.ENOENT = CORE_ERROR_CODES.FS_NOT_FOUND;
SYS_ERR_CODE_MAP.EACCES = CORE_ERROR_CODES.FS_PERMISSION_DENIED;
SYS_ERR_CODE_MAP.EPERM = CORE_ERROR_CODES.FS_PERMISSION_DENIED;
SYS_ERR_CODE_MAP.EEXIST = CORE_ERROR_CODES.FS_ALREADY_EXISTS;
SYS_ERR_CODE_MAP.ENOSPC = CORE_ERROR_CODES.FS_NO_SPACE;
SYS_ERR_CODE_MAP.EMFILE = CORE_ERROR_CODES.FS_TOO_MANY_OPEN_FILES;

function clampSummaryLength(raw) {
  if (!_NumberIsInteger(raw)) return DEFAULT_MAX_SUMMARY_LENGTH;
  return _MathMax(MIN_SUMMARY_LENGTH, _MathMin(MAX_SUMMARY_LENGTH, raw));
}

function normalizeHttpStatus(raw) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const n = _Number(raw);
  if (_NumberIsInteger(n) && n >= 100 && n <= 599) return n;
  return null;
}

function isAllowedDiagnosticCode(code) {
  if (typeof code !== 'string' || _RegExpExec(STRICT_DIAGNOSTIC_CODE_RE, code) === null) {
    return false;
  }
  return (
    _ObjectHasOwn(EXACT_CODE_CATALOG, code) ||
    isRegisteredDiagnosticCode(code) ||
    _RegExpExec(STRICT_HTTP_DIAGNOSTIC_CODE_RE, code) !== null
  );
}

/**
 * Checks whether a value is a strict closed official Extenra diagnostic code.
 *
 * @param {unknown} code
 * @returns {boolean}
 */
function isStrictDiagnosticCode(code) {
  return isAllowedDiagnosticCode(code);
}

/**
 * Extracts a strict closed base reason code from the official allowlist, stripping any dynamic `:suffix` payload.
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
  if (isAllowedDiagnosticCode(candidate)) {
    return candidate;
  }
  return null;
}

function classifyByHttpStatus(status) {
  if (status === 401) return { code: CORE_ERROR_CODES.AUTH_REQUIRED, category: DIAGNOSTIC_CATEGORY.AUTH, retryable: false };
  if (status === 403) return { code: CORE_ERROR_CODES.PERMISSION_DENIED, category: DIAGNOSTIC_CATEGORY.PERMISSION, retryable: false };
  if (status === 408 || status === 504) return { code: CORE_ERROR_CODES.TIMEOUT, category: DIAGNOSTIC_CATEGORY.TIMEOUT, retryable: true };
  if (status === 409 || status === 412) return { code: CORE_ERROR_CODES.CONFLICT, category: DIAGNOSTIC_CATEGORY.CONFLICT, retryable: true };
  if (status === 429) return { code: CORE_ERROR_CODES.RATE_LIMITED, category: DIAGNOSTIC_CATEGORY.RATE_LIMIT, retryable: true };
  if (status >= 400 && status < 500) return { code: CORE_ERROR_CODES.INVALID_REQUEST, category: DIAGNOSTIC_CATEGORY.VALIDATION, retryable: false };
  if (status >= 500 && status <= 599) return { code: CORE_ERROR_CODES.SERVICE_UNAVAILABLE, category: DIAGNOSTIC_CATEGORY.UNAVAILABLE, retryable: true };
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
    return makeMeta(DIAGNOSTIC_CATEGORY.TIMEOUT, true, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.TIMEOUT]);
  }
  if (_StringIndexOf(code, 'RATE_LIMIT') !== -1 || _StringIndexOf(code, 'COOLDOWN') !== -1) {
    return makeMeta(DIAGNOSTIC_CATEGORY.RATE_LIMIT, true, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.RATE_LIMIT]);
  }
  if (_StringIndexOf(code, 'AUTH') !== -1 || _StringIndexOf(code, 'TOKEN') !== -1 || _StringIndexOf(code, 'PAIRING') !== -1) {
    return makeMeta(DIAGNOSTIC_CATEGORY.AUTH, false, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.AUTH]);
  }
  if (_StringIndexOf(code, 'CONFLICT') !== -1 || _StringIndexOf(code, 'BUSY') !== -1 || _StringIndexOf(code, 'LOCK') !== -1) {
    return makeMeta(DIAGNOSTIC_CATEGORY.CONFLICT, true, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.CONFLICT]);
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
    return makeMeta(DIAGNOSTIC_CATEGORY.PERMISSION, false, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.PERMISSION]);
  }
  if (
    _StringIndexOf(code, 'INVALID') !== -1 ||
    _StringIndexOf(code, 'TOO_LARGE') !== -1 ||
    _StringIndexOf(code, 'TOO_LONG') !== -1 ||
    _StringIndexOf(code, 'PROTO_KEY') !== -1 ||
    _StringIndexOf(code, 'MUST_BE_') !== -1 ||
    _StringIndexOf(code, 'MISSING') !== -1 ||
    _StringIndexOf(code, 'MALFORMED') !== -1 ||
    _StringIndexOf(code, 'CHECKSUM') !== -1 ||
    _StringIndexOf(code, 'DIGEST') !== -1 ||
    _StringIndexOf(code, 'SCHEMA') !== -1
  ) {
    return makeMeta(DIAGNOSTIC_CATEGORY.VALIDATION, false, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.VALIDATION]);
  }
  if (
    _StringStartsWith(code, 'ERR_FS_') ||
    _StringIndexOf(code, 'WRITE_FAILED') !== -1 ||
    _StringIndexOf(code, 'READ_FAILED') !== -1 ||
    _StringIndexOf(code, 'STAT_FAILED') !== -1 ||
    _StringIndexOf(code, 'REALPATH') !== -1 ||
    _StringIndexOf(code, 'BACKUP') !== -1
  ) {
    const fsRetryable = _StringIndexOf(code, 'NOT_FOUND') === -1;
    return makeMeta(DIAGNOSTIC_CATEGORY.FILESYSTEM, fsRetryable, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.FILESYSTEM]);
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
    const unavailRetryable =
      _StringIndexOf(code, 'NOT_SUPPORTED') === -1 &&
      _StringIndexOf(code, 'UNSUPPORTED') === -1 &&
      _StringIndexOf(code, 'DESKTOP_ONLY') === -1 &&
      _StringIndexOf(code, 'DISPOSED') === -1;
    return makeMeta(DIAGNOSTIC_CATEGORY.UNAVAILABLE, unavailRetryable, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.UNAVAILABLE]);
  }
  if (_StringStartsWith(code, 'ERR_NET_') || _StringIndexOf(code, 'REQUEST_FAILED') !== -1 || _StringIndexOf(code, 'REMOTE_') !== -1) {
    return makeMeta(DIAGNOSTIC_CATEGORY.NETWORK, true, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.NETWORK]);
  }
  return makeMeta(DIAGNOSTIC_CATEGORY.INTERNAL, false, CATEGORY_DEFAULT_SUMMARY[DIAGNOSTIC_CATEGORY.INTERNAL]);
}

function buildFrozenDiagnostic(code, category, httpStatus, retryable, safeSummary, maxSummaryLength) {
  const validCat = typeof category === 'string' && CATEGORY_MAP[category] ? category : DIAGNOSTIC_CATEGORY.INTERNAL;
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

function readOwnPropSafe(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  try {
    return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
  } catch (_err) {
    return undefined;
  }
}

function readCapturedDomExceptionString(input, capturedDomExGetter) {
  if (!capturedDomExGetter) return null;
  try {
    const val = capturedDomExGetter(input);
    return typeof val === 'string' ? val : null;
  } catch (_domErr) {
    return null;
  }
}

function readSafeErrorStringProp(input, prop, capturedDomExGetter) {
  try {
    if (_ObjectHasOwn(input, prop)) {
      const ownVal = input[prop];
      return typeof ownVal === 'string' ? ownVal : null;
    }
  } catch (_ownErr) {
    return null;
  }
  // Use only the load-time captured native DOMException brand getter (never Symbol.toStringTag
  // or arbitrary prototype descriptors) so forged objects cannot invoke untrusted getters.
  const domExVal = readCapturedDomExceptionString(input, capturedDomExGetter);
  if (domExVal !== null) return domExVal;
  let proto = null;
  try {
    proto = _ObjectGetPrototypeOf(input);
  } catch (_err) {
    return null;
  }
  let depth = 0;
  while (proto !== null && proto !== _ObjectPrototype && depth < 8) {
    let desc = null;
    try {
      desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
    } catch (_descErr) {
      return null;
    }
    if (desc) {
      if (typeof desc.value === 'string') {
        return desc.value;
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
  return null;
}

function resolveFallbackCode(opts) {
  const candidate = readOwnPropSafe(opts, 'fallbackCode');
  if (isStrictDiagnosticCode(candidate)) return candidate;
  return DEFAULT_FALLBACK_CODE;
}

function resolveMaxSummaryLen(opts) {
  const raw = readOwnPropSafe(opts, 'maxSummaryLength');
  if (raw !== undefined) {
    return clampSummaryLength(raw);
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
  const optHttpStatus = readOwnPropSafe(opts, 'httpStatus');
  let explicitHttpStatus = optHttpStatus !== undefined ? normalizeHttpStatus(optHttpStatus) : null;

  let code = null;
  let explicitCategory = null;
  let explicitRetryable = null;

  if (typeof input === 'string') {
    code = extractBaseReasonCode(input);
  } else if (input && typeof input === 'object') {
    if (explicitHttpStatus === null) {
      const rawHttpStatus = readOwnPropSafe(input, 'httpStatus');
      if (rawHttpStatus !== undefined) explicitHttpStatus = normalizeHttpStatus(rawHttpStatus);
    }
    if (explicitHttpStatus === null) {
      const rawStatus = readOwnPropSafe(input, 'status');
      if (rawStatus !== undefined) explicitHttpStatus = normalizeHttpStatus(rawStatus);
    }
    if (explicitHttpStatus === null) {
      const rawStatusCode = readOwnPropSafe(input, 'statusCode');
      if (rawStatusCode !== undefined) explicitHttpStatus = normalizeHttpStatus(rawStatusCode);
    }

    const rawCode = readOwnPropSafe(input, 'code');
    if (typeof rawCode === 'string') {
      const upper = _StringToUpperCase(_StringTrim(rawCode));
      if (_ObjectHasOwn(SYS_ERR_CODE_MAP, upper)) {
        code = SYS_ERR_CODE_MAP[upper];
      } else {
        code = extractBaseReasonCode(rawCode);
      }
    }
    if (!code) {
      const rawReason = readOwnPropSafe(input, 'reason');
      if (typeof rawReason === 'string') {
        code = extractBaseReasonCode(rawReason);
      }
    }
    if (!code) {
      const errName = readSafeErrorStringProp(input, 'name', _domExNameGetter);
      if (errName === 'AbortError') code = CORE_ERROR_CODES.NET_ABORTED;
      else if (errName === 'TimeoutError') code = CORE_ERROR_CODES.NET_TIMEOUT;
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
    const rawCategory = readOwnPropSafe(input, 'category');
    if (typeof rawCategory === 'string' && CATEGORY_MAP[rawCategory]) {
      explicitCategory = rawCategory;
    }
    const rawRetryable = readOwnPropSafe(input, 'retryable');
    if (typeof rawRetryable === 'boolean') {
      explicitRetryable = rawRetryable;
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
  const ownDiag = readOwnPropSafe(err, 'diagnostic');
  if (ownDiag && typeof ownDiag === 'object') {
    target = ownDiag;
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
  const rawFallback = readOwnPropSafe(opts, 'fallbackCode');
  const fallbackCode = isStrictDiagnosticCode(rawFallback) ? rawFallback : CORE_ERROR_CODES.MCP_RUNTIME_ERROR;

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

  if (_RegExpExec(RAW_AUTH_HINT_RE, bounded) !== null || detectedHttp === 401 || detectedHttp === 403) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_AUTH_REQUIRED, {
      httpStatus: detectedHttp === 401 || detectedHttp === 403 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_RATE_LIMIT_RE, bounded) !== null || detectedHttp === 429) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_RATE_LIMITED, {
      httpStatus: detectedHttp === 429 ? 429 : null,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_TIMEOUT_RE, bounded) !== null || detectedHttp === 504 || detectedHttp === 408) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_TIMEOUT, {
      httpStatus: detectedHttp === 504 || detectedHttp === 408 ? detectedHttp : null,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_NETWORK_RE, bounded) !== null) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_CONNECTION_FAILED, {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_UPSTREAM_RE, bounded) !== null || (detectedHttp !== null && detectedHttp >= 500)) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_UPSTREAM_UNAVAILABLE, {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_PROCESS_RE, bounded) !== null) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_PROCESS_UNAVAILABLE, {
      httpStatus: detectedHttp,
      maxSummaryLength,
    });
  }
  if (_RegExpExec(RAW_VALIDATION_RE, bounded) !== null || detectedHttp === 400 || detectedHttp === 422) {
    return normalizeHostDiagnostic(CORE_ERROR_CODES.MCP_PROTOCOL_ERROR, {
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

const diagnosticNormalizerExports = {
  DIAGNOSTIC_CATEGORIES,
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

_ObjectDefineProperty(diagnosticNormalizerExports, 'STRICT_DIAGNOSTIC_CODE_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(STRICT_DIAGNOSTIC_CODE_RE.source, STRICT_DIAGNOSTIC_CODE_RE.flags);
  },
});

module.exports = diagnosticNormalizerExports;
