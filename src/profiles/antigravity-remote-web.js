'use strict';

/**
 * Antigravity Remote Web HostProfile (v2.3.0 — SOLID DIP).
 *
 * All Antigravity Remote Web-specific origins, TrustedTypes policy name,
 * storage namespace, no-translate attributes, and UI anchor selectors live
 * exclusively in this profile — keeping `src/core/` and `src/adapters/remote-web/`
 * 100% vendor-neutral.
 */

const path = require('node:path');
const { CAPABILITIES, HOST_SURFACES } = require('../core/domain-enums');
const {
  SHARED_UI_GRID_MERGES,
  SHARED_UI_SECTION_TARGETS,
  SHARED_FORBIDDEN_NET_HOSTS,
  buildAntigravityUiAnchors,
  buildAntigravityUiSurfaces,
  resolveAntigravityPaths,
  resolveAntigravityConfigScopes,
} = require('./antigravity');

const REMOTE_WEB_PROFILE_ID = 'antigravity-remote-web';
const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
  'https://antigravity.google.com',
  'https://antigravity.static.usercontent.goog',
]);
const DEFAULT_DELEGATED_IFRAME_SELECTORS = Object.freeze([
  'iframe[src^="https://antigravity.static.usercontent.goog/"]',
]);
const DEFAULT_REMOTE_SETTINGS_UI = Object.freeze({
  navId: 'addon-manager',
  navLabel: Object.freeze({ en: 'Addon Manager', ko: '애드온 관리' }),
  dialogSelector: 'div[role="dialog"].settings-modal-container, [data-testid="settings-panel"]',
  sidebarSelector: '[data-testid="settings-sidebar"]',
  navItemSelector: 'button[data-testid^="settings-nav-item-"]',
  excludeNavItemSelector: 'button[data-testid="settings-nav-item-Account"]',
  entryHostSelector:
    '[data-testid="settings-button"], [data-testid="sidebar-split"], [data-testid="settings-sidebar"], div[role="dialog"].settings-modal-container, [data-sidebar-scroll-container="true"], button[data-testid^="settings-nav-item-"]',
});
const DEFAULT_EXCLUDED_URL_PROTOCOLS = Object.freeze([
  'data:',
  'about:',
  'javascript:',
  'blob:',
  'file:',
  'chrome:',
  'chrome-extension:',
]);
const DEFAULT_TRUSTED_TYPES_POLICY_NAME = 'antigravity-remote-addon-host';
const DEFAULT_STORAGE_NAMESPACE = 'agy-remote-addon-host:v2';
const DEFAULT_UPDATE_BASE_URL = 'https://github.com/jaeseongs95/extenra/releases/latest/download';

/**
 * Resolves antigravity remote web paths.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Record<string, unknown>}
 */
function resolveAntigravityRemoteWebPaths(env = process.env) {
  const base = resolveAntigravityPaths(env);
  const remoteDistDir =
    env && typeof env.AGY_REMOTE_DIST_DIR === 'string' && env.AGY_REMOTE_DIST_DIR.trim()
      ? path.resolve(env.AGY_REMOTE_DIST_DIR.trim())
      : path.join(base.HOST_DATA_DIR, 'remote-dist');

  return {
    ...base,
    REMOTE_DIST_DIR: remoteDistDir,
  };
}

const REMOTE_WEB_UI_ANCHORS = buildAntigravityUiAnchors({ includeRemoteSlotFallback: true });
const REMOTE_WEB_UI_SURFACES = buildAntigravityUiSurfaces(0);
const REMOTE_WEB_UI_GRID_MERGES = SHARED_UI_GRID_MERGES;
const REMOTE_WEB_UI_SECTION_TARGETS = SHARED_UI_SECTION_TARGETS;
const REMOTE_WEB_FORBIDDEN_NET_HOSTS = SHARED_FORBIDDEN_NET_HOSTS;

const ANTIGRAVITY_REMOTE_WEB_PROFILE = Object.freeze({
  id: REMOTE_WEB_PROFILE_ID,
  surface: HOST_SURFACES.REMOTE_WEB,
  displayName: 'Antigravity Remote Web',
  compatibleHostProfiles: Object.freeze(['antigravity-desktop']),
  supportedCapabilities: Object.freeze([CAPABILITIES.RENDERER]),
  allowedOrigins: DEFAULT_ALLOWED_ORIGINS,
  delegatedIframeSelectors: DEFAULT_DELEGATED_IFRAME_SELECTORS,
  settingsUi: DEFAULT_REMOTE_SETTINGS_UI,
  excludedUrlProtocols: DEFAULT_EXCLUDED_URL_PROTOCOLS,
  trustedTypesPolicyName: DEFAULT_TRUSTED_TYPES_POLICY_NAME,
  storageNamespace: DEFAULT_STORAGE_NAMESPACE,
  excludeOfflineConfigBridge: true,
  defaultUpdateBaseUrl: DEFAULT_UPDATE_BASE_URL,
  extraNoTranslateAttributes: Object.freeze(['data-agy-no-translate']),
  uiAnchors: REMOTE_WEB_UI_ANCHORS,
  uiSurfaces: REMOTE_WEB_UI_SURFACES,
  uiGridMerges: REMOTE_WEB_UI_GRID_MERGES,
  uiSectionTargets: REMOTE_WEB_UI_SECTION_TARGETS,
  forbiddenNetHosts: REMOTE_WEB_FORBIDDEN_NET_HOSTS,
  resolvePaths: resolveAntigravityRemoteWebPaths,
  resolveConfigScopes: resolveAntigravityConfigScopes,
});

/**
 * Serializable browser-safe subset of the profile (zero Node paths or functions).
 *
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function toBrowserRemoteWebProfile(profile = ANTIGRAVITY_REMOTE_WEB_PROFILE) {
  return Object.freeze({
    id: String(profile.id || REMOTE_WEB_PROFILE_ID),
    displayName: String(profile.displayName || profile.id || REMOTE_WEB_PROFILE_ID),
    compatibleHostProfiles: Object.freeze(
      Array.isArray(profile.compatibleHostProfiles) ? profile.compatibleHostProfiles.slice() : []
    ),
    supportedCapabilities: Object.freeze(
      Array.isArray(profile.supportedCapabilities) ? profile.supportedCapabilities.slice() : [CAPABILITIES.RENDERER]
    ),
    allowedOrigins: Object.freeze(
      Array.isArray(profile.allowedOrigins) ? profile.allowedOrigins.slice() : []
    ),
    delegatedIframeSelectors: Object.freeze(
      Array.isArray(profile.delegatedIframeSelectors) ? profile.delegatedIframeSelectors.slice() : []
    ),
    settingsUi:
      profile.settingsUi && typeof profile.settingsUi === 'object'
        ? Object.freeze({
            navId: String(profile.settingsUi.navId || 'addon-manager'),
            navLabel: Object.freeze({
              en: String((profile.settingsUi.navLabel && profile.settingsUi.navLabel.en) || 'Addon Manager'),
              ko: String((profile.settingsUi.navLabel && profile.settingsUi.navLabel.ko) || '애드온 관리'),
            }),
            dialogSelector: String(profile.settingsUi.dialogSelector || ''),
            sidebarSelector: String(profile.settingsUi.sidebarSelector || ''),
            navItemSelector: String(profile.settingsUi.navItemSelector || ''),
            excludeNavItemSelector: String(profile.settingsUi.excludeNavItemSelector || ''),
            entryHostSelector: String(profile.settingsUi.entryHostSelector || ''),
          })
        : null,
    excludedUrlProtocols: Object.freeze(
      Array.isArray(profile.excludedUrlProtocols) ? profile.excludedUrlProtocols.slice() : []
    ),
    trustedTypesPolicyName: String(profile.trustedTypesPolicyName || DEFAULT_TRUSTED_TYPES_POLICY_NAME),
    storageNamespace: String(profile.storageNamespace || DEFAULT_STORAGE_NAMESPACE),
    extraNoTranslateAttributes: Object.freeze(
      Array.isArray(profile.extraNoTranslateAttributes) ? profile.extraNoTranslateAttributes.slice() : []
    ),
    uiAnchors: profile.uiAnchors || {},
    uiSurfaces: profile.uiSurfaces || {},
    uiGridMerges: Object.freeze(
      Array.isArray(profile.uiGridMerges) ? profile.uiGridMerges.slice() : []
    ),
    uiSectionTargets: profile.uiSectionTargets || {},
    forbiddenNetHosts: Object.freeze(
      Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts.slice() : REMOTE_WEB_FORBIDDEN_NET_HOSTS.slice()
    ),
  });
}

module.exports = {
  REMOTE_WEB_PROFILE_ID,
  DEFAULT_ALLOWED_ORIGINS,
  DEFAULT_EXCLUDED_URL_PROTOCOLS,
  DEFAULT_TRUSTED_TYPES_POLICY_NAME,
  DEFAULT_STORAGE_NAMESPACE,
  DEFAULT_UPDATE_BASE_URL,
  REMOTE_WEB_UI_ANCHORS,
  REMOTE_WEB_UI_SURFACES,
  REMOTE_WEB_UI_GRID_MERGES,
  REMOTE_WEB_UI_SECTION_TARGETS,
  resolveAntigravityRemoteWebPaths,
  toBrowserRemoteWebProfile,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
};
