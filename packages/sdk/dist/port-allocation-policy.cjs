'use strict';
// Auto-generated @extenra/sdk standalone port-allocation-policy bundle (zero external dependencies).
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
  "./net-policy.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral Dual-Key Network Policy Engine (v3.0.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 *
 * Enforces the locked deliberation contract:
 * 1. `permissions.net.httpsHosts` (Desktop + Remote Web):
 *    - Public HTTPS FQDN only (`<= 253` chars, no wildcards, no raw IPv4/IPv6,
 *      no `localhost`, no internal suffixes, no profile-forbidden auth/host origins).
 *    - `credentials: 'omit'`, forbidden headers stripped (`Cookie`, `Host`, `Origin`, `Referer`).
 *    - Manual redirects up to `MAX_HTTPS_REDIRECTS` (3), re-validating every hop.
 *    - DNS pre-resolution IP classifier blocks RFC1918, loopback, link-local, IMDS (`169.254.169.254`),
 *      CGNAT, multicast, and IPv4-mapped IPv6 equivalents.
 * 2. `permissions.net.localLoopback` (Desktop `trusted` ONLY):
 *    - Explicit integer ports (`1024..65535`) or profile-resolved named targets (no wildcards).
 *    - Normalizes `localhost` -> `127.0.0.1` literal.
 *    - ZERO redirects (`MAX_LOOPBACK_REDIRECTS = 0`).
 *    - Strictly omitted / denied on Remote Web.
 */

const { TRUST_LEVELS, CORE_ERROR_CODES, NET_CHANNELS } = require('./domain-enums');

// Capture JS & WHATWG URL primordials at module load so shared World 998 prototype/global tampering
// cannot bypass httpsHosts/secretHeaders policy gates, and browsers without URL.parse remain supported.
const _URL = typeof URL === 'function' ? URL : null;
const _Headers = typeof Headers === 'function' ? Headers : null;
const _HeadersForEach = _Headers ? Function.prototype.call.bind(_Headers.prototype.forEach) : null;
const _urlGetters = _URL
  ? {
      href: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'href').get),
      origin: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'origin').get),
      protocol: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'protocol').get),
      username: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'username').get),
      password: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'password').get),
      hostname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'hostname').get),
      port: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'port').get),
      pathname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'pathname').get),
      search: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'search').get),
    }
  : null;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _NumberParseInt = Number.parseInt;
const _NumberToString = Function.prototype.call.bind(Number.prototype.toString);
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _StringIncludes = Function.prototype.call.bind(String.prototype.includes);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

const FORBIDDEN_URL_BIDI_ZW_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;
const IPV4_OCTET_RE = /^\d{1,3}$/;
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/;

const MAX_FQDN_LENGTH = 253;
const MAX_URL_LENGTH = 8192;
const MAX_NET_POLICY_ARRAY_ITEMS = 256;
const MAX_NET_HEADER_ENTRIES = 256;
const PUBLIC_FQDN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const NAMED_LOOPBACK_TARGET_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HEADER_NAME_RE = /^[a-z0-9-]+$/i;
const HEADER_CTRL_RE = /[\x00-\x08\x0a-\x1f\x7f]/;
const MAX_HTTPS_REDIRECTS = 3;
const MAX_LOOPBACK_REDIRECTS = 0;

const FORBIDDEN_INTERNAL_SUFFIXES = _ObjectFreeze([
  '.local',
  '.internal',
  '.localhost',
  '.localdomain',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.arpa',
  '.home.arpa',
]);

const FORBIDDEN_REQUEST_HEADERS = _ObjectFreeze([
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'host',
  'keep-alive',
  'origin',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);
const FORBIDDEN_REQUEST_HEADER_SET = new _Set(FORBIDDEN_REQUEST_HEADERS);

const ALLOWED_METHODS = new _Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const STRICT_URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

/**
 * Strict Pre-Parse URL syntax gate that rejects control characters (including `\\t`/`\\r`/`\\n`
 * silently stripped by WHATWG URL), Bidi/zero-width characters, backslashes, raw authority `@`
 * (including empty userinfo `https://@host`), `#fragment`, and pathname `;` matrix parameters
 * (while preserving legitimate `;` inside query strings).
 *
 * @param {string} rawUrl
 * @param {{ allowFragment?: boolean, allowMatrixParams?: boolean, allowBackslash?: boolean }} [options={}]
 * @returns {{ ok: boolean, url?: string, reason?: string }}
 */
function validateRawUrlSyntax(rawUrl, options) {
  const allowFragment =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowFragment') ? options.allowFragment === true : false;
  const allowMatrixParams =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowMatrixParams') ? options.allowMatrixParams === true : false;
  const allowBackslash =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowBackslash') ? options.allowBackslash === true : false;
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_TOO_LONG };
  }
  for (let i = 0; i < rawUrl.length; i += 1) {
    const code = _StringCharCodeAt(rawUrl, i);
    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
    }
  }
  const trimmed = _StringTrim(rawUrl);
  if (!trimmed) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (_RegExpExec(FORBIDDEN_URL_BIDI_ZW_RE, trimmed) !== null) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  if (!allowBackslash && _StringIndexOf(trimmed, '\\') !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  const hashIdx = _StringIndexOf(trimmed, '#');
  if (!allowFragment && hashIdx !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_FRAGMENT_FORBIDDEN };
  }
  const schemeEnd = _StringIndexOf(trimmed, '://');
  if (schemeEnd <= 0) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  const rawScheme = _StringSlice(trimmed, 0, schemeEnd);
  if (_RegExpExec(STRICT_URL_SCHEME_RE, rawScheme) === null) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  const authStart = schemeEnd + 3;
  if (authStart >= trimmed.length) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  const firstAuthChar = _StringCharCodeAt(trimmed, authStart);
  if (firstAuthChar === 0x2f || firstAuthChar === 0x5c) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  let authEnd = trimmed.length;
  for (let i = authStart; i < trimmed.length; i += 1) {
    const c = _StringCharCodeAt(trimmed, i);
    if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
      authEnd = i;
      break;
    }
  }
  const rawAuthority = _StringSlice(trimmed, authStart, authEnd);
  if (!rawAuthority) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (_StringIndexOf(rawAuthority, '@') !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN };
  }
  if (
    !allowMatrixParams &&
    authEnd < trimmed.length &&
    (_StringCharCodeAt(trimmed, authEnd) === 0x2f || _StringCharCodeAt(trimmed, authEnd) === 0x5c)
  ) {
    const queryIdx = _StringIndexOf(trimmed, '?', authEnd);
    let pathEnd = trimmed.length;
    if (queryIdx !== -1 && queryIdx < pathEnd) pathEnd = queryIdx;
    if (hashIdx !== -1 && hashIdx > authEnd && hashIdx < pathEnd) pathEnd = hashIdx;
    const rawPathname = _StringSlice(trimmed, authEnd, pathEnd);
    if (_StringIndexOf(rawPathname, ';') !== -1) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_URL_MATRIX_FORBIDDEN };
    }
  }
  return { ok: true, url: trimmed };
}

function parseUrlSafe(rawStr) {
  if (!_URL) return null;
  let u;
  try {
    u = new _URL(rawStr);
  } catch (_err) {
    return null;
  }
  return {
    href: _urlGetters.href(u),
    origin: _urlGetters.origin(u),
    protocol: _urlGetters.protocol(u),
    username: _urlGetters.username(u),
    password: _urlGetters.password(u),
    hostname: _urlGetters.hostname(u),
    port: _urlGetters.port(u),
    pathname: _urlGetters.pathname(u),
    search: _urlGetters.search(u),
  };
}

/**
 * Normalizes a hostname string to lowercase without a trailing FQDN dot, returning `''` on invalid inputs.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeHostName(raw) {
  if (typeof raw !== 'string') return '';
  let s = _StringToLowerCase(_StringTrim(raw));
  if (_StringIncludes(s, '..')) return '';
  if (_StringEndsWith(s, '.')) s = _StringSlice(s, 0, -1);
  return s;
}

const MAX_FORBIDDEN_HOSTS = 256;

function isForbiddenHostMatch(host, forbiddenHosts) {
  if (!host) return true;
  if (host === 'localhost') return true;
  for (let i = 0; i < FORBIDDEN_INTERNAL_SUFFIXES.length; i += 1) {
    if (_StringEndsWith(host, FORBIDDEN_INTERNAL_SUFFIXES[i])) return true;
  }
  if (_ArrayIsArray(forbiddenHosts)) {
    if (forbiddenHosts.length > MAX_FORBIDDEN_HOSTS) {
      return true;
    }
    for (let i = 0; i < forbiddenHosts.length; i += 1) {
      if (!_ObjectHasOwn(forbiddenHosts, i)) continue;
      const f = normalizeHostName(forbiddenHosts[i]);
      if (!f) continue;
      if (host === f || _StringEndsWith(host, `.${f}`)) return true;
    }
  }
  return false;
}

/**
 * Checks whether a hostname is a valid public HTTPS FQDN permitted by host network policy.
 *
 * @param {unknown} rawHost
 * @param {{ forbiddenHosts?: string[] }} [opts]
 * @returns {boolean}
 */
function isPublicFqdnHost(rawHost, opts) {
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  const host = normalizeHostName(rawHost);
  if (!host || host.length > MAX_FQDN_LENGTH) return false;
  if (_StringIncludes(host, '*') || _StringIncludes(host, ':') || _StringIncludes(host, '/') || _StringIncludes(host, '@')) {
    return false;
  }
  if (!_RegExpExec(PUBLIC_FQDN_RE, host)) return false;
  if (isForbiddenHostMatch(host, forbiddenHosts)) return false;
  return true;
}

function pushOwnSlot(arr, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

function splitLiteralSafe(str, sep) {
  const out = [];
  const s = _String(str || '');
  const sepLen = sep.length;
  let pos = 0;
  const len = s.length;
  while (pos <= len) {
    const idx = _StringIndexOf(s, sep, pos);
    const end = idx === -1 ? len : idx;
    pushOwnSlot(out, _StringSlice(s, pos, end));
    if (idx === -1) break;
    pos = idx + sepLen;
  }
  return out;
}

function parseIpv4Octets(ip) {
  const parts = splitLiteralSafe(_StringTrim(_String(ip || '')), '.');
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i += 1) {
    if (_RegExpExec(IPV4_OCTET_RE, parts[i]) === null) return null;
    if (parts[i].length > 1 && _StringCharCodeAt(parts[i], 0) === 0x30) return null;
    const n = _Number(parts[i]);
    if (!_NumberIsInteger(n) || n < 0 || n > 255) return null;
    pushOwnSlot(out, n);
  }
  return out;
}

function isPrivateOrReservedIpv4Octets(octets) {
  if (!octets || octets.length !== 4) return true;
  const a = octets[0];
  const b = octets[1];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local & Cloud IMDS 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 88 && octets[2] === 99) return true; // 192.88.99.0/24 (6to4 Relay Anycast, RFC 7526)
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4, broadcast)
  return false;
}

function expandIpv6Groups(rawIp) {
  let ip = _StringToLowerCase(_StringTrim(_String(rawIp || '')));
  if (ip.length >= 2 && _StringCharCodeAt(ip, 0) === 0x5b && _StringCharCodeAt(ip, ip.length - 1) === 0x5d) {
    ip = _StringSlice(ip, 1, -1);
  }
  const zoneIdx = _StringIndexOf(ip, '%');
  if (zoneIdx !== -1) ip = _StringSlice(ip, 0, zoneIdx);
  if (_StringIndexOf(ip, ':') === -1) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  let lastColon = -1;
  for (let i = ip.length - 1; i >= 0; i -= 1) {
    if (_StringCharCodeAt(ip, i) === 0x3a) {
      lastColon = i;
      break;
    }
  }
  const tail = _StringSlice(ip, lastColon + 1);
  if (_StringIndexOf(tail, '.') !== -1) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = _NumberToString((v4[0] << 8) | v4[1], 16);
    const lo = _NumberToString((v4[2] << 8) | v4[3], 16);
    ip = `${_StringSlice(ip, 0, lastColon)}:${hi}:${lo}`;
  }

  const halves = splitLiteralSafe(ip, '::');
  if (halves.length > 2) return null;
  const left = halves[0] ? splitLiteralSafe(halves[0], ':') : [];
  const right = halves.length === 2 && halves[1] ? splitLiteralSafe(halves[1], ':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && left.length !== 8)) return null;

  const groups = [];
  for (let i = 0; i < left.length; i += 1) pushOwnSlot(groups, left[i]);
  for (let i = 0; i < missing; i += 1) pushOwnSlot(groups, '0');
  for (let i = 0; i < right.length; i += 1) pushOwnSlot(groups, right[i]);
  if (groups.length !== 8) return null;
  const nums = [];
  for (let i = 0; i < 8; i += 1) {
    if (_RegExpExec(IPV6_GROUP_RE, groups[i]) === null) return null;
    pushOwnSlot(nums, _NumberParseInt(groups[i], 16));
  }
  return nums;
}

/**
 * Returns `true` if the IP address is private, loopback, link-local, IMDS, multicast,
 * reserved, IPv4-mapped/translated IPv6, NAT64, or unparseable (fail-closed).
 *
 * @param {unknown} rawIp
 * @returns {boolean}
 */
function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const trimmed = _StringTrim(rawIp);
  if (!trimmed) return true;
  const v4 = parseIpv4Octets(trimmed);
  if (v4) {
    return isPrivateOrReservedIpv4Octets(v4);
  }
  const v6 = expandIpv6Groups(trimmed);
  if (!v6) return true; // Fail-closed on unparseable IP

  const allZeroPrefix6 = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
  // Unspecified :: and Loopback ::1
  if (allZeroPrefix6 && v6[5] === 0 && v6[6] === 0 && (v6[7] === 0 || v6[7] === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, RFC 2765 ::ffff:0:0:0/96, or NAT64 64:ff9b::/96
  // Unconditionally blocked (v4.1.0 SSRF hardening) to eliminate dual-stack / NAT64 bypass vectors.
  const isV4Mapped = allZeroPrefix6 && (v6[5] === 0xffff || v6[5] === 0);
  const isV4Translated = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0xffff && v6[5] === 0;
  const isNat64 = v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0;
  if (isV4Mapped || isV4Translated || isNat64) {
    return true;
  }
  // RFC 8215 Local-Use NAT64 64:ff9b:1::/48
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0x0001) return true;
  // RFC 4291 / IANA Reserved 0000::/8 (e.g., 0000:0001::1 outside ::/96)
  if ((v6[0] & 0xff00) === 0x0000) return true;
  // RFC 6666 Discard-Only 100::/64
  if (v6[0] === 0x0100 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0) return true;
  // 6to4 2002::/16 (always block to prevent tunneled SSRF)
  if (v6[0] === 0x2002) return true;
  // Teredo 2001:0000::/32
  if (v6[0] === 0x2001 && v6[1] === 0x0000) return true;
  // Benchmarking 2001:2::/48 (RFC 5180)
  if (v6[0] === 0x2001 && v6[1] === 0x0002 && v6[2] === 0x0000) return true;
  // ORCHID 2001:10::/28 (RFC 4843) & ORCHIDv2 2001:20::/28 (RFC 7343)
  if (v6[0] === 0x2001 && ((v6[1] & 0xfff0) === 0x0010 || (v6[1] & 0xfff0) === 0x0020)) return true;
  // Unique Local fc00::/7
  if ((v6[0] & 0xfe00) === 0xfc00) return true;
  // Link-Local fe80::/10
  if ((v6[0] & 0xffc0) === 0xfe80) return true;
  // Site-Local (deprecated) fec0::/10
  if ((v6[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((v6[0] & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32 (RFC 3849) & 3fff::/20 (RFC 9637)
  if (v6[0] === 0x2001 && v6[1] === 0x0db8) return true;
  if (v6[0] === 0x3fff && (v6[1] & 0xf000) === 0x0000) return true;
  return false;
}

/**
 * Parses a single `permissions.net.localLoopback` entry into a port or named target descriptor.
 *
 * @param {unknown} entry
 * @returns {{ kind: 'port', port: number } | { kind: 'named', name: string } | null}
 */
function normalizeLoopbackTarget(entry) {
  if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
    return { kind: 'port', port: entry };
  }
  if (typeof entry === 'string') {
    const trimmed = _StringTrim(entry);
    if (_RegExpExec(NAMED_LOOPBACK_TARGET_RE, trimmed) !== null) {
      return { kind: 'named', name: trimmed };
    }
  }
  return null;
}

function safeToString(val) {
  if (typeof val === 'string') return val;
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return _String(val);
  try {
    return _String(val);
  } catch (_err) {
    return '[object Object]';
  }
}

/**
 * Validates and normalizes a manifest `permissions.net` policy declaration.
 *
 * @param {Record<string, unknown> | null | undefined} netPerm
 * @param {{ trustLevel?: 'restricted' | 'trusted', forbiddenHosts?: string[] }} [opts]
 * @returns {{ ok: boolean, httpsHosts?: string[], localLoopback?: Array<number | string>, userApprovedHttps?: boolean, reason?: string, errors?: string[] }}
 */
function validateNetPermissions(netPerm, opts) {
  const trustLevel =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'trustLevel')
      ? opts.trustLevel
      : TRUST_LEVELS.RESTRICTED;
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  if (netPerm === null || netPerm === undefined) {
    return { ok: true, httpsHosts: [], localLoopback: [], userApprovedHttps: false };
  }
  if (typeof netPerm !== 'object' || _ArrayIsArray(netPerm)) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors: ['permissions.net must be an object'] };
  }
  const errors = [];
  const httpsHosts = [];
  const seenHosts = new _Set();
  const rawHttpsHosts = _ObjectHasOwn(netPerm, 'httpsHosts') ? netPerm.httpsHosts : undefined;
  if (rawHttpsHosts !== undefined) {
    if (!_ArrayIsArray(rawHttpsHosts)) {
      pushOwnSlot(errors, 'permissions.net.httpsHosts must be an array');
    } else if (rawHttpsHosts.length > MAX_NET_POLICY_ARRAY_ITEMS) {
      pushOwnSlot(errors, `permissions.net.httpsHosts exceeds maximum allowed entries (${MAX_NET_POLICY_ARRAY_ITEMS})`);
    } else {
      for (let i = 0; i < rawHttpsHosts.length; i += 1) {
        const raw = _ObjectHasOwn(rawHttpsHosts, i) ? rawHttpsHosts[i] : undefined;
        if (!isPublicFqdnHost(raw, { forbiddenHosts })) {
          pushOwnSlot(errors, `Invalid or forbidden httpsHost "${safeToString(raw)}"`);
        } else {
          const norm = normalizeHostName(raw);
          if (!_SetHas(seenHosts, norm)) {
            _SetAdd(seenHosts, norm);
            pushOwnSlot(httpsHosts, norm);
          }
        }
      }
    }
  }

  let userApprovedHttps = false;
  const rawUserApproved = _ObjectHasOwn(netPerm, 'userApprovedHttps') ? netPerm.userApprovedHttps : undefined;
  if (rawUserApproved !== undefined) {
    if (typeof rawUserApproved !== 'boolean') {
      pushOwnSlot(errors, 'permissions.net.userApprovedHttps must be a boolean');
    } else {
      userApprovedHttps = rawUserApproved;
    }
  }

  const localLoopback = [];
  const seenLoopback = new _Set();
  const rawLocalLoopback = _ObjectHasOwn(netPerm, 'localLoopback') ? netPerm.localLoopback : undefined;
  if (rawLocalLoopback !== undefined) {
    if (!_ArrayIsArray(rawLocalLoopback)) {
      pushOwnSlot(errors, 'permissions.net.localLoopback must be an array');
    } else {
      if (rawLocalLoopback.length > 0 && trustLevel !== TRUST_LEVELS.TRUSTED) {
        return {
          ok: false,
          reason: CORE_ERROR_CODES.RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN,
          errors: ['permissions.net.localLoopback requires trustLevel: "trusted" and Desktop host trust approval'],
        };
      }
      if (rawLocalLoopback.length > MAX_NET_POLICY_ARRAY_ITEMS) {
        pushOwnSlot(errors, `permissions.net.localLoopback exceeds maximum allowed entries (${MAX_NET_POLICY_ARRAY_ITEMS})`);
      } else {
        for (let i = 0; i < rawLocalLoopback.length; i += 1) {
          const item = _ObjectHasOwn(rawLocalLoopback, i) ? rawLocalLoopback[i] : undefined;
          const parsed = normalizeLoopbackTarget(item);
          if (!parsed) {
            pushOwnSlot(errors, `Invalid localLoopback target "${safeToString(item)}" (must be port 1024..65535 or named target)`);
          } else {
            const key = parsed.kind === 'port' ? `port:${parsed.port}` : `named:${parsed.name}`;
            if (!_SetHas(seenLoopback, key)) {
              _SetAdd(seenLoopback, key);
              pushOwnSlot(localLoopback, parsed.kind === 'port' ? parsed.port : parsed.name);
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors };
  }
  return { ok: true, httpsHosts, localLoopback, userApprovedHttps };
}

/**
 * Sanitizes outbound HTTP request headers (plain object, entry tuples, or WHATWG `Headers`)
 * into a null-prototype map, stripping forbidden headers and control-character values.
 *
 * @param {Headers | Array<[string, unknown]> | Record<string, unknown> | null | undefined} rawHeaders
 * @returns {Record<string, string>}
 */
function sanitizeNetHeaders(rawHeaders) {
  const clean = _ObjectCreate(null);
  if (!rawHeaders || typeof rawHeaders !== 'object') return clean;
  let entries = null;
  if (_HeadersForEach) {
    const headerPairs = [];
    let isHeadersInstance;
    try {
      _HeadersForEach(rawHeaders, (val, key) => {
        pushOwnSlot(headerPairs, [key, val]);
      });
      isHeadersInstance = true;
    } catch (_notHeaders) {
      isHeadersInstance = false;
    }
    if (isHeadersInstance) {
      entries = headerPairs;
    }
  }
  if (entries === null) {
    if (_ArrayIsArray(rawHeaders)) {
      if (rawHeaders.length > MAX_NET_HEADER_ENTRIES) {
        return clean;
      }
      entries = rawHeaders;
    } else {
      const objKeys = _ObjectKeys(rawHeaders);
      const bounded = [];
      const limit = objKeys.length < MAX_NET_HEADER_ENTRIES ? objKeys.length : MAX_NET_HEADER_ENTRIES;
      for (let i = 0; i < limit; i += 1) {
        const k = objKeys[i];
        if (_ObjectHasOwn(rawHeaders, k)) {
          pushOwnSlot(bounded, [k, rawHeaders[k]]);
        }
      }
      entries = bounded;
    }
  }
  const entryLimit = entries.length < MAX_NET_HEADER_ENTRIES ? entries.length : MAX_NET_HEADER_ENTRIES;
  for (let i = 0; i < entryLimit; i += 1) {
    if (!_ObjectHasOwn(entries, i)) continue;
    const pair = entries[i];
    if (!_ArrayIsArray(pair) || pair.length < 2) continue;
    const rawNameField = _ObjectHasOwn(pair, 0) ? pair[0] : '';
    if (typeof rawNameField !== 'string') continue;
    const rawName = _StringTrim(rawNameField);
    const lower = _StringToLowerCase(rawName);
    if (!rawName || !_RegExpExec(HEADER_NAME_RE, rawName)) continue;
    if (
      _SetHas(FORBIDDEN_REQUEST_HEADER_SET, lower) ||
      _StringStartsWith(lower, 'sec-fetch-') ||
      _StringStartsWith(lower, 'proxy-') ||
      _StringStartsWith(lower, 'x-addon-host-')
    ) {
      continue;
    }
    const valField = _ObjectHasOwn(pair, 1) ? pair[1] : undefined;
    let rawVal;
    if (valField === undefined || valField === null) {
      rawVal = '';
    } else if (typeof valField === 'string' || typeof valField === 'number' || typeof valField === 'boolean' || typeof valField === 'bigint') {
      rawVal = _String(valField);
    } else {
      try {
        rawVal = _String(valField);
      } catch (_err) {
        continue;
      }
    }
    if (_RegExpExec(HEADER_CTRL_RE, rawVal)) continue;
    let hasNonByteChar = false;
    for (let ci = 0; ci < rawVal.length; ci += 1) {
      if (_StringCharCodeAt(rawVal, ci) > 0xff) {
        hasNonByteChar = true;
        break;
      }
    }
    if (hasNonByteChar) continue;
    const desc = _ObjectCreate(null);
    desc.value = rawVal;
    desc.enumerable = true;
    desc.writable = true;
    desc.configurable = true;
    _ObjectDefineProperty(clean, rawName, desc);
  }
  return clean;
}

/**
 * Classifies and authorizes a single `net.fetch(url, init)` target against a plugin's
 * validated dual-key net policy.
 *
 * @param {string} rawUrl
 * @param {Record<string, unknown>} [init={}]
 * @param {{
 *   httpsHosts?: string[],
 *   localLoopback?: Array<number|string>,
 *   namedLoopbackPorts?: Record<string, number>,
 *   dynamicLoopbackPorts?: number[],
 *   forbiddenHosts?: string[],
 *   allowLoopback?: boolean,
 * }} [policy={}]
 * @returns {Record<string, unknown>}
 */
function evaluateNetRequest(rawUrl, init = {}, policy = {}) {
  const syntaxCheck = validateRawUrlSyntax(rawUrl);
  if (!syntaxCheck.ok) {
    return { ok: false, reason: syntaxCheck.reason };
  }
  const parsed = parseUrlSafe(syntaxCheck.url);
  if (!parsed) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN };
  }

  const rawInit = init && typeof init === 'object' ? init : null;
  const rawPolicy = policy && typeof policy === 'object' ? policy : null;
  const initMethod = rawInit && _ObjectHasOwn(rawInit, 'method') ? rawInit.method : null;
  if (initMethod !== null && initMethod !== undefined && typeof initMethod !== 'string') {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_METHOD_FORBIDDEN}:INVALID` };
  }
  const method = _StringToUpperCase(_StringTrim(initMethod || 'GET'));
  if (!_SetHas(ALLOWED_METHODS, method)) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_METHOD_FORBIDDEN}:${method}` };
  }

  const initHeaders = rawInit && _ObjectHasOwn(rawInit, 'headers') ? rawInit.headers : null;
  const headers = sanitizeNetHeaders(initHeaders);
  const rawParsedHostname = parsed.hostname;
  const rawHost = normalizeHostName(rawParsedHostname);
  const isLoopbackHost = rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '[::1]' || rawHost === '::1';

  if (isLoopbackHost) {
    const allowLoopback = rawPolicy && _ObjectHasOwn(rawPolicy, 'allowLoopback') ? rawPolicy.allowLoopback === true : false;
    if (!allowLoopback) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_LOOPBACK_NOT_SUPPORTED };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: CORE_ERROR_CODES.NET_SCHEME_FORBIDDEN };
    }
    const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
    const explicitPort = parsed.port ? _Number(parsed.port) : defaultPort;
    if (!_NumberIsInteger(explicitPort) || explicitPort < 1024 || explicitPort > 65535) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_LOOPBACK_PORT_FORBIDDEN };
    }
    const allowedPorts = new _Set();
    const rawDeclared = rawPolicy && _ObjectHasOwn(rawPolicy, 'localLoopback') ? rawPolicy.localLoopback : null;
    const declared = _ArrayIsArray(rawDeclared) ? rawDeclared : [];
    const rawNamedMap = rawPolicy && _ObjectHasOwn(rawPolicy, 'namedLoopbackPorts') ? rawPolicy.namedLoopbackPorts : null;
    const namedMap = rawNamedMap && typeof rawNamedMap === 'object' ? rawNamedMap : {};
    let hasNamedTarget = false;
    const declaredLimit = declared.length < MAX_NET_POLICY_ARRAY_ITEMS ? declared.length : MAX_NET_POLICY_ARRAY_ITEMS;
    for (let i = 0; i < declaredLimit; i += 1) {
      if (!_ObjectHasOwn(declared, i)) continue;
      const entry = declared[i];
      if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
        _SetAdd(allowedPorts, entry);
      } else if (typeof entry === 'string') {
        hasNamedTarget = true;
        if (_ObjectHasOwn(namedMap, entry)) {
          const resolvedPort = _Number(namedMap[entry]);
          if (_NumberIsInteger(resolvedPort) && resolvedPort >= 1024 && resolvedPort <= 65535) {
            _SetAdd(allowedPorts, resolvedPort);
          }
        }
      }
    }
    const rawDynPorts = rawPolicy && _ObjectHasOwn(rawPolicy, 'dynamicLoopbackPorts') ? rawPolicy.dynamicLoopbackPorts : null;
    if (hasNamedTarget && _ArrayIsArray(rawDynPorts)) {
      const dynLimit = rawDynPorts.length < MAX_NET_POLICY_ARRAY_ITEMS ? rawDynPorts.length : MAX_NET_POLICY_ARRAY_ITEMS;
      for (let i = 0; i < dynLimit; i += 1) {
        if (!_ObjectHasOwn(rawDynPorts, i)) continue;
        const dynPort = _Number(rawDynPorts[i]);
        if (_NumberIsInteger(dynPort) && dynPort >= 1024 && dynPort <= 65535) {
          _SetAdd(allowedPorts, dynPort);
        }
      }
    }
    if (!_SetHas(allowedPorts, explicitPort)) {
      return { ok: false, reason: `${CORE_ERROR_CODES.NET_LOOPBACK_PORT_NOT_ALLOWED}:${explicitPort}` };
    }
    // Always normalize localhost / ::1 -> 127.0.0.1 literal, 0 redirects
    const normalizedUrl = `${parsed.protocol}//127.0.0.1:${explicitPort}${parsed.pathname}${parsed.search}`;
    return {
      ok: true,
      channel: NET_CHANNELS.LOCAL_LOOPBACK,
      method,
      url: normalizedUrl,
      hostname: '127.0.0.1',
      port: explicitPort,
      protocol: parsed.protocol,
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      maxRedirects: MAX_LOOPBACK_REDIRECTS,
      credentials: 'omit',
    };
  }

  // Public HTTPS FQDN channel
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: CORE_ERROR_CODES.NET_HTTPS_REQUIRED };
  }
  const port = parsed.port ? _Number(parsed.port) : 443;
  if (!_NumberIsInteger(port) || port !== 443) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN };
  }
  const rawForbidden = rawPolicy && _ObjectHasOwn(rawPolicy, 'forbiddenHosts') ? rawPolicy.forbiddenHosts : null;
  const forbiddenHosts = _ArrayIsArray(rawForbidden) ? rawForbidden : [];
  if (!rawHost || !isPublicFqdnHost(rawParsedHostname, { forbiddenHosts })) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_HOST_FORBIDDEN}:${rawHost || _StringToLowerCase(_StringTrim(_String(rawParsedHostname || '')))}` };
  }
  const allowSet = new _Set();
  const rawHttpsPolicy = rawPolicy && _ObjectHasOwn(rawPolicy, 'httpsHosts') ? rawPolicy.httpsHosts : null;
  const rawHttpsHosts = _ArrayIsArray(rawHttpsPolicy) ? rawHttpsPolicy : [];
  const httpsLimit = rawHttpsHosts.length < MAX_NET_POLICY_ARRAY_ITEMS ? rawHttpsHosts.length : MAX_NET_POLICY_ARRAY_ITEMS;
  for (let i = 0; i < httpsLimit; i += 1) {
    if (!_ObjectHasOwn(rawHttpsHosts, i)) continue;
    const normAllowed = normalizeHostName(rawHttpsHosts[i]);
    if (normAllowed) _SetAdd(allowSet, normAllowed);
  }
  if (!_SetHas(allowSet, rawHost)) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_HOST_NOT_ALLOWED}:${rawHost}` };
  }

  return {
    ok: true,
    channel: NET_CHANNELS.HTTPS,
    method,
    url: `https://${rawHost}${parsed.pathname}${parsed.search}`,
    hostname: rawHost,
    port: 443,
    protocol: 'https:',
    path: `${parsed.pathname}${parsed.search}`,
    headers,
    maxRedirects: MAX_HTTPS_REDIRECTS,
    credentials: 'omit',
  };
}

const _RegExpCtor = RegExp;

const netPolicyExports = {
  MAX_FQDN_LENGTH,
  MAX_HTTPS_REDIRECTS,
  MAX_LOOPBACK_REDIRECTS,
  FORBIDDEN_INTERNAL_SUFFIXES,
  FORBIDDEN_REQUEST_HEADERS,
  validateRawUrlSyntax,
  normalizeHostName,
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
};

_ObjectDefineProperty(netPolicyExports, 'PUBLIC_FQDN_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(PUBLIC_FQDN_RE.source, PUBLIC_FQDN_RE.flags);
  },
});
_ObjectDefineProperty(netPolicyExports, 'NAMED_LOOPBACK_TARGET_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(NAMED_LOOPBACK_TARGET_RE.source, NAMED_LOOPBACK_TARGET_RE.flags);
  },
});

module.exports = netPolicyExports;

  },
  "./port-allocation-policy.js": function(module, exports, require) {
'use strict';

const { CORE_ERROR_CODES } = require('./domain-enums');

/**
 * Pure vendor- & runtime-neutral Loopback Port Allocation Policy Engine (v3.9.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 *
 * Security invariants:
 * - Only explicitly declared `permissions.net.localLoopback` named targets on `trusted`
 *   plugins may allocate/resolve host-managed loopback ports (`127.0.0.1:<port>`).
 * - Blocks privileged (`< 1024`), invalid (`> 65535`), and reserved sensitive local
 *   daemon/devtools/bridge ports (`DEFAULT_RESERVED_DENY_PORTS` + runtime bridge port).
 * - Separates public lease metadata (renderer/IPC safe) from the per-lease CSPRNG
 *   authentication `leaseToken` (strictly confined to Main Process & host-owned
 *   `port-leases/<pluginId>.json`).
 */

const { NAMED_LOOPBACK_TARGET_RE } = require('./net-policy');

const MIN_ALLOCATABLE_PORT = 1024;
const MAX_ALLOCATABLE_PORT = 65535;
const DEFAULT_MAX_LEASES_PER_PLUGIN = 8;
const DEFAULT_MAX_GLOBAL_LEASES = 64;
const DEFAULT_ROTATE_COOLDOWN_MS = 2000;

const DEFAULT_RESERVED_DENY_PORTS = Object.freeze([
  2049, // NFS
  2375, // Docker unencrypted API
  2376, // Docker TLS API
  3306, // MySQL
  5432, // PostgreSQL
  5900, // VNC
  6379, // Redis
  9222, // Chromium DevTools Protocol
  9229, // Node.js Inspector
  11211, // Memcached
  19384, // Default Extenra Remote Bridge port
  27017, // MongoDB
]);

const PORT_ALLOCATIONS_FILENAME = 'port-allocations.json';
const PORT_LEASES_DIRNAME = 'port-leases';
const PORT_HEADER_TARGET = 'X-Addon-Host-Port-Target';
const PORT_HEADER_LEASE_ID = 'X-Addon-Host-Lease-Id';
const PORT_HEADER_LEASE_TOKEN = 'X-Addon-Host-Lease-Token';

const FORBIDDEN_TARGET_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_PLUGIN_IDS = new Set(['__proto__', 'constructor', 'prototype', 'host']);
const RESERVED_DENY_PORT_SET = new Set(DEFAULT_RESERVED_DENY_PORTS);
const PORT_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const WINDOWS_RESERVED_PLUGIN_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;

/**
 * Validates whether a numeric TCP port lies within the unprivileged loopback allocation range.
 *
 * @param {number} port
 * @returns {boolean}
 */
function isValidPortNumber(port) {
  return typeof port === 'number' && Number.isInteger(port) && port >= MIN_ALLOCATABLE_PORT && port <= MAX_ALLOCATABLE_PORT;
}

/**
 * Validates a plugin identifier for loopback port allocation and lease storage.
 *
 * @param {string} pluginId
 * @returns {boolean}
 */
function isValidPortPluginId(pluginId) {
  if (typeof pluginId !== 'string' || !pluginId || pluginId !== pluginId.trim()) return false;
  if (
    pluginId.includes('..') ||
    pluginId.endsWith('.') ||
    FORBIDDEN_PLUGIN_IDS.has(pluginId) ||
    pluginId.startsWith('host.')
  ) {
    return false;
  }
  if (WINDOWS_RESERVED_PLUGIN_ID_RE.test(pluginId)) return false;
  return PORT_PLUGIN_ID_RE.test(pluginId);
}

/**
 * Validates a named loopback service target identifier.
 *
 * @param {string} name
 * @returns {boolean}
 */
function isValidPortTargetName(name) {
  if (typeof name !== 'string' || !name || name !== name.trim()) return false;
  if (FORBIDDEN_TARGET_NAMES.has(name)) return false;
  return NAMED_LOOPBACK_TARGET_RE.test(name);
}

/**
 * Checks whether a port is blocked by built-in or host-supplied deny lists.
 *
 * @param {number} port
 * @param {Iterable<number> | null} [extraDeniedPorts=null]
 * @returns {boolean}
 */
function isPortDenied(port, extraDeniedPorts = null) {
  if (!isValidPortNumber(port)) return true;
  if (RESERVED_DENY_PORT_SET.has(port)) return true;
  if (extraDeniedPorts === null || extraDeniedPorts === undefined) return false;
  if (extraDeniedPorts instanceof Set) {
    return extraDeniedPorts.has(port);
  }
  if (Array.isArray(extraDeniedPorts)) {
    return extraDeniedPorts.includes(port);
  }
  if (typeof extraDeniedPorts === 'object' && typeof extraDeniedPorts[Symbol.iterator] === 'function') {
    for (const denied of extraDeniedPorts) {
      if (denied === port) return true;
    }
    return false;
  }
  // Fail-closed on non-iterable malformed extraDeniedPorts argument
  return true;
}

/**
 * Authorizes a plugin's requested named loopback port target against its manifest policy binding.
 *
 * @param {Record<string, unknown> | null} pluginBinding
 * @param {string} targetName
 * @returns {{ ok: boolean, pluginId?: string, target?: string, reason?: string }}
 */
function authorizePluginPortTarget(pluginBinding, targetName) {
  if (
    !pluginBinding ||
    typeof pluginBinding !== 'object' ||
    !Object.hasOwn(pluginBinding, 'pluginId') ||
    typeof pluginBinding.pluginId !== 'string'
  ) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' };
  }
  const pluginId = pluginBinding.pluginId;
  if (!pluginId || !pluginId.trim()) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' };
  }
  if (pluginId !== pluginId.trim()) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId.includes('..') || pluginId.includes('/') || pluginId.includes('\\') || FORBIDDEN_TARGET_NAMES.has(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (!Object.hasOwn(pluginBinding, 'allowLoopback') || pluginBinding.allowLoopback !== true) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED' };
  }
  if (!isValidPortPluginId(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (!isValidPortTargetName(targetName)) {
    return { ok: false, reason: 'ERR_PORT_TARGET_INVALID' };
  }
  const target = targetName;
  const declared =
    Object.hasOwn(pluginBinding, 'localLoopback') && Array.isArray(pluginBinding.localLoopback)
      ? pluginBinding.localLoopback
      : [];
  if (!declared.includes(target)) {
    return { ok: false, reason: 'ERR_PORT_TARGET_NOT_DECLARED' };
  }
  return { ok: true, pluginId, target };
}

/**
 * Strips sensitive `leaseToken` credentials from a lease record before exposing public metadata.
 * Always returns a frozen public lease view object (`{ ok: true, ... }` or `{ ok: false, reason }`).
 *
 * @param {Record<string, unknown> | null} lease
 * @returns {Readonly<Record<string, unknown>>}
 */
function sanitizePublicLeaseView(lease) {
  if (!lease || typeof lease !== 'object') {
    return Object.freeze({ ok: false, reason: 'ERR_PORT_LEASE_UNAVAILABLE' });
  }
  const port = lease.port;
  if (!isValidPortNumber(port)) {
    return Object.freeze({ ok: false, reason: 'ERR_PORT_LEASE_UNAVAILABLE' });
  }
  const preferredPort = lease.preferredPort;
  const hostPid = lease.hostPid;
  return Object.freeze({
    ok: true,
    pluginId: lease.pluginId,
    target: lease.target,
    host: '127.0.0.1',
    port,
    origin: `http://127.0.0.1:${port}`,
    leaseId: lease.leaseId,
    preferredPort: isValidPortNumber(preferredPort) ? preferredPort : null,
    fallbackUsed: Boolean(lease.fallbackUsed),
    allocatedAt: lease.allocatedAt,
    hostPid: Number.isInteger(hostPid) ? hostPid : null,
    reason: null,
  });
}

module.exports = {
  MIN_ALLOCATABLE_PORT,
  MAX_ALLOCATABLE_PORT,
  DEFAULT_MAX_LEASES_PER_PLUGIN,
  DEFAULT_MAX_GLOBAL_LEASES,
  DEFAULT_ROTATE_COOLDOWN_MS,
  DEFAULT_RESERVED_DENY_PORTS,
  PORT_ALLOCATIONS_FILENAME,
  PORT_LEASES_DIRNAME,
  PORT_HEADER_TARGET,
  PORT_HEADER_LEASE_ID,
  PORT_HEADER_LEASE_TOKEN,
  isValidPortNumber,
  isValidPortPluginId,
  isValidPortTargetName,
  isPortDenied,
  authorizePluginPortTarget,
  sanitizePublicLeaseView,
};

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
  module.exports = __req("./port-allocation-policy.js");
})();
