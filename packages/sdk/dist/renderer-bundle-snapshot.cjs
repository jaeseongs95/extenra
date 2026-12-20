'use strict';
// Auto-generated @extenra/sdk standalone renderer-bundle-snapshot bundle (Node builtins only).
(function() {
  const __hostReq = require;
  const __allowedBuiltins = new Set(["node:fs","node:path","node:crypto"]);
  const __mods = {
  "../core/domain-enums.js": function(module, exports, require) {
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
});

  },
  "../../core/domain-enums.js": function(module, exports, require) {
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
});

  },
  "../../adapters/fs-safety.js": function(module, exports, require) {
'use strict';

/**
 * Host-neutral Low-Level Filesystem Safety Helpers (SOLID #0 — Adapter Layer).
 *
 * - Rejects UNC paths, mixed-slash UNC paths (e.g. `\/host/share`, `/\host/share`),
 *   Win32 device namespace paths (`\\?\`, `\\.\`, `//?/`, `//./`, `\??\`), Windows reserved
 *   device names (including `CONIN$`, `CONOUT$`, `CLOCK$`), and NUL bytes BEFORE any `path.resolve()`
 *   or `fs.*` syscall.
 * - Walks ALL ancestor directories to filesystem root (`MAX_ANCESTOR_HOPS = 256` safety bound)
 *   without `fs.existsSync`, rejecting symlinks/NTFS junctions and non-directories.
 * - Provides bounded `O_NOFOLLOW` sync/async file readers with `lstat` + `fstat` hardlink & inode parity
 *   and one canonical atomic UTF-8 file writer.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');

const UNSAFE_PLATFORM_PATH_PREFIX_RE = /^(?:[\\/]{2}|\\\?)/;
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/;
const WINDOWS_RESERVED_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
const SYSTEM_ALIAS_SYMLINK_DIRS = new Set(['/var', '/tmp', '/etc']);
const MAX_ANCESTOR_HOPS = 256;

function normalizeTransientRetryCount(retryCount, defaultCount = DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS.length) {
  return Number.isInteger(retryCount) ? Math.max(0, retryCount) : defaultCount;
}

function buildTransientRetryDelaysMs(retryCount) {
  const normalizedRetryCount = normalizeTransientRetryCount(retryCount);
  const retryDelaysMs = [];
  for (let i = 0; i < normalizedRetryCount; i += 1) {
    retryDelaysMs.push(
      DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS[Math.min(i, DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS.length - 1)]
    );
  }
  return retryDelaysMs;
}

function closeFdBestEffortSync(fd, fsImpl) {
  if (fd === null) return true;
  try {
    fsImpl.closeSync(fd);
    return true;
  } catch (_closeErr) {
    return false;
  }
}

async function closeFileHandleBestEffortAsync(fh) {
  if (fh === null) return true;
  try {
    await fh.close();
    return true;
  } catch (_closeErr) {
    return false;
  }
}

function chmodBestEffortSync(targetPath, mode, fsImpl) {
  if (!mode || typeof fsImpl.chmodSync !== 'function') return false;
  try {
    fsImpl.chmodSync(targetPath, mode);
    return true;
  } catch (_chmodErr) {
    return false;
  }
}

async function chmodBestEffortAsync(targetPath, mode, fsp) {
  if (!mode || typeof fsp.chmod !== 'function') return false;
  try {
    await fsp.chmod(targetPath, mode);
    return true;
  } catch (_chmodErr) {
    return false;
  }
}

function trimTrailingDotsAndSpaces(value) {
  let end = value.length;
  while (end > 0) {
    const ch = value[end - 1];
    if (ch !== '.' && ch !== ' ') break;
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function isWindowsReservedDeviceSegment(rawSeg) {
  const seg = trimTrailingDotsAndSpaces(rawSeg);
  if (!seg) return false;
  const colonIdx = seg.indexOf(':');
  const beforeColon = colonIdx === -1 ? seg : seg.slice(0, colonIdx);
  const dotIdx = beforeColon.indexOf('.');
  const baseRaw = dotIdx === -1 ? beforeColon : beforeColon.slice(0, dotIdx);
  const base = trimTrailingDotsAndSpaces(baseRaw);
  return WINDOWS_RESERVED_BASE_RE.test(base);
}

function hasDisallowedColon(trimmed) {
  const rest = trimmed.replace(/^[A-Za-z]:(?=[\\/])/, '');
  return rest.includes(':');
}

function hasWindowsReservedDeviceSegment(trimmed) {
  const segments = trimmed.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    let seg = segments[i];
    if (i === 0) seg = seg.replace(/^[A-Za-z]:/, '');
    if (isWindowsReservedDeviceSegment(seg)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when `rawPath` contains null bytes, UNC/extended prefixes, drive-relative segments, ADS colons, or Windows reserved names.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function isUnsafePlatformPath(rawPath) {
  if (typeof rawPath !== 'string') return true;
  if (rawPath.includes('\0')) return true;
  const trimmed = rawPath.trim();
  if (!trimmed) return true;
  if (UNSAFE_PLATFORM_PATH_PREFIX_RE.test(rawPath) || UNSAFE_PLATFORM_PATH_PREFIX_RE.test(trimmed)) {
    return true;
  }
  if (WINDOWS_DRIVE_RELATIVE_RE.test(trimmed)) {
    return true;
  }
  if (hasDisallowedColon(trimmed)) {
    return true;
  }
  if (path.win32.normalize(trimmed).startsWith('\\\\')) {
    return true;
  }
  if (hasTrailingDotOrSpaceSegment(rawPath) || hasTrailingDotOrSpaceSegment(trimmed)) {
    return true;
  }
  return hasWindowsReservedDeviceSegment(trimmed);
}

/**
 * Returns `true` when any path segment ends with a Windows-ambiguous trailing dot or space.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function hasTrailingDotOrSpaceSegment(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return false;
  const segments = rawPath.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    if (seg === '.' || seg === '..') continue;
    const last = seg[seg.length - 1];
    if (last === '.' || last === ' ') {
      return true;
    }
  }
  return false;
}

/**
 * Converts a numeric or BigInt stat field into a 64-bit BigInt value, or returns `null` if absent.
 *
 * @param {unknown} value
 * @returns {bigint | null}
 */
function toBigIntStatField(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
  return null;
}

/**
 * Returns `true` when a `Stats` or `BigIntStats` record reports more than one hard link (`nlink > 1`).
 *
 * @param {Record<string, unknown> | null | undefined} st
 * @returns {boolean}
 */
function statNlinkExceedsOne(st) {
  if (!st) return false;
  if (typeof st.nlink === 'bigint') return st.nlink > 1n;
  return typeof st.nlink === 'number' && st.nlink > 1;
}

/**
 * Returns `true` when a `Stats` or `BigIntStats` record reports a byte size exceeding `limit`.
 *
 * @param {Record<string, unknown> | null | undefined} st
 * @param {number} limit
 * @returns {boolean}
 */
function statSizeExceedsLimit(st, limit) {
  if (!st) return false;
  if (typeof st.size === 'bigint') return st.size > BigInt(limit);
  return typeof st.size === 'number' && st.size > limit;
}

/**
 * Compares pre-open `lstat` and opened `fstat` 64-bit `(dev, ino)` identity without float64 truncation.
 *
 * @param {Record<string, unknown> | null | undefined} preStat
 * @param {Record<string, unknown> | null | undefined} openStat
 * @returns {boolean}
 */
function hasSameFileIdentity(preStat, openStat) {
  if (!preStat || !openStat) return false;
  const preDev = toBigIntStatField(preStat.dev);
  const openDev = toBigIntStatField(openStat.dev);
  if (preDev !== null && openDev !== null && preDev !== openDev) {
    return false;
  }
  const preIno = toBigIntStatField(preStat.ino);
  const openIno = toBigIntStatField(openStat.ino);
  if (preIno !== null && openIno !== null && (preIno !== 0n || openIno !== 0n) && preIno !== openIno) {
    return false;
  }
  return true;
}

/**
 * Performs `lstatSync` without following symlinks after validating platform path safety.
 * Returns `null` on `ENOENT`.
 *
 * @param {string} targetPath
 * @param {typeof fs} [fsImpl=fs]
 * @param {{ bigint?: boolean } | null} [options=null]
 * @returns {fs.Stats | fs.BigIntStats | null}
 */
function lstatSafeNoFollow(targetPath, fsImpl = fs, options = null) {
  if (isUnsafePlatformPath(targetPath)) {
    throw new Error('ERR_UNSAFE_PLATFORM_PATH');
  }
  try {
    return options && options.bigint === true ? fsImpl.lstatSync(targetPath, { bigint: true }) : fsImpl.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function collectAncestorDirsToCheck(targetPath) {
  if (isUnsafePlatformPath(targetPath)) {
    return null;
  }
  const abs = path.resolve(targetPath);
  if (isUnsafePlatformPath(abs)) {
    return null;
  }
  const dirs = [];
  let current = path.dirname(abs);
  for (let i = 0; i < MAX_ANCESTOR_HOPS; i += 1) {
    if (!current) return null;
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      return dirs;
    }
    current = parent;
  }
  return null;
}

function isAllowedSystemAliasTarget(dirPath, linkTarget) {
  if (typeof linkTarget !== 'string' || !linkTarget) return false;
  const resolved = path.resolve(path.dirname(dirPath), linkTarget);
  return resolved === `/private${dirPath}`;
}

function isAllowedSystemAliasSymlinkSync(dirPath, st, fsImpl) {
  if (!st || typeof st.isSymbolicLink !== 'function' || !st.isSymbolicLink()) return false;
  if (!SYSTEM_ALIAS_SYMLINK_DIRS.has(dirPath)) return false;
  const readlinkFn = fsImpl && typeof fsImpl.readlinkSync === 'function' ? fsImpl.readlinkSync.bind(fsImpl) : fs.readlinkSync;
  try {
    return isAllowedSystemAliasTarget(dirPath, readlinkFn(dirPath));
  } catch (_err) {
    return false;
  }
}

async function isAllowedSystemAliasSymlinkAsync(dirPath, st, fsPromises) {
  if (!st || typeof st.isSymbolicLink !== 'function' || !st.isSymbolicLink()) return false;
  if (!SYSTEM_ALIAS_SYMLINK_DIRS.has(dirPath)) return false;
  const readlinkFn =
    fsPromises && typeof fsPromises.readlink === 'function' ? fsPromises.readlink.bind(fsPromises) : fs.promises.readlink;
  try {
    return isAllowedSystemAliasTarget(dirPath, await readlinkFn(dirPath));
  } catch (_err) {
    return false;
  }
}

function isUnsafeAncestorStat(st) {
  return Boolean(st && (st.isSymbolicLink() || (typeof st.isDirectory === 'function' && !st.isDirectory())));
}

function resolveEffectiveFsPromises(fsPromises, fsImpl) {
  if (fsPromises) return fsPromises;
  if (fsImpl !== undefined) return resolveAsyncFsPromises(fsImpl);
  return fs.promises;
}

/**
 * Walks all ancestor directories of `targetPath` up to filesystem root and returns `true`
 * if any ancestor is a symlink, NTFS junction, non-directory, or exceeds the hop bound.
 *
 * @param {string} targetPath
 * @param {{ fsImpl?: typeof fs }} [options]
 * @returns {boolean}
 */
function hasUnsafeAncestorDirectory(targetPath, { fsImpl = fs } = {}) {
  const dirs = collectAncestorDirsToCheck(targetPath);
  if (!dirs) return true;
  for (let i = 0; i < dirs.length; i += 1) {
    const dir = dirs[i];
    const st = lstatSafeNoFollow(dir, fsImpl);
    if (isUnsafeAncestorStat(st) && !isAllowedSystemAliasSymlinkSync(dir, st, fsImpl)) {
      return true;
    }
  }
  return false;
}

/**
 * Asynchronously calls `lstat` without following symlinks and returns `null` only on `ENOENT`.
 *
 * @param {string} targetPath
 * @param {typeof fs.promises} [fsPromises=fs.promises]
 * @param {{ bigint?: boolean } | null} [options=null]
 * @returns {Promise<fs.Stats | fs.BigIntStats | null>}
 */
async function lstatSafeNoFollowAsync(targetPath, fsPromises = fs.promises, options = null) {
  if (isUnsafePlatformPath(targetPath)) {
    throw new Error('ERR_UNSAFE_PLATFORM_PATH');
  }
  try {
    return options && options.bigint === true ? await fsPromises.lstat(targetPath, { bigint: true }) : await fsPromises.lstat(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Asynchronously walks all ancestor directories of `targetPath` up to filesystem root and
 * returns `true` if any ancestor is a symlink, NTFS junction, non-directory, or exceeds hop limits.
 *
 * @param {string} targetPath
 * @param {{ fsPromises?: typeof fs.promises, fsImpl?: typeof fs }} [options]
 * @returns {Promise<boolean>}
 */
async function hasUnsafeAncestorDirectoryAsync(targetPath, { fsPromises, fsImpl } = {}) {
  const effectiveFsp = resolveEffectiveFsPromises(fsPromises, fsImpl);
  if (!effectiveFsp) {
    return hasUnsafeAncestorDirectory(targetPath, { fsImpl: fsImpl || fs });
  }
  const dirs = collectAncestorDirsToCheck(targetPath);
  if (!dirs) return true;
  for (let i = 0; i < dirs.length; i += 1) {
    const dir = dirs[i];
    const st = await lstatSafeNoFollowAsync(dir, effectiveFsp);
    if (isUnsafeAncestorStat(st) && !(await isAllowedSystemAliasSymlinkAsync(dir, st, effectiveFsp))) {
      return true;
    }
  }
  return false;
}

function makeBoundedReadFailure(kind, err = undefined) {
  return err === undefined
    ? { ok: false, kind, buffer: null, text: null, stat: null }
    : { ok: false, kind, err, buffer: null, text: null, stat: null };
}

function validateBoundedReadInputs(filePath, maxBytes) {
  if (!filePath || typeof filePath !== 'string' || isUnsafePlatformPath(filePath)) {
    return { failure: makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH), limit: 0 };
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { failure: makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE), limit: 0 };
  }
  return { failure: null, limit: Math.floor(maxBytes) };
}

function classifyPreStatFailure(preStat) {
  if (!preStat) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.ENOENT);
  if (typeof preStat.isSymbolicLink === 'function' && preStat.isSymbolicLink()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (typeof preStat.isFile === 'function' && !preStat.isFile()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR);
  }
  if (statNlinkExceedsOne(preStat)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.HARDLINK);
  }
  return null;
}

function classifyOpenedStatFailure(preStat, st, limit) {
  if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (!st.isFile()) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR);
  if (statNlinkExceedsOne(st)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.HARDLINK);
  }
  if (!hasSameFileIdentity(preStat, st)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (statSizeExceedsLimit(st, limit)) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE);
  return null;
}

function classifyOpenReadError(err) {
  if (err && err.code === 'ENOENT') return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.ENOENT, err);
  if (err && err.code === 'ELOOP') return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK, err);
  return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.READ_FAILED, err);
}

function makeBoundedReadSuccess(readBuf, total, limit, encoding, st) {
  if (total > limit) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE);
  const buffer = readBuf.subarray(0, total);
  return { ok: true, kind: null, buffer, text: encoding ? buffer.toString(encoding) : null, stat: st };
}

/**
 * Synchronously reads a regular, non-symlink, non-hardlinked file up to `maxBytes` using
 * ancestor validation, pre-open `lstat`, `O_NOFOLLOW`, and `fstat` inode parity.
 *
 * @param {string} filePath
 * @param {{ maxBytes: number, fsImpl?: typeof fs, encoding?: BufferEncoding | null, headOnly?: boolean }} [options]
 * @returns {{ ok: boolean, kind: string | null, buffer: Buffer | null, text: string | null, stat: Record<string, unknown> | null, err?: unknown }}
 */
function readFileBoundedNoFollowSync(
  filePath,
  { maxBytes, fsImpl = fs, encoding = null, headOnly = false } = {}
) {
  const { failure: inputFailure, limit } = validateBoundedReadInputs(filePath, maxBytes);
  if (inputFailure) return inputFailure;
  let preStat = null;
  try {
    if (hasUnsafeAncestorDirectory(filePath, { fsImpl })) {
      return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
    }
    preStat = lstatSafeNoFollow(filePath, fsImpl, { bigint: true });
  } catch (err) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.STAT_FAILED, err);
  }
  const preFailure = classifyPreStatFailure(preStat);
  if (preFailure) return preFailure;

  let fd = null;
  try {
    const readFlags = (fs.constants.O_RDONLY || 0) | (fs.constants.O_NOFOLLOW || 0);
    fd = fsImpl.openSync(filePath, readFlags);
    const st = fsImpl.fstatSync(fd, { bigint: true });
    const openFailure = classifyOpenedStatFailure(preStat, st, limit);
    if (openFailure) return openFailure;
    if (headOnly) return { ok: true, kind: null, buffer: null, text: null, stat: st };
    const readBuf = Buffer.allocUnsafe(limit + 1);
    let total = 0;
    while (total <= limit) {
      const n = fsImpl.readSync(fd, readBuf, total, readBuf.length - total, total);
      if (n <= 0) break;
      total += n;
    }
    return makeBoundedReadSuccess(readBuf, total, limit, encoding, st);
  } catch (err) {
    return classifyOpenReadError(err);
  } finally {
    closeFdBestEffortSync(fd, fsImpl);
  }
}

/**
 * Asynchronously reads a regular, non-symlink, non-hardlinked file up to `maxBytes` without
 * blocking the Node.js event loop, enforcing ancestor checks, pre-open `lstat`, `O_NOFOLLOW`,
 * and `fstat` inode parity.
 *
 * @param {string} filePath
 * @param {{ maxBytes: number, fsPromises?: typeof fs.promises, fsImpl?: typeof fs, encoding?: BufferEncoding | null, headOnly?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, kind: string | null, buffer: Buffer | null, text: string | null, stat: Record<string, unknown> | null, err?: unknown }>}
 */
async function readFileBoundedNoFollowAsync(
  filePath,
  { maxBytes, fsPromises, fsImpl, encoding = null, headOnly = false } = {}
) {
  const effectiveFsp = resolveEffectiveFsPromises(fsPromises, fsImpl);
  if (!effectiveFsp) {
    return readFileBoundedNoFollowSync(filePath, { maxBytes, fsImpl: fsImpl || fs, encoding, headOnly });
  }
  const { failure: inputFailure, limit } = validateBoundedReadInputs(filePath, maxBytes);
  if (inputFailure) return inputFailure;
  let preStat = null;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(filePath, { fsPromises: effectiveFsp })) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
    preStat = await lstatSafeNoFollowAsync(filePath, effectiveFsp, { bigint: true });
  } catch (err) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.STAT_FAILED, err);
  }
  const preFailure = classifyPreStatFailure(preStat);
  if (preFailure) return preFailure;

  let fh = null;
  try {
    const readFlags = (fs.constants.O_RDONLY || 0) | (fs.constants.O_NOFOLLOW || 0);
    fh = await effectiveFsp.open(filePath, readFlags);
    const st = await fh.stat({ bigint: true });
    const openFailure = classifyOpenedStatFailure(preStat, st, limit);
    if (openFailure) return openFailure;
    if (headOnly) return { ok: true, kind: null, buffer: null, text: null, stat: st };
    const readBuf = Buffer.allocUnsafe(limit + 1);
    let total = 0;
    while (total <= limit) {
      const { bytesRead } = await fh.read(readBuf, total, readBuf.length - total, total);
      if (bytesRead <= 0) break;
      total += bytesRead;
    }
    return makeBoundedReadSuccess(readBuf, total, limit, encoding, st);
  } catch (err) {
    return classifyOpenReadError(err);
  } finally {
    await closeFileHandleBestEffortAsync(fh);
  }
}

function failAtomicWrite(code, throwOnError) {
  if (throwOnError) {
    throw new Error(code);
  }
  return { ok: false, reason: code };
}

/**
 * Atomically writes a UTF-8 file via an exclusive temp file (`flag: 'wx'`) and rename after
 * verifying ancestor directories and target symlink/non-file safety.
 *
 * @param {string} filePath
 * @param {unknown} content
 * @param {Record<string, unknown>} [opts={}]
 * @returns {{ ok: boolean, reason: string | null }}
 */
function writeAtomicUtf8FileSafe(filePath, content, opts = {}) {
  const {
    fsImpl = fs,
    maxBytes = null,
    mode = 0o600,
    dirMode = 0o700,
    tmpPrefix = 'atomic',
    errPrefix = 'ERR_ATOMIC_FILE',
    retryCount = 4,
    chmodAfterRename = false,
    errCodeSymlink = null,
    errCodeTooLarge = null,
    errCodePathMissing = null,
    errCodeWriteFailed = null,
    throwOnError = false,
  } = opts;

  const missingCode = errCodePathMissing || `${errPrefix}_PATH_MISSING`;
  const symlinkCode = errCodeSymlink || `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
  const tooLargeCode = errCodeTooLarge || `${errPrefix}_TOO_LARGE`;
  const writeFailedCode = errCodeWriteFailed || `${errPrefix}_WRITE_FAILED`;

  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return failAtomicWrite(missingCode, throwOnError);
  }
  let tmpPath = null;
  try {
    if (isUnsafePlatformPath(filePath) || hasUnsafeAncestorDirectory(filePath, { fsImpl })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const text = typeof content === 'string' ? content : String(content ?? '');
    if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && Buffer.byteLength(text, 'utf8') > maxBytes) {
      return failAtomicWrite(tooLargeCode, throwOnError);
    }

    const absPath = path.resolve(filePath);
    const dir = path.dirname(absPath);
    fsImpl.mkdirSync(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
    if (hasUnsafeAncestorDirectory(absPath, { fsImpl })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    chmodBestEffortSync(dir, dirMode, fsImpl);

    const existingStat = lstatSafeNoFollow(absPath, fsImpl, { bigint: true });
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile() || statNlinkExceedsOne(existingStat))) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const tmpName = `.${tmpPrefix}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    tmpPath = path.join(dir, tmpName);
    fsImpl.writeFileSync(tmpPath, text, { encoding: 'utf8', mode, flag: 'wx' });
    renameWithTransientRetrySync(tmpPath, absPath, {
      fsImpl,
      retryCount: normalizeTransientRetryCount(retryCount),
    });
    if (chmodAfterRename) {
      chmodBestEffortSync(absPath, mode, fsImpl);
    }
    return { ok: true, reason: null };
  } catch (err) {
    unlinkTempNoFollowSafe(tmpPath, fsImpl);
    if (throwOnError) throw err;
    return { ok: false, reason: writeFailedCode };
  }
}

/**
 * Asynchronously writes a UTF-8 file atomically via an exclusive temp file (`flag: 'wx'`) and
 * non-blocking rename after verifying ancestor directories and target symlink/non-file safety.
 *
 * @param {string} filePath
 * @param {unknown} content
 * @param {Record<string, unknown>} [opts={}]
 * @returns {Promise<{ ok: boolean, reason: string | null }>}
 */
async function writeAtomicUtf8FileSafeAsync(filePath, content, opts = {}) {
  const {
    fsImpl = fs,
    fsPromises = null,
    maxBytes = null,
    mode = 0o600,
    dirMode = 0o700,
    tmpPrefix = 'atomic',
    errPrefix = 'ERR_ATOMIC_FILE',
    retryCount = 4,
    chmodAfterRename = false,
    errCodeSymlink = null,
    errCodeTooLarge = null,
    errCodePathMissing = null,
    errCodeWriteFailed = null,
    throwOnError = false,
  } = opts;
  const effectiveFsImpl = fsPromises ? (fsPromises === fs.promises ? fs : { promises: fsPromises }) : fsImpl;
  const fsp = fsPromises || resolveAsyncFsPromises(fsImpl);
  if (!fsp) {
    return writeAtomicUtf8FileSafe(filePath, content, opts);
  }
  const missingCode = errCodePathMissing || `${errPrefix}_PATH_MISSING`;
  const symlinkCode = errCodeSymlink || `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
  const tooLargeCode = errCodeTooLarge || `${errPrefix}_TOO_LARGE`;
  const writeFailedCode = errCodeWriteFailed || `${errPrefix}_WRITE_FAILED`;

  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return failAtomicWrite(missingCode, throwOnError);
  }
  if (isUnsafePlatformPath(filePath)) {
    return failAtomicWrite(symlinkCode, throwOnError);
  }
  const text = typeof content === 'string' ? content : String(content ?? '');
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && byteLen > maxBytes) {
    return failAtomicWrite(tooLargeCode, throwOnError);
  }

  let tmpPath = null;
  try {
    const absPath = path.resolve(filePath);
    const dir = path.dirname(absPath);
    if (await hasUnsafeAncestorDirectoryAsync(absPath, { fsPromises: fsp })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    await fsp.mkdir(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
    if (await hasUnsafeAncestorDirectoryAsync(absPath, { fsPromises: fsp })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    await chmodBestEffortAsync(dir, dirMode, fsp);

    const existingStat = await lstatSafeNoFollowAsync(absPath, fsp, { bigint: true });
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile() || statNlinkExceedsOne(existingStat))) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const tmpName = `.${tmpPrefix}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    tmpPath = path.join(dir, tmpName);
    await fsp.writeFile(tmpPath, text, { encoding: 'utf8', mode, flag: 'wx' });
    await renameWithTransientRetryAsync(tmpPath, absPath, {
      fsImpl: effectiveFsImpl,
      retryDelaysMs: buildTransientRetryDelaysMs(retryCount),
    });
    if (chmodAfterRename) {
      await chmodBestEffortAsync(absPath, mode, fsp);
    }
    return { ok: true, reason: null };
  } catch (err) {
    await unlinkTempNoFollowSafeAsync(tmpPath, effectiveFsImpl);
    if (throwOnError) throw err;
    return { ok: false, reason: writeFailedCode };
  }
}

function sleepRetryMs(delayMs) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0) return Promise.resolve();
  // Keep active write/lock retry timer referenced so standalone processes cannot silently exit 0 mid-retry.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Synchronously renames `tmpPath` onto `finalTarget`, retrying transient Windows/POSIX lock errors.
 *
 * @param {string} tmpPath
 * @param {string} finalTarget
 * @param {{ fsImpl?: typeof fs, retryCount?: number }} [options]
 * @returns {void}
 */
function renameWithTransientRetrySync(tmpPath, finalTarget, { fsImpl = fs, retryCount = 4 } = {}) {
  const maxRetries = normalizeTransientRetryCount(retryCount);
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      fsImpl.renameSync(tmpPath, finalTarget);
      return;
    } catch (err) {
      if (!err || !TRANSIENT_RENAME_CODES.has(err.code) || attempt >= maxRetries) {
        throw err;
      }
    }
  }
}

/**
 * Returns the async `fs.promises` facade when using real `node:fs` or a custom async override.
 *
 * @param {typeof fs} [fsImpl=fs]
 * @returns {typeof fs.promises | null}
 */
function resolveAsyncFsPromises(fsImpl = fs) {
  if (fsImpl === fs) return fs.promises;
  if (fsImpl && fsImpl.promises && fsImpl.promises !== fs.promises) {
    return fsImpl.promises;
  }
  return null;
}

function resolveAsyncRenameFn(fsImpl) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (fsp && typeof fsp.rename === 'function') {
    return fsp.rename.bind(fsp);
  }
  return null;
}

function resolveRealpathFn(fsImpl) {
  if (fsImpl && fsImpl.realpathSync && typeof fsImpl.realpathSync.native === 'function') {
    return fsImpl.realpathSync.native.bind(fsImpl.realpathSync);
  }
  if (fsImpl && typeof fsImpl.realpathSync === 'function') {
    return fsImpl.realpathSync.bind(fsImpl);
  }
  return null;
}

function flipPathAsciiCase(targetPath) {
  const lower = targetPath.toLowerCase();
  if (lower !== targetPath) return lower;
  const upper = targetPath.toUpperCase();
  if (upper !== targetPath) return upper;
  return null;
}

/**
 * Asynchronously renames `tmpPath` onto `finalTarget`, yielding non-blockingly between transient retries.
 *
 * @param {string} tmpPath
 * @param {string} finalTarget
 * @param {{ fsImpl?: typeof fs, retryDelaysMs?: readonly number[] }} [options]
 * @returns {Promise<void>}
 */
async function renameWithTransientRetryAsync(
  tmpPath,
  finalTarget,
  { fsImpl = fs, retryDelaysMs = [30, 60, 120, 240] } = {}
) {
  const renameAsync = resolveAsyncRenameFn(fsImpl);
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      if (renameAsync) {
        await renameAsync(tmpPath, finalTarget);
      } else {
        fsImpl.renameSync(tmpPath, finalTarget);
      }
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !TRANSIENT_RENAME_CODES.has(err.code) || attempt >= retryDelaysMs.length) {
        throw err;
      }
      await sleepRetryMs(retryDelaysMs[attempt]);
    }
  }
  if (lastErr) throw lastErr;
}

/**
 * Best-effort asynchronously removes a sibling temp file if it still exists without following symlinks.
 *
 * @param {string} tmpPath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {Promise<boolean>}
 */
async function unlinkTempNoFollowSafeAsync(tmpPath, fsImpl = fs) {
  if (!tmpPath) return false;
  const fsp = resolveAsyncFsPromises(fsImpl);
  try {
    if (fsp && typeof fsp.lstat === 'function' && typeof fsp.unlink === 'function') {
      try {
        await fsp.lstat(tmpPath, { bigint: true });
      } catch (_missErr) {
        return false;
      }
      await fsp.unlink(tmpPath);
      return true;
    }
    if (lstatSafeNoFollow(tmpPath, fsImpl)) {
      fsImpl.unlinkSync(tmpPath);
      return true;
    }
    return false;
  } catch (_cleanupErr) {
    return false;
  }
}

const DANGEROUS_SPAWN_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'NODE_REDIRECT_WARNINGS',
  'NODE_REPL_EXTERNAL_MODULE',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'SSL_CERT_FILE',
  'COMSPEC',
  'PATHEXT',
  'GIT_SSH_COMMAND',
  'BASH_ENV',
  'JAVA_TOOL_OPTIONS',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
]);

/**
 * Returns a shallow copy of `baseEnv` with dangerous Node/Electron injection variables stripped case-insensitively.
 *
 * @param {Record<string, string | undefined> | null | undefined} [baseEnv=process.env]
 * @returns {Record<string, string>}
 */
function sanitizeChildSpawnEnv(baseEnv = process.env) {
  const clean = {};
  if (!baseEnv || typeof baseEnv !== 'object') return clean;
  for (const key of Object.keys(baseEnv)) {
    const val = baseEnv[key];
    if (val === undefined) continue;
    if (DANGEROUS_SPAWN_ENV_KEYS.has(key.toUpperCase())) continue;
    clean[key] = String(val);
  }
  return clean;
}

/**
 * Probes the underlying filesystem directly (without OS name sniffing) to determine whether
 * `probePath` (or its nearest existing ancestor) resolves case-insensitively on its current mount.
 *
 * @param {string} probePath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function isFilesystemCaseInsensitiveAtPath(probePath, fsImpl = fs) {
  if (typeof probePath !== 'string' || !probePath || isUnsafePlatformPath(probePath)) return false;
  let current = path.resolve(probePath);
  let stOrig = null;
  for (let depth = 0; depth < 32; depth += 1) {
    if (isUnsafePlatformPath(current)) return false;
    stOrig = lstatSafeNoFollow(current, fsImpl, { bigint: true });
    if (stOrig) break;
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  if (!stOrig) return false;
  const flipped = flipPathAsciiCase(current);
  if (!flipped) return false;
  const stFlip = lstatSafeNoFollow(flipped, fsImpl, { bigint: true });
  if (!stFlip) return false;
  return hasSameFileIdentity(stOrig, stFlip);
}

/**
 * Asynchronously probes the underlying filesystem without OS name sniffing to determine whether
 * `probePath` (or its nearest existing ancestor) resolves case-insensitively on its current mount.
 *
 * @param {string} probePath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {Promise<boolean>}
 */
async function isFilesystemCaseInsensitiveAtPathAsync(probePath, fsImpl = fs) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return isFilesystemCaseInsensitiveAtPath(probePath, fsImpl);
  if (typeof probePath !== 'string' || !probePath || isUnsafePlatformPath(probePath)) return false;
  let current = path.resolve(probePath);
  let stOrig = null;
  for (let depth = 0; depth < 32; depth += 1) {
    if (isUnsafePlatformPath(current)) return false;
    stOrig = await lstatSafeNoFollowAsync(current, fsp, { bigint: true });
    if (stOrig) break;
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  if (!stOrig) return false;
  const flipped = flipPathAsciiCase(current);
  if (!flipped) return false;
  const stFlip = await lstatSafeNoFollowAsync(flipped, fsp, { bigint: true });
  if (!stFlip) return false;
  return hasSameFileIdentity(stOrig, stFlip);
}

/**
 * Checks whether two paths refer to the same filesystem entry using standard `path.relative`
 * and BigInt `(dev, ino)` / `realpathSync.native` capability probes without OS name branching.
 *
 * @param {string} pathA
 * @param {string} pathB
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function arePathsEquivalentOnFs(pathA, pathB, fsImpl = fs) {
  if (typeof pathA !== 'string' || typeof pathB !== 'string' || !pathA || !pathB) return false;
  const resA = path.resolve(pathA);
  const resB = path.resolve(pathB);
  if (path.relative(resA, resB) === '') return true;
  const stA = lstatSafeNoFollow(resA, fsImpl, { bigint: true });
  const stB = lstatSafeNoFollow(resB, fsImpl, { bigint: true });
  if (stA && stB) {
    return hasSameFileIdentity(stA, stB);
  }
  try {
    const realFn = resolveRealpathFn(fsImpl);
    if (realFn) {
      return path.relative(realFn(resA), realFn(resB)) === '';
    }
  } catch (_realErr) {
    return false;
  }
  return false;
}

/**
 * Best-effort removes a sibling temp file if it still exists without following symlinks.
 *
 * @param {string} tmpPath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function unlinkTempNoFollowSafe(tmpPath, fsImpl = fs) {
  if (!tmpPath) return false;
  try {
    if (lstatSafeNoFollow(tmpPath, fsImpl)) {
      fsImpl.unlinkSync(tmpPath);
      return true;
    }
    return false;
  } catch (_cleanupErr) {
    return false;
  }
}

module.exports = {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  toBigIntStatField,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  isFilesystemCaseInsensitiveAtPathAsync,
  arePathsEquivalentOnFs,
};

  },
  "./safe-json.js": function(module, exports, require) {
'use strict';

/**
 * Iterative prototype-pollution-safe JSON parser & single-pass inline serializer (zero external dependencies).
 */

const DANGEROUS_KEY_LIST = Object.freeze(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_KEY_SET = new Set(DANGEROUS_KEY_LIST);
const MAX_SCAN_ARRAY_LENGTH = 131072;
const MAX_SCAN_NODES = 262144;
const INLINE_JSON_ESCAPE_RE = /[<>&\u2028\u2029]/g;
const INLINE_JSON_ESCAPE_MAP = Object.freeze(
  Object.assign(Object.create(null), {
    '<': '\\u003c',
    '>': '\\u003e',
    '&': '\\u0026',
    '\u2028': '\\u2028',
    '\u2029': '\\u2029',
  })
);

/**
 * Iteratively checks whether an arbitrary value graph contains any own dangerous prototype-pollution key
 * (`__proto__`, `constructor`, `prototype`), failing closed when sparse/oversized arrays or total node
 * budgets exceed safe bounds (`MAX_SCAN_ARRAY_LENGTH`, `MAX_SCAN_NODES`).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasDangerousProtoKey(value) {
  if (!value || typeof value !== 'object') return false;
  const stack = [value];
  const seen = new Set();
  let visited = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
    seen.add(cur);
    visited += 1;
    if (visited > MAX_SCAN_NODES) return true;
    if (Array.isArray(cur) && cur.length > MAX_SCAN_ARRAY_LENGTH) {
      return true;
    }
    // Object.keys skips unallocated sparse-array holes while also catching non-index dangerous keys on arrays.
    const keys = Object.keys(cur);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (DANGEROUS_KEY_SET.has(k)) return true;
      const v = cur[k];
      if (v && typeof v === 'object') stack.push(v);
    }
  }
  return false;
}

const UNSAFE_JSON_PROTO_KEY_CODE = 'ERR_UNSAFE_JSON_PROTO_KEY';

/**
 * Checks whether an error was raised for a dangerous JSON prototype-pollution key.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isUnsafeProtoKeyError(err) {
  return Boolean(err && typeof err === 'object' && err.code === UNSAFE_JSON_PROTO_KEY_CODE);
}

/**
 * Parses raw JSON text and throws `ERR_UNSAFE_JSON_PROTO_KEY` if any dangerous prototype key is present.
 *
 * @param {string} rawText
 * @returns {unknown}
 */
function parseSafeJson(rawText) {
  const parsed = JSON.parse(rawText);
  if (hasDangerousProtoKey(parsed)) {
    const err = new Error(UNSAFE_JSON_PROTO_KEY_CODE);
    err.code = UNSAFE_JSON_PROTO_KEY_CODE;
    throw err;
  }
  return parsed;
}

/**
 * Serializes a value into script/HTML-safe inline JSON in a single regex pass.
 *
 * @param {unknown} value
 * @returns {string}
 */
function serializeSafeInlineJson(value) {
  const raw = JSON.stringify(value === undefined ? null : value);
  return String(raw === undefined ? 'null' : raw).replace(
    INLINE_JSON_ESCAPE_RE,
    (ch) => INLINE_JSON_ESCAPE_MAP[ch]
  );
}

module.exports = {
  DANGEROUS_KEYS: DANGEROUS_KEY_LIST,
  UNSAFE_JSON_PROTO_KEY_CODE,
  hasDangerousProtoKey,
  isUnsafeProtoKeyError,
  parseSafeJson,
  serializeSafeInlineJson,
};

  },
  "./renderer-bundle-snapshot.js": function(module, exports, require) {
'use strict';

/**
 * Zero-Dependency Renderer Bundle Snapshot Engine (`AddonManifest.v4`, v6.0.0).
 *
 * - Single-read in-memory `Buffer` snapshot for modular CJS renderer bundles.
 * - Cross-OS fail-closed FS invariants: BigInt `lstat` on ALL entries, symlink/junction/hardlink
 *   rejection, directory cycle detection (`ino !== 0n ? dev:ino : realPath`), NFC & trailing
 *   dot/space checks, case-insensitive directory & file collision rejection, and domain-separated
 *   tree SHA-256 (`format` + `entry`).
 * - Hardened `computeBundleStatVector()` for non-security cache validation (returns `null` on any
 *   anomaly to force uncached fail-closed snapshot fallback).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('../../adapters/fs-safety');
const { parseSafeJson } = require('./safe-json');
const { RENDERER_BUNDLE_FORMATS, BOUNDED_READ_FAILURE_KINDS, CORE_ERROR_CODES } = require('../../core/domain-enums');

const ALLOWED_RENDERER_BUNDLE_EXTS = new Set(['.js', '.cjs', '.json']);
const TEST_SPEC_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_DIRS = 256;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const DEFAULT_SKIP_DIRS = new Set(['node_modules', '.git']);

/**
 * Computes lowercase hexadecimal SHA-256 digest of a Buffer or UTF-8 string.
 *
 * @param {Buffer | string} buf
 * @returns {string}
 */
function sha256Hex(buf) {
  return crypto.hash('sha256', buf, 'hex');
}

function toPosixPath(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function hasPathPrefixCaseInsensitive(childPosix, parentPosix) {
  const c = childPosix.toLowerCase();
  const p = parentPosix.toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

function isWindowsReservedSegment(seg) {
  let end = seg.length;
  while (end > 0 && (seg[end - 1] === '.' || seg[end - 1] === ' ')) end -= 1;
  const clean = seg.slice(0, end);
  const dot = clean.indexOf('.');
  let baseEnd = dot === -1 ? clean.length : dot;
  while (baseEnd > 0 && (clean[baseEnd - 1] === '.' || clean[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WINDOWS_RESERVED_NAME_RE.test(clean.slice(0, baseEnd));
}

function validateSegmentName(seg) {
  if (!seg || seg === '.' || seg === '..') return false;
  if (seg !== seg.normalize('NFC')) return false;
  if (hasTrailingDotOrSpaceSegment(seg) || isWindowsReservedSegment(seg)) return false;
  for (let i = 0; i < seg.length; i += 1) {
    const c = seg.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f || c === 0x3a) return false;
  }
  return true;
}

function normalizePosixRelStrict(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\\') || raw.startsWith('/')) {
    return null;
  }
  const segs = raw.split('/').filter((s) => s && s !== '.');
  if (segs.length === 0) return null;
  for (let i = 0; i < segs.length; i += 1) {
    if (!validateSegmentName(segs[i])) return null;
  }
  return segs.join('/');
}

function buildExcludeSet(bundleSpec) {
  const set = new Set();
  const raw = bundleSpec && Array.isArray(bundleSpec.excludeDirs) ? bundleSpec.excludeDirs : [];
  for (let i = 0; i < raw.length; i += 1) {
    const norm = normalizePosixRelStrict(raw[i]);
    if (norm) set.add(norm.toLowerCase());
  }
  return set;
}

function isExcludedRelDir(relPosix, excludeLowerSet) {
  const lower = relPosix.toLowerCase();
  const baseLower = path.posix.basename(lower);
  if (DEFAULT_SKIP_DIRS.has(baseLower)) return true;
  if (excludeLowerSet.has(lower)) return true;
  for (const ex of excludeLowerSet) {
    if (lower.startsWith(`${ex}/`)) return true;
  }
  return false;
}

function makeCycleKey(st, realPath) {
  if (st && typeof st.ino === 'bigint' && st.ino !== 0n) {
    return `${st.dev}:${st.ino}`;
  }
  return realPath;
}

/**
 * Computes domain-separated SHA-256 tree digest incorporating `format` and normalized `entryKey`.
 *
 * @param {Map<string, { buf: Buffer, sha256: string, realPath: string }>} files
 * @param {string} format
 * @param {string} entryKey
 * @returns {string}
 */
function computeRendererBundleSha256(files, format, entryKey) {
  const sortedKeys = Array.from(files.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const hasher = crypto.createHash('sha256');
  hasher.update('extenra-renderer-bundle-v1\n', 'utf8');
  hasher.update(`format:${String(format || 'cjs')}\n`, 'utf8');
  hasher.update(`entry:${String(entryKey || '')}\n`, 'utf8');
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    hasher.update(k, 'utf8');
    hasher.update('\0', 'utf8');
    hasher.update(files.get(k).sha256, 'utf8');
    hasher.update('\n', 'utf8');
  }
  return hasher.digest('hex');
}

/**
 * Extracts a closed `ERR_*` diagnostic code from a bundle snapshot error, stripping any `:detail` suffix.
 *
 * @param {unknown} err
 * @param {string} [fallback='ERR_BUNDLE_SNAPSHOT_FAILED']
 * @returns {string}
 */
function extractSnapshotErrorReason(err, fallback = 'ERR_BUNDLE_SNAPSHOT_FAILED') {
  const raw = err && typeof err.message === 'string' ? err.message.trim() : '';
  if (!raw) return fallback;
  const colonIdx = raw.indexOf(':');
  const code = colonIdx > 0 ? raw.slice(0, colonIdx) : raw;
  return /^ERR_[A-Z0-9_]+$/.test(code) ? code : fallback;
}

function validateBundleRootSpecArgs(pluginRootDir, bundleSpec) {
  if (
    typeof pluginRootDir !== 'string' ||
    !pluginRootDir.trim() ||
    isUnsafePlatformPath(pluginRootDir) ||
    hasTrailingDotOrSpaceSegment(pluginRootDir)
  ) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (!bundleSpec || typeof bundleSpec !== 'object' || bundleSpec.format !== RENDERER_BUNDLE_FORMATS.CJS) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const rootPosix = normalizePosixRelStrict(bundleSpec.rootDir);
  const entryPosix = normalizePosixRelStrict(bundleSpec.entryFile);
  if (!rootPosix || !entryPosix) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (hasPathPrefixCaseInsensitive(rootPosix, 'data')) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return { rootPosix, entryPosix };
}

function assertRealBundleRootConfined(realPluginRoot, realBundleRoot) {
  const relFromPlugin = toPosixPath(path.relative(realPluginRoot, realBundleRoot));
  if (!relFromPlugin || relFromPlugin.startsWith('..') || path.isAbsolute(relFromPlugin)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  if (hasPathPrefixCaseInsensitive(relFromPlugin, 'data')) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return relFromPlugin;
}

const UNC_OR_MIXED_SLASH_PREFIX_RE = /^(?:\\\\|\/\/|\\\/|\/\\)/;
const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/**
 * Validates that a manifest `entry.mainHookScript` path is a strictly safe relative path
 * confined inside `realPluginRoot` WITHOUT issuing any OS filesystem/realpath calls.
 *
 * @param {string} realPluginRoot
 * @param {unknown} mainHookScript
 * @returns {{ mhCand: string, mhPosix: string } | null}
 */
function validateMainHookScriptRelPath(realPluginRoot, mainHookScript) {
  if (mainHookScript === null || mainHookScript === undefined) return null;
  if (typeof mainHookScript !== 'string') {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const trimmed = mainHookScript.trim();
  if (!trimmed) return null;
  if (
    UNC_OR_MIXED_SLASH_PREFIX_RE.test(trimmed) ||
    WINDOWS_DRIVE_PREFIX_RE.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    path.isAbsolute(trimmed) ||
    isUnsafePlatformPath(trimmed) ||
    hasTrailingDotOrSpaceSegment(trimmed)
  ) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhNorm = normalizePosixRelStrict(trimmed);
  if (!mhNorm) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhCand = path.resolve(realPluginRoot, mhNorm);
  if (isUnsafePlatformPath(mhCand) || hasTrailingDotOrSpaceSegment(mhCand)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhPosix = toPosixPath(path.relative(realPluginRoot, mhCand));
  if (!mhPosix || mhPosix.startsWith('..') || path.isAbsolute(mhPosix)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  return { mhCand, mhPosix };
}

function checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript) {
  const checked = validateMainHookScriptRelPath(realPluginRoot, mainHookScript);
  if (!checked) return null;
  if (hasPathPrefixCaseInsensitive(checked.mhPosix, relFromPlugin)) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return checked;
}

function assertRealMainHookNoOverlap(realBundleRoot, realMh) {
  if (!realMh) return;
  const mhRelBundle = toPosixPath(path.relative(realBundleRoot, realMh));
  if (mhRelBundle === '' || (!mhRelBundle.startsWith('..') && !path.isAbsolute(mhRelBundle))) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
}

function validateMainHookSegmentStat(st, isTerminal) {
  if (st.isSymbolicLink()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  if (isTerminal) {
    if (!st.isFile() || statNlinkExceedsOne(st)) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
    }
  } else if (!st.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
}

function assertRealMainHookConfinedAndNoOverlap(realPluginRoot, realBundleRoot, realMh) {
  if (!realMh) return;
  const mhRelPlugin = toPosixPath(path.relative(realPluginRoot, realMh));
  if (!mhRelPlugin || mhRelPlugin.startsWith('..') || path.isAbsolute(mhRelPlugin)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  assertRealMainHookNoOverlap(realBundleRoot, realMh);
}

function assertPluginRootStat(pluginStat) {
  if (!pluginStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  if (pluginStat.isSymbolicLink() || !pluginStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
}

function assertBundleSegmentPathSafe(walkCur) {
  if (isUnsafePlatformPath(walkCur) || hasTrailingDotOrSpaceSegment(walkCur)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
}

function handleMainHookRealpathMissingError(missingErr) {
  if (missingErr && missingErr.code !== 'ENOENT' && missingErr.code !== 'ENOTDIR') {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE', { cause: missingErr });
  }
}

function resolveValidatedMainHookSync(realPluginRoot, realBundleRoot, mhChecked) {
  if (!mhChecked) return;
  const mhSegs = mhChecked.mhPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < mhSegs.length; i += 1) {
    walkCur = path.join(walkCur, mhSegs[i]);
    assertBundleSegmentPathSafe(walkCur);
    let st;
    try {
      st = lstatSafeNoFollow(walkCur, fs, { bigint: true });
    } catch (lstatErr) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE', { cause: lstatErr });
    }
    if (!st) break;
    validateMainHookSegmentStat(st, i === mhSegs.length - 1);
  }
  let realMh = null;
  try {
    realMh = fs.realpathSync(mhChecked.mhCand);
  } catch (missingErr) {
    handleMainHookRealpathMissingError(missingErr);
  }
  assertRealMainHookConfinedAndNoOverlap(realPluginRoot, realBundleRoot, realMh);
}

async function resolveValidatedMainHookAsync(realPluginRoot, realBundleRoot, mhChecked, fsp) {
  if (!mhChecked) return;
  const mhSegs = mhChecked.mhPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < mhSegs.length; i += 1) {
    walkCur = path.join(walkCur, mhSegs[i]);
    assertBundleSegmentPathSafe(walkCur);
    let st;
    try {
      st = await lstatSafeNoFollowAsync(walkCur, fsp, { bigint: true });
    } catch (lstatErr) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE', { cause: lstatErr });
    }
    if (!st) break;
    validateMainHookSegmentStat(st, i === mhSegs.length - 1);
  }
  let realMh = null;
  try {
    realMh = await fsp.realpath(mhChecked.mhCand);
  } catch (missingErr) {
    handleMainHookRealpathMissingError(missingErr);
  }
  assertRealMainHookConfinedAndNoOverlap(realPluginRoot, realBundleRoot, realMh);
}

function resolveValidatedBundleRoots(pluginRootDir, bundleSpec, mainHookScript) {
  const { rootPosix, entryPosix } = validateBundleRootSpecArgs(pluginRootDir, bundleSpec);
  if (hasUnsafeAncestorDirectory(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  assertPluginRootStat(lstatSafeNoFollow(pluginRootDir, fs, { bigint: true }));
  const realPluginRoot = fs.realpathSync(pluginRootDir);

  const rootSegs = rootPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < rootSegs.length; i += 1) {
    walkCur = path.join(walkCur, rootSegs[i]);
    assertBundleSegmentPathSafe(walkCur);
    assertPluginRootStat(lstatSafeNoFollow(walkCur, fs, { bigint: true }));
  }

  const realBundleRoot = fs.realpathSync(walkCur);
  const relFromPlugin = assertRealBundleRootConfined(realPluginRoot, realBundleRoot);
  const mhChecked = checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript);
  resolveValidatedMainHookSync(realPluginRoot, realBundleRoot, mhChecked);

  const bundleRootStat = lstatSafeNoFollow(realBundleRoot, fs, { bigint: true });
  return { realPluginRoot, realBundleRoot, bundleRootStat, rootPosix, entryPosix };
}

async function resolveValidatedBundleRootsAsync(pluginRootDir, bundleSpec, mainHookScript) {
  const fsp = fs.promises;
  const { rootPosix, entryPosix } = validateBundleRootSpecArgs(pluginRootDir, bundleSpec);
  if (await hasUnsafeAncestorDirectoryAsync(pluginRootDir, { fsPromises: fsp })) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  assertPluginRootStat(await lstatSafeNoFollowAsync(pluginRootDir, fsp, { bigint: true }));
  const realPluginRoot = await fsp.realpath(pluginRootDir);

  const rootSegs = rootPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < rootSegs.length; i += 1) {
    walkCur = path.join(walkCur, rootSegs[i]);
    assertBundleSegmentPathSafe(walkCur);
    assertPluginRootStat(await lstatSafeNoFollowAsync(walkCur, fsp, { bigint: true }));
  }

  const realBundleRoot = await fsp.realpath(walkCur);
  const relFromPlugin = assertRealBundleRootConfined(realPluginRoot, realBundleRoot);
  const mhChecked = checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript);
  await resolveValidatedMainHookAsync(realPluginRoot, realBundleRoot, mhChecked, fsp);

  const bundleRootStat = await lstatSafeNoFollowAsync(realBundleRoot, fsp, { bigint: true });
  return { realPluginRoot, realBundleRoot, bundleRootStat, rootPosix, entryPosix };
}

function assertEntryRelConfined(realBundleRoot, entName, realFull) {
  const relFromRoot = path.relative(realBundleRoot, realFull);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return toPosixPath(relFromRoot);
}

function verifyEntryConfinement(realBundleRoot, entName, entryStat, realFull) {
  const posixRel = assertEntryRelConfined(realBundleRoot, entName, realFull);
  const st = lstatSafeNoFollow(realFull, fs, { bigint: true });
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return { st, posixRel };
}

async function verifyEntryConfinementAsync(realBundleRoot, entName, entryStat, realFull) {
  const posixRel = assertEntryRelConfined(realBundleRoot, entName, realFull);
  const st = await lstatSafeNoFollowAsync(realFull, fs.promises, { bigint: true });
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return { st, posixRel };
}

function prepareSnapshotFileRead(entName, posixRel, st, ctx) {
  if (statNlinkExceedsOne(st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const lowerName = entName.toLowerCase();
  const ext = path.extname(lowerName);
  if (!ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) || TEST_SPEC_FILE_RE.test(lowerName)) {
    return null;
  }
  const lowerPosix = posixRel.toLowerCase();
  if (ctx.seenLowerFiles.has(lowerPosix)) {
    throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
  }
  ctx.seenLowerFiles.add(lowerPosix);
  if (ctx.files.size >= MAX_BUNDLE_FILES) {
    throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
  }
  const remaining = MAX_BUNDLE_TOTAL_BYTES - ctx.totalBytes;
  const maxForFile = Math.min(MAX_SINGLE_FILE_BYTES, remaining);
  if (statSizeExceedsLimit(st, MAX_SINGLE_FILE_BYTES) || statSizeExceedsLimit(st, remaining)) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  return { ext, maxForFile };
}

function commitSnapshotFileBuffer(realFull, entName, posixRel, ext, readRes, ctx) {
  if (!readRes.ok || !readRes.buffer) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const buf = readRes.buffer;
  if (buf.length > MAX_SINGLE_FILE_BYTES || ctx.totalBytes + buf.length > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  if (ext === '.json') {
    parseSafeJson(buf.toString('utf8'));
  }
  ctx.totalBytes += buf.length;
  ctx.files.set(posixRel, { buf, sha256: sha256Hex(buf), realPath: realFull });
}

function readSnapshotBundleFile(realFull, entName, posixRel, st, ctx) {
  const prep = prepareSnapshotFileRead(entName, posixRel, st, ctx);
  if (!prep) return;
  const readRes = readFileBoundedNoFollowSync(realFull, { maxBytes: prep.maxForFile });
  commitSnapshotFileBuffer(realFull, entName, posixRel, prep.ext, readRes, ctx);
}

async function readSnapshotBundleFileAsync(realFull, entName, posixRel, st, ctx) {
  const prep = prepareSnapshotFileRead(entName, posixRel, st, ctx);
  if (!prep) return;
  const readRes = await readFileBoundedNoFollowAsync(realFull, { maxBytes: prep.maxForFile });
  commitSnapshotFileBuffer(realFull, entName, posixRel, prep.ext, readRes, ctx);
}

function createSnapshotWalkContext(bundleRootStat, realBundleRoot) {
  return {
    files: new Map(),
    visitedDirs: new Set([makeCycleKey(bundleRootStat, realBundleRoot)]),
    seenLowerDirs: new Set(),
    seenLowerFiles: new Set(),
    totalBytes: 0,
  };
}

function sortDirentsDeterministic(entries) {
  entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  return entries;
}

function validateSnapshotEntryCandidate(dirPath, ent, realBundleRoot, excludeLowerSet, siblingLower) {
  const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
  if (isExcludedRelDir(relCand, excludeLowerSet)) return null;
  if (!validateSegmentName(ent.name)) throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  const sibLow = ent.name.toLowerCase();
  if (siblingLower.has(sibLow)) throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
  siblingLower.add(sibLow);
  const full = path.join(dirPath, ent.name);
  assertBundleSegmentPathSafe(full);
  if (typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink()) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
  }
  return full;
}

function assertSnapshotEntryStatValid(entName, entryStat) {
  if (!entryStat || entryStat.isSymbolicLink()) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
}

function registerSnapshotDirVisit(ctx, st, realFull, posixRel, entName) {
  const lowDir = posixRel.toLowerCase();
  if (ctx.seenLowerDirs.has(lowDir)) throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
  ctx.seenLowerDirs.add(lowDir);
  const cycKey = makeCycleKey(st, realFull);
  if (ctx.visitedDirs.has(cycKey)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${entName}`);
  if (ctx.visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
  ctx.visitedDirs.add(cycKey);
}

function finalizeSnapshotResult(realPluginRoot, realBundleRoot, entryPosix, bundleSpec, ctx) {
  if (!ctx.files.has(entryPosix)) {
    throw new Error(CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND);
  }
  const bundleSha256 = computeRendererBundleSha256(ctx.files, bundleSpec.format, entryPosix);
  return {
    realPluginRoot,
    realBundleRoot,
    entryKey: entryPosix,
    format: RENDERER_BUNDLE_FORMATS.CJS,
    files: ctx.files,
    fileCount: ctx.files.size,
    totalBytes: ctx.totalBytes,
    bundleSha256,
  };
}

/**
 * Reads a modular CJS renderer bundle ONCE into memory with Zero-TOCTOU & cross-OS invariants.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {{ realPluginRoot: string, realBundleRoot: string, entryKey: string, format: 'cjs', files: Map<string, { buf: Buffer, sha256: string, realPath: string }>, fileCount: number, totalBytes: number, bundleSha256: string }}
 */
function snapshotRendererBundleInMemory(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const { realPluginRoot, realBundleRoot, bundleRootStat, entryPosix } = resolveValidatedBundleRoots(
    pluginRootDir,
    bundleSpec,
    mainHookScript
  );
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const ctx = createSnapshotWalkContext(bundleRootStat, realBundleRoot);

  function walk(dirPath) {
    const entries = sortDirentsDeterministic(fs.readdirSync(dirPath, { withFileTypes: true }));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const full = validateSnapshotEntryCandidate(dirPath, ent, realBundleRoot, excludeLowerSet, siblingLower);
      if (!full) continue;
      const entryStat = lstatSafeNoFollow(full, fs, { bigint: true });
      assertSnapshotEntryStatValid(ent.name, entryStat);
      const realFull = fs.realpathSync(full);
      const { st, posixRel } = verifyEntryConfinement(realBundleRoot, ent.name, entryStat, realFull);
      if (st.isDirectory()) {
        registerSnapshotDirVisit(ctx, st, realFull, posixRel, ent.name);
        walk(realFull);
      } else if (st.isFile()) {
        readSnapshotBundleFile(realFull, ent.name, posixRel, st, ctx);
      } else {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
    }
  }

  walk(realBundleRoot);
  return finalizeSnapshotResult(realPluginRoot, realBundleRoot, entryPosix, bundleSpec, ctx);
}

/**
 * Asynchronously reads a modular CJS renderer bundle ONCE into memory via `node:fs/promises`
 * with the exact same Zero-TOCTOU & cross-OS invariants as {@link snapshotRendererBundleInMemory}.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {Promise<{ realPluginRoot: string, realBundleRoot: string, entryKey: string, format: 'cjs', files: Map<string, { buf: Buffer, sha256: string, realPath: string }>, fileCount: number, totalBytes: number, bundleSha256: string }>}
 */
async function snapshotRendererBundleInMemoryAsync(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const fsp = fs.promises;
  const { realPluginRoot, realBundleRoot, bundleRootStat, entryPosix } = await resolveValidatedBundleRootsAsync(
    pluginRootDir,
    bundleSpec,
    mainHookScript
  );
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const ctx = createSnapshotWalkContext(bundleRootStat, realBundleRoot);

  async function walkAsync(dirPath) {
    const entries = sortDirentsDeterministic(await fsp.readdir(dirPath, { withFileTypes: true }));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const full = validateSnapshotEntryCandidate(dirPath, ent, realBundleRoot, excludeLowerSet, siblingLower);
      if (!full) continue;
      const entryStat = await lstatSafeNoFollowAsync(full, fsp, { bigint: true });
      assertSnapshotEntryStatValid(ent.name, entryStat);
      const realFull = await fsp.realpath(full);
      const { st, posixRel } = await verifyEntryConfinementAsync(realBundleRoot, ent.name, entryStat, realFull);
      if (st.isDirectory()) {
        registerSnapshotDirVisit(ctx, st, realFull, posixRel, ent.name);
        await walkAsync(realFull);
      } else if (st.isFile()) {
        await readSnapshotBundleFileAsync(realFull, ent.name, posixRel, st, ctx);
      } else {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
    }
  }

  await walkAsync(realBundleRoot);
  return finalizeSnapshotResult(realPluginRoot, realBundleRoot, entryPosix, bundleSpec, ctx);
}

function createStatVectorState(bundleSpec, realBundleRoot, bundleRootStat) {
  return {
    excludeLowerSet: buildExcludeSet(bundleSpec),
    visitedDirs: new Set([makeCycleKey(bundleRootStat, realBundleRoot)]),
    seenLowerDirs: new Set(),
    seenLowerFiles: new Set(),
    fileSigs: [],
    dirCount: 1,
    anomaly: false,
  };
}

function prepareStatVectorEntry(dirPath, ent, realBundleRoot, state, siblingLower) {
  const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
  if (isExcludedRelDir(relCand, state.excludeLowerSet)) return { action: 'skip', full: null };
  if (!validateSegmentName(ent.name)) {
    state.anomaly = true;
    return { action: 'stop', full: null };
  }
  const sibLow = ent.name.toLowerCase();
  if (siblingLower.has(sibLow)) {
    state.anomaly = true;
    return { action: 'stop', full: null };
  }
  siblingLower.add(sibLow);
  const full = path.join(dirPath, ent.name);
  if (
    isUnsafePlatformPath(full) ||
    hasTrailingDotOrSpaceSegment(full) ||
    (typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink())
  ) {
    state.anomaly = true;
    return { action: 'stop', full: null };
  }
  return { action: 'ok', full };
}

function recordStatVectorDir(state, st, realFull, posixRel) {
  const lowDir = posixRel.toLowerCase();
  if (state.seenLowerDirs.has(lowDir)) {
    state.anomaly = true;
    return false;
  }
  state.seenLowerDirs.add(lowDir);
  const cycKey = makeCycleKey(st, realFull);
  if (state.visitedDirs.has(cycKey) || state.visitedDirs.size >= MAX_BUNDLE_DIRS) {
    state.anomaly = true;
    return false;
  }
  state.visitedDirs.add(cycKey);
  state.dirCount += 1;
  return true;
}

function recordStatVectorFile(state, entName, st, posixRel) {
  if (statNlinkExceedsOne(st)) {
    state.anomaly = true;
    return false;
  }
  const lowerName = entName.toLowerCase();
  const ext = path.extname(lowerName);
  if (ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) && !TEST_SPEC_FILE_RE.test(lowerName)) {
    const lowFile = posixRel.toLowerCase();
    if (state.fileSigs.length >= MAX_BUNDLE_FILES || state.seenLowerFiles.has(lowFile)) {
      state.anomaly = true;
      return false;
    }
    state.seenLowerFiles.add(lowFile);
    state.fileSigs.push(`${posixRel}\0${st.dev}:${st.ino}:${st.nlink}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
  }
  return true;
}

function finalizeStatVector(state, realBundleRoot, bundleSpec, entryPosix) {
  if (state.anomaly) return null;
  state.fileSigs.sort((a, b) => (a < b ? -1 : Number(a > b)));
  const sortedExcludes = Array.from(state.excludeLowerSet).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const statVector = `${state.fileSigs.length}|${state.dirCount}|${state.fileSigs.join('\n')}`;
  const cacheKey = `${realBundleRoot}\0${bundleSpec.format}\0${entryPosix}\0${sortedExcludes.join('\0')}\0${statVector}`;
  return { cacheKey, statVector, realBundleRoot };
}

/**
 * Computes a fail-closed composite stat vector for non-security cache validation.
 * Returns `null` on ANY symlink, hardlink (including non-JS files), cycle, realpath confinement
 * breach, mainHook overlap, limit, case/NFC, or path anomaly to force uncached fail-closed snapshot evaluation.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {{ cacheKey: string, statVector: string, realBundleRoot: string } | null}
 */
function computeBundleStatVector(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  let rootInfo;
  try {
    rootInfo = resolveValidatedBundleRoots(pluginRootDir, bundleSpec, mainHookScript);
  } catch (_err) {
    return null;
  }
  const { realBundleRoot, bundleRootStat, entryPosix } = rootInfo;
  const state = createStatVectorState(bundleSpec, realBundleRoot, bundleRootStat);

  function walkStat(dirPath) {
    if (state.anomaly) return;
    let entries;
    try {
      entries = sortDirentsDeterministic(fs.readdirSync(dirPath, { withFileTypes: true }));
    } catch (_err) {
      state.anomaly = true;
      return;
    }
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      if (state.anomaly) return;
      const ent = entries[i];
      const prep = prepareStatVectorEntry(dirPath, ent, realBundleRoot, state, siblingLower);
      if (prep.action === 'skip') continue;
      if (prep.action === 'stop') return;
      let entryStat;
      try {
        entryStat = lstatSafeNoFollow(prep.full, fs, { bigint: true });
      } catch (_stErr) {
        state.anomaly = true;
        return;
      }
      if (!entryStat || entryStat.isSymbolicLink()) {
        state.anomaly = true;
        return;
      }
      let realFull;
      let st;
      let posixRel;
      try {
        realFull = fs.realpathSync(prep.full);
        ({ st, posixRel } = verifyEntryConfinement(realBundleRoot, ent.name, entryStat, realFull));
      } catch (_rpErr) {
        state.anomaly = true;
        return;
      }
      if (st.isDirectory()) {
        if (!recordStatVectorDir(state, st, realFull, posixRel)) return;
        walkStat(realFull);
      } else if (st.isFile()) {
        if (!recordStatVectorFile(state, ent.name, st, posixRel)) return;
      } else {
        state.anomaly = true;
        return;
      }
    }
  }

  walkStat(realBundleRoot);
  return finalizeStatVector(state, realBundleRoot, bundleSpec, entryPosix);
}

/**
 * Asynchronously computes a fail-closed composite stat vector for non-security cache validation
 * using non-blocking `fs.promises` I/O.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {Promise<{ cacheKey: string, statVector: string, realBundleRoot: string } | null>}
 */
async function computeBundleStatVectorAsync(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const fsp = fs.promises;
  let rootInfo;
  try {
    rootInfo = await resolveValidatedBundleRootsAsync(pluginRootDir, bundleSpec, mainHookScript);
  } catch (_err) {
    return null;
  }
  const { realBundleRoot, bundleRootStat, entryPosix } = rootInfo;
  const state = createStatVectorState(bundleSpec, realBundleRoot, bundleRootStat);

  async function walkStatAsync(dirPath) {
    if (state.anomaly) return;
    let entries;
    try {
      entries = sortDirentsDeterministic(await fsp.readdir(dirPath, { withFileTypes: true }));
    } catch (_err) {
      state.anomaly = true;
      return;
    }
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      if (state.anomaly) return;
      const ent = entries[i];
      const prep = prepareStatVectorEntry(dirPath, ent, realBundleRoot, state, siblingLower);
      if (prep.action === 'skip') continue;
      if (prep.action === 'stop') return;
      let entryStat;
      try {
        entryStat = await lstatSafeNoFollowAsync(prep.full, fsp, { bigint: true });
      } catch (_stErr) {
        state.anomaly = true;
        return;
      }
      if (!entryStat || entryStat.isSymbolicLink()) {
        state.anomaly = true;
        return;
      }
      let realFull;
      let st;
      let posixRel;
      try {
        realFull = await fsp.realpath(prep.full);
        ({ st, posixRel } = await verifyEntryConfinementAsync(realBundleRoot, ent.name, entryStat, realFull));
      } catch (_rpErr) {
        state.anomaly = true;
        return;
      }
      if (st.isDirectory()) {
        if (!recordStatVectorDir(state, st, realFull, posixRel)) return;
        await walkStatAsync(realFull);
      } else if (st.isFile()) {
        if (!recordStatVectorFile(state, ent.name, st, posixRel)) return;
      } else {
        state.anomaly = true;
        return;
      }
    }
  }

  await walkStatAsync(realBundleRoot);
  return finalizeStatVector(state, realBundleRoot, bundleSpec, entryPosix);
}

module.exports = {
  ALLOWED_RENDERER_BUNDLE_EXTS,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_DIRS,
  MAX_SINGLE_FILE_BYTES,
  MAX_BUNDLE_TOTAL_BYTES,
  sha256Hex,
  validateMainHookScriptRelPath,
  extractSnapshotErrorReason,
  computeRendererBundleSha256,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
};

  }
  };
  const __cache = Object.create(null);
  function __req(id) {
    if (__allowedBuiltins.has(id)) return __hostReq(id);
    const key = id.endsWith('.js') || id.endsWith('.json') || id.endsWith('.cjs') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new Error('ERR_SDK_DIST_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  module.exports = __req("./renderer-bundle-snapshot.js");
})();
