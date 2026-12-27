'use strict';
// Auto-generated @extenra/sdk standalone manifest-validator bundle (zero external dependencies).
(function() {
  const __mods = {
  "../../schemas/addon-manifest.v4.schema.json": function(module) {
    module.exports = {"$schema":"http://json-schema.org/draft-07/schema#","$id":"https://github.com/jaeseongs95/extenra/schemas/addon-manifest.v4.schema.json","title":"AddonManifest.v4","description":"Declarative v4 modular multi-file renderer bundle contract with AddonContextV3 (apiVersion: 3), ISP capability permissions, dual-key net allowlists, service bus ACLs, and 3-Tier host UI.","type":"object","additionalProperties":false,"required":["schemaVersion","pluginId","displayName","version","capabilities","entry"],"properties":{"$schema":{"type":"string","maxLength":512},"schemaVersion":{"const":4},"apiVersion":{"const":3},"pluginId":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"},"displayName":{"type":"string","minLength":1,"maxLength":120},"description":{"type":"string","maxLength":512},"version":{"type":"string","maxLength":256,"pattern":"^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$"},"trustLevel":{"type":"string","enum":["trusted","restricted"],"description":"Declarative trust level. Privileged capabilities still require host trust-policy.json SHA-256 pinning at runtime."},"compatibility":{"type":"object","additionalProperties":false,"properties":{"hostProfile":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"},"hostProfiles":{"type":"array","minItems":1,"maxItems":16,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"}},"excludeHostProfiles":{"type":"array","maxItems":16,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"}},"surfaces":{"type":"array","minItems":1,"maxItems":4,"uniqueItems":true,"items":{"type":"string","enum":["desktop","remote-web"]}},"minHostVersion":{"type":"string","maxLength":256,"pattern":"^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$"}}},"capabilities":{"type":"array","minItems":1,"maxItems":8,"uniqueItems":true,"items":{"type":"string","enum":["renderer","mainHook"]}},"entry":{"type":"object","additionalProperties":false,"properties":{"rendererBundle":{"oneOf":[{"type":"null"},{"type":"object","additionalProperties":false,"required":["rootDir","entryFile","format"],"properties":{"rootDir":{"type":"string","minLength":1,"maxLength":128},"entryFile":{"type":"string","minLength":1,"maxLength":256},"format":{"const":"cjs"},"excludeDirs":{"type":"array","maxItems":16,"uniqueItems":true,"items":{"type":"string","minLength":1,"maxLength":128}}}}]},"mainHookScript":{"type":["string","null"],"minLength":1,"maxLength":256}}},"integrity":{"type":"object","additionalProperties":false,"properties":{"rendererBundleSha256":{"type":["string","null"],"pattern":"^[a-f0-9]{64}$"},"mainHookBundleSha256":{"type":["string","null"],"pattern":"^[a-f0-9]{64}$"}}},"permissions":{"type":"object","additionalProperties":false,"properties":{"ui":{"type":"object","additionalProperties":false,"properties":{"toasts":{"type":"boolean"},"dialogs":{"type":"boolean"},"overlays":{"type":"boolean"},"commands":{"type":"boolean"},"statusItems":{"type":"boolean"},"sectionActions":{"type":"boolean"},"settingsPages":{"type":"boolean"},"canvas":{"type":"boolean"}}},"storage":{"type":"object","additionalProperties":false,"properties":{"maxBytes":{"type":"integer","minimum":1024,"maximum":262144},"namespace":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"}}},"secrets":{"type":"object","additionalProperties":false,"properties":{"maxKeys":{"type":"integer","minimum":1,"maximum":64},"maxBytes":{"type":"integer","minimum":1024,"maximum":65536},"allowRead":{"type":"boolean"}}},"events":{"type":"object","additionalProperties":false,"properties":{"subscribe":{"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._:-]{1,95}$"}},"emit":{"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._:-]{1,95}$"}}}},"services":{"type":"object","additionalProperties":false,"properties":{"provide":{"type":"array","maxItems":16,"items":{"type":"object","additionalProperties":false,"required":["name"],"properties":{"name":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}\\.[a-z0-9][a-z0-9._-]{1,63}$"},"allowedCallers":{"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","pattern":"^(\\*|[a-z0-9][a-z0-9._-]{1,63})$"}}}}},"consume":{"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}\\.[a-z0-9][a-z0-9._-]{1,63}$"}}}},"net":{"type":"object","additionalProperties":false,"properties":{"httpsHosts":{"type":"array","maxItems":32,"uniqueItems":true,"items":{"type":"string","minLength":4,"maxLength":253}},"userApprovedHttps":{"type":"boolean"},"localLoopback":{"type":"array","maxItems":16,"uniqueItems":true,"items":{"oneOf":[{"type":"integer","minimum":1024,"maximum":65535},{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"}]}}}},"dom":{"type":"object","additionalProperties":false,"properties":{"documentTransform":{"type":"boolean"},"anchors":{"type":"array","maxItems":16,"uniqueItems":true,"items":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{0,63}$"}}}},"configBridge":{"type":"object","additionalProperties":false,"required":["scopes"],"properties":{"scopes":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","additionalProperties":false,"required":["scopeId","access"],"properties":{"scopeId":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,31}:[a-z0-9][a-z0-9._-]{1,63}$"},"access":{"type":"string","enum":["ro","rw"]},"maxBytes":{"type":"integer","minimum":1024,"maximum":262144}}}}}}}},"uiSlots":{"type":"array","maxItems":16,"items":{"type":"object","additionalProperties":false,"required":["slot","slotId"],"properties":{"slot":{"type":"string","enum":["title-bar","sidebar","overview-pane","status-bar","composer-toolbar","settings-pane","page-section","aux-pane","modal","overlay","theme","document-transform","custom"]},"slotId":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,95}$"},"anchor":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{0,63}$"},"exclusive":{"type":"boolean"},"scope":{"type":"string","enum":["addon-owned-slot","native-host-only"]},"shadow":{"type":"boolean"}}}},"isolation":{"type":"object","additionalProperties":false,"properties":{"noTranslate":{"type":"boolean"},"i18nSelfManaged":{"type":"boolean"},"respectsNoTranslate":{"type":"boolean"},"storageNamespace":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}$"},"ipcChannelPrefix":{"type":"string","pattern":"^[a-z0-9][a-z0-9._:-]{1,63}$"}}},"settingsBridge":{"type":"object","additionalProperties":false,"required":["fileName"],"properties":{"fileName":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,63}\\.json$"},"maxBytes":{"type":"integer","minimum":1024,"maximum":262144},"rejectSecrets":{"type":"boolean","default":true,"description":"Reject plaintext secret-like keys or values in settings files (default: true; set explicitly to false only for intentional opt-out)."}}},"configBridge":{"type":"object","additionalProperties":false,"required":["scopes"],"properties":{"scopes":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object","additionalProperties":false,"required":["scopeId","access"],"properties":{"scopeId":{"type":"string","pattern":"^[a-z0-9][a-z0-9._-]{1,31}:[a-z0-9][a-z0-9._-]{1,63}$"},"access":{"type":"string","enum":["ro","rw"]},"maxBytes":{"type":"integer","minimum":1024,"maximum":262144}}}}}},"update":{"type":"object","additionalProperties":false,"properties":{"github":{"type":"string","pattern":"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$"},"assetName":{"type":"string","minLength":1,"maxLength":128},"checksumAsset":{"type":"string","minLength":1,"maxLength":128},"channel":{"type":"string","enum":["stable","prerelease"]}}},"loadOrder":{"type":"integer","minimum":0,"maximum":1000}}};
  },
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
  "./json-schema-validator.js": function(module, exports, require) {
'use strict';

/**
 * Minimal, zero-dependency JSON Schema Draft-07 subset validator for AddonManifest.v4.
 *
 * Pure JavaScript with ZERO Node.js built-ins, ZERO external packages, and ZERO vendor literals.
 * Supports all validation keywords used by `schemas/addon-manifest.v4.schema.json`:
 *   type, const, enum, pattern, minLength, maxLength, minimum, maximum,
 *   items, minItems, maxItems, uniqueItems, required, properties, additionalProperties, oneOf.
 */

/**
 * Checks whether plain object.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function escapeJsonPointer(segment) {
  return String(segment).replaceAll('~', '~0').replaceAll('/', '~1');
}

function appendPointer(basePath, segment) {
  return `${basePath}/${escapeJsonPointer(segment)}`;
}

const MAX_SCHEMA_VALUE_DEPTH = 64;
const MAX_UNIQUE_ITEM_VISITS = 10000;

function hasPairSeen(seenPairs, a, b) {
  const inner = seenPairs.get(a);
  return Boolean(inner && inner.has(b));
}

function recordPairSeen(seenPairs, a, b) {
  let inner = seenPairs.get(a);
  if (!inner) {
    inner = new Set();
    seenPairs.set(a, inner);
  }
  inner.add(b);
}

function deepEqualArrays(a, b, seenPairs, depth) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!deepEqual(a[i], b[i], seenPairs, depth + 1)) return false;
  }
  return true;
}

function deepEqualObjects(a, b, seenPairs, depth) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k], seenPairs, depth + 1)) return false;
  }
  return true;
}

/**
 * Performs cycle- and depth-bounded structural deep equality comparison across primitives, arrays, and plain objects.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @param {Map<object, Set<object>>} [seenPairs]
 * @param {number} [depth=0]
 * @returns {boolean}
 */
function deepEqual(a, b, seenPairs, depth = 0) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a !== 'object') return false;
  if (depth >= MAX_SCHEMA_VALUE_DEPTH) return false;
  const activePairs = seenPairs || new Map();
  if (hasPairSeen(activePairs, a, b)) return true;
  recordPairSeen(activePairs, a, b);
  return Array.isArray(a)
    ? deepEqualArrays(a, b, activePairs, depth)
    : deepEqualObjects(a, b, activePairs, depth);
}

function matchesSingleType(value, expectedType) {
  switch (expectedType) {
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'null':
      return value === null;
    default:
      return false;
  }
}

function matchesSchemaType(value, typeSpec) {
  if (Array.isArray(typeSpec)) {
    return typeSpec.some((t) => matchesSingleType(value, t));
  }
  return matchesSingleType(value, typeSpec);
}

function pushError(errors, instancePath, keyword, message) {
  errors.push({ instancePath, keyword, message });
}

function optionalNumber(val) {
  return typeof val === 'number' ? val : null;
}

function optionalString(val) {
  return typeof val === 'string' ? val : null;
}

function prepareProperties(rawProps) {
  if (!isPlainObject(rawProps)) return null;
  const compiled = Object.create(null);
  for (const key of Object.keys(rawProps)) {
    compiled[key] = prepareNode(rawProps[key]);
  }
  return compiled;
}

function prepareAdditionalProperties(rawAdditional) {
  if (rawAdditional === false) return false;
  if (isPlainObject(rawAdditional)) return prepareNode(rawAdditional);
  return undefined;
}

function prepareNode(rawSchema) {
  if (!isPlainObject(rawSchema)) {
    throw new TypeError('ERR_INVALID_JSON_SCHEMA');
  }
  const patternSource = optionalString(rawSchema.pattern);
  return {
    type: rawSchema.type,
    hasConst: Object.hasOwn(rawSchema, 'const'),
    constVal: rawSchema.const,
    enumVals: Array.isArray(rawSchema.enum) ? rawSchema.enum : null,
    pattern: patternSource === null ? null : new RegExp(patternSource, 'u'),
    patternSource,
    minLength: optionalNumber(rawSchema.minLength),
    maxLength: optionalNumber(rawSchema.maxLength),
    minimum: optionalNumber(rawSchema.minimum),
    maximum: optionalNumber(rawSchema.maximum),
    minItems: optionalNumber(rawSchema.minItems),
    maxItems: optionalNumber(rawSchema.maxItems),
    uniqueItems: rawSchema.uniqueItems === true,
    items: isPlainObject(rawSchema.items) ? prepareNode(rawSchema.items) : null,
    required: Array.isArray(rawSchema.required) ? rawSchema.required : null,
    properties: prepareProperties(rawSchema.properties),
    additionalProperties: prepareAdditionalProperties(rawSchema.additionalProperties),
    oneOf: Array.isArray(rawSchema.oneOf) ? rawSchema.oneOf.map(prepareNode) : null,
  };
}

function countUnicodeCodePoints(str) {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      }
    }
    count += 1;
  }
  return count;
}

function validateStringKeywords(node, data, instancePath, errors) {
  if (node.minLength !== null || node.maxLength !== null) {
    const codePointLen = countUnicodeCodePoints(data);
    if (node.minLength !== null && codePointLen < node.minLength) {
      pushError(errors, instancePath, 'minLength', `must NOT have fewer than ${node.minLength} characters`);
    }
    if (node.maxLength !== null && codePointLen > node.maxLength) {
      pushError(errors, instancePath, 'maxLength', `must NOT have more than ${node.maxLength} characters`);
    }
  }
  if (node.pattern && !node.pattern.test(data)) {
    pushError(errors, instancePath, 'pattern', `must match pattern "${node.patternSource}"`);
  }
}

function validateNumberKeywords(node, data, instancePath, errors) {
  if (node.minimum !== null && data < node.minimum) {
    pushError(errors, instancePath, 'minimum', `must be >= ${node.minimum}`);
  }
  if (node.maximum !== null && data > node.maximum) {
    pushError(errors, instancePath, 'maximum', `must be <= ${node.maximum}`);
  }
}

function internCanonicalKey(rawKey, budget) {
  const existing = budget.internTable.get(rawKey);
  if (existing !== undefined) return existing;
  const id = `c:${budget.nextId}`;
  budget.nextId += 1;
  budget.internTable.set(rawKey, id);
  return id;
}

function canonicalPrimitiveKey(val, budget) {
  if (val === null) return 'n:null';
  const t = typeof val;
  if (t === 'string') return internCanonicalKey(`s:${val}`, budget);
  if (t === 'number') return `d:${Object.is(val, -0) ? '0' : String(val)}`;
  if (t === 'boolean') return val ? 'b:1' : 'b:0';
  if (t === 'undefined') return 'u:';
  return t === 'object' ? null : `x:${t}`;
}

function canonicalContainerKey(val, seen, depth, budget, memo) {
  if (Array.isArray(val)) {
    const parts = [];
    for (let i = 0; i < val.length; i += 1) {
      parts.push(canonicalItemKey(val[i], seen, depth + 1, budget, memo));
      if (budget.overflow) return '~budget';
      if (budget.sawCycle) return '~cycle';
      if (budget.sawDepth) return '~depth';
    }
    return `a:${val.length}:${parts.join(',')}]`;
  }
  const keys = Object.keys(val).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const parts = [];
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const childKey = canonicalItemKey(val[k], seen, depth + 1, budget, memo);
    if (budget.overflow) return '~budget';
    if (budget.sawCycle) return '~cycle';
    if (budget.sawDepth) return '~depth';
    parts.push(`${JSON.stringify(k)}=${childKey}`);
  }
  return `o:${keys.length}:${parts.join(',')}}`;
}

function canonicalItemKey(val, seen, depth, budget, memo) {
  const prim = canonicalPrimitiveKey(val, budget);
  if (prim !== null) return prim;
  budget.visits += 1;
  if (budget.visits > MAX_UNIQUE_ITEM_VISITS) {
    budget.overflow = true;
    return '~budget';
  }
  if (depth >= MAX_SCHEMA_VALUE_DEPTH) {
    budget.sawDepth = true;
    return '~depth';
  }
  if (seen.has(val)) {
    budget.sawCycle = true;
    return '~cycle';
  }
  if (memo.has(val)) return memo.get(val);
  seen.add(val);
  const prevSawCycle = budget.sawCycle;
  const prevSawDepth = budget.sawDepth;
  budget.sawCycle = false;
  budget.sawDepth = false;
  try {
    const rawKey = canonicalContainerKey(val, seen, depth, budget, memo);
    const unstable = budget.sawCycle || budget.sawDepth || budget.overflow;
    const key = unstable ? rawKey : internCanonicalKey(rawKey, budget);
    if (!unstable) {
      memo.set(val, key);
    }
    budget.sawCycle = prevSawCycle || budget.sawCycle;
    budget.sawDepth = prevSawDepth || budget.sawDepth;
    return key;
  } finally {
    seen.delete(val);
  }
}

function registerComplexDuplicateCheck(item, seenComplexBuckets, budget, memo) {
  const bucketKey = canonicalItemKey(item, new Set(), 0, budget, memo);
  if (budget.overflow || budget.sawDepth) return 'overflow';
  const bucket = seenComplexBuckets.get(bucketKey);
  if (!bucket) {
    seenComplexBuckets.set(bucketKey, [item]);
    return false;
  }
  for (let j = 0; j < bucket.length; j += 1) {
    if (deepEqual(bucket[j], item)) return true;
  }
  bucket.push(item);
  return false;
}

function hasDuplicateItems(arr) {
  // Fast-path sparse arrays with >= 2 holes: multiple missing slots represent duplicate undefined values.
  if (arr.length >= 2 && Object.keys(arr).length < arr.length - 1) return true;
  const seenPrimitives = new Set();
  const seenComplexBuckets = new Map();
  const budget = {
    visits: 0,
    overflow: false,
    sawCycle: false,
    sawDepth: false,
    internTable: new Map(),
    nextId: 0,
  };
  const memo = new Map();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (item === null || (typeof item !== 'object' && typeof item !== 'function')) {
      const primKey = item === null ? 'n:null' : `${typeof item}:${Object.is(item, -0) ? '0' : String(item)}`;
      if (seenPrimitives.has(primKey)) return true;
      seenPrimitives.add(primKey);
    } else {
      const complexRes = registerComplexDuplicateCheck(item, seenComplexBuckets, budget, memo);
      if (complexRes) return complexRes;
      if (budget.overflow) return 'overflow';
    }
  }
  return false;
}

function validateArrayKeywords(node, data, instancePath, errors, seenObjects, depth) {
  if (node.minItems !== null && data.length < node.minItems) {
    pushError(errors, instancePath, 'minItems', `must NOT have fewer than ${node.minItems} items`);
  }
  const exceedsMaxItems = node.maxItems !== null && data.length > node.maxItems;
  if (exceedsMaxItems) {
    pushError(errors, instancePath, 'maxItems', `must NOT have more than ${node.maxItems} items`);
  }
  if (node.items && !exceedsMaxItems) {
    for (let i = 0; i < data.length; i += 1) {
      validateNode(node.items, data[i], appendPointer(instancePath, i), errors, seenObjects, depth + 1);
    }
  }
  if (node.uniqueItems && (!exceedsMaxItems || data.length <= 256)) {
    const dupRes = hasDuplicateItems(data);
    if (dupRes === 'overflow') {
      pushError(errors, instancePath, 'uniqueItems', 'must not contain excessively complex values');
    } else if (dupRes) {
      pushError(errors, instancePath, 'uniqueItems', 'must NOT have duplicate items');
    }
  }
}

function validateRequiredProps(required, data, instancePath, errors) {
  for (const reqKey of required) {
    if (!Object.hasOwn(data, reqKey) || data[reqKey] === undefined) {
      pushError(errors, instancePath, 'required', `must have required property '${reqKey}'`);
    }
  }
}

function validateKnownProps(props, data, instancePath, errors, seenObjects, depth) {
  for (const key of Object.keys(props)) {
    if (Object.hasOwn(data, key) && data[key] !== undefined) {
      validateNode(props[key], data[key], appendPointer(instancePath, key), errors, seenObjects, depth + 1);
    }
  }
}

function validateAdditionalProps(additionalSchema, props, data, instancePath, errors, seenObjects, depth) {
  for (const key of Object.keys(data)) {
    if (props && Object.hasOwn(props, key)) continue;
    if (additionalSchema === false) {
      pushError(errors, instancePath, 'additionalProperties', `must NOT have additional properties (${key})`);
    } else {
      validateNode(additionalSchema, data[key], appendPointer(instancePath, key), errors, seenObjects, depth + 1);
    }
  }
}

function validateObjectKeywords(node, data, instancePath, errors, seenObjects, depth) {
  if (node.required) {
    validateRequiredProps(node.required, data, instancePath, errors);
  }
  if (node.properties) {
    validateKnownProps(node.properties, data, instancePath, errors, seenObjects, depth);
  }
  if (node.additionalProperties !== undefined) {
    validateAdditionalProps(node.additionalProperties, node.properties, data, instancePath, errors, seenObjects, depth);
  }
}

function validateOneOf(branches, data, instancePath, errors, seenObjects, depth) {
  let matches = 0;
  for (const branch of branches) {
    const branchErrors = [];
    // Pass a shallow clone of seenObjects without current `data` so oneOf checks the same node cleanly.
    const branchSeen = new Set(seenObjects);
    branchSeen.delete(data);
    validateNode(branch, data, instancePath, branchErrors, branchSeen, depth);
    if (branchErrors.length === 0) {
      matches += 1;
    }
  }
  if (matches !== 1) {
    pushError(errors, instancePath, 'oneOf', 'must match exactly one schema in oneOf');
  }
}

function validateByRuntimeType(node, data, instancePath, errors, seenObjects, depth) {
  if (typeof data === 'string') {
    validateStringKeywords(node, data, instancePath, errors);
  } else if (typeof data === 'number' && Number.isFinite(data)) {
    validateNumberKeywords(node, data, instancePath, errors);
  } else if (Array.isArray(data)) {
    validateArrayKeywords(node, data, instancePath, errors, seenObjects, depth);
  } else if (isPlainObject(data)) {
    validateObjectKeywords(node, data, instancePath, errors, seenObjects, depth);
  }
}

function validateNode(node, data, instancePath, errors, seenObjects = new Set(), depth = 0) {
  if (data !== null && typeof data === 'object') {
    if (depth >= MAX_SCHEMA_VALUE_DEPTH || seenObjects.has(data)) {
      pushError(errors, instancePath, 'type', 'must not contain circular or excessively nested values');
      return;
    }
    seenObjects.add(data);
  }
  try {
    if (node.type !== undefined && !matchesSchemaType(data, node.type)) {
      const label = Array.isArray(node.type) ? node.type.join(',') : node.type;
      pushError(errors, instancePath, 'type', `must be ${label}`);
    }
    if (node.hasConst && !deepEqual(data, node.constVal)) {
      pushError(errors, instancePath, 'const', 'must be equal to constant');
    }
    if (node.enumVals && !node.enumVals.some((item) => deepEqual(data, item))) {
      pushError(errors, instancePath, 'enum', 'must be equal to one of the allowed values');
    }
    validateByRuntimeType(node, data, instancePath, errors, seenObjects, depth);
    if (node.oneOf) {
      validateOneOf(node.oneOf, data, instancePath, errors, seenObjects, depth);
    }
  } finally {
    if (data !== null && typeof data === 'object') {
      seenObjects.delete(data);
    }
  }
}

/**
 * Compiles a JSON Schema object into a reusable zero-dependency validator function.
 *
 * @param {Record<string, unknown>} rawSchema
 * @returns {((data: unknown) => boolean) & { errors: Array<{ instancePath: string, keyword: string, message: string }> | null }}
 */
function compileSchemaValidator(rawSchema) {
  const root = prepareNode(rawSchema);
  function validate(data) {
    const errors = [];
    validateNode(root, data, '', errors);
    validate.errors = errors.length === 0 ? null : errors;
    return errors.length === 0;
  }
  validate.errors = null;
  return validate;
}

module.exports = {
  compileSchemaValidator,
  deepEqual,
};

  },
  "./fs-port.js": function(module, exports, require) {
'use strict';

/**
 * Runtime-neutral FileSystem & Path Port (SOLID DIP / ISP).
 *
 * Allows `src/core/manifest-validator.js` to enforce directory & symlink confinement
 * without directly importing `node:fs` or `node:path`.
 */

const FILE_SYSTEM_PORT_METHODS = Object.freeze([
  'existsSync',
  'isFileSync',
  'isDirectorySync',
  'isSymbolicLinkSync',
  'realpathSync',
  'resolve',
  'normalize',
  'relative',
  'isAbsolute',
  'join',
]);

/**
 * @typedef {object} FileSystemPort
 * @property {(p: string) => boolean} existsSync
 * @property {(p: string) => boolean} isFileSync
 * @property {(p: string) => boolean} isDirectorySync
 * @property {(p: string) => boolean} isSymbolicLinkSync
 * @property {(p: string) => string} realpathSync
 * @property {(p: string) => Promise<boolean>} [existsAsync]
 * @property {(p: string) => Promise<boolean>} [isFileAsync]
 * @property {(p: string) => Promise<boolean>} [isDirectoryAsync]
 * @property {(p: string) => Promise<boolean>} [isSymbolicLinkAsync]
 * @property {(p: string) => Promise<string>} [realpathAsync]
 * @property {(...paths: string[]) => string} resolve
 * @property {(p: string) => string} normalize
 * @property {(from: string, to: string) => string} relative
 * @property {(p: string) => boolean} isAbsolute
 * @property {(...paths: string[]) => string} join
 * @property {string} sep
 */

/**
 * Validates that an injected filesystem adapter satisfies the {@link FileSystemPort} contract.
 *
 * @param {FileSystemPort} port
 * @returns {FileSystemPort}
 */
function assertFileSystemPort(port) {
  if (!port || typeof port !== 'object') {
    throw new Error('ERR_FS_PORT:INVALID_PORT');
  }
  for (const method of FILE_SYSTEM_PORT_METHODS) {
    if (typeof port[method] !== 'function') {
      throw new Error(`ERR_FS_PORT:MISSING_METHOD:${method}`);
    }
  }
  if (typeof port.sep !== 'string' || !port.sep) {
    throw new Error('ERR_FS_PORT:MISSING_PROP:sep');
  }
  return port;
}

module.exports = {
  FILE_SYSTEM_PORT_METHODS,
  assertFileSystemPort,
};

  },
  "./manifest-normalizer.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral `AddonManifest.v4` normalizer (SRP / DIP).
 *
 * Rules:
 * - Requires `schemaVersion === 4` (Extenra v6.0.0 dropped v3 single-file manifest support).
 * - Preserves `apiVersion: 3` (`AddonContextV3` runtime contract).
 * - Normalizes `entry.rendererBundle` and `rendererMode` (`'none' | 'bundle'`).
 * - Defaults omitted `trustLevel` to `'restricted'`.
 * - Preserves `integrity: { rendererBundleSha256, mainHookBundleSha256 }`.
 * - UI slots default `shadow: true` unless explicitly `shadow: false`.
 * - `document-transform` slots are ALWAYS forced to `shadow: false`.
 * - `settingsBridge.rejectSecrets` defaults to `true` (Default-Deny) unless explicitly `false`.
 */

const {
  TRUST_LEVELS,
  RENDERER_ENTRY_MODES,
  RENDERER_BUNDLE_FORMATS,
  SLOT_KINDS,
  SLOT_SCOPES,
  ACCESS_MODES,
  UPDATE_CHANNELS,
  CORE_ERROR_CODES,
} = require('./domain-enums');

/**
 * @typedef {object} NormalizedUiSlot
 * @property {string} slot
 * @property {string} slotId
 * @property {boolean} exclusive
 * @property {string} scope
 * @property {boolean} shadow
 */

/**
 * @typedef {object} NormalizedRendererBundle
 * @property {string} rootDir
 * @property {string} entryFile
 * @property {'cjs'} format
 * @property {string[]} excludeDirs
 */

/**
 * @typedef {object} NormalizedAddonManifest
 * @property {4} schemaVersion
 * @property {3} apiVersion
 * @property {4} sourceSchemaVersion
 * @property {'none' | 'bundle'} rendererMode
 * @property {string} pluginId
 * @property {string} displayName
 * @property {string} version
 * @property {number} loadOrder
 * @property {'restricted' | 'trusted'} trustLevel
 * @property {string[]} capabilities
 * @property {{ rendererBundle: NormalizedRendererBundle | null, mainHookScript: string | null }} entry
 * @property {NormalizedUiSlot[]} uiSlots
 * @property {Record<string, unknown>} isolation
 * @property {Record<string, unknown> | null} settingsBridge
 * @property {Record<string, unknown> | null} configBridge
 * @property {Record<string, unknown>} permissions
 * @property {Record<string, unknown> | null} update
 * @property {{ rendererBundleSha256: string | null, mainHookBundleSha256: string | null }} integrity
 */

/**
 * Normalizes a single UI slot definition into the canonical slot shape.
 *
 * @param {Record<string, unknown>} slot
 * @returns {NormalizedUiSlot}
 */
function normalizeSlot(slot) {
  const isDocTransform = slot.slot === SLOT_KINDS.DOCUMENT_TRANSFORM;
  const shadow = isDocTransform ? false : slot.shadow !== false;
  return {
    ...slot,
    exclusive: Boolean(slot.exclusive),
    scope: slot.scope || SLOT_SCOPES.ADDON_OWNED,
    shadow,
  };
}

function normalizePortablePosixRel(raw) {
  const parts = String(raw || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.');
  return parts.join('/');
}

/**
 * Normalizes an `entry.rendererBundle` specification into canonical POSIX paths.
 *
 * @param {unknown} rawBundle
 * @returns {NormalizedRendererBundle | null}
 */
function normalizeRendererBundleSpec(rawBundle) {
  if (!rawBundle || typeof rawBundle !== 'object' || Array.isArray(rawBundle)) {
    return null;
  }
  const rootDir = normalizePortablePosixRel(rawBundle.rootDir);
  const entryFile = normalizePortablePosixRel(rawBundle.entryFile);
  const rawExclude = Array.isArray(rawBundle.excludeDirs) ? rawBundle.excludeDirs : [];
  const excludeDirs = [];
  const seenLower = new Set();
  for (let i = 0; i < rawExclude.length; i += 1) {
    const norm = normalizePortablePosixRel(rawExclude[i]);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      excludeDirs.push(norm);
    }
  }
  return {
    rootDir,
    entryFile,
    format: RENDERER_BUNDLE_FORMATS.CJS,
    excludeDirs,
  };
}

/**
 * Normalizes an `AddonManifest` permissions block with safe defaults and clamped limits.
 *
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} rawConfigBridge
 * @returns {Record<string, unknown>}
 */
function normalizePermissionsV3(manifest, rawConfigBridge) {
  const perms = manifest && manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : {};
  const ui = perms.ui && typeof perms.ui === 'object' ? perms.ui : {};
  const storage = perms.storage && typeof perms.storage === 'object' ? perms.storage : {};
  const secrets = perms.secrets && typeof perms.secrets === 'object' && !Array.isArray(perms.secrets) ? perms.secrets : null;
  const events = perms.events && typeof perms.events === 'object' ? perms.events : {};
  const services = perms.services && typeof perms.services === 'object' ? perms.services : {};
  const net = perms.net && typeof perms.net === 'object' ? perms.net : null;
  const dom = perms.dom && typeof perms.dom === 'object' ? perms.dom : null;
  const rawIso = manifest && manifest.isolation && typeof manifest.isolation === 'object' ? manifest.isolation : {};
  const fallbackIsoNs = typeof rawIso.storageNamespace === 'string' ? rawIso.storageNamespace.trim() : '';

  let normalizedSecrets = null;
  if (secrets) {
    normalizedSecrets = {
      maxKeys:
        Number.isInteger(secrets.maxKeys) && secrets.maxKeys >= 1 && secrets.maxKeys <= 64
          ? secrets.maxKeys
          : 32,
      maxBytes:
        Number.isInteger(secrets.maxBytes) && secrets.maxBytes >= 1024 && secrets.maxBytes <= 65536
          ? secrets.maxBytes
          : 32768,
      allowRead: secrets.allowRead === true,
    };
  }
  const rawProvide = Array.isArray(services.provide) ? services.provide : [];
  const normalizedProvide = rawProvide.map((p) => ({
    name: p.name,
    allowedCallers: Array.isArray(p.allowedCallers) ? p.allowedCallers.slice() : [],
  }));
  let normalizedNet = null;
  if (net) {
    normalizedNet = {
      httpsHosts: Array.isArray(net.httpsHosts) ? net.httpsHosts.map((h) => String(h).trim().toLowerCase()) : [],
      localLoopback: Array.isArray(net.localLoopback) ? net.localLoopback.slice() : [],
      ...(net.userApprovedHttps === true ? { userApprovedHttps: true } : {}),
    };
  }
  let normalizedDom = null;
  if (dom) {
    normalizedDom = {
      documentTransform: Boolean(dom.documentTransform),
      anchors: Array.isArray(dom.anchors) ? dom.anchors.slice() : [],
    };
  }

  return {
    ui: {
      toasts: ui.toasts !== false,
      dialogs: ui.dialogs !== false,
      overlays: ui.overlays !== false,
      commands: ui.commands !== false,
      statusItems: ui.statusItems !== false,
      sectionActions: ui.sectionActions !== false,
      settingsPages: ui.settingsPages !== false,
      canvas: ui.canvas !== false,
    },
    storage: {
      maxBytes:
        Number.isInteger(storage.maxBytes) && storage.maxBytes >= 1024 && storage.maxBytes <= 262144
          ? storage.maxBytes
          : 65536,
      namespace: (typeof storage.namespace === 'string' && storage.namespace) || fallbackIsoNs || manifest.pluginId,
    },
    secrets: normalizedSecrets,
    events: {
      subscribe: Array.isArray(events.subscribe) ? events.subscribe.slice() : [],
      emit: Array.isArray(events.emit) ? events.emit.slice() : [],
    },
    services: {
      provide: normalizedProvide,
      consume: Array.isArray(services.consume) ? services.consume.slice() : [],
    },
    net: normalizedNet,
    dom: normalizedDom,
    configBridge: rawConfigBridge && rawConfigBridge.scopes.length > 0 ? rawConfigBridge : null,
  };
}

function normalizeSettingsBridgeBlock(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.fileName !== 'string' || raw.fileName.length === 0) {
    return null;
  }
  return {
    fileName: raw.fileName,
    maxBytes:
      Number.isInteger(raw.maxBytes) && raw.maxBytes >= 1024 && raw.maxBytes <= 262144
        ? raw.maxBytes
        : 65536,
    rejectSecrets: raw.rejectSecrets !== false,
  };
}

function normalizeConfigScopesArray(rawScopes) {
  return rawScopes
    .filter((s) => s && typeof s === 'object' && typeof s.scopeId === 'string' && s.scopeId.length > 0)
    .map((s) => ({
      scopeId: s.scopeId,
      access: s.access === ACCESS_MODES.READ_WRITE ? ACCESS_MODES.READ_WRITE : ACCESS_MODES.READ_ONLY,
      maxBytes:
        Number.isInteger(s.maxBytes) && s.maxBytes >= 1024 && s.maxBytes <= 262144 ? s.maxBytes : 262144,
    }));
}

function sortConfigScopes(scopes) {
  return scopes.slice().sort((a, b) => (a.scopeId < b.scopeId ? -1 : Number(a.scopeId > b.scopeId)));
}

function normalizeConfigBridgeBlock(manifest) {
  const topConfig = manifest.configBridge && typeof manifest.configBridge === 'object' ? manifest.configBridge : null;
  const permsConfig =
    manifest.permissions && typeof manifest.permissions === 'object' && manifest.permissions.configBridge && typeof manifest.permissions.configBridge === 'object'
      ? manifest.permissions.configBridge
      : null;
  const hasTopScopes = Boolean(topConfig && Array.isArray(topConfig.scopes));
  const hasPermsScopes = Boolean(permsConfig && Array.isArray(permsConfig.scopes));
  if (hasTopScopes && hasPermsScopes) {
    const topCanon = sortConfigScopes(normalizeConfigScopesArray(topConfig.scopes));
    const permsCanon = sortConfigScopes(normalizeConfigScopesArray(permsConfig.scopes));
    if (JSON.stringify(topCanon) !== JSON.stringify(permsCanon)) {
      throw new Error(CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID);
    }
  }
  const rawConfigSource = hasTopScopes ? topConfig : hasPermsScopes ? permsConfig : topConfig || permsConfig;
  if (
    !rawConfigSource ||
    typeof rawConfigSource !== 'object' ||
    !Array.isArray(rawConfigSource.scopes) ||
    rawConfigSource.scopes.length === 0
  ) {
    return null;
  }
  const scopes = normalizeConfigScopesArray(rawConfigSource.scopes);
  return scopes.length > 0 ? { scopes } : null;
}

/**
 * Normalizes a validated `AddonManifest.v4` object into the canonical runtime manifest shape.
 *
 * @param {Record<string, unknown>} manifest
 * @returns {NormalizedAddonManifest}
 */
function normalizeManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('ERR_INVALID_MANIFEST_FOR_NORMALIZATION');
  }
  if (manifest.schemaVersion !== 4) {
    throw new Error(CORE_ERROR_CODES.UNSUPPORTED_MANIFEST_SCHEMA_VERSION);
  }
  const rawSlots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  const rawIsolation =
    manifest.isolation && typeof manifest.isolation === 'object' && !Array.isArray(manifest.isolation)
      ? manifest.isolation
      : {};
  const rawSettingsBridge = normalizeSettingsBridgeBlock(manifest.settingsBridge);
  const rawConfigBridge = normalizeConfigBridgeBlock(manifest);
  const normalizedSlots = rawSlots.map((s) => normalizeSlot(s));
  const normalizedPermissions = normalizePermissionsV3(manifest, rawConfigBridge);
  const rawEntry = manifest.entry && typeof manifest.entry === 'object' && !Array.isArray(manifest.entry) ? manifest.entry : {};
  const normalizedRendererBundle = normalizeRendererBundleSpec(rawEntry.rendererBundle);
  const mainHookScript =
    typeof rawEntry.mainHookScript === 'string' && rawEntry.mainHookScript.length > 0
      ? rawEntry.mainHookScript
      : null;
  const rendererMode = normalizedRendererBundle ? RENDERER_ENTRY_MODES.BUNDLE : RENDERER_ENTRY_MODES.NONE;

  let rawUpdate = null;
  if (manifest.update && typeof manifest.update === 'object' && !Array.isArray(manifest.update)) {
    rawUpdate = {
      github: typeof manifest.update.github === 'string' ? manifest.update.github.trim() : null,
      assetName: typeof manifest.update.assetName === 'string' ? manifest.update.assetName.trim() : null,
      checksumAsset: typeof manifest.update.checksumAsset === 'string' ? manifest.update.checksumAsset.trim() : null,
      channel: manifest.update.channel === UPDATE_CHANNELS.PRERELEASE ? UPDATE_CHANNELS.PRERELEASE : UPDATE_CHANNELS.STABLE,
    };
  }

  const rawIntegrity =
    manifest.integrity && typeof manifest.integrity === 'object' && !Array.isArray(manifest.integrity)
      ? manifest.integrity
      : null;

  return {
    ...manifest,
    schemaVersion: 4,
    apiVersion: 3,
    sourceSchemaVersion: 4,
    rendererMode,
    trustLevel: manifest.trustLevel === TRUST_LEVELS.TRUSTED ? TRUST_LEVELS.TRUSTED : TRUST_LEVELS.RESTRICTED,
    loadOrder: typeof manifest.loadOrder === 'number' ? manifest.loadOrder : 100,
    entry: {
      rendererBundle: normalizedRendererBundle,
      mainHookScript,
    },
    uiSlots: normalizedSlots,
    isolation: {
      ...(typeof rawIsolation.storageNamespace === 'string' && rawIsolation.storageNamespace.length > 0
        ? { storageNamespace: rawIsolation.storageNamespace }
        : {}),
      ...(typeof rawIsolation.ipcChannelPrefix === 'string' && rawIsolation.ipcChannelPrefix.length > 0
        ? { ipcChannelPrefix: rawIsolation.ipcChannelPrefix }
        : {}),
      noTranslate: rawIsolation.noTranslate !== false,
      i18nSelfManaged: Boolean(rawIsolation.i18nSelfManaged),
      respectsNoTranslate: rawIsolation.respectsNoTranslate !== false,
    },
    settingsBridge: rawSettingsBridge,
    configBridge: rawConfigBridge,
    permissions: normalizedPermissions,
    update: rawUpdate,
    integrity: {
      rendererBundleSha256:
        rawIntegrity && typeof rawIntegrity.rendererBundleSha256 === 'string'
          ? rawIntegrity.rendererBundleSha256
          : null,
      mainHookBundleSha256:
        rawIntegrity && typeof rawIntegrity.mainHookBundleSha256 === 'string'
          ? rawIntegrity.mainHookBundleSha256
          : null,
    },
  };
}

module.exports = {
  normalizeSlot,
  normalizeRendererBundleSpec,
  normalizePermissionsV3,
  normalizeManifest,
};

  },
  "./trust-policy-port.js": function(module, exports, require) {
'use strict';

/**
 * Pure vendor- & runtime-neutral TrustPolicyPort contract and Default-Deny evaluator (ISP / DIP).
 *
 * ZERO Node.js fs/path/os/child_process or vendor imports (TC-001 / TC-023).
 */

const { TRUST_LEVELS, CAPABILITIES, RENDERER_ENTRY_MODES, SLOT_KINDS } = require('./domain-enums');

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

const TRUST_POLICY_PORT_METHODS = Object.freeze([
  'loadPolicy',
  'verifyPluginTrust',
  'approvePlugin',
  'revokePlugin',
  'listApproved',
]);

/**
 * Verifies that an injected object implements all required `TrustPolicyPort` methods.
 *
 * @param {Record<string, unknown>} port
 * @returns {Record<string, Function>}
 */
function assertTrustPolicyPort(port) {
  if (!port || typeof port !== 'object') {
    throw new Error('ERR_TRUST_POLICY_PORT:INVALID_PORT');
  }
  for (const method of TRUST_POLICY_PORT_METHODS) {
    if (typeof port[method] !== 'function') {
      throw new Error(`ERR_TRUST_POLICY_PORT:MISSING_METHOD:${method}`);
    }
  }
  return port;
}

/**
 * Inspects an addon manifest to enumerate privileged capabilities requiring host trust approval.
 *
 * @param {Record<string, unknown> | null | undefined} manifest
 * @returns {{
 *   hasMainHook: boolean,
 *   hasDocumentTransform: boolean,
 *   hasSettingsBridge: boolean,
 *   hasConfigBridge: boolean,
 *   hasLocalLoopback: boolean,
 *   hasHostServiceProvide: boolean,
 *   hasSecrets: boolean,
 *   requiresTrustApproval: boolean,
 *   privilegedCapabilities: string[],
 * }}
 */
function getPrivilegedRequirements(manifest) {
  const caps = new Set(Array.isArray(manifest && manifest.capabilities) ? manifest.capabilities : []);
  const slots = Array.isArray(manifest && manifest.uiSlots) ? manifest.uiSlots : [];
  const perms = manifest && manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
  const hasMainHook = caps.has(CAPABILITIES.MAIN_HOOK);
  const hasDocumentTransform =
    slots.some((s) => s && s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) ||
    Boolean(perms && perms.dom && perms.dom.documentTransform === true);
  const hasSettingsBridge = Boolean(
    manifest &&
      manifest.settingsBridge &&
      typeof manifest.settingsBridge === 'object' &&
      typeof manifest.settingsBridge.fileName === 'string' &&
      manifest.settingsBridge.fileName.length > 0
  );
  const hasTopScopes = Boolean(
    manifest &&
      manifest.configBridge &&
      typeof manifest.configBridge === 'object' &&
      Array.isArray(manifest.configBridge.scopes) &&
      manifest.configBridge.scopes.length > 0
  );
  const hasPermsScopes = Boolean(
    perms &&
      perms.configBridge &&
      typeof perms.configBridge === 'object' &&
      Array.isArray(perms.configBridge.scopes) &&
      perms.configBridge.scopes.length > 0
  );
  const hasConfigBridge = hasTopScopes || hasPermsScopes;
  const hasLocalLoopback = Boolean(
    perms &&
      perms.net &&
      Array.isArray(perms.net.localLoopback) &&
      perms.net.localLoopback.length > 0
  );
  const hasHostServiceProvide = Boolean(
    perms &&
      perms.services &&
      Array.isArray(perms.services.provide) &&
      perms.services.provide.some(
        (entry) => entry && typeof entry.name === 'string' && entry.name.trim().startsWith('host.')
      )
  );
  const hasSecrets = Boolean(
    perms && perms.secrets && typeof perms.secrets === 'object' && !Array.isArray(perms.secrets)
  );
  const required = [];
  if (hasMainHook) required.push(CAPABILITIES.MAIN_HOOK);
  if (hasDocumentTransform) required.push(SLOT_KINDS.DOCUMENT_TRANSFORM);
  if (hasSettingsBridge) required.push('settingsBridge');
  if (hasConfigBridge) required.push('configBridge');
  if (hasLocalLoopback) required.push('net.localLoopback');
  if (hasHostServiceProvide) required.push('services.host');
  if (hasSecrets) required.push('secrets');
  return {
    hasMainHook,
    hasDocumentTransform,
    hasSettingsBridge,
    hasConfigBridge,
    hasLocalLoopback,
    hasHostServiceProvide,
    hasSecrets,
    requiresTrustApproval: required.length > 0 || (manifest && manifest.trustLevel === TRUST_LEVELS.TRUSTED),
    privilegedCapabilities: required,
  };
}

/**
 * Pure Default-Deny trust decision against host-owned trust-policy.json data (v6.0.0 rendererBundleSha256 only).
 *
 * @param {Record<string, unknown>} manifest - Validated/normalized v4 manifest
 * @param {{ rendererBundleSha256?: string | null, mainHookBundleSha256?: string | null }} [digests={}] - Computed from single-read snapshot buffers
 * @param {{ schemaVersion?: number, approved?: Record<string, object> } | null} [policy=null] - Host trust policy
 * @param {{ strictTrustPolicy?: boolean, checkTarget?: 'all' | 'renderer' | 'mainHook' }} [opts={}]
 * @returns {{ ok: boolean, reason?: string, effectiveTrustLevel: string, pinned?: boolean, privilegedCapabilities?: string[], expectedSha256?: string, actualSha256?: string | null }}
 */
function evaluateTrustDecision(
  manifest,
  digests = {},
  policy = null,
  { strictTrustPolicy = true, checkTarget = 'all' } = {}
) {
  const pluginId = manifest && manifest.pluginId;
  const reqs = getPrivilegedRequirements(manifest);

  if (!reqs.requiresTrustApproval) {
    return {
      ok: true,
      effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
      pinned: false,
      privilegedCapabilities: [],
    };
  }

  if (!strictTrustPolicy) {
    return {
      ok: true,
      effectiveTrustLevel: manifest.trustLevel === TRUST_LEVELS.RESTRICTED ? TRUST_LEVELS.RESTRICTED : TRUST_LEVELS.TRUSTED,
      pinned: false,
      privilegedCapabilities: reqs.privilegedCapabilities,
    };
  }

  const approvedMap =
    policy && policy.approved && typeof policy.approved === 'object' && !Array.isArray(policy.approved)
      ? policy.approved
      : null;
  const record = approvedMap && Object.hasOwn(approvedMap, pluginId) ? approvedMap[pluginId] : null;
  if (!record || typeof record !== 'object') {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_NOT_APPROVED',
      effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
      privilegedCapabilities: reqs.privilegedCapabilities,
    };
  }

  const shouldCheckRenderer = checkTarget === 'all' || checkTarget === CAPABILITIES.RENDERER;
  const shouldCheckMainHook = checkTarget === 'all' || checkTarget === CAPABILITIES.MAIN_HOOK;
  const manifestEntry = manifest && Object.hasOwn(manifest, 'entry') ? manifest.entry : null;
  const hasRendererBundle = Boolean(
    manifestEntry &&
      typeof manifestEntry === 'object' &&
      Object.hasOwn(manifestEntry, 'rendererBundle') &&
      manifestEntry.rendererBundle &&
      typeof manifestEntry.rendererBundle === 'object'
  );
  let effectiveRendererMode = RENDERER_ENTRY_MODES.NONE;
  if (manifest && Object.hasOwn(manifest, 'rendererMode') && manifest.rendererMode) {
    effectiveRendererMode = manifest.rendererMode;
  } else if (hasRendererBundle) {
    effectiveRendererMode = RENDERER_ENTRY_MODES.BUNDLE;
  }

  const ownRendererBundleSha = Object.hasOwn(record, 'rendererBundleSha256') ? record.rendererBundleSha256 : undefined;
  const ownMainHookBundleSha = Object.hasOwn(record, 'mainHookBundleSha256') ? record.mainHookBundleSha256 : undefined;
  const digestRendererBundleSha =
    digests && typeof digests === 'object' && Object.hasOwn(digests, 'rendererBundleSha256')
      ? digests.rendererBundleSha256
      : undefined;
  const digestMainHookBundleSha =
    digests && typeof digests === 'object' && Object.hasOwn(digests, 'mainHookBundleSha256')
      ? digests.mainHookBundleSha256
      : undefined;

  if (shouldCheckRenderer) {
    if (effectiveRendererMode === RENDERER_ENTRY_MODES.NONE) {
      if (ownRendererBundleSha !== undefined && ownRendererBundleSha !== null) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
    } else {
      // Fail-closed for any non-NONE renderer mode (including unnormalized manifests).
      if (Object.hasOwn(record, 'rendererSha256') && record.rendererSha256 !== undefined) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
      if (!hasRendererBundle || typeof ownRendererBundleSha !== 'string' || !SHA256_HEX_RE.test(ownRendererBundleSha)) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
      if (!digestRendererBundleSha || digestRendererBundleSha !== ownRendererBundleSha) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_RENDERER_SHA_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
          expectedSha256: ownRendererBundleSha,
          actualSha256: digestRendererBundleSha || null,
        };
      }
    }
  }

  if (shouldCheckMainHook) {
    const requireMainHookPin = reqs.hasMainHook || checkTarget === CAPABILITIES.MAIN_HOOK;
    if (!requireMainHookPin) {
      if (ownMainHookBundleSha !== undefined && ownMainHookBundleSha !== null) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MAIN_HOOK_MODE_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
        };
      }
    } else {
      if (typeof ownMainHookBundleSha !== 'string' || !SHA256_HEX_RE.test(ownMainHookBundleSha)) {
        return { ok: false, reason: 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN', effectiveTrustLevel: TRUST_LEVELS.RESTRICTED };
      }
      if (!digestMainHookBundleSha || digestMainHookBundleSha !== ownMainHookBundleSha) {
        return {
          ok: false,
          reason: 'ERR_TRUST_POLICY_MAIN_HOOK_SHA_MISMATCH',
          effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
          expectedSha256: ownMainHookBundleSha,
          actualSha256: digestMainHookBundleSha || null,
        };
      }
    }
  }

  return {
    ok: true,
    effectiveTrustLevel: TRUST_LEVELS.TRUSTED,
    pinned: true,
    privilegedCapabilities: reqs.privilegedCapabilities,
  };
}

const trustPolicyPortExports = {
  TRUST_POLICY_PORT_METHODS,
  assertTrustPolicyPort,
  getPrivilegedRequirements,
  evaluateTrustDecision,
};

Object.defineProperty(trustPolicyPortExports, 'SHA256_HEX_RE', {
  enumerable: true,
  get() {
    return new RegExp(SHA256_HEX_RE.source, SHA256_HEX_RE.flags);
  },
});

module.exports = trustPolicyPortExports;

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
  "./service-bus-policy.js": function(module, exports, require) {
'use strict';

const CORE_ERROR_CODES =
  typeof require === 'function'
    ? require('./domain-enums').CORE_ERROR_CODES
    : Object.freeze(
        Object.assign(Object.create(null), {
          INVALID_PLUGIN_ID: 'ERR_INVALID_PLUGIN_ID',
          SERVICE_NAMESPACE_MISMATCH: 'ERR_SERVICE_NAMESPACE_MISMATCH',
          BUS_PAYLOAD_TOO_LARGE: 'ERR_BUS_PAYLOAD_TOO_LARGE',
          INVALID_SERVICE_PERMISSIONS: 'ERR_INVALID_SERVICE_PERMISSIONS',
        })
      );

/**
 * Pure vendor- & runtime-neutral Service Bus & Event Bus Security Policy (v3.0.0 — SOLID #0).
 *
 * - Enforces `<pluginId>.<name>` service naming (plus explicit well-known host service slots
 *   such as `host.statusbar` when declared in manifest `permissions.services.provide`).
 * - Default-deny `allowedCallers`: omitting `allowedCallers` permits ONLY the provider itself;
 *   explicit caller pluginIds or `'*'` are required for cross-plugin calls.
 * - Deep plain-data structured clone stripping `__proto__`, `constructor`, `prototype`,
 *   and rejecting functions / circular references / excessive nesting depth.
 */

// Capture JS primordials at module load so shared World 998 prototype tampering cannot bypass policy checks.
const _Error = Error;
const _String = String;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ArrayIsArray = Array.isArray;
const _NumberIsFinite = Number.isFinite;
const _Date = Date;
const _DateGetTime = Function.prototype.call.bind(Date.prototype.getTime);
const _NodeProto = typeof Node === 'function' ? Node.prototype : null;
const _nodeTypeDesc = _NodeProto ? _ObjectGetOwnPropertyDescriptor(_NodeProto, 'nodeType') : null;
const _nodeTypeGetter =
  _nodeTypeDesc && typeof _nodeTypeDesc.get === 'function'
    ? Function.prototype.call.bind(_nodeTypeDesc.get)
    : null;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _WeakSet = WeakSet;
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
// Capture RegExp.prototype.exec directly so shared-realm prototype hooks cannot intercept matches.
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _RegExpCtor = RegExp;
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);

const WELL_KNOWN_HOST_SERVICES = _ObjectFreeze(['host.statusbar']);
const WELL_KNOWN_HOST_SERVICE_SET = new _Set(WELL_KNOWN_HOST_SERVICES);
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;
const SERVICE_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.[a-z0-9][a-z0-9_-]{1,63}$/;
const ALLOWED_CALLER_RE = /^(?:\*|[a-z0-9][a-z0-9._-]{1,63})$/;
const FORBIDDEN_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const MAX_PAYLOAD_DEPTH = 12;
const MAX_PAYLOAD_NODES = 4096;
const MAX_PROVIDED_SERVICES = 64;
const MAX_CONSUMED_SERVICES = 128;
const MAX_ALLOWED_CALLERS = 128;

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushSafe(arr, value) {
  defineSafeDataProp(arr, arr.length, value);
}

function getOwn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function isNativeDate(val) {
  try {
    _DateGetTime(val);
    return true;
  } catch (_e) {
    return false;
  }
}

function safeDiagString(val) {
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

function readNativeNodeType(val) {
  if (!_nodeTypeGetter) return null;
  try {
    const t = _nodeTypeGetter(val);
    return typeof t === 'number' ? t : null;
  } catch (_e) {
    return null;
  }
}

function isDomNodeObject(val) {
  if (readNativeNodeType(val) !== null) {
    return true;
  }
  // Reject own-property DOM node mocks (e.g., non-browser tests) without reading Object.prototype.
  return (
    _ObjectHasOwn(val, 'nodeType') &&
    _ObjectHasOwn(val, 'nodeName') &&
    typeof val.nodeType === 'number' &&
    typeof val.nodeName === 'string'
  );
}

/**
 * Validates a namespaced inter-addon service name (`<pluginId>.<service>`).
 * Rejects reserved `host` plugin namespaces, checks `host.*` well-known slots before prefix
 * matching, and requires a single dot-free service segment to prevent cross-plugin hijacking.
 *
 * @param {string} pluginId
 * @param {string} serviceName
 * @param {{ allowWellKnownHostServices?: boolean }} [opts]
 * @returns {{ ok: boolean, serviceName?: string, isWellKnownHostService?: boolean, reason?: string }}
 */
function validateServiceName(pluginId, serviceName, opts) {
  // Read only own property to ignore inherited prototype values.
  const allowWellKnownHostServices = !!getOwn(opts, 'allowWellKnownHostServices');
  if (typeof pluginId !== 'string' || !pluginId) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId === 'host' || _StringStartsWith(pluginId, 'host.') || _RegExpExec(WINDOWS_DOS_DEVICE_RE, pluginId) !== null) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  if (
    _RegExpExec(PLUGIN_ID_RE, pluginId) === null ||
    _StringIndexOf(pluginId, '..') !== -1 ||
    _StringEndsWith(pluginId, '.') ||
    _SetHas(FORBIDDEN_KEYS, pluginId)
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (typeof serviceName !== 'string' || _RegExpExec(SERVICE_NAME_RE, serviceName) === null) {
    return { ok: false, reason: 'ERR_INVALID_SERVICE_NAME' };
  }
  if (_StringStartsWith(serviceName, 'host.')) {
    if (allowWellKnownHostServices && _SetHas(WELL_KNOWN_HOST_SERVICE_SET, serviceName)) {
      return { ok: true, serviceName, isWellKnownHostService: true };
    }
    return { ok: false, reason: CORE_ERROR_CODES.SERVICE_NAMESPACE_MISMATCH };
  }
  if (_StringStartsWith(serviceName, `${pluginId}.`)) {
    const suffix = _StringSlice(serviceName, pluginId.length + 1);
    if (_RegExpExec(SERVICE_SEGMENT_RE, suffix) !== null) {
      return { ok: true, serviceName, isWellKnownHostService: false };
    }
  }
  return { ok: false, reason: CORE_ERROR_CODES.SERVICE_NAMESPACE_MISMATCH };
}

/**
 * Checks whether a caller plugin is permitted to invoke a provider's service.
 *
 * @param {string} providerPluginId
 * @param {string} callerPluginId
 * @param {string[]} allowedCallers
 * @returns {boolean}
 */
function isCallerAllowed(providerPluginId, callerPluginId, allowedCallers) {
  if (typeof callerPluginId !== 'string' || !callerPluginId) return false;
  if (callerPluginId === providerPluginId) return true;
  if (!_ArrayIsArray(allowedCallers) || allowedCallers.length === 0 || allowedCallers.length > MAX_ALLOWED_CALLERS) {
    return false; // Default-deny / fail-closed on oversized or sparse arrays
  }
  for (let i = 0; i < allowedCallers.length; i += 1) {
    if (!_ObjectHasOwn(allowedCallers, i)) continue;
    const entry = allowedCallers[i];
    if (entry === '*' || entry === callerPluginId) {
      return true;
    }
  }
  return false;
}

/**
 * Deep-clones and sanitizes an untrusted service-bus payload, stripping unsafe prototype keys
 * and enforcing strict recursion depth and total visited node budgets.
 *
 * @param {unknown} value
 * @param {number} [maxDepth=MAX_PAYLOAD_DEPTH]
 * @param {number} [maxNodes=MAX_PAYLOAD_NODES]
 * @returns {unknown}
 */
function sanitizeBusPayload(value, maxDepth = MAX_PAYLOAD_DEPTH, maxNodes = MAX_PAYLOAD_NODES) {
  const seen = new _WeakSet();
  const nodeBudget = typeof maxNodes === 'number' && _NumberIsFinite(maxNodes) && maxNodes >= 1 ? maxNodes : MAX_PAYLOAD_NODES;
  let visitedNodes = 0;

  function clone(val, depth) {
    if (depth > maxDepth) {
      throw new _Error('ERR_BUS_PAYLOAD_TOO_DEEP');
    }
    visitedNodes += 1;
    if (visitedNodes > nodeBudget) {
      throw new _Error(CORE_ERROR_CODES.BUS_PAYLOAD_TOO_LARGE);
    }
    if (val === null || val === undefined || typeof val === 'boolean' || typeof val === 'string') {
      return val;
    }
    if (typeof val === 'number') {
      return _NumberIsFinite(val) ? val : null;
    }
    if (typeof val === 'function' || typeof val === 'symbol' || typeof val === 'bigint') {
      throw new _Error('ERR_BUS_PAYLOAD_NON_SERIALIZABLE');
    }
    if (typeof val === 'object') {
      if (_WeakSetHas(seen, val)) {
        throw new _Error('ERR_BUS_PAYLOAD_CIRCULAR');
      }
      // Reject DOM nodes or host objects using brand check & own-property guard (prototype-pollution safe)
      if (isDomNodeObject(val)) {
        throw new _Error('ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN');
      }
      _WeakSetAdd(seen, val);
      try {
        if (_ArrayIsArray(val)) {
          if (val.length > nodeBudget - visitedNodes) {
            throw new _Error(CORE_ERROR_CODES.BUS_PAYLOAD_TOO_LARGE);
          }
          const arr = [];
          for (let i = 0; i < val.length; i += 1) {
            const elem = _ObjectHasOwn(val, i) ? val[i] : undefined;
            defineSafeDataProp(arr, i, clone(elem, depth + 1));
          }
          return arr;
        }
        // Use internal [[DateValue]] brand check via captured Date.prototype.getTime
        if (isNativeDate(val)) {
          return new _Date(_DateGetTime(val));
        }
        const out = {};
        const keys = _ObjectKeys(val);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (_SetHas(FORBIDDEN_KEYS, k)) continue;
          const clonedVal = clone(val[k], depth + 1);
          if (clonedVal !== undefined) {
            defineSafeDataProp(out, k, clonedVal);
          }
        }
        return out;
      } finally {
        _WeakSetDelete(seen, val);
      }
    }
    return undefined;
  }

  return clone(value, 0);
}

/**
 * Validates a manifest's `permissions.services` (`provide` / `consume`) declarations.
 *
 * @param {string} pluginId
 * @param {Record<string, unknown> | null | undefined} servicesPerm
 * @returns {{ ok: boolean, provide?: Array<{ name: string, allowedCallers: string[] }>, consume?: string[], reason?: string, errors?: string[] }}
 */
function validateServicePermissions(pluginId, servicesPerm) {
  if (servicesPerm === null || servicesPerm === undefined) {
    return { ok: true, provide: [], consume: [] };
  }
  if (typeof servicesPerm !== 'object' || _ArrayIsArray(servicesPerm)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.INVALID_SERVICE_PERMISSIONS,
      errors: ['permissions.services must be an object'],
    };
  }
  const errors = [];
  const provide = [];
  const seenProvide = new _Set();

  const rawProvide = getOwn(servicesPerm, 'provide');
  if (rawProvide !== undefined && !_ArrayIsArray(rawProvide)) {
    pushSafe(errors, 'permissions.services.provide must be an array');
  } else if (rawProvide !== undefined && _ArrayIsArray(rawProvide)) {
    if (rawProvide.length > MAX_PROVIDED_SERVICES) {
      pushSafe(errors, `permissions.services.provide exceeds maximum entries (${MAX_PROVIDED_SERVICES})`);
    } else {
      for (let i = 0; i < rawProvide.length; i += 1) {
        const entry = _ObjectHasOwn(rawProvide, i) ? rawProvide[i] : undefined;
        if (!entry || typeof entry !== 'object' || _ArrayIsArray(entry)) {
          pushSafe(errors, `permissions.services.provide[${i}] must be an object`);
          continue;
        }
        const entryName = getOwn(entry, 'name');
        const nameOpts = _ObjectCreate(null);
        nameOpts.allowWellKnownHostServices = true;
        const check = validateServiceName(pluginId, entryName, nameOpts);
        if (!check.ok) {
          pushSafe(errors, `permissions.services.provide[${i}].name "${safeDiagString(entryName)}": ${check.reason}`);
          continue;
        }
        if (_SetHas(seenProvide, entryName)) {
          pushSafe(errors, `Duplicate provided service "${entryName}"`);
          continue;
        }
        _SetAdd(seenProvide, entryName);
        const callersCopy = [];
        const seenCallers = new _Set();
        const rawCallers = getOwn(entry, 'allowedCallers');
        if (rawCallers !== undefined && !_ArrayIsArray(rawCallers)) {
          pushSafe(errors, `permissions.services.provide[${i}].allowedCallers must be an array`);
          continue;
        }
        if (rawCallers !== undefined && _ArrayIsArray(rawCallers)) {
          if (rawCallers.length > MAX_ALLOWED_CALLERS) {
            pushSafe(
              errors,
              `permissions.services.provide[${i}].allowedCallers exceeds maximum entries (${MAX_ALLOWED_CALLERS})`
            );
            continue;
          }
          for (let j = 0; j < rawCallers.length; j += 1) {
            const caller = _ObjectHasOwn(rawCallers, j) ? rawCallers[j] : undefined;
            if (typeof caller !== 'string' || _RegExpExec(ALLOWED_CALLER_RE, caller) === null) {
              pushSafe(errors, `permissions.services.provide[${i}].allowedCallers[${j}] "${safeDiagString(caller)}" is invalid`);
            } else if (!_SetHas(seenCallers, caller)) {
              _SetAdd(seenCallers, caller);
              pushSafe(callersCopy, caller);
            }
          }
        }
        pushSafe(provide, {
          name: entryName,
          allowedCallers: callersCopy,
        });
      }
    }
  }

  const consume = [];
  const seenConsume = new _Set();
  const rawConsume = getOwn(servicesPerm, 'consume');
  if (rawConsume !== undefined && !_ArrayIsArray(rawConsume)) {
    pushSafe(errors, 'permissions.services.consume must be an array');
  } else if (rawConsume !== undefined && _ArrayIsArray(rawConsume)) {
    if (rawConsume.length > MAX_CONSUMED_SERVICES) {
      pushSafe(errors, `permissions.services.consume exceeds maximum entries (${MAX_CONSUMED_SERVICES})`);
    } else {
      for (let i = 0; i < rawConsume.length; i += 1) {
        const name = _ObjectHasOwn(rawConsume, i) ? rawConsume[i] : undefined;
        if (typeof name !== 'string' || _RegExpExec(SERVICE_NAME_RE, name) === null) {
          pushSafe(errors, `Invalid consumed service name "${safeDiagString(name)}"`);
        } else if (!_SetHas(seenConsume, name)) {
          _SetAdd(seenConsume, name);
          pushSafe(consume, name);
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_SERVICE_PERMISSIONS, errors };
  }
  return { ok: true, provide, consume };
}

const serviceBusPolicyExports = {
  WELL_KNOWN_HOST_SERVICES,
  MAX_PAYLOAD_DEPTH,
  MAX_PAYLOAD_NODES,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
};

_ObjectDefineProperty(serviceBusPolicyExports, 'SERVICE_NAME_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(SERVICE_NAME_RE.source, SERVICE_NAME_RE.flags);
  },
});
_ObjectDefineProperty(serviceBusPolicyExports, 'ALLOWED_CALLER_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(ALLOWED_CALLER_RE.source, ALLOWED_CALLER_RE.flags);
  },
});

module.exports = serviceBusPolicyExports;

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

  },
  "./manifest-validator.js": function(module, exports, require) {
'use strict';

/**
 * Runtime- & vendor-neutral `AddonManifest.v4` validator backed by a zero-dependency
 * JSON Schema validator, injected `FileSystemPort` realpath & symlink confinement,
 * defensive `minHostVersion` pre-check, compatibility checks, Default-Deny trust metadata,
 * and v4 modular rendererBundle normalization.
 *
 * ZERO direct `node:fs`, `node:path`, `node:os`, `node:child_process`, vendor,
 * or runtime `ajv` imports (SOLID DIP — TC-001 / TC-023 / 0-dep AST gate).
 */

/**
 * Recursively freezes a loaded schema definition object in place.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function deepFreezeSchema(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreezeSchema(value[key]);
  }
  return value;
}

const MANIFEST_SCHEMA_V4 = deepFreezeSchema(require('../../schemas/addon-manifest.v4.schema.json'));
const { compileSchemaValidator } = require('./json-schema-validator');
const defaultValidateV4 = compileSchemaValidator(MANIFEST_SCHEMA_V4);
const { assertFileSystemPort } = require('./fs-port');
const { normalizeManifest } = require('./manifest-normalizer');
const { getPrivilegedRequirements } = require('./trust-policy-port');
const { validateNetPermissions } = require('./net-policy');
const { validateServicePermissions } = require('./service-bus-policy');
const { validateSecretsPermissions } = require('./secrets-policy');
const {
  TRUST_LEVELS,
  CAPABILITIES,
  RENDERER_BUNDLE_FORMATS,
  HOST_SURFACES,
  SLOT_KINDS,
  SLOT_SCOPES,
  CORE_ERROR_CODES,
} = require('./domain-enums');

const FORBIDDEN_ID_LIST = Object.freeze(['__proto__', 'constructor', 'prototype', 'host']);
const FORBIDDEN_IDS = new Set(FORBIDDEN_ID_LIST);
const RESERVED_SETTINGS_BRIDGE_FILE_LIST = Object.freeze([
  'trust-policy.json',
  'trusted-sources.json',
  'plugin-sources.json',
  'update-state.json',
  'remote-bridge.json',
  'remote-preferences.json',
  'host-preferences.json',
  'secrets-vault.json',
  'port-allocations.json',
  'host-cli.json',
  'config.json',
  'index.json',
  'build-manifest.json',
  'package.json',
]);
const RESERVED_SETTINGS_BRIDGE_FILES = new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
const SETTINGS_FILE_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.json$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;
const WINDOWS_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const DIGITS_ONLY_RE = /^\d+$/;
const MAX_SEMVER_LENGTH = 256;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const BUNDLE_ENTRY_EXT_RE = /\.(?:js|cjs)$/i;
const BUNDLE_TEST_SPEC_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const BUNDLE_WILDCARD_RE = /[*?[\]]/;
const FORBIDDEN_BUNDLE_ROOT_DIRS = new Set(['node_modules', '.git']);

function isReservedSettingsFileName(fileName) {
  if (typeof fileName !== 'string' || !SETTINGS_FILE_RE.test(fileName)) return true;
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return true;
  const lower = fileName.toLowerCase();
  if (RESERVED_SETTINGS_BRIDGE_FILES.has(lower)) return true;
  if (lower.endsWith('.orig.json')) return true;
  if (WINDOWS_DOS_DEVICE_RE.test(lower)) return true;
  return false;
}

function validatePluginId(pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId.includes('..') || pluginId.endsWith('.')) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (FORBIDDEN_IDS.has(pluginId) || pluginId.startsWith('host.') || WINDOWS_DOS_DEVICE_RE.test(pluginId)) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  return { ok: true, pluginId };
}

function parseSemver(ver) {
  if (typeof ver !== 'string') return null;
  const trimmed = ver.trim();
  if (!trimmed || trimmed.length > MAX_SEMVER_LENGTH) return null;
  const m = trimmed.match(SEMVER_RE);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = m[4] ? m[4].split('.') : null;
  if (prerelease) {
    for (let i = 0; i < prerelease.length; i += 1) {
      const id = prerelease[i];
      if (DIGITS_ONLY_RE.test(id)) {
        if ((id.length > 1 && id.startsWith('0')) || !Number.isSafeInteger(Number(id))) {
          return null;
        }
      }
    }
  }
  return { major, minor, patch, prerelease };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = DIGITS_ONLY_RE.test(ia);
    const nb = DIGITS_ONLY_RE.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na) return -1;
    if (nb) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function hasControlChar(s) {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function hasLeadingOrTrailingSpaceSegment(rawPath) {
  const segs = String(rawPath || '').split(/[\\/]+/);
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (!seg || seg === '.' || seg === '..') continue;
    if (seg.startsWith(' ') || seg.endsWith('.') || seg.endsWith(' ')) return true;
  }
  return false;
}

function trimRightDotsAndSpaces(s) {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function hasTrailingDotOrSpaceSegment(rawPath) {
  return hasLeadingOrTrailingSpaceSegment(rawPath);
}

function hasDisallowedEntrySegmentOrColon(relScript) {
  if (relScript.includes(':')) return true;
  for (const rawSeg of relScript.split(/[\\/]+/)) {
    const clean = trimRightDotsAndSpaces(rawSeg);
    const dotPos = clean.indexOf('.');
    const base = trimRightDotsAndSpaces(dotPos === -1 ? clean : clean.slice(0, dotPos));
    if (WINDOWS_RESERVED_ENTRY_BASE_RE.test(base)) return true;
  }
  return false;
}

function normalizePortableSegments(rawPath) {
  const slashNorm = String(rawPath || '').replace(/\\/g, '/');
  const isAbs = slashNorm.startsWith('/') || /^[A-Za-z]:\//.test(slashNorm);
  const parts = slashNorm.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  return { isAbs, normalized: (isAbs ? '/' : '') + stack.join('/') };
}

function stripTrailingPathSeparators(rawPath) {
  const s = String(rawPath || '');
  let end = s.length;
  while (end > 0 && (s[end - 1] === '/' || s[end - 1] === '\\')) {
    end -= 1;
  }
  return end === s.length ? s : s.slice(0, end);
}

function isEscapingRelativePath(rel, sep) {
  if (rel === '..') return true;
  if (rel.startsWith('../') || rel.startsWith('..\\')) return true;
  if (sep && rel.startsWith(`..${sep}`)) return true;
  return false;
}

function isUnsafeCoreRelPath(raw) {
  if (typeof raw !== 'string') return true;
  if (!raw || raw !== raw.trim() || hasControlChar(raw)) return true;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\') || raw.includes(':')) return true;
  if (hasTrailingDotOrSpaceSegment(raw) || hasDisallowedEntrySegmentOrColon(raw)) return true;
  return false;
}

function parseSafePosixSubpath(raw, { allowEscapeReason = 'ERR_BUNDLE_UNSAFE_PATH' } = {}) {
  if (isUnsafeCoreRelPath(raw)) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const rawSegs = raw.split('/');
  const out = [];
  for (let i = 0; i < rawSegs.length; i += 1) {
    const seg = rawSegs[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      return { ok: false, reason: allowEscapeReason };
    }
    if (seg !== seg.normalize('NFC')) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
    out.push(seg);
  }
  if (out.length === 0) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  return { ok: true, segments: out, posix: out.join('/') };
}

function hasPathPrefixCaseInsensitive(childPosix, parentPosix) {
  const c = childPosix.toLowerCase();
  const p = parentPosix.toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

async function checkAncestorSymlinksWithPortAsync(io, baseDir, relSegments) {
  const isSym = typeof io.isSymbolicLinkAsync === 'function' ? io.isSymbolicLinkAsync : (p) => io.isSymbolicLinkSync(p);
  let cur = baseDir;
  if (await isSym(cur)) return true;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = io.join(cur, relSegments[i]);
    if (await isSym(cur)) return true;
  }
  return false;
}

async function resolveConfinedScriptPathAsync(
  relScript,
  pluginDir,
  { pluginsRootDir = null, checkExists = true, fsPort = null } = {}
) {
  if (!checkExists || !fsPort) {
    return resolveConfinedScriptPath(relScript, pluginDir, { pluginsRootDir, checkExists, fsPort });
  }
  const io = assertFileSystemPort(fsPort);
  if (
    typeof io.existsAsync !== 'function' ||
    typeof io.isFileAsync !== 'function' ||
    typeof io.realpathAsync !== 'function'
  ) {
    return resolveConfinedScriptPath(relScript, pluginDir, { pluginsRootDir, checkExists, fsPort });
  }
  const staticCheck = resolveConfinedScriptPath(relScript, pluginDir, {
    pluginsRootDir,
    checkExists: false,
    fsPort: io,
  });
  if (!staticCheck.ok) return staticCheck;
  const resolvedBase = io.resolve(pluginDir);
  const resolvedTarget = staticCheck.resolvedPath;
  const rel = io.relative(resolvedBase, resolvedTarget);
  const relSegs = rel.split(/[\\/]+/).filter(Boolean);
  if (await checkAncestorSymlinksWithPortAsync(io, resolvedBase, relSegs)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  if (!(await io.existsAsync(resolvedTarget)) || !(await io.isFileAsync(resolvedTarget))) {
    return { ok: false, reason: 'ERR_ENTRY_SCRIPT_NOT_FOUND', resolvedPath: resolvedTarget };
  }
  try {
    const realBase = await io.realpathAsync(resolvedBase);
    if (pluginsRootDir) {
      const realRoot = await io.realpathAsync(io.resolve(pluginsRootDir));
      const realRootRel = io.relative(realRoot, realBase);
      if (!realRootRel || isEscapingRelativePath(realRootRel, io.sep) || io.isAbsolute(realRootRel)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = await io.realpathAsync(resolvedTarget);
    const realRel = io.relative(realBase, realTarget);
    if (!realRel || isEscapingRelativePath(realRel, io.sep) || io.isAbsolute(realRel)) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function checkAncestorSymlinksWithPort(io, baseDir, relSegments) {
  let cur = baseDir;
  if (io.isSymbolicLinkSync(cur)) return true;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = io.join(cur, relSegments[i]);
    if (io.isSymbolicLinkSync(cur)) return true;
  }
  return false;
}

function resolveConfinedScriptPath(
  relScript,
  pluginDir,
  { pluginsRootDir = null, checkExists = true, fsPort = null } = {}
) {
  if (typeof relScript !== 'string' || !relScript.trim()) {
    return { ok: false, reason: 'EMPTY_ENTRY_SCRIPT' };
  }
  if (
    relScript !== relScript.trim() ||
    relScript.includes('\\') ||
    hasControlChar(relScript) ||
    relScript !== relScript.normalize('NFC') ||
    hasTrailingDotOrSpaceSegment(relScript) ||
    hasDisallowedEntrySegmentOrColon(relScript) ||
    relScript.startsWith('/') ||
    relScript.split('/').includes('..')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  const portable = normalizePortableSegments(relScript);
  if (
    portable.isAbs ||
    !portable.normalized ||
    portable.normalized === '..' ||
    portable.normalized.startsWith('../') ||
    portable.normalized.includes('/../')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (!fsPort) {
    if (checkExists) return { ok: false, reason: 'ERR_FS_PORT_REQUIRED' };
    const baseClean = stripTrailingPathSeparators(pluginDir);
    return { ok: true, resolvedPath: baseClean ? `${baseClean}/${portable.normalized}` : portable.normalized };
  }

  const io = assertFileSystemPort(fsPort);
  if (io.isAbsolute(relScript)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const normalized = io.normalize(portable.normalized);
  if (
    isEscapingRelativePath(normalized, io.sep) ||
    normalized.includes(`${io.sep}..${io.sep}`) ||
    normalized.includes('/../')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const resolvedBase = io.resolve(pluginDir);
  const resolvedTarget = io.resolve(resolvedBase, normalized);
  const rel = io.relative(resolvedBase, resolvedTarget);
  if (!rel || isEscapingRelativePath(rel, io.sep) || io.isAbsolute(rel)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (pluginsRootDir) {
    const resolvedRoot = io.resolve(pluginsRootDir);
    const rootRel = io.relative(resolvedRoot, resolvedBase);
    if (!rootRel || isEscapingRelativePath(rootRel, io.sep) || io.isAbsolute(rootRel)) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
    }
  }

  if (!checkExists) {
    return { ok: true, resolvedPath: resolvedTarget };
  }

  const relSegs = rel.split(/[\\/]+/).filter(Boolean);
  if (checkAncestorSymlinksWithPort(io, resolvedBase, relSegs)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  if (!io.existsSync(resolvedTarget) || !io.isFileSync(resolvedTarget)) {
    return { ok: false, reason: 'ERR_ENTRY_SCRIPT_NOT_FOUND', resolvedPath: resolvedTarget };
  }

  try {
    const realBase = io.realpathSync(resolvedBase);
    if (pluginsRootDir) {
      const realRoot = io.realpathSync(io.resolve(pluginsRootDir));
      const realRootRel = io.relative(realRoot, realBase);
      if (!realRootRel || isEscapingRelativePath(realRootRel, io.sep) || io.isAbsolute(realRootRel)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = io.realpathSync(resolvedTarget);
    const realRel = io.relative(realBase, realTarget);
    if (!realRel || isEscapingRelativePath(realRel, io.sep) || io.isAbsolute(realRel)) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function validateBundleExcludeDirs(rawExclude, entryPosix) {
  if (rawExclude === undefined) return { ok: true };
  if (!Array.isArray(rawExclude) || rawExclude.length > 16) {
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID };
  }
  for (let i = 0; i < rawExclude.length; i += 1) {
    const item = rawExclude[i];
    if (typeof item !== 'string' || BUNDLE_WILDCARD_RE.test(item)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
    const parsed = parseSafePosixSubpath(item);
    if (!parsed.ok) return parsed;
    if (hasPathPrefixCaseInsensitive(entryPosix, parsed.posix)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
  }
  return { ok: true };
}

function validateRendererBundleStaticSpec(bundleSpec, mainHookScript) {
  if (!bundleSpec || typeof bundleSpec !== 'object' || Array.isArray(bundleSpec)) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }
  if (bundleSpec.format !== RENDERER_BUNDLE_FORMATS.CJS) {
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID };
  }
  const rootParsed = parseSafePosixSubpath(bundleSpec.rootDir);
  if (!rootParsed.ok) {
    return { ok: false, reason: rootParsed.reason };
  }
  for (let i = 0; i < rootParsed.segments.length; i += 1) {
    const low = rootParsed.segments[i].toLowerCase();
    if (low === 'data') {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
    if (FORBIDDEN_BUNDLE_ROOT_DIRS.has(low)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
  }
  const entryParsed = parseSafePosixSubpath(bundleSpec.entryFile, {
    allowEscapeReason: 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE',
  });
  if (!entryParsed.ok) {
    return { ok: false, reason: entryParsed.reason };
  }
  if (!BUNDLE_ENTRY_EXT_RE.test(entryParsed.posix) || BUNDLE_TEST_SPEC_RE.test(entryParsed.posix)) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const excludeRes = validateBundleExcludeDirs(bundleSpec.excludeDirs, entryParsed.posix);
  if (!excludeRes.ok) {
    return { ok: false, reason: excludeRes.reason };
  }
  if (typeof mainHookScript === 'string' && mainHookScript.trim()) {
    const mhNorm = normalizePortableSegments(mainHookScript.trim());
    if (!mhNorm.isAbs && mhNorm.normalized && hasPathPrefixCaseInsensitive(mhNorm.normalized, rootParsed.posix)) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
  }
  return {
    ok: true,
    rootSegments: rootParsed.segments,
    rootPosix: rootParsed.posix,
    entrySegments: entryParsed.segments,
    entryPosix: entryParsed.posix,
  };
}

function isConfinedWithinRealDir(io, baseReal, targetReal) {
  const rel = io.relative(baseReal, targetReal);
  return Boolean(rel) && !isEscapingRelativePath(rel, io.sep) && !io.isAbsolute(rel);
}

function checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec) {
  if (realRoot !== null && !isConfinedWithinRealDir(io, realRoot, realBase)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
  }
  if (!isConfinedWithinRealDir(io, realBase, realBundleRoot)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const relBundleFromBase = io.relative(realBase, realBundleRoot).replace(/\\/g, '/');
  if (hasPathPrefixCaseInsensitive(relBundleFromBase, 'data')) {
    return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
  }
  if (!isConfinedWithinRealDir(io, realBundleRoot, realEntry)) {
    return { ok: false, reason: 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE' };
  }
  if (mainHookRealPath) {
    const mhRel = io.relative(realBundleRoot, mainHookRealPath).replace(/\\/g, '/');
    if (mhRel === '' || (!isEscapingRelativePath(mhRel, '/') && !io.isAbsolute(mhRel))) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
    const normMh = mainHookRealPath.replace(/\\/g, '/');
    const normRoot = realBundleRoot.replace(/\\/g, '/');
    if (hasPathPrefixCaseInsensitive(normMh, normRoot)) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
  }
  return {
    ok: true,
    rendererBundleRoot: realBundleRoot,
    rendererBundleEntry: realEntry,
    rendererBundleEntryKey: staticSpec.entryPosix,
  };
}

function precheckBundleRootConfinement(io, pluginDir, pluginsRootDir) {
  const resolvedBase = io.resolve(pluginDir);
  if (pluginsRootDir && !isConfinedWithinRealDir(io, io.resolve(pluginsRootDir), resolvedBase)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
  }
  return { ok: true, resolvedBase };
}

function resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath }) {
  const baseCheck = precheckBundleRootConfinement(io, pluginDir, pluginsRootDir);
  if (!baseCheck.ok) return baseCheck;
  const { resolvedBase } = baseCheck;
  if (checkAncestorSymlinksWithPort(io, resolvedBase, staticSpec.rootSegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const bundleRootCand = io.resolve(resolvedBase, ...staticSpec.rootSegments);
  if (!io.existsSync(bundleRootCand) || !io.isDirectorySync(bundleRootCand)) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND };
  }
  if (checkAncestorSymlinksWithPort(io, bundleRootCand, staticSpec.entrySegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const entryCand = io.resolve(bundleRootCand, ...staticSpec.entrySegments);
  if (!io.existsSync(entryCand) || !io.isFileSync(entryCand)) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND };
  }
  try {
    const realBase = io.realpathSync(resolvedBase);
    const realRoot = pluginsRootDir ? io.realpathSync(io.resolve(pluginsRootDir)) : null;
    const realBundleRoot = io.realpathSync(bundleRootCand);
    const realEntry = io.realpathSync(entryCand);
    return checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec);
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function resolveEffectiveHostSurface(hostSurface, hostProfileId) {
  if (typeof hostSurface === 'string' && hostSurface.trim()) return hostSurface.trim();
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-remote-web')) return HOST_SURFACES.REMOTE_WEB;
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-desktop')) return HOST_SURFACES.DESKTOP;
  return null;
}

function validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) {
  if (!hostProfileId) return null;
  if (Array.isArray(compat.excludeHostProfiles) && compat.excludeHostProfiles.includes(hostProfileId)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
      errors: [`Host profile "${hostProfileId}" is excluded by compatibility.excludeHostProfiles`],
    };
  }
  if (Array.isArray(compat.hostProfiles) && compat.hostProfiles.length > 0) {
    if (!compat.hostProfiles.includes(hostProfileId)) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile in [${compat.hostProfiles.join(', ')}], current is "${hostProfileId}"`],
      };
    }
    return null;
  }
  if (compat.hostProfile && compat.hostProfile !== hostProfileId) {
    const acceptedCompat =
      Array.isArray(compatibleHostProfiles) && compatibleHostProfiles.includes(compat.hostProfile);
    if (!acceptedCompat) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile "${compat.hostProfile}", current is "${hostProfileId}"`],
      };
    }
  }
  return null;
}

function validateMinHostVersionCompatibility(minHostVersion, hostVersion) {
  if (!minHostVersion) return null;
  if (!parseSemver(minHostVersion)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 minHostVersion: ${minHostVersion}`],
    };
  }
  if (hostVersion !== undefined) {
    const cmp = compareSemver(hostVersion, minHostVersion);
    if (cmp === null || cmp < 0) {
      return {
        ok: false,
        reason: 'ERR_INCOMPATIBLE_HOST_VERSION',
        errors: [`Requires hostVersion >= ${minHostVersion}, current is ${hostVersion}`],
      };
    }
  }
  return null;
}

function validateDefensiveMinHostVersionPrecheck(manifest, hostVersion) {
  if (hostVersion === undefined) return null;
  const compat = manifest.compatibility;
  if (!compat || typeof compat !== 'object' || Array.isArray(compat)) return null;
  if (typeof compat.minHostVersion !== 'string' || !parseSemver(compat.minHostVersion)) return null;
  const cmp = compareSemver(hostVersion, compat.minHostVersion);
  if (cmp === null || cmp < 0) {
    return {
      ok: false,
      reason: 'ERR_INCOMPATIBLE_HOST_VERSION',
      errors: [`Requires hostVersion >= ${compat.minHostVersion}, current is ${hostVersion}`],
    };
  }
  return null;
}

function validateCompatibilityBlock(compat, { hostSurface, hostProfileId, compatibleHostProfiles, hostVersion }) {
  if (!compat) return null;
  const effectiveHostSurface = resolveEffectiveHostSurface(hostSurface, hostProfileId);
  if (
    effectiveHostSurface &&
    Array.isArray(compat.surfaces) &&
    compat.surfaces.length > 0 &&
    !compat.surfaces.includes(effectiveHostSurface)
  ) {
    return {
      ok: false,
      reason: 'ERR_INCOMPATIBLE_HOST_SURFACE',
      errors: [`Requires host surface in [${compat.surfaces.join(', ')}], current is "${effectiveHostSurface}"`],
    };
  }
  return (
    validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) ||
    validateMinHostVersionCompatibility(compat.minHostVersion, hostVersion)
  );
}

function filterSupportedCapabilities(caps, supportedCapabilities) {
  const skippedCapabilities = [];
  if (!Array.isArray(supportedCapabilities) || supportedCapabilities.length === 0) {
    return { ok: true, skippedCapabilities };
  }
  const supportedSet = new Set(supportedCapabilities);
  let supportedCount = 0;
  for (const c of caps) {
    if (supportedSet.has(c)) supportedCount += 1;
    else skippedCapabilities.push(c);
  }
  if (supportedCount === 0) {
    return {
      ok: false,
      reason: 'ERR_UNSUPPORTED_HOST_CAPABILITY',
      errors: [
        `None of declared capabilities [${Array.from(caps).join(', ')}] are supported by host [${supportedCapabilities.join(', ')}]`,
      ],
    };
  }
  return { ok: true, skippedCapabilities };
}

function validateCapabilitiesAndEntries(manifest, supportedCapabilities) {
  const caps = new Set(manifest.capabilities || []);
  const supportRes = filterSupportedCapabilities(caps, supportedCapabilities);
  if (!supportRes.ok) return supportRes;
  const entry = manifest.entry || {};
  const integrity = manifest.integrity && typeof manifest.integrity === 'object' ? manifest.integrity : null;
  const hasRendererBundle = Boolean(entry.rendererBundle && typeof entry.rendererBundle === 'object');
  const hasRendererIntegrity = Boolean(integrity && integrity.rendererBundleSha256 != null);
  const checks = [
    [caps.has(CAPABILITIES.RENDERER) && !hasRendererBundle, 'ERR_MISSING_RENDERER_ENTRY', 'Capability "renderer" requires entry.rendererBundle'],
    [caps.has(CAPABILITIES.MAIN_HOOK) && !entry.mainHookScript, 'ERR_MISSING_MAIN_HOOK_ENTRY', 'Capability "mainHook" requires entry.mainHookScript'],
    [!caps.has(CAPABILITIES.RENDERER) && hasRendererBundle, 'ERR_UNDECLARED_RENDERER_CAPABILITY', 'entry.rendererBundle declared without "renderer" capability'],
    [!caps.has(CAPABILITIES.RENDERER) && hasRendererIntegrity, CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID, 'integrity.rendererBundleSha256 forbidden without "renderer" capability'],
    [!caps.has(CAPABILITIES.MAIN_HOOK) && Boolean(entry.mainHookScript), 'ERR_UNDECLARED_MAIN_HOOK_CAPABILITY', 'entry.mainHookScript declared without "mainHook" capability'],
  ];
  for (const [failed, reason, message] of checks) {
    if (failed) return { ok: false, reason, errors: [message] };
  }
  return { ok: true, caps, skippedCapabilities: supportRes.skippedCapabilities, entry };
}

function validateDocumentTransformSlot(slotDef, manifest) {
  if (slotDef.shadow === true) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW',
      errors: ['document-transform slot cannot set shadow: true'],
    };
  }
  if (slotDef.scope !== SLOT_SCOPES.NATIVE_HOST_ONLY) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED',
      errors: ['document-transform slot MUST explicitly set scope: "native-host-only"'],
    };
  }
  if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
      errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
    };
  }
  return null;
}

function validateUiSlotsAndDomTransform(manifest, perms) {
  const uiSlots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  const seenSlotIds = new Set();
  let hasDocumentTransformSlot = false;
  for (const s of uiSlots) {
    if (seenSlotIds.has(s.slotId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_SLOT_ID_IN_MANIFEST',
        errors: [`Duplicate slotId "${s.slotId}" within the same manifest`],
      };
    }
    seenSlotIds.add(s.slotId);
    if (s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) {
      hasDocumentTransformSlot = true;
      const dtErr = validateDocumentTransformSlot(s, manifest);
      if (dtErr) return dtErr;
    }
  }
  if (perms && perms.dom && perms.dom.documentTransform === true) {
    hasDocumentTransformSlot = true;
    if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
        errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
      };
    }
  }
  return { ok: true, hasDocumentTransformSlot };
}

function validateSettingsBridgeDecl(settingsBridge) {
  if (!settingsBridge || typeof settingsBridge !== 'object') return null;
  if (isReservedSettingsFileName(settingsBridge.fileName)) {
    return {
      ok: false,
      reason: 'ERR_RESERVED_SETTINGS_BRIDGE_FILE',
      errors: [`settingsBridge.fileName "${String(settingsBridge.fileName || '')}" is reserved or invalid`],
    };
  }
  if (
    Object.hasOwn(settingsBridge, 'rejectSecrets') &&
    settingsBridge.rejectSecrets !== undefined &&
    typeof settingsBridge.rejectSecrets !== 'boolean'
  ) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: ['settingsBridge.rejectSecrets must be a boolean'],
    };
  }
  return null;
}

function validateSingleConfigBridgeScopes(configBridgeObj) {
  if (!configBridgeObj || typeof configBridgeObj !== 'object' || !Array.isArray(configBridgeObj.scopes)) {
    return null;
  }
  const seenScopes = new Set();
  for (const sc of configBridgeObj.scopes) {
    if (!sc || typeof sc.scopeId !== 'string') continue;
    if (seenScopes.has(sc.scopeId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_CONFIG_SCOPE_IN_MANIFEST',
        errors: [`Duplicate configBridge scopeId "${sc.scopeId}" within the same manifest`],
      };
    }
    seenScopes.add(sc.scopeId);
  }
  return null;
}

function canonicalizeConfigBridgeScopes(configBridgeObj) {
  return configBridgeObj.scopes
    .filter((sc) => sc && typeof sc === 'object' && typeof sc.scopeId === 'string')
    .map((sc) => ({
      scopeId: sc.scopeId,
      access: sc.access === 'rw' ? 'rw' : 'ro',
      maxBytes:
        Number.isInteger(sc.maxBytes) && sc.maxBytes >= 1024 && sc.maxBytes <= 262144 ? sc.maxBytes : 262144,
    }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : Number(a.scopeId > b.scopeId)));
}

function validateConfigBridgeDecl(manifest) {
  const permsConfig =
    manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions.configBridge : null;
  const topConfig = manifest.configBridge && typeof manifest.configBridge === 'object' ? manifest.configBridge : null;
  const dupErr = validateSingleConfigBridgeScopes(topConfig) || validateSingleConfigBridgeScopes(permsConfig);
  if (dupErr) return dupErr;
  if (topConfig && Array.isArray(topConfig.scopes) && permsConfig && Array.isArray(permsConfig.scopes)) {
    const topCanon = canonicalizeConfigBridgeScopes(topConfig);
    const permsCanon = canonicalizeConfigBridgeScopes(permsConfig);
    if (JSON.stringify(topCanon) !== JSON.stringify(permsCanon)) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
        errors: ['Conflicting configBridge and permissions.configBridge declarations within the same manifest'],
      };
    }
  }
  return null;
}

function validateRestrictedTrustPolicy(caps, hasDocumentTransformSlot, reqs) {
  const forbiddenChecks = [
    [caps.has(CAPABILITIES.MAIN_HOOK), 'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN', 'Restricted plugins cannot declare "mainHook" capability; requires trustLevel: "trusted" and host trust approval'],
    [hasDocumentTransformSlot, 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN', 'Restricted plugins cannot declare "document-transform" slot; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSettingsBridge, 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "settingsBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasConfigBridge, 'ERR_RESTRICTED_CONFIG_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "configBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasLocalLoopback, CORE_ERROR_CODES.RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN, 'Restricted plugins cannot declare "permissions.net.localLoopback"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasHostServiceProvide, 'ERR_RESTRICTED_HOST_SERVICE_FORBIDDEN', 'Restricted plugins cannot provide well-known "host.*" services; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSecrets, CORE_ERROR_CODES.RESTRICTED_SECRETS_FORBIDDEN, 'Restricted plugins cannot declare "permissions.secrets"; requires trustLevel: "trusted" and host trust approval'],
  ];
  for (const [violated, reason, msg] of forbiddenChecks) {
    if (violated) return { ok: false, reason, errors: [msg] };
  }
  return null;
}

function validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts) {
  if (!perms) return null;
  if (perms.net) {
    const netCheck = validateNetPermissions(perms.net, {
      trustLevel: effectiveTrustLevel,
      forbiddenHosts: Array.isArray(forbiddenNetHosts) ? forbiddenNetHosts : [],
    });
    if (!netCheck.ok) return { ok: false, reason: netCheck.reason, errors: netCheck.errors || [netCheck.reason] };
  }
  if (perms.secrets) {
    const secretsCheck = validateSecretsPermissions(perms.secrets, { trustLevel: effectiveTrustLevel });
    if (!secretsCheck.ok) {
      return { ok: false, reason: secretsCheck.reason, errors: secretsCheck.errors || [secretsCheck.reason] };
    }
  }
  if (perms.services) {
    const svcCheck = validateServicePermissions(manifest.pluginId, perms.services);
    if (!svcCheck.ok) return { ok: false, reason: svcCheck.reason, errors: svcCheck.errors || [svcCheck.reason] };
  }
  return null;
}

function computePluginDirectory(pluginId, pluginsRootDir, activeFsPort) {
  if (activeFsPort) {
    return pluginsRootDir ? activeFsPort.join(pluginsRootDir, pluginId) : activeFsPort.join('plugins', pluginId);
  }
  return pluginsRootDir ? `${stripTrailingPathSeparators(pluginsRootDir)}/${pluginId}` : `plugins/${pluginId}`;
}

function resolveManifestEntryPaths(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort }) {
  const pluginDir = computePluginDirectory(manifest.pluginId, pluginsRootDir, activeFsPort);
  const resolvedEntries = {
    pluginRootDir: activeFsPort ? activeFsPort.resolve(pluginDir) : pluginDir,
    rendererBundleRoot: null,
    rendererBundleEntry: null,
    rendererBundleEntryKey: null,
    mainHookScript: null,
  };
  const mustCheckDisk = Boolean(checkFilesExist && pluginsRootDir);

  if (entry.mainHookScript) {
    const checkMhExists = mustCheckDisk && !skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK);
    const mhRes = resolveConfinedScriptPath(entry.mainHookScript, pluginDir, {
      pluginsRootDir,
      checkExists: checkMhExists,
      fsPort: activeFsPort,
    });
    if (!mhRes.ok) return { ok: false, reason: mhRes.reason, errors: [`mainHookScript: ${mhRes.reason}`] };
    if (checkMhExists || !skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK)) {
      resolvedEntries.mainHookScript = mhRes.resolvedPath;
    }
  }

  if (entry.rendererBundle) {
    const staticSpec = validateRendererBundleStaticSpec(entry.rendererBundle, entry.mainHookScript);
    if (!staticSpec.ok) {
      return { ok: false, reason: staticSpec.reason, errors: [`rendererBundle: ${staticSpec.reason}`] };
    }
    if (!skippedCapabilities.includes(CAPABILITIES.RENDERER)) {
      if (!activeFsPort) {
        if (mustCheckDisk) {
          return { ok: false, reason: 'ERR_FS_PORT_REQUIRED', errors: ['rendererBundle: ERR_FS_PORT_REQUIRED'] };
        }
        const baseClean = stripTrailingPathSeparators(pluginDir);
        const bundleRoot = baseClean ? `${baseClean}/${staticSpec.rootPosix}` : staticSpec.rootPosix;
        resolvedEntries.rendererBundleRoot = bundleRoot;
        resolvedEntries.rendererBundleEntry = `${bundleRoot}/${staticSpec.entryPosix}`;
        resolvedEntries.rendererBundleEntryKey = staticSpec.entryPosix;
        return { ok: true, resolvedEntries };
      }
      const io = assertFileSystemPort(activeFsPort);
      if (!mustCheckDisk) {
        const resolvedBase = io.resolve(pluginDir);
        const bundleRoot = io.resolve(resolvedBase, ...staticSpec.rootSegments);
        resolvedEntries.rendererBundleRoot = bundleRoot;
        resolvedEntries.rendererBundleEntry = io.resolve(bundleRoot, ...staticSpec.entrySegments);
        resolvedEntries.rendererBundleEntryKey = staticSpec.entryPosix;
        return { ok: true, resolvedEntries };
      }
      const diskRes = resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, {
        pluginsRootDir,
        mainHookRealPath: resolvedEntries.mainHookScript,
      });
      if (!diskRes.ok) {
        return { ok: false, reason: diskRes.reason, errors: [`rendererBundle: ${diskRes.reason}`] };
      }
      resolvedEntries.rendererBundleRoot = diskRes.rendererBundleRoot;
      resolvedEntries.rendererBundleEntry = diskRes.rendererBundleEntry;
      resolvedEntries.rendererBundleEntryKey = diskRes.rendererBundleEntryKey;
    }
  }

  return { ok: true, resolvedEntries };
}

async function resolveConfinedRendererBundleOnDiskAsync(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath }) {
  if (
    typeof io.existsAsync !== 'function' ||
    typeof io.isDirectoryAsync !== 'function' ||
    typeof io.isFileAsync !== 'function' ||
    typeof io.realpathAsync !== 'function'
  ) {
    return resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath });
  }
  const baseCheck = precheckBundleRootConfinement(io, pluginDir, pluginsRootDir);
  if (!baseCheck.ok) return baseCheck;
  const { resolvedBase } = baseCheck;
  if (await checkAncestorSymlinksWithPortAsync(io, resolvedBase, staticSpec.rootSegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const bundleRootCand = io.resolve(resolvedBase, ...staticSpec.rootSegments);
  if (!(await io.existsAsync(bundleRootCand)) || !(await io.isDirectoryAsync(bundleRootCand))) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND };
  }
  if (await checkAncestorSymlinksWithPortAsync(io, bundleRootCand, staticSpec.entrySegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const entryCand = io.resolve(bundleRootCand, ...staticSpec.entrySegments);
  if (!(await io.existsAsync(entryCand)) || !(await io.isFileAsync(entryCand))) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND };
  }
  try {
    const realBase = await io.realpathAsync(resolvedBase);
    const realRoot = pluginsRootDir ? await io.realpathAsync(io.resolve(pluginsRootDir)) : null;
    const realBundleRoot = await io.realpathAsync(bundleRootCand);
    const realEntry = await io.realpathAsync(entryCand);
    return checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec);
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

async function resolveManifestEntryPathsAsync(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort }) {
  const mustCheckDisk = Boolean(checkFilesExist && pluginsRootDir);
  if (!mustCheckDisk || !activeFsPort) {
    return resolveManifestEntryPaths(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort });
  }
  const pluginDir = computePluginDirectory(manifest.pluginId, pluginsRootDir, activeFsPort);
  const resolvedEntries = {
    pluginRootDir: activeFsPort.resolve(pluginDir),
    rendererBundleRoot: null,
    rendererBundleEntry: null,
    rendererBundleEntryKey: null,
    mainHookScript: null,
  };

  if (entry.mainHookScript) {
    if (!skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK)) {
      const mhRes = await resolveConfinedScriptPathAsync(entry.mainHookScript, pluginDir, {
        pluginsRootDir,
        checkExists: true,
        fsPort: activeFsPort,
      });
      if (!mhRes.ok) return { ok: false, reason: mhRes.reason, errors: [`mainHookScript: ${mhRes.reason}`] };
      resolvedEntries.mainHookScript = mhRes.resolvedPath;
    } else {
      const mhStatic = resolveConfinedScriptPath(entry.mainHookScript, pluginDir, {
        pluginsRootDir,
        checkExists: false,
        fsPort: activeFsPort,
      });
      if (!mhStatic.ok) return { ok: false, reason: mhStatic.reason, errors: [`mainHookScript: ${mhStatic.reason}`] };
    }
  }

  if (entry.rendererBundle) {
    const staticSpec = validateRendererBundleStaticSpec(entry.rendererBundle, entry.mainHookScript);
    if (!staticSpec.ok) {
      return { ok: false, reason: staticSpec.reason, errors: [`rendererBundle: ${staticSpec.reason}`] };
    }
    if (!skippedCapabilities.includes(CAPABILITIES.RENDERER)) {
      const io = assertFileSystemPort(activeFsPort);
      const diskRes = await resolveConfinedRendererBundleOnDiskAsync(io, pluginDir, staticSpec, {
        pluginsRootDir,
        mainHookRealPath: resolvedEntries.mainHookScript,
      });
      if (!diskRes.ok) {
        return { ok: false, reason: diskRes.reason, errors: [`rendererBundle: ${diskRes.reason}`] };
      }
      resolvedEntries.rendererBundleRoot = diskRes.rendererBundleRoot;
      resolvedEntries.rendererBundleEntry = diskRes.rendererBundleEntry;
      resolvedEntries.rendererBundleEntryKey = diskRes.rendererBundleEntryKey;
    }
  }

  return { ok: true, resolvedEntries };
}

function validateManifestEnvelope(manifest, validateV4, hostVersion) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'INVALID_MANIFEST_OBJECT', errors: ['Manifest must be a JSON object'] };
  }
  const preMinVerErr = validateDefensiveMinHostVersionPrecheck(manifest, hostVersion);
  if (preMinVerErr) return preMinVerErr;

  if (manifest.schemaVersion !== 4) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.UNSUPPORTED_MANIFEST_SCHEMA_VERSION,
      errors: [`/schemaVersion must be 4 (got ${String(manifest.schemaVersion)})`],
    };
  }
  if (!validateV4(manifest)) {
    const errors = (validateV4.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`);
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID, errors };
  }
  const idCheck = validatePluginId(manifest.pluginId);
  if (!idCheck.ok) {
    return { ok: false, reason: idCheck.reason, errors: [`Invalid or forbidden pluginId: ${manifest.pluginId}`] };
  }
  if (manifest.version !== undefined && !parseSemver(manifest.version)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 version: ${String(manifest.version)}`],
    };
  }
  return null;
}

function validateManifestStaticPhases(manifest, validateV4, opts) {
  const {
    hostProfileId = null,
    hostSurface = null,
    compatibleHostProfiles = null,
    supportedCapabilities = null,
    forbiddenNetHosts = null,
    hostVersion = undefined,
  } = opts;
  const envErr = validateManifestEnvelope(manifest, validateV4, hostVersion);
  if (envErr) return { ok: false, err: envErr };

  const compatErr = validateCompatibilityBlock(manifest.compatibility, {
    hostSurface,
    hostProfileId,
    compatibleHostProfiles,
    hostVersion,
  });
  if (compatErr) return { ok: false, err: compatErr };

  const capRes = validateCapabilitiesAndEntries(manifest, supportedCapabilities);
  if (!capRes.ok) return { ok: false, err: capRes };

  const perms = manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
  const bridgeErr = validateSettingsBridgeDecl(manifest.settingsBridge) || validateConfigBridgeDecl(manifest);
  if (bridgeErr) return { ok: false, err: bridgeErr };

  const slotRes = validateUiSlotsAndDomTransform(manifest, perms);
  if (!slotRes.ok) return { ok: false, err: slotRes };

  const declaredTrust = manifest.trustLevel || null;
  const reqs = getPrivilegedRequirements(manifest);
  const effectiveTrustLevel = declaredTrust || TRUST_LEVELS.RESTRICTED;
  if (effectiveTrustLevel === TRUST_LEVELS.RESTRICTED) {
    const trustErr = validateRestrictedTrustPolicy(capRes.caps, slotRes.hasDocumentTransformSlot, reqs);
    if (trustErr) return { ok: false, err: trustErr };
  }

  const permErr = validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts);
  if (permErr) return { ok: false, err: permErr };

  return { ok: true, capRes, slotRes, declaredTrust, reqs, effectiveTrustLevel };
}

function buildValidatedManifestResult(manifest, pre, entryRes) {
  const normalizedManifest = normalizeManifest(manifest);
  return {
    ok: true,
    pluginId: manifest.pluginId,
    sourceSchemaVersion: normalizedManifest.sourceSchemaVersion,
    rendererMode: normalizedManifest.rendererMode,
    loadOrder: normalizedManifest.loadOrder,
    trustLevel: pre.effectiveTrustLevel,
    implicitTrustLevel: !pre.declaredTrust,
    requiresTrustApproval: pre.reqs.requiresTrustApproval,
    privilegedCapabilities: pre.reqs.privilegedCapabilities,
    hasDocumentTransformSlot: pre.slotRes.hasDocumentTransformSlot,
    hasSettingsBridge: pre.reqs.hasSettingsBridge,
    hasConfigBridge: pre.reqs.hasConfigBridge,
    hasSecrets: pre.reqs.hasSecrets,
    skippedCapabilities: pre.capRes.skippedCapabilities,
    resolvedEntries: entryRes.resolvedEntries,
    manifest: normalizedManifest,
    rawManifest: manifest,
  };
}

/**
 * Creates a reusable `AddonManifest.v4` validator bound to optional schema validators and a {@link import('./fs-port').FileSystemPort}.
 *
 * @param {{ validators?: Record<number, Function> | null, fsPort?: import('./fs-port').FileSystemPort | null }} [deps]
 * @returns {{ validate: (manifest: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>, validateAsync: (manifest: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<Record<string, unknown>> }}
 */
function createManifestValidator({ validators = null, fsPort = null } = {}) {
  const defaultFsPort = fsPort ? assertFileSystemPort(fsPort) : null;
  const validateV4 = (validators && validators[4]) || defaultValidateV4;

  function validate(manifest, opts = {}) {
    const pre = validateManifestStaticPhases(manifest, validateV4, opts);
    if (!pre.ok) return pre.err;
    const activeFsPort = opts.fsPort ? assertFileSystemPort(opts.fsPort) : defaultFsPort;
    const entryRes = resolveManifestEntryPaths(manifest, pre.capRes.entry, pre.capRes.skippedCapabilities, {
      pluginsRootDir: opts.pluginsRootDir ?? null,
      checkFilesExist: opts.checkFilesExist ?? false,
      activeFsPort,
    });
    if (!entryRes.ok) return entryRes;
    return buildValidatedManifestResult(manifest, pre, entryRes);
  }

  async function validateAsync(manifest, opts = {}) {
    const pre = validateManifestStaticPhases(manifest, validateV4, opts);
    if (!pre.ok) return pre.err;
    const activeFsPort = opts.fsPort ? assertFileSystemPort(opts.fsPort) : defaultFsPort;
    const entryRes = await resolveManifestEntryPathsAsync(manifest, pre.capRes.entry, pre.capRes.skippedCapabilities, {
      pluginsRootDir: opts.pluginsRootDir ?? null,
      checkFilesExist: opts.checkFilesExist ?? false,
      activeFsPort,
    });
    if (!entryRes.ok) return entryRes;
    return buildValidatedManifestResult(manifest, pre, entryRes);
  }

  return Object.freeze({ validate, validateAsync });
}

const defaultValidator = createManifestValidator();

function validateAddonManifest(manifest, opts = {}) {
  return defaultValidator.validate(manifest, opts);
}

async function validateAddonManifestAsync(manifest, opts = {}) {
  return defaultValidator.validateAsync(manifest, opts);
}

const manifestValidatorExports = {
  MANIFEST_SCHEMA_V4,
  isReservedSettingsFileName,
  validatePluginId,
  parseSemver,
  compareSemver,
  resolveConfinedScriptPath,
  resolveConfinedScriptPathAsync,
  validateRendererBundleStaticSpec,
  createManifestValidator,
  validateAddonManifest,
  validateAddonManifestAsync,
};

Object.defineProperty(manifestValidatorExports, 'FORBIDDEN_IDS', {
  enumerable: true,
  get() {
    return new Set(FORBIDDEN_ID_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'RESERVED_SETTINGS_BRIDGE_FILES', {
  enumerable: true,
  get() {
    return new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'SETTINGS_FILE_RE', {
  enumerable: true,
  get() {
    return new RegExp(SETTINGS_FILE_RE.source, SETTINGS_FILE_RE.flags);
  },
});
Object.defineProperty(manifestValidatorExports, 'PLUGIN_ID_RE', {
  enumerable: true,
  get() {
    return new RegExp(PLUGIN_ID_RE.source, PLUGIN_ID_RE.flags);
  },
});

module.exports = manifestValidatorExports;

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
  module.exports = __req("./manifest-validator.js");
})();
