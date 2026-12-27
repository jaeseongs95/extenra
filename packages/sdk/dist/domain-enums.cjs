'use strict';
// Auto-generated @extenra/sdk standalone domain-enums bundle (zero external dependencies).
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
  module.exports = __req("./domain-enums.js");
})();
