'use strict';
// Auto-generated @extenra/sdk standalone secrets-policy bundle (zero external dependencies).
(function() {
  const __mods = {
  "./domain-enums.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral frozen domain enumerations (Single Source of Truth).
 *
 * ZERO Node.js built-in imports, ZERO external dependencies, ZERO vendor literals.
 * All enumerations are deeply frozen at module load time for safe use across Main,
 * Isolated World 998, Remote Web, SDK, and build tooling.
 */

const _ObjectFreeze = Object.freeze;
const _ObjectCreate = Object.create;
const _ObjectKeys = Object.keys;

/**
 * Creates a null-prototype deeply frozen enum dictionary from a literal map.
 *
 * @template {Record<string, string>} T
 * @param {T} entries
 * @returns {Readonly<T>}
 */
function freezeEnum(entries) {
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(entries);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = entries[k];
  }
  return _ObjectFreeze(out);
}

const TRUST_LEVELS = freezeEnum({
  RESTRICTED: 'restricted',
  TRUSTED: 'trusted',
});

const CAPABILITIES = freezeEnum({
  RENDERER: 'renderer',
  MAIN_HOOK: 'mainHook',
});

const RENDERER_ENTRY_MODES = freezeEnum({
  NONE: 'none',
  BUNDLE: 'bundle',
});

const RENDERER_BUNDLE_FORMATS = freezeEnum({
  CJS: 'cjs',
});

const ADDON_DISABLE_REASONS = freezeEnum({
  DISABLED_IN_CONFIG: 'DISABLED_IN_CONFIG',
  SKIPPED_DISABLED: 'SKIPPED_DISABLED',
});

const HOST_SURFACES = freezeEnum({
  DESKTOP: 'desktop',
  REMOTE_WEB: 'remote-web',
});

const ACCESS_MODES = freezeEnum({
  READ_ONLY: 'ro',
  READ_WRITE: 'rw',
});

const SLOT_KINDS = freezeEnum({
  TITLE_BAR: 'title-bar',
  SIDEBAR: 'sidebar',
  OVERVIEW_PANE: 'overview-pane',
  STATUS_BAR: 'status-bar',
  COMPOSER_TOOLBAR: 'composer-toolbar',
  SETTINGS_PANE: 'settings-pane',
  PAGE_SECTION: 'page-section',
  AUX_PANE: 'aux-pane',
  MODAL: 'modal',
  OVERLAY: 'overlay',
  THEME: 'theme',
  DOCUMENT_TRANSFORM: 'document-transform',
  CUSTOM: 'custom',
});

const SLOT_SCOPES = freezeEnum({
  ADDON_OWNED: 'addon-owned-slot',
  NATIVE_HOST_ONLY: 'native-host-only',
});

const DIAGNOSTIC_CATEGORY = freezeEnum({
  AUTH: 'auth',
  NETWORK: 'network',
  TIMEOUT: 'timeout',
  VALIDATION: 'validation',
  PERMISSION: 'permission',
  CONFLICT: 'conflict',
  FILESYSTEM: 'filesystem',
  UNAVAILABLE: 'unavailable',
  RATE_LIMIT: 'rate_limit',
  INTERNAL: 'internal',
});

const UI_NODE_TYPE = freezeEnum({
  STACK: 'stack',
  ROW: 'row',
  SECTION: 'section',
  HEADING: 'heading',
  TEXT: 'text',
  BADGE: 'badge',
  DIVIDER: 'divider',
  ALERT: 'alert',
  BUTTON: 'button',
  TOGGLE: 'toggle',
  INPUT: 'input',
  TEXTAREA: 'textarea',
  SELECT: 'select',
  SEGMENTED: 'segmented',
  TABS: 'tabs',
  SLIDER: 'slider',
  PROGRESS: 'progress',
  LIST: 'list',
});

const STYLE_SCOPES = freezeEnum({
  OWNER: 'owner',
  GLOBAL: 'global',
});

const DIALOG_MODES = freezeEnum({
  CONFIRM: 'confirm',
  PROMPT: 'prompt',
});

const UI_BUTTON_VARIANTS = freezeEnum({
  PRIMARY: 'primary',
  DANGER: 'danger',
  WARNING: 'warning',
});

const THEME_MODES = freezeEnum({
  DARK: 'dark',
  LIGHT: 'light',
});

const PLACEMENT_ZONES = freezeEnum({
  SHEET: 'sheet',
  ANCHOR: 'anchor',
  CORNER: 'corner',
  DRAWER: 'drawer',
  SURFACE_CENTER: 'surface-center',
});

const PLACEMENT_SIDES = freezeEnum({
  TOP: 'top',
  BOTTOM: 'bottom',
  LEFT: 'left',
  RIGHT: 'right',
});

const REMOTE_DOCK_MODES = freezeEnum({
  DRAWER: 'drawer',
  PINNED: 'pinned',
});

const CONFIG_SCOPE_KINDS = freezeEnum({
  FILE: 'file',
  PLUGIN_FILES: 'plugin-files',
});

const CONFIG_SNAPSHOT_STATUSES = freezeEnum({
  OK: 'ok',
  MISSING: 'missing',
  CORRUPT: 'corrupt',
  ERROR: 'error',
  UNAVAILABLE: 'unavailable',
});

const CONFIG_ACTION_KINDS = freezeEnum({
  STATE_MAP: 'state-map',
  OAUTH_START: 'oauth-start',
  OAUTH_COMPLETE: 'oauth-complete',
  OAUTH_DISCONNECT: 'oauth-disconnect',
  SERVER_REFRESH: 'server-refresh',
});

const UPDATE_CHANNELS = freezeEnum({
  STABLE: 'stable',
  PRERELEASE: 'prerelease',
});

const ASSET_VERIFICATION_TIERS = freezeEnum({
  ED25519_SIGNED: 'ed25519-signed',
  RELEASE_CHECKSUM_VERIFIED: 'release-checksum-verified',
  RELEASE_DIGEST_VERIFIED: 'release-digest-verified',
  TRUSTED_RELEASE_TAG: 'trusted-release-tag',
  BRANCH_TARBALL: 'branch-tarball',
});

const LOCK_ERROR_CODES = freezeEnum({
  PATH_MISSING: 'ERR_LOCK_PATH_MISSING',
  SYMLINK_REJECTED: 'ERR_LOCK_SYMLINK_REJECTED',
  LOCK_BUSY: 'LOCK_BUSY',
  FS_ERROR: 'ERR_LOCK_FS_ERROR',
  LOCK_TIMEOUT: 'ERR_LOCK_TIMEOUT',
  LOCK_FAILED: 'ERR_LOCK_FAILED',
  TARGET_LOCKED_APP_RUNNING: 'ERR_TARGET_LOCKED_APP_RUNNING',
});

const LOCK_RECLAIM_STATES = freezeEnum({
  RETRY: 'RETRY',
  BUSY: 'BUSY',
});

const TRUST_VERIFICATION_MODES = freezeEnum({
  STRICT: 'strict',
  PERMISSIVE: 'permissive',
});

const REMOTE_STORAGE_BACKENDS = freezeEnum({
  GM_SYNC: 'gm-sync',
  GM_ASYNC: 'gm-async',
  CHROME_STORAGE_LOCAL: 'chrome-storage-local',
  LOCAL_STORAGE: 'localStorage',
  MEMORY_EPHEMERAL: 'memory-ephemeral',
  GM_STORAGE: 'gm-storage',
  EXTENSION_STORAGE: 'extension-storage',
  LOCAL_STORAGE_PERSISTENCE: 'local-storage',
  MEMORY: 'memory',
});

const BOUNDED_READ_FAILURE_KINDS = freezeEnum({
  UNSAFE_PATH: 'UNSAFE_PATH',
  TOO_LARGE: 'TOO_LARGE',
  ENOENT: 'ENOENT',
  SYMLINK: 'SYMLINK',
  NOT_REGULAR: 'NOT_REGULAR',
  HARDLINK: 'HARDLINK',
  READ_FAILED: 'READ_FAILED',
  STAT_FAILED: 'STAT_FAILED',
});

const CORE_ERROR_CODES = freezeEnum({
  INVALID_PLUGIN_ID: 'ERR_INVALID_PLUGIN_ID',
  ENTRY_ESCAPES_PLUGIN_DIR: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR',
  MANIFEST_SCHEMA_INVALID: 'ERR_MANIFEST_SCHEMA_INVALID',
  UNSUPPORTED_MANIFEST_SCHEMA_VERSION: 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION',
  NET_CREDENTIALS_IN_URL_FORBIDDEN: 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN',
  NET_URL_TOO_LONG: 'ERR_NET_URL_TOO_LONG',
  NET_HTTPS_REQUIRED: 'ERR_NET_HTTPS_REQUIRED',
  NET_INVALID_URL: 'ERR_NET_INVALID_URL',
  NET_URL_SYNTAX_FORBIDDEN: 'ERR_NET_URL_SYNTAX_FORBIDDEN',
  NET_URL_FRAGMENT_FORBIDDEN: 'ERR_NET_URL_FRAGMENT_FORBIDDEN',
  NET_URL_MATRIX_FORBIDDEN: 'ERR_NET_URL_MATRIX_FORBIDDEN',
  NET_HOST_FORBIDDEN: 'ERR_NET_HOST_FORBIDDEN',
  NET_HOST_NOT_ALLOWED: 'ERR_NET_HOST_NOT_ALLOWED',
  NET_METHOD_FORBIDDEN: 'ERR_NET_METHOD_FORBIDDEN',
  NET_LOOPBACK_PORT_NOT_ALLOWED: 'ERR_NET_LOOPBACK_PORT_NOT_ALLOWED',
  NET_LOOPBACK_NOT_SUPPORTED: 'ERR_NET_LOOPBACK_NOT_SUPPORTED',
  NET_SCHEME_FORBIDDEN: 'ERR_NET_SCHEME_FORBIDDEN',
  NET_LOOPBACK_PORT_FORBIDDEN: 'ERR_NET_LOOPBACK_PORT_FORBIDDEN',
  NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN: 'ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN',
  NET_CONNECTION_REFUSED: 'ERR_NET_CONNECTION_REFUSED',
  NET_CONNECTION_RESET: 'ERR_NET_CONNECTION_RESET',
  NET_DNS_RESOLUTION_FAILED: 'ERR_NET_DNS_RESOLUTION_FAILED',
  NET_TIMEOUT: 'ERR_NET_TIMEOUT',
  NET_REQUEST_FAILED: 'ERR_NET_REQUEST_FAILED',
  NET_ABORTED: 'ERR_NET_ABORTED',
  RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN: 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN',
  RESTRICTED_SECRETS_FORBIDDEN: 'ERR_RESTRICTED_SECRETS_FORBIDDEN',
  SETTINGS_PLAINTEXT_SECRET_FORBIDDEN: 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN',
  SETTINGS_INVALID_JSON: 'ERR_SETTINGS_INVALID_JSON',
  SETTINGS_UNSAFE_PROTO_KEY: 'ERR_SETTINGS_UNSAFE_PROTO_KEY',
  SETTINGS_MUST_BE_OBJECT: 'ERR_SETTINGS_MUST_BE_OBJECT',
  FS_NOT_FOUND: 'ERR_FS_NOT_FOUND',
  FS_PERMISSION_DENIED: 'ERR_FS_PERMISSION_DENIED',
  FS_ALREADY_EXISTS: 'ERR_FS_ALREADY_EXISTS',
  FS_NO_SPACE: 'ERR_FS_NO_SPACE',
  FS_TOO_MANY_OPEN_FILES: 'ERR_FS_TOO_MANY_OPEN_FILES',
  AUTH_REQUIRED: 'ERR_AUTH_REQUIRED',
  PERMISSION_DENIED: 'ERR_PERMISSION_DENIED',
  TIMEOUT: 'ERR_TIMEOUT',
  CONFLICT: 'ERR_CONFLICT',
  RATE_LIMITED: 'ERR_RATE_LIMITED',
  INVALID_REQUEST: 'ERR_INVALID_REQUEST',
  SERVICE_UNAVAILABLE: 'ERR_SERVICE_UNAVAILABLE',
  MCP_AUTH_REQUIRED: 'ERR_MCP_AUTH_REQUIRED',
  MCP_CONNECTION_FAILED: 'ERR_MCP_CONNECTION_FAILED',
  MCP_TIMEOUT: 'ERR_MCP_TIMEOUT',
  MCP_RATE_LIMITED: 'ERR_MCP_RATE_LIMITED',
  MCP_PROCESS_UNAVAILABLE: 'ERR_MCP_PROCESS_UNAVAILABLE',
  MCP_PROTOCOL_ERROR: 'ERR_MCP_PROTOCOL_ERROR',
  MCP_UPSTREAM_UNAVAILABLE: 'ERR_MCP_UPSTREAM_UNAVAILABLE',
  MCP_RUNTIME_ERROR: 'ERR_MCP_RUNTIME_ERROR',
  INCOMPATIBLE_HOST_PROFILE: 'ERR_INCOMPATIBLE_HOST_PROFILE',
  DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE: 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE',
  SERVICE_NAMESPACE_MISMATCH: 'ERR_SERVICE_NAMESPACE_MISMATCH',
  BUS_PAYLOAD_TOO_LARGE: 'ERR_BUS_PAYLOAD_TOO_LARGE',
  INVALID_SERVICE_PERMISSIONS: 'ERR_INVALID_SERVICE_PERMISSIONS',
  UI_CONDITION_INVALID: 'ERR_UI_CONDITION_INVALID',
  UI_CONDITION_TOO_COMPLEX: 'ERR_UI_CONDITION_TOO_COMPLEX',
  SLOT_CONFLICT: 'ERR_SLOT_CONFLICT',
  NAMESPACE_CONFLICT: 'ERR_NAMESPACE_CONFLICT',
  IPC_PREFIX_CONFLICT: 'ERR_IPC_PREFIX_CONFLICT',
  DUPLICATE_SETTINGS_FILE: 'ERR_DUPLICATE_SETTINGS_FILE',
  DUPLICATE_CONFIG_SCOPE_WRITER: 'ERR_DUPLICATE_CONFIG_SCOPE_WRITER',
  JSON_OUTPUT_TOO_LARGE: 'ERR_JSON_OUTPUT_TOO_LARGE',
  JSON_MAX_DEPTH_EXCEEDED: 'ERR_JSON_MAX_DEPTH_EXCEEDED',
  JSON_MAX_NODES_EXCEEDED: 'ERR_JSON_MAX_NODES_EXCEEDED',
  JSON_ARRAY_TOO_LARGE: 'ERR_JSON_ARRAY_TOO_LARGE',
  BUNDLE_ROOT_NOT_FOUND: 'ERR_BUNDLE_ROOT_NOT_FOUND',
  BUNDLE_MODULE_NOT_FOUND: 'ERR_BUNDLE_MODULE_NOT_FOUND',
  UNSAFE_JSON_PROTO_KEY: 'ERR_UNSAFE_JSON_PROTO_KEY',
  UNKNOWN: 'ERR_UNKNOWN',
});

const LIFECYCLE_STATES = freezeEnum({
  PENDING: 'PENDING',
  ACTIVATING: 'ACTIVATING',
  ACTIVE: 'ACTIVE',
  FAILED: 'FAILED',
  DISPOSING: 'DISPOSING',
  DISPOSED: 'DISPOSED',
});

const PORTAL_ARBITER_MODES = freezeEnum({
  ARMED: 'ARMED',
  DISABLED: 'DISABLED',
  ACTIVE_ARBITER: 'ACTIVE_ARBITER',
  DEGRADED_LOCAL: 'PORTAL_ARBITER_DEGRADED_LOCAL',
});

const REMOTE_ADDON_STATUSES = freezeEnum({
  ACTIVE: 'active',
  FAILED: 'failed',
  PENDING: 'pending',
  REJECTED: 'rejected',
  DUPLICATE: 'duplicate',
});

const NET_CHANNELS = freezeEnum({
  HTTPS: 'https',
  LOCAL_LOOPBACK: 'localLoopback',
});

const SECRETS_PERSISTENCE_MODES = freezeEnum({
  NONE: 'none',
  OS_ENCRYPTED: 'os-encrypted',
  REMOTE_BRIDGE: 'remote-bridge',
  SESSION_MEMORY: 'session-memory',
  UNAVAILABLE: 'unavailable',
});

const SETTINGS_PAGE_KINDS = freezeEnum({
  SCHEMA: 'schema',
  CANVAS: 'canvas',
});

const OVERLAY_KINDS = freezeEnum({
  POPUP: 'popup',
  MODAL: 'modal',
  PANEL: 'panel',
});

const UPDATE_TARGETS = freezeEnum({
  ALL: 'all',
  HOST: 'host',
  PLUGINS: 'plugins',
});

const UPDATE_BIND_SOURCES = freezeEnum({
  INSTALLED: 'installed',
  MANIFEST: 'manifest',
  USER: 'user',
});

const DIAGNOSTIC_LOG_LEVELS = freezeEnum({
  INFO: 'info',
  WARN: 'warn',
  ERROR: 'error',
});

const DESKTOP_ADDON_STATUSES = freezeEnum({
  PENDING: 'pending',
  DISABLED: 'disabled',
  REJECTED: 'rejected',
  FAILED: 'failed',
  ACTIVE: 'active',
});

const SHADOW_MODES = freezeEnum({
  OPEN: 'open',
  CLOSED: 'closed',
});

const BUILD_MODES = freezeEnum({
  CHECK: 'check',
  BUILD: 'build',
});

const PLACEMENT_ALIGNS = freezeEnum({
  START: 'start',
  CENTER: 'center',
  END: 'end',
});

const RESERVED_SURFACE_IDS = freezeEnum({
  VIEWPORT: 'viewport',
  AUTO: 'auto',
  ACTIVE: 'active',
});

const STORAGE_PERSISTENCE_MODES = freezeEnum({
  HOST_FILE: 'host-file',
  LOCAL_STORAGE: 'local-storage',
  MEMORY: 'memory',
  UNAVAILABLE: 'unavailable',
});

const CLI_COMMAND_SOURCES = freezeEnum({
  CLI_ENTRY: 'cli-entry',
  PATH: 'path',
  FALLBACK: 'fallback',
});

const RECONCILE_STATUSES = freezeEnum({
  UPDATED_UNPATCHED: 'UPDATED_UNPATCHED',
  DIAG_MISSING: 'DIAG_MISSING',
  NO_TARGET: 'NO_TARGET',
  INTENTIONAL_ROLLBACK_PRESERVED: 'INTENTIONAL_ROLLBACK_PRESERVED',
  ALREADY_PATCHED: 'ALREADY_PATCHED',
  NOT_UPDATED_UNPATCHED: 'NOT_UPDATED_UNPATCHED',
  MACOS_DETECT_ONLY: 'MACOS_DETECT_ONLY',
  CIRCUIT_BREAKER_TRIPPED: 'CIRCUIT_BREAKER_TRIPPED',
  ELIGIBLE_UPDATED_UNPATCHED: 'ELIGIBLE_UPDATED_UNPATCHED',
});

const SAFE_EXPORT_MIME_TYPES = freezeEnum({
  JSON: 'application/json',
  PLAIN: 'text/plain',
  MARKDOWN: 'text/markdown',
  CSV: 'text/csv',
  YAML: 'application/yaml',
  X_YAML: 'application/x-yaml',
  TEXT_YAML: 'text/yaml',
  TOML: 'application/toml',
});

module.exports = _ObjectFreeze({
  freezeEnum,
  TRUST_LEVELS,
  CAPABILITIES,
  RENDERER_ENTRY_MODES,
  RENDERER_BUNDLE_FORMATS,
  ADDON_DISABLE_REASONS,
  HOST_SURFACES,
  ACCESS_MODES,
  SLOT_KINDS,
  SLOT_SCOPES,
  DIAGNOSTIC_CATEGORY,
  UI_NODE_TYPE,
  STYLE_SCOPES,
  DIALOG_MODES,
  UI_BUTTON_VARIANTS,
  THEME_MODES,
  PLACEMENT_ZONES,
  PLACEMENT_SIDES,
  PLACEMENT_ALIGNS,
  RESERVED_SURFACE_IDS,
  STORAGE_PERSISTENCE_MODES,
  CLI_COMMAND_SOURCES,
  REMOTE_DOCK_MODES,
  CONFIG_SCOPE_KINDS,
  CONFIG_SNAPSHOT_STATUSES,
  CONFIG_ACTION_KINDS,
  UPDATE_CHANNELS,
  ASSET_VERIFICATION_TIERS,
  LOCK_ERROR_CODES,
  LOCK_RECLAIM_STATES,
  TRUST_VERIFICATION_MODES,
  REMOTE_STORAGE_BACKENDS,
  BOUNDED_READ_FAILURE_KINDS,
  CORE_ERROR_CODES,
  LIFECYCLE_STATES,
  PORTAL_ARBITER_MODES,
  REMOTE_ADDON_STATUSES,
  NET_CHANNELS,
  SECRETS_PERSISTENCE_MODES,
  SETTINGS_PAGE_KINDS,
  OVERLAY_KINDS,
  UPDATE_TARGETS,
  UPDATE_BIND_SOURCES,
  DIAGNOSTIC_LOG_LEVELS,
  DESKTOP_ADDON_STATUSES,
  SHADOW_MODES,
  BUILD_MODES,
  RECONCILE_STATUSES,
  SAFE_EXPORT_MIME_TYPES,
});

  },
  "./secrets-policy.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral Secrets Storage, Header Injection & Settings Plaintext Guard (v4.1.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 * Captures all required primordials at module load so shared-realm prototype tampering
 * (e.g., `RegExp.prototype.test`, `Object.prototype` setters, `Array.prototype.push`, `Set.prototype.has`)
 * cannot exfiltrate `allowRead: false` secrets or bypass header/settings validation.
 */

const { TRUST_LEVELS, CORE_ERROR_CODES } = require('./domain-enums');

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _NumberIsInteger = Number.isInteger;
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _TextEncoderEncode = Function.prototype.call.bind(TextEncoder.prototype.encode);
const _sharedTextEncoder = new TextEncoder();
const _TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const _getTypedArrayLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_TypedArrayProto, 'length').get);

const SECRET_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const HEADER_CTRL_RE = /[\x00-\x08\x0a-\x1f\x7f]/;

function hasInvalidHeaderValueChars(str) {
  if (_RegExpExec(HEADER_CTRL_RE, str) !== null) return true;
  for (let i = 0; i < str.length; i += 1) {
    if (_StringCharCodeAt(str, i) > 0xff) return true;
  }
  return false;
}
const FORBIDDEN_SECRET_KEY_LIST = _ObjectFreeze(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_SECRET_KEYS = new _Set(FORBIDDEN_SECRET_KEY_LIST);
const MAX_SECRET_SCAN_NODES = 131072;
const MAX_SECRET_SCAN_KEYS = 262144;
const _RegExpCtor = RegExp;
const _ArrayIndexRe = /^(?:0|[1-9]\d*)$/;
const FORBIDDEN_SECRET_REQUEST_HEADERS = _ObjectFreeze([
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'proxy-authorization',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
  'transfer-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
  'expect',
]);
const FORBIDDEN_SECRET_REQUEST_HEADER_SET = new _Set(FORBIDDEN_SECRET_REQUEST_HEADERS);

const DEFAULT_MAX_SECRET_KEYS = 32;
const MAX_SECRET_KEYS_LIMIT = 64;
const DEFAULT_MAX_SECRET_BYTES = 32768;
const MIN_MAX_SECRET_BYTES = 1024;
const MAX_SECRET_BYTES_LIMIT = 65536;
const MAX_SINGLE_SECRET_VALUE_BYTES = 8192;
const MAX_SECRET_HEADERS_PER_REQUEST = 8;
const MAX_SECRET_HEADER_AFFIX_LEN = 64;

const SENSITIVE_REDIRECT_STRIP_HEADERS = _ObjectFreeze([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-secret',
]);

// Normalized (lowercase, stripped '_' and '-') exact secret key allowlist-free block set.
// Deliberately excludes benign config names such as `maxTokens`, `cacheKey`, `publicKey`, `instanceId`.
const NORMALIZED_SECRET_FIELD_LIST = _ObjectFreeze([
  'apikey',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'clientsecret',
  'secretkey',
  'privatekey',
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'bearertoken',
  'authorization',
  'proxyauthorization',
  'xapikey',
  'xauthtoken',
  'xaccesstoken',
  'signingsecret',
  'webhooksecret',
  'sessiontoken',
  'sessionsecret',
  'csrftoken',
  'leasetoken',
  'sidecartoken',
  'masterkey',
  'encryptionkey',
]);
const NORMALIZED_SECRET_FIELD_SET = new _Set(NORMALIZED_SECRET_FIELD_LIST);

const PLAINTEXT_PEM_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/;
const PLAINTEXT_KNOWN_TOKEN_RE =
  /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])|AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])|gh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9])|github_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])|xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])|(?:AKIA|ASIA)[0-9A-Z]{16}\b)/;
const PLAINTEXT_JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}(?![A-Za-z0-9_-])/;
const PLAINTEXT_AUTH_SCHEME_RE = /\b(?:Bearer|Basic)[ \t]+(\[REDACTED\][^\s"',;}\])]*|[^\s"',;}\])]{8,})/gi;
const PLAINTEXT_QUERY_SECRET_RE =
  /(?:[?&]|%3[fF]|%26)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|token|secret|password|passwd|pwd|authorization|auth)(?:=|%3[dD])((?:[^&#\s"'<>%]|%(?!26)){4,})/gi;

function defineHeaderProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushOwnDataProp(arr, value) {
  defineHeaderProp(arr, arr.length, value);
}

function isSentinelMaskValue(raw) {
  if (!raw) return true;
  if (raw === 'REDACTED' || raw === '[REDACTED]' || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length >= 4) {
    let allBullets = true;
    for (let i = 0; i < raw.length; i += 1) {
      if (_StringCharCodeAt(raw, i) !== 0x2022) {
        allBullets = false;
        break;
      }
    }
    if (allBullets) return true;
  }
  return false;
}

function safePrimitiveText(val) {
  if (typeof val === 'string') return val;
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return _String(val);
  try {
    return _String(val);
  } catch (_err) {
    return '';
  }
}

function normalizeFieldNameForSecretCheck(rawKey) {
  const lower = _StringToLowerCase(safePrimitiveText(rawKey));
  let out = '';
  for (let i = 0; i < lower.length; i += 1) {
    const c = _StringCharCodeAt(lower, i);
    if (c === 0x5f || c === 0x2d) continue; // '_' or '-'
    out += _StringSlice(lower, i, i + 1);
  }
  return out;
}

function hasEmbeddedUrlUserinfo(str) {
  let schemeIdx = _StringIndexOf(str, '://');
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < str.length) {
      const c = _StringCharCodeAt(str, authEnd);
      if (c <= 0x20 || c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) break;
      if (c === 0x40) atIdx = authEnd;
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = _StringSlice(str, authStart, atIdx);
      if (!isSentinelMaskValue(userinfo)) return true;
    }
    schemeIdx = _StringIndexOf(str, '://', authEnd);
  }
  return false;
}

function hasNonSentinelRegexMatch(re, str) {
  re.lastIndex = 0;
  let match = _RegExpExec(re, str);
  while (match !== null) {
    if (!isSentinelMaskValue(match[1])) {
      return true;
    }
    if (match[0].length === 0) {
      re.lastIndex += 1;
    }
    match = _RegExpExec(re, str);
  }
  return false;
}

function containsPlaintextSecretSignature(str) {
  if (typeof str !== 'string' || str.length < 8) return false;
  const trimmed = _StringTrim(str);
  if (!trimmed || isSentinelMaskValue(trimmed)) return false;
  if (_RegExpExec(PLAINTEXT_PEM_RE, trimmed) !== null) return true;
  if (_RegExpExec(PLAINTEXT_KNOWN_TOKEN_RE, trimmed) !== null) return true;
  if (_RegExpExec(PLAINTEXT_JWT_RE, trimmed) !== null) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_AUTH_SCHEME_RE, trimmed)) return true;
  if (hasEmbeddedUrlUserinfo(trimmed)) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_QUERY_SECRET_RE, trimmed)) return true;
  return false;
}

/**
 * Recursively inspects a JSON-compatible settings object for plaintext secret fields or
 * embedded secret token signatures without mutating or leaking the secret value.
 *
 * @param {unknown} data
 * @param {{ maxDepth?: number }} [options={}]
 * @returns {{ found: boolean, path: string | null, reason: string | null }}
 */
function findPlaintextSecretInObject(data, options) {
  const rawMaxDepth = options && typeof options === 'object' && _ObjectHasOwn(options, 'maxDepth') ? options.maxDepth : 32;
  const depthLimit = _NumberIsInteger(rawMaxDepth) && rawMaxDepth > 0 ? rawMaxDepth : 32;
  const visited = new _Set();
  let scannedNodes = 0;
  let scannedKeys = 0;

  function walk(node, currentPath, depth) {
    if (node === null || node === undefined) return null;
    if (typeof node === 'string') {
      if (containsPlaintextSecretSignature(node)) {
        return currentPath || '$';
      }
      return null;
    }
    if (typeof node !== 'object') return null;
    if (_SetHas(visited, node)) return null;
    if (depth > depthLimit) {
      return currentPath || '$';
    }
    scannedNodes += 1;
    if (scannedNodes > MAX_SECRET_SCAN_NODES) {
      return currentPath || '$';
    }
    _SetAdd(visited, node);

    const isArr = _ArrayIsArray(node);
    // Use Object.keys for both arrays and objects: skips sparse array holes in O(actual keys)
    // AND catches non-index enumerable secret properties attached to arrays (e.g., arr.apiKey).
    const keys = _ObjectKeys(node);
    if (scannedKeys + keys.length > MAX_SECRET_SCAN_KEYS) {
      return currentPath || '$';
    }
    scannedKeys += keys.length;
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (!_ObjectHasOwn(node, k)) continue;
      const isIndexKey = isArr && _RegExpExec(_ArrayIndexRe, k) !== null;
      const propPath = currentPath ? `${currentPath}.${k}` : k;
      const nextPath = isIndexKey ? `${currentPath}[${k}]` : propPath;
      const val = node[k];
      if (!isIndexKey) {
        const normKey = normalizeFieldNameForSecretCheck(k);
        if (_SetHas(NORMALIZED_SECRET_FIELD_SET, normKey)) {
          if (typeof val === 'string') {
            const trimmed = _StringTrim(val);
            if (trimmed && !isSentinelMaskValue(trimmed)) {
              return nextPath;
            }
          }
        }
      }
      const hit = walk(val, nextPath, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  const hitPath = walk(data, '', 0);
  if (hitPath) {
    return {
      found: true,
      path: hitPath,
      reason: CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN,
    };
  }
  return { found: false, path: null, reason: null };
}

/**
 * Computes the UTF-8 byte length of a string across Node.js and browser runtimes.
 *
 * @param {string} str
 * @returns {number}
 */
function utf8ByteLength(str) {
  const s = safePrimitiveText(str);
  return _getTypedArrayLength(_TextEncoderEncode(_sharedTextEncoder, s));
}

/**
 * Validates a secret key name against length and character constraints.
 *
 * @param {string} rawKey
 * @returns {{ ok: boolean, key?: string, reason?: string }}
 */
function validateSecretKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  const key = _StringTrim(rawKey);
  if (!key || _SetHas(FORBIDDEN_SECRET_KEYS, key) || _RegExpExec(SECRET_KEY_RE, key) === null) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  return { ok: true, key };
}

/**
 * Validates a secret value's type, byte budget, and control-character safety.
 *
 * @param {string} rawValue
 * @param {{ maxSingleBytes?: number }} [options]
 * @returns {{ ok: boolean, value?: string, byteLength?: number, reason?: string }}
 */
function validateSecretValue(rawValue, options) {
  const rawLimit =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'maxSingleBytes')
      ? options.maxSingleBytes
      : MAX_SINGLE_SECRET_VALUE_BYTES;
  const maxSingleBytes =
    _NumberIsInteger(rawLimit) && rawLimit > 0 ? rawLimit : MAX_SINGLE_SECRET_VALUE_BYTES;
  if (typeof rawValue !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  if (rawValue.length === 0) {
    return { ok: false, reason: 'ERR_SECRETS_EMPTY_VALUE' };
  }
  if (_StringIndexOf(rawValue, '\0') !== -1) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  const byteLength = utf8ByteLength(rawValue);
  if (byteLength > maxSingleBytes) {
    return { ok: false, reason: 'ERR_SECRETS_VALUE_TOO_LARGE' };
  }
  return { ok: true, value: rawValue, byteLength };
}

/**
 * Validates and clamps a manifest's `permissions.secrets` configuration.
 *
 * @param {Record<string, unknown> | null | undefined} secretsPerm
 * @param {{ trustLevel?: 'restricted' | 'trusted' }} [options]
 * @returns {{ ok: boolean, enabled?: boolean, maxKeys?: number, maxBytes?: number, allowRead?: boolean, reason?: string, errors?: string[] }}
 */
function validateSecretsPermissions(secretsPerm, options) {
  const trustLevel =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'trustLevel')
      ? options.trustLevel
      : TRUST_LEVELS.RESTRICTED;
  if (secretsPerm === null || secretsPerm === undefined) {
    return {
      ok: true,
      enabled: false,
      maxKeys: 0,
      maxBytes: 0,
      allowRead: false,
    };
  }
  if (typeof secretsPerm !== 'object' || _ArrayIsArray(secretsPerm)) {
    return {
      ok: false,
      reason: 'ERR_INVALID_SECRETS_PERMISSIONS',
      errors: ['permissions.secrets must be an object'],
    };
  }
  if (trustLevel !== TRUST_LEVELS.TRUSTED) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.RESTRICTED_SECRETS_FORBIDDEN,
      errors: ['permissions.secrets requires trustLevel: "trusted" and host trust approval'],
    };
  }

  const errors = [];
  let maxKeys = DEFAULT_MAX_SECRET_KEYS;
  const rawMaxKeys = _ObjectHasOwn(secretsPerm, 'maxKeys') ? secretsPerm.maxKeys : undefined;
  if (rawMaxKeys !== undefined) {
    if (!_NumberIsInteger(rawMaxKeys) || rawMaxKeys < 1 || rawMaxKeys > MAX_SECRET_KEYS_LIMIT) {
      pushOwnDataProp(errors, `permissions.secrets.maxKeys must be an integer between 1 and ${MAX_SECRET_KEYS_LIMIT}`);
    } else {
      maxKeys = rawMaxKeys;
    }
  }

  let maxBytes = DEFAULT_MAX_SECRET_BYTES;
  const rawMaxBytes = _ObjectHasOwn(secretsPerm, 'maxBytes') ? secretsPerm.maxBytes : undefined;
  if (rawMaxBytes !== undefined) {
    if (
      !_NumberIsInteger(rawMaxBytes) ||
      rawMaxBytes < MIN_MAX_SECRET_BYTES ||
      rawMaxBytes > MAX_SECRET_BYTES_LIMIT
    ) {
      pushOwnDataProp(
        errors,
        `permissions.secrets.maxBytes must be an integer between ${MIN_MAX_SECRET_BYTES} and ${MAX_SECRET_BYTES_LIMIT}`
      );
    } else {
      maxBytes = rawMaxBytes;
    }
  }

  let allowRead = false;
  const rawAllowRead = _ObjectHasOwn(secretsPerm, 'allowRead') ? secretsPerm.allowRead : undefined;
  if (rawAllowRead !== undefined) {
    if (typeof rawAllowRead !== 'boolean') {
      pushOwnDataProp(errors, 'permissions.secrets.allowRead must be a boolean');
    } else {
      allowRead = rawAllowRead;
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_SECRETS_PERMISSIONS', errors };
  }

  return {
    ok: true,
    enabled: true,
    maxKeys,
    maxBytes,
    allowRead,
  };
}

function isForbiddenSecretHeaderName(lowerName) {
  if (!lowerName) return true;
  if (_SetHas(FORBIDDEN_SECRET_KEYS, lowerName)) return true;
  if (_SetHas(FORBIDDEN_SECRET_REQUEST_HEADER_SET, lowerName)) return true;
  if (
    _StringStartsWith(lowerName, 'sec-fetch-') ||
    _StringStartsWith(lowerName, 'proxy-') ||
    _StringStartsWith(lowerName, 'x-addon-host-')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates and normalizes `secretHeaders` template specifications prior to outbound fetch injection.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @returns {{ ok: boolean, entries?: Array<{ headerName: string, lowerName: string, secretKey: string, prefix: string, suffix: string }>, reason?: string }}
 */
function normalizeSecretHeadersSpec(rawSecretHeaders) {
  if (rawSecretHeaders === null || rawSecretHeaders === undefined) {
    return { ok: true, entries: [] };
  }
  if (typeof rawSecretHeaders !== 'object' || _ArrayIsArray(rawSecretHeaders)) {
    return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
  }

  const keys = _ObjectKeys(rawSecretHeaders);
  if (keys.length > MAX_SECRET_HEADERS_PER_REQUEST) {
    return { ok: false, reason: 'ERR_NET_TOO_MANY_SECRET_HEADERS' };
  }

  const entries = [];
  const seenLower = new _Set();
  for (let i = 0; i < keys.length; i += 1) {
    const rawHeaderName = _StringTrim(_String(keys[i] || ''));
    const lower = _StringToLowerCase(rawHeaderName);
    if (!rawHeaderName || _RegExpExec(HEADER_NAME_RE, rawHeaderName) === null || isForbiddenSecretHeaderName(lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_FORBIDDEN:${rawHeaderName || 'empty'}` };
    }
    if (_SetHas(seenLower, lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_DUPLICATE:${lower}` };
    }
    _SetAdd(seenLower, lower);

    const spec = _ObjectHasOwn(rawSecretHeaders, keys[i]) ? rawSecretHeaders[keys[i]] : undefined;
    let secretKeyRaw;
    let prefix = '';
    let suffix = '';
    if (typeof spec === 'string') {
      secretKeyRaw = spec;
    } else if (spec && typeof spec === 'object' && !_ArrayIsArray(spec)) {
      secretKeyRaw = _ObjectHasOwn(spec, 'secretKey') ? spec.secretKey : undefined;
      const rawPrefix = _ObjectHasOwn(spec, 'prefix') ? spec.prefix : undefined;
      if (rawPrefix !== undefined) {
        if (typeof rawPrefix !== 'string' || rawPrefix.length > MAX_SECRET_HEADER_AFFIX_LEN || hasInvalidHeaderValueChars(rawPrefix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_PREFIX' };
        }
        prefix = rawPrefix;
      }
      const rawSuffix = _ObjectHasOwn(spec, 'suffix') ? spec.suffix : undefined;
      if (rawSuffix !== undefined) {
        if (typeof rawSuffix !== 'string' || rawSuffix.length > MAX_SECRET_HEADER_AFFIX_LEN || hasInvalidHeaderValueChars(rawSuffix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_SUFFIX' };
        }
        suffix = rawSuffix;
      }
    } else {
      return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
    }

    const keyCheck = validateSecretKey(secretKeyRaw);
    if (!keyCheck.ok) {
      return { ok: false, reason: keyCheck.reason };
    }

    pushOwnDataProp(entries, {
      headerName: rawHeaderName,
      lowerName: lower,
      secretKey: keyCheck.key,
      prefix,
      suffix,
    });
  }

  return { ok: true, entries };
}

/**
 * Resolves `secretHeaders` specifications into concrete outbound HTTP header values via an injected secret lookup function.
 * Uses null-prototype header maps and primordial property definitions so `Object.prototype` setters and
 * `RegExp.prototype.test` tampering in shared realms cannot intercept resolved secret values.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @param {(secretKey: string) => { ok: boolean, value?: string, reason?: string } | null | undefined} lookupFn
 * @returns {{ ok: boolean, reason: string | null, headers: Record<string, string>, injectedHeaderNames: string[] }}
 */
function resolveSecretHeaders(rawSecretHeaders, lookupFn) {
  const specRes = normalizeSecretHeadersSpec(rawSecretHeaders);
  if (!specRes.ok) {
    return { ok: false, reason: specRes.reason, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (specRes.entries.length === 0) {
    return { ok: true, reason: null, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (typeof lookupFn !== 'function') {
    return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED', headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }

  const headers = _ObjectCreate(null);
  const injectedHeaderNames = [];
  for (let i = 0; i < specRes.entries.length; i += 1) {
    if (!_ObjectHasOwn(specRes.entries, i)) continue;
    const entry = specRes.entries[i];
    const lookupRes = lookupFn(entry.secretKey);
    const lookupOk = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'ok') ? lookupRes.ok : false;
    const lookupVal = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'value') ? lookupRes.value : undefined;
    const lookupReason = lookupRes && typeof lookupRes === 'object' && _ObjectHasOwn(lookupRes, 'reason') ? lookupRes.reason : null;
    if (lookupOk !== true || typeof lookupVal !== 'string' || lookupVal.length === 0) {
      return {
        ok: false,
        reason: lookupReason || `ERR_SECRET_NOT_FOUND:${entry.secretKey}`,
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    if (hasInvalidHeaderValueChars(lookupVal)) {
      return {
        ok: false,
        reason: 'ERR_SECRET_INVALID_HEADER_VALUE',
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    defineHeaderProp(headers, entry.headerName, `${entry.prefix}${lookupVal}${entry.suffix}`);
    pushOwnDataProp(injectedHeaderNames, entry.lowerName);
  }

  return { ok: true, reason: null, headers, injectedHeaderNames };
}

const secretsPolicyExports = {
  FORBIDDEN_SECRET_KEYS: FORBIDDEN_SECRET_KEY_LIST,
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  MAX_SINGLE_SECRET_VALUE_BYTES,
  MAX_SECRET_HEADERS_PER_REQUEST,
  SENSITIVE_REDIRECT_STRIP_HEADERS,
  NORMALIZED_SECRET_FIELD_LIST,
  findPlaintextSecretInObject,
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
};

_ObjectDefineProperty(secretsPolicyExports, 'SECRET_KEY_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(SECRET_KEY_RE.source, SECRET_KEY_RE.flags);
  },
});
_ObjectDefineProperty(secretsPolicyExports, 'HEADER_NAME_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(HEADER_NAME_RE.source, HEADER_NAME_RE.flags);
  },
});

module.exports = secretsPolicyExports;

  }
  };
  const __cache = Object.create(null);
  function __req(id) {
    const key = id.endsWith('.js') || id.endsWith('.json') || id.endsWith('.cjs') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new Error('ERR_SDK_DIST_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  module.exports = __req("./secrets-policy.js");
})();
