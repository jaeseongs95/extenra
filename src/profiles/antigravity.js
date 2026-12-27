'use strict';

/**
 * Antigravity Desktop Default HostProfile (v2.0.0 — Purified).
 * All Antigravity-specific paths, Electron ASAR anchors, URL allowlists,
 * portal bridge settings, legacy no-translate attributes, and patch markers live exclusively here.
 *
 * ZERO consumer plugin slotIds, ZERO broad fallback selectors, and ZERO production env overrides.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  freezeEnum,
  CAPABILITIES,
  HOST_SURFACES,
  ACCESS_MODES,
  SLOT_KINDS,
  CONFIG_SCOPE_KINDS,
  CONFIG_ACTION_KINDS,
} = require('../core/domain-enums');

const ANTIGRAVITY_ANCHOR_KEYS = freezeEnum({
  ACTIVE_COMPOSER: 'active-composer',
  CONVERSATION_VIEW: 'conversation-view',
  AUTOMATION_PAGE: 'automation-page',
  CUSTOMIZATIONS_PAGE: 'customizations-page',
  MODAL_ROOT: 'modal-root',
  WORKSPACE: 'workspace',
});

const PATCH_MARKER = 'ADDON_HOST_LOADER_V2';
const PRIOR_HOST_MARKERS = Object.freeze(['ADDON_HOST_LOADER_V1']);
const LOADER_ENV_VAR = 'AGY_ADDON_HOST_LOADER_PATH';
const ISOLATED_WORLD_ID = 998;
const WINDOW_ORIGIN = 'http://127.0.0.1';

const MAIN_ANCHOR_TARGET = "electron_1.app.on('web-contents-created', (_event, contents) => {";
// Pre-L339 synchronous initMain(electron_1.app) entry:
// - Uses os.homedir() + path.isAbsolute() (NO process.env.AGY_ADDON_HOST_LOADER_PATH production override).
// - Runs BEFORE app.whenReady() so PortalArbiter can non-destructively wrap ipcMain.handle.
const MAIN_ANCHOR_REPLACEMENT =
  "/*ADDON_HOST_LOADER_V2*/try{let P=require('path'),L=require('fs').lstatSync,a=P.join(require('os').homedir(),'.gemini','antigravity'),p=P.join(a,'addon-host-loader.js'),k=(x,d)=>(x=L(x,{bigint:1}))&&!x.isSymbolicLink()&&(d?x.isDirectory():x.isFile()&&x.nlink<2n);if(P.isAbsolute(p)&&k(P.dirname(a),1)&&k(a,1)&&k(p))require(p).initMain(electron_1.app)}catch(e){e?.code!='ENOENT'&&process.stderr?.writable&&process.stderr.write(e+'\\n')}" +
  MAIN_ANCHOR_TARGET;

/**
 * Rejects UNC, mixed-slash UNC, Win32 device, or control-character paths before any filesystem probe.
 *
 * @param {unknown} candidatePath
 * @returns {boolean}
 */
function isUnsafeProfileProbePath(candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath) return true;
  if (/[\x00-\x1f\x7f]/.test(candidatePath)) return true;
  return /^(?:[\\/]{2}|\\\\[?.][\\/])/.test(candidatePath);
}

/**
 * Checks whether `candidatePath` is an existing non-symlink directory.
 *
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isExistingDirectoryNoFollow(candidatePath) {
  if (isUnsafeProfileProbePath(candidatePath)) return false;
  try {
    const st = fs.lstatSync(candidatePath);
    return Boolean(st && st.isDirectory() && !st.isSymbolicLink());
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
}

/**
 * Resolves antigravity paths.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, unknown>}
 */
function resolveAntigravityPaths(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const agyDir = path.join(home, '.gemini', 'antigravity');
  const configDir = path.join(home, '.gemini', 'config');
  const pluginsRoot = path.join(configDir, 'plugins');
  const configJsonPath = path.join(configDir, 'config.json');
  const mcpConfigPath = path.join(configDir, 'mcp_config.json');
  const mcpConfigLegacyPath = path.join(agyDir, 'mcp_config.json');
  const configBackupsDir = path.join(configDir, '.mcp-manager-backups');
  const addonsDir = path.join(agyDir, 'addons.d');
  const addonsLockPath = path.join(agyDir, 'addon-host-addons.lock');
  const loaderScriptPath = path.join(agyDir, 'addon-host-loader.js');
  const asarLockPath = path.join(agyDir, 'addon-host-asar.lock');
  const backupsDir = path.join(agyDir, 'backups');
  const trustPolicyPath = path.join(agyDir, 'trust-policy.json');
  const reconcileStatePath = path.join(agyDir, 'reconcile-state.json');
  const remotePrefsPath = path.join(agyDir, 'remote-preferences.json');
  const remoteDistDir =
    env && typeof env.AGY_REMOTE_DIST_DIR === 'string' && env.AGY_REMOTE_DIST_DIR.trim()
      ? path.resolve(env.AGY_REMOTE_DIST_DIR.trim())
      : path.join(agyDir, 'remote-dist');
  const runtimeDir = path.join(agyDir, 'runtime');

  const rawLocalAppData = typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
  const safeLocalAppData = rawLocalAppData && !isUnsafeProfileProbePath(rawLocalAppData) ? rawLocalAppData : '';
  const hasWinLocalInstall = Boolean(
    safeLocalAppData &&
      isExistingDirectoryNoFollow(path.join(safeLocalAppData, 'Programs', 'antigravity'))
  );
  const hasMacAppInstall = !hasWinLocalInstall && isExistingDirectoryNoFollow('/Applications/Antigravity.app');
  const hasLinuxLocalInstall =
    !hasWinLocalInstall &&
    !hasMacAppInstall &&
    !isUnsafeProfileProbePath(home) &&
    isExistingDirectoryNoFollow(path.join(home, '.local', 'share', 'antigravity'));
  const hasDriveLetterLocalAppData = Boolean(
    !hasWinLocalInstall &&
      !hasMacAppInstall &&
      !hasLinuxLocalInstall &&
      safeLocalAppData &&
      /^[A-Za-z]:[\\/]/.test(safeLocalAppData)
  );
  const useWindowsPaths = hasWinLocalInstall || hasDriveLetterLocalAppData;

  let asarPath = env.AGY_ASAR_PATH || '';
  if (!asarPath) {
    if (useWindowsPaths) {
      asarPath = path.join(safeLocalAppData, 'Programs', 'antigravity', 'resources', 'app.asar');
    } else if (hasMacAppInstall) {
      asarPath = '/Applications/Antigravity.app/Contents/Resources/app.asar';
    } else {
      asarPath = path.join(home, '.local', 'share', 'antigravity', 'resources', 'app.asar');
    }
  }

  let appExecutablePath = env.AGY_EXECUTABLE_PATH || '';
  if (!appExecutablePath) {
    if (useWindowsPaths) {
      appExecutablePath = path.join(safeLocalAppData, 'Programs', 'antigravity', 'Antigravity.exe');
    } else if (hasMacAppInstall) {
      appExecutablePath = '/Applications/Antigravity.app/Contents/MacOS/Antigravity';
    } else {
      appExecutablePath = path.join(home, '.local', 'share', 'antigravity', 'antigravity');
    }
  }

  return {
    HOME_DIR: home,
    HOST_DATA_DIR: agyDir,
    PLUGINS_ROOT_DIR: pluginsRoot,
    CONFIG_JSON_PATH: configJsonPath,
    MCP_CONFIG_PATH: mcpConfigPath,
    MCP_CONFIG_LEGACY_PATH: mcpConfigLegacyPath,
    CONFIG_BACKUPS_DIR: configBackupsDir,
    ADDONS_DIR: addonsDir,
    ADDONS_LOCK_PATH: addonsLockPath,
    LOADER_SCRIPT_PATH: loaderScriptPath,
    ASAR_PATH: asarPath,
    ASAR_LOCK_PATH: asarLockPath,
    BACKUPS_DIR: backupsDir,
    TRUST_POLICY_PATH: trustPolicyPath,
    RECONCILE_STATE_PATH: reconcileStatePath,
    REMOTE_PREFS_PATH: remotePrefsPath,
    REMOTE_DIST_DIR: remoteDistDir,
    RUNTIME_DIR: runtimeDir,
    APP_EXECUTABLE_PATH: appExecutablePath,
  };
}

/**
 * Resolves antigravity config scopes.
 *
 * @param {Record<string, unknown>} [paths]
 * @returns {Record<string, unknown>}
 */
function resolveAntigravityConfigScopes(paths = {}) {
  const home = paths.HOME_DIR || os.homedir();
  const configDir = paths.CONFIG_JSON_PATH ? path.dirname(paths.CONFIG_JSON_PATH) : path.join(home, '.gemini', 'config');
  const hostDataDir = paths.HOST_DATA_DIR || path.join(home, '.gemini', 'antigravity');
  const mcpConfigPath = paths.MCP_CONFIG_PATH || path.join(configDir, 'mcp_config.json');
  const mcpConfigLegacyPath = paths.MCP_CONFIG_LEGACY_PATH || path.join(hostDataDir, 'mcp_config.json');
  const backupDir = paths.CONFIG_BACKUPS_DIR || path.join(configDir, '.mcp-manager-backups');
  const pluginsRootDir = paths.PLUGINS_ROOT_DIR || path.join(configDir, 'plugins');

  return Object.freeze({
    'antigravity:mcp-config': Object.freeze({
      kind: CONFIG_SCOPE_KINDS.FILE,
      access: ACCESS_MODES.READ_WRITE,
      maxBytes: 262144,
      path: mcpConfigPath,
      displayPath: '~/.gemini/config/mcp_config.json',
      backupDir,
      maxBackups: 10,
      allowRawRecovery: true,
      ancestorSymlinkDepth: 2,
      postWriteRpc: Object.freeze({
        modules: Object.freeze(['languageServer.js', 'authBootstrap.js']),
        baseUrlFns: Object.freeze(['getLsBaseUrl', 'getActiveLsBaseUrl']),
        portFns: Object.freeze(['getLsPort', 'getActiveLsPort']),
        csrfFns: Object.freeze(['getLsCsrfToken', 'getActiveLsCsrfToken']),
        csrfHeader: 'x-codeium-csrf-token',
        rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
        body: Object.freeze({ shallow: false }),
      }),
      scopeActions: Object.freeze({
        'get-states': Object.freeze({ access: ACCESS_MODES.READ_ONLY, method: 'GetMcpServerStates', kind: CONFIG_ACTION_KINDS.STATE_MAP }),
        'start-oauth': Object.freeze({ method: 'StartMcpOAuthSignIn', kind: CONFIG_ACTION_KINDS.OAUTH_START, fallback: 'GetMcpServerStates' }),
        'complete-oauth': Object.freeze({ method: 'CompleteMcpOAuth', kind: CONFIG_ACTION_KINDS.OAUTH_COMPLETE, refresh: true }),
        'disconnect-oauth': Object.freeze({ method: 'DisconnectMcpOAuth', kind: CONFIG_ACTION_KINDS.OAUTH_DISCONNECT, refresh: true }),
        'refresh-server': Object.freeze({ method: 'RefreshMcpServers', kind: CONFIG_ACTION_KINDS.SERVER_REFRESH }),
      }),
    }),
    'antigravity:plugin-mcp-configs': Object.freeze({
      kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES,
      access: ACCESS_MODES.READ_ONLY,
      maxBytes: 262144,
      rootDir: pluginsRootDir,
      fileName: 'mcp_config.json',
      metaFileName: 'plugin.json',
      displayPath: '~/.gemini/config/plugins/<plugin>/mcp_config.json',
      maxPlugins: 128,
      allowRawRecovery: true,
    }),
    'antigravity:mcp-config-legacy': Object.freeze({
      kind: CONFIG_SCOPE_KINDS.FILE,
      access: ACCESS_MODES.READ_ONLY,
      maxBytes: 262144,
      path: mcpConfigLegacyPath,
      displayPath: '~/.gemini/antigravity/mcp_config.json',
      allowRawRecovery: true,
      ancestorSymlinkDepth: 2,
    }),
  });
}

const SHARED_BASE_UI_ANCHORS = Object.freeze({
  [SLOT_KINDS.SIDEBAR]: Object.freeze([
    '[data-testid="sidebar-split"] > :first-child',
    '[data-testid="conversation-list-sidebar"]',
    '[data-testid="sidebar"]',
    '[data-testid="left-sidebar"]',
  ]),
  [SLOT_KINDS.OVERVIEW_PANE]: Object.freeze([
    '[data-testid="overview-panel"]',
    '[data-testid="overview-panel-host"]',
    '[data-testid="right-sidebar"]',
  ]),
  [SLOT_KINDS.STATUS_BAR]: Object.freeze([
    '[data-testid="layout-status-bar"]',
    '[data-testid="status-bar"]',
    '[data-testid="app-status-bar"]',
  ]),
  [ANTIGRAVITY_ANCHOR_KEYS.ACTIVE_COMPOSER]: Object.freeze(['[data-testid="agent-input-box"]']),
  [ANTIGRAVITY_ANCHOR_KEYS.CONVERSATION_VIEW]: Object.freeze([
    '[data-testid="conversation-view"]',
    '[data-testid$="-tab-conversation"]',
  ]),
  [SLOT_KINDS.SETTINGS_PANE]: Object.freeze(['.settings-modal-container', '[data-testid="settings-panel"]']),
  [ANTIGRAVITY_ANCHOR_KEYS.AUTOMATION_PAGE]: Object.freeze(['[data-testid="sidecars-view"]', '[data-testid="automation-view"]']),
  [ANTIGRAVITY_ANCHOR_KEYS.CUSTOMIZATIONS_PAGE]: Object.freeze([
    '[data-testid="customizations-view"]',
    '[data-testid="customizations-installed"]',
    '[data-testid="customizations-marketplace"]',
  ]),
});

const SHARED_EXCLUDE_LEFT_SELECTORS = Object.freeze([
  '[data-testid="sidebar-split"] > :first-child',
  '[data-testid="conversation-list-sidebar"]',
  '[data-testid="sidebar"]',
  '[data-testid="left-sidebar"]',
  'aside',
  'nav',
]);

const SHARED_EXCLUDE_RIGHT_SELECTORS = Object.freeze([
  '[data-testid="overview-panel"]',
  '[data-testid="overview-panel-host"]',
  '[data-testid="right-sidebar"]',
]);

const SHARED_EXCLUDE_BOTTOM_SELECTORS = Object.freeze([
  '[data-testid="layout-status-bar"]',
  '[data-testid="status-bar"]',
  '[data-testid="app-status-bar"]',
]);

const SHARED_UI_GRID_MERGES = Object.freeze([
  Object.freeze({
    section: '[data-testid="customizations-installed-plugins"]',
    secondary: '[data-testid="cloud-app-cards"]',
    wrapperSelector: 'div',
    gridSelector: 'div.grid',
  }),
]);

const SHARED_UI_SECTION_TARGETS = Object.freeze({
  'customizations.mcp-servers.header': Object.freeze({
    excludeAncestorSelectors: Object.freeze([
      '[data-testid="conversation-view"]',
      '[data-testid="conversation-list-sidebar"]',
    ]),
    headingTexts: Object.freeze(['MCP Servers', 'MCP 서버']),
    requireSiblingActions: true,
  }),
});

const SHARED_FORBIDDEN_NET_HOSTS = Object.freeze([
  'antigravity.google.com',
  'antigravity.static.usercontent.goog',
  'accounts.google.com',
  'oauth2.googleapis.com',
  'myaccount.google.com',
]);

/**
 * Builds antigravity ui anchors.
 *
 * @param {{ includeRemoteSlotFallback?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
function buildAntigravityUiAnchors({ includeRemoteSlotFallback = false } = {}) {
  const out = {};
  for (const [slotId, selectors] of Object.entries(SHARED_BASE_UI_ANCHORS)) {
    out[slotId] = Object.freeze(
      includeRemoteSlotFallback ? [...selectors, `[data-remote-addon-host-slot-host="${slotId}"]`] : selectors.slice()
    );
  }
  out[ANTIGRAVITY_ANCHOR_KEYS.MODAL_ROOT] = Object.freeze(['body']);
  return Object.freeze(out);
}

function makeChromeExcludedSurface(priority, selectors, safeInsets) {
  return Object.freeze({
    priority,
    selectors: Object.freeze(selectors),
    excludeLeftSelectors: SHARED_EXCLUDE_LEFT_SELECTORS,
    excludeRightSelectors: SHARED_EXCLUDE_RIGHT_SELECTORS,
    excludeBottomSelectors: SHARED_EXCLUDE_BOTTOM_SELECTORS,
    safeInsets,
  });
}

/**
 * Builds antigravity ui surfaces.
 *
 * @param {number} [topInset]
 * @returns {Record<string, unknown>}
 */
function buildAntigravityUiSurfaces(topInset = 36) {
  const safeInsets = Object.freeze({ top: Number(topInset) || 0, right: 0, bottom: 0, left: 0 });
  return Object.freeze({
    [SLOT_KINDS.SETTINGS_PANE]: Object.freeze({
      priority: 100,
      selectors: Object.freeze([
        '.settings-modal-container',
        '[data-testid="settings-panel"]',
        '[role="dialog"]:not([data-addon-host-modal-dialog])',
      ]),
      safeInsets,
    }),
    [ANTIGRAVITY_ANCHOR_KEYS.CUSTOMIZATIONS_PAGE]: makeChromeExcludedSurface(80, ['[data-testid="customizations-view"]'], safeInsets),
    [ANTIGRAVITY_ANCHOR_KEYS.AUTOMATION_PAGE]: makeChromeExcludedSurface(
      75,
      ['[data-testid="sidecars-view"]', '[data-testid="automation-view"]'],
      safeInsets
    ),
    [ANTIGRAVITY_ANCHOR_KEYS.WORKSPACE]: makeChromeExcludedSurface(
      50,
      ['[data-testid="conversation-view"]', '[data-testid="workspace-main"]', 'main', '[role="main"]'],
      safeInsets
    ),
  });
}

const ANTIGRAVITY_HOST_PROFILE = Object.freeze({
  id: 'antigravity-desktop',
  surface: HOST_SURFACES.DESKTOP,
  supportedCapabilities: Object.freeze([CAPABILITIES.RENDERER, CAPABILITIES.MAIN_HOOK]),
  remoteProfileId: 'antigravity-remote-web',
  remoteSupportedCapabilities: Object.freeze([CAPABILITIES.RENDERER]),
  remoteAllowedOrigins: Object.freeze([
    'https://antigravity.google.com',
    'https://antigravity.static.usercontent.goog',
  ]),
  settingsUi: Object.freeze({
    navId: 'addon-manager',
    navLabel: Object.freeze({
      en: 'Addon Manager',
      ko: '애드온 관리',
    }),
  }),
  patchMarker: PATCH_MARKER,
  priorHostMarkers: PRIOR_HOST_MARKERS,
  loaderEnvVar: LOADER_ENV_VAR,
  isolatedWorldId: ISOLATED_WORLD_ID,
  mainEntry: 'dist/main.js',
  mainAnchorTarget: MAIN_ANCHOR_TARGET,
  mainAnchorReplacement: MAIN_ANCHOR_REPLACEMENT,
  windowOrigin: WINDOW_ORIGIN,
  defaultSessionOnly: true,
  excludedUrlProtocols: Object.freeze(['data:', 'about:', 'javascript:']),
  portalBridge: Object.freeze({
    channel: 'wcv:set-portal-overlay-open',
    allowDegradedLocal: true,
  }),
  updateSurvival: Object.freeze({
    updaterModule: 'electron-updater',
    method: 'quitAndInstall',
    platforms: Object.freeze(['win32']),
    resolveDetectOnly: (platform = process.platform) => platform === 'darwin',
    isEnabledForPlatform: (platform = process.platform) => platform === 'win32',
    ackTimeoutMs: 250,
    waitTimeoutMs: 45000,
  }),
  extraNoTranslateAttributes: Object.freeze(['data-agy-no-translate']),
  uiAnchors: buildAntigravityUiAnchors({ includeRemoteSlotFallback: false }),
  uiSurfaces: buildAntigravityUiSurfaces(36),
  uiGridMerges: SHARED_UI_GRID_MERGES,
  uiSectionTargets: SHARED_UI_SECTION_TARGETS,
  forbiddenNetHosts: SHARED_FORBIDDEN_NET_HOSTS,
  namedLoopbackTargets: Object.freeze({
    'antigravity-sidecar': 18910,
  }),
  allowedUrlProtocols: Object.freeze(['http:', 'https:']),
  allowedUrlHosts: Object.freeze(['127.0.0.1', 'localhost', '::1', '[::1]']),
  legacyPatchMarkers: Object.freeze([
    'AGY_STATUSBAR',
    'AGY_MCP',
    'AGY_KO_THOUGHT',
    'AGY_UI_EXTENSIONS_LOADER_V1',
    'ui-extensions-loader',
  ]),
  resolvePaths: resolveAntigravityPaths,
  resolveConfigScopes: resolveAntigravityConfigScopes,
});

module.exports = {
  ANTIGRAVITY_ANCHOR_KEYS,
  PATCH_MARKER,
  PRIOR_HOST_MARKERS,
  LOADER_ENV_VAR,
  ISOLATED_WORLD_ID,
  WINDOW_ORIGIN,
  MAIN_ANCHOR_TARGET,
  MAIN_ANCHOR_REPLACEMENT,
  SHARED_UI_GRID_MERGES,
  SHARED_UI_SECTION_TARGETS,
  SHARED_FORBIDDEN_NET_HOSTS,
  buildAntigravityUiAnchors,
  buildAntigravityUiSurfaces,
  resolveAntigravityPaths,
  resolveAntigravityConfigScopes,
  ANTIGRAVITY_HOST_PROFILE,
};
