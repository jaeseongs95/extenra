'use strict';

/**
 * Vendor-neutral Remote Web Addon Collector (Node-side, Phase 1 Packing).
 *
 * Reuses core validation & lifecycle planning (`planAddonExecution`),
 * single-snapshot SHA-256 trust verification (`readVerifiedRendererBundle`),
 * and read-only config/settings readers — ZERO duplicated manifest or trust logic.
 *
 * Guarantees:
 * - Auto-includes AddonManifest.v4 renderer addons declaring a profile listed
 *   in `profile.compatibleHostProfiles`, unless opted out via `excludeHostProfiles`
 *   or an explicit `hostProfiles` list omitting `profile.id`.
 * - Fail-closed excludes `mainHook`: dual-capability (`['renderer', 'mainHook']`) addons
 *   safely skip `mainHook` and pack ONLY the verified `rendererBundle`; `mainHook`-only
 *   addons are rejected with `ERR_UNSUPPORTED_HOST_CAPABILITY`.
 * - Zero machine-local absolute paths leaked into packed addon metadata.
 */

const path = require('node:path');
const { assertValidHostProfile } = require('../../core/host-profile-port');
const { planAddonExecution } = require('../../core/lifecycle-coordinator');
const { TRUST_LEVELS, CAPABILITIES, CONFIG_SNAPSHOT_STATUSES } = require('../../core/domain-enums');
const { createNodeFileSystemPort } = require('../node-fs-port');
const { isPluginEnabledInConfig } = require('../config-reader');
const { loadRawManifestsFromDir } = require('../manifest-loader');
const { loadTrustPolicyFile, readVerifiedRendererBundle } = require('../../runtime/main/trust-verifier');
const { readSettingsFileSnapshot } = require('../../runtime/main/settings-bridge');
const {
  DEFAULT_REMOTE_PREFS_FILENAME,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
} = require('../../runtime/main/host-admin-service');
const { HOST_VERSION } = require('../../runtime/shared/constants');

const PACKED_SETTINGS_PERSISTENCE = Object.freeze({
  PACKED_INITIAL: 'packed-initial',
});

/**
 * Builds packed plugin meta.
 *
 * @param {unknown} addon
 * @param {unknown} verified
 * @returns {Record<string, unknown>}
 */
function buildPackedPluginMeta(addon, verified) {
  const manifest = addon.manifest;
  const settingsSpec =
    manifest.settingsBridge &&
    typeof manifest.settingsBridge === 'object' &&
    typeof manifest.settingsBridge.fileName === 'string' &&
    manifest.settingsBridge.fileName.length > 0
      ? {
          fileName: manifest.settingsBridge.fileName,
          maxBytes: manifest.settingsBridge.maxBytes,
          rejectSecrets: manifest.settingsBridge.rejectSecrets !== false,
        }
      : null;
  const hasSettingsBridge = Boolean(settingsSpec && verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED);

  const configSpec =
    manifest.configBridge &&
    typeof manifest.configBridge === 'object' &&
    Array.isArray(manifest.configBridge.scopes) &&
    manifest.configBridge.scopes.length > 0
      ? manifest.configBridge
      : null;
  const hasConfigBridge = Boolean(configSpec && verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED);
  const configScopes = hasConfigBridge
    ? configSpec.scopes.map((s) => ({
        scopeId: s.scopeId,
        access: s.access,
        maxBytes: s.maxBytes,
      }))
    : [];

  // Forward apiVersion and Remote-Web-sanitized permissions (omitting desktop-only bindings).
  const rawPerms = manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
  let remotePermissions = null;
  if (rawPerms) {
    remotePermissions = {};
    if (rawPerms.ui && typeof rawPerms.ui === 'object') remotePermissions.ui = rawPerms.ui;
    if (rawPerms.storage && typeof rawPerms.storage === 'object') remotePermissions.storage = rawPerms.storage;
    if (rawPerms.secrets && typeof rawPerms.secrets === 'object' && verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED) {
      remotePermissions.secrets = {
        maxKeys: rawPerms.secrets.maxKeys,
        maxBytes: rawPerms.secrets.maxBytes,
        allowRead: rawPerms.secrets.allowRead === true,
      };
    }
    if (rawPerms.events && typeof rawPerms.events === 'object') remotePermissions.events = rawPerms.events;
    if (rawPerms.services && typeof rawPerms.services === 'object') remotePermissions.services = rawPerms.services;
    if (rawPerms.net && typeof rawPerms.net === 'object') {
      remotePermissions.net = {
        httpsHosts: Array.isArray(rawPerms.net.httpsHosts) ? rawPerms.net.httpsHosts.slice() : [],
        localLoopback:
          verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED && Array.isArray(rawPerms.net.localLoopback)
            ? rawPerms.net.localLoopback.slice()
            : [],
        ...(rawPerms.net.userApprovedHttps === true ? { userApprovedHttps: true } : {}),
      };
    }
    if (rawPerms.dom && typeof rawPerms.dom === 'object') {
      remotePermissions.dom = {
        anchors: Array.isArray(rawPerms.dom.anchors) ? rawPerms.dom.anchors.slice() : [],
        documentTransform: Boolean(rawPerms.dom.documentTransform && verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED),
      };
    }
  }

  return {
    pluginMeta: {
      pluginId: addon.pluginId,
      displayName: typeof manifest.displayName === 'string' && manifest.displayName.trim() ? manifest.displayName.trim() : addon.pluginId,
      version: manifest.version || '0.0.0',
      apiVersion: 3,
      schemaVersion: 4,
      sourceSchemaVersion: 4,
      trustLevel: verified.effectiveTrustLevel,
      hasDocumentTransformSlot: Boolean(addon.hasDocumentTransformSlot),
      hasSettingsBridge,
      hasConfigBridge,
      configScopes,
      uiSlots: Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [],
      isolation: manifest.isolation && typeof manifest.isolation === 'object' ? manifest.isolation : {},
      skippedCapabilities: Array.isArray(addon.skippedCapabilities) ? addon.skippedCapabilities.slice() : [],
      ...(remotePermissions ? { permissions: remotePermissions } : {}),
    },
    settingsSpec: hasSettingsBridge ? settingsSpec : null,
  };
}

/**
 * Checks whether offline config bridge addon.
 *
 * @param {Record<string, unknown>} manifest
 * @param {string} profileId
 * @returns {boolean}
 */
function isOfflineConfigBridgeAddon(manifest, profileId) {
  if (!manifest || typeof manifest !== 'object') return false;
  const hasConfigBridge = Boolean(
    manifest.configBridge &&
      typeof manifest.configBridge === 'object' &&
      Array.isArray(manifest.configBridge.scopes) &&
      manifest.configBridge.scopes.length > 0
  );
  if (!hasConfigBridge) return false;
  const compat = manifest.compatibility && typeof manifest.compatibility === 'object' ? manifest.compatibility : null;
  const explicitRemoteOptIn = Boolean(
    compat &&
      ((typeof compat.hostProfile === 'string' && compat.hostProfile === profileId) ||
        (Array.isArray(compat.hostProfiles) && compat.hostProfiles.includes(profileId)))
  );
  return !explicitRemoteOptIn;
}

/**
 * Collects, validates, and SHA-256-verifies eligible renderer addons for Remote Web bundle packing.
 *
 * @param {Record<string, unknown>} options
 * @returns {Record<string, unknown>}
 */
function collectRemoteWebAddons({
  profile,
  addonsDir = null,
  pluginsRootDir = null,
  configJsonPath = undefined,
  trustPolicyPath = undefined,
  remotePrefsPath = undefined,
  settingsDataDir = null,
  hostVersion = HOST_VERSION,
  strictTrustPolicy = true,
  includeSettingsSnapshots = false,
  includeOfflineConfigBridge = false,
  fsPort = null,
  isEnabled = null,
  env = process.env,
} = {}) {
  assertValidHostProfile(profile);

  const resolvedPaths = typeof profile.resolvePaths === 'function' ? profile.resolvePaths(env) : {};
  const effectiveAddonsDir = addonsDir || resolvedPaths.ADDONS_DIR || null;
  const effectivePluginsRoot = pluginsRootDir || resolvedPaths.PLUGINS_ROOT_DIR || null;
  const effectiveConfigPath = configJsonPath !== undefined ? configJsonPath : resolvedPaths.CONFIG_JSON_PATH || null;
  const effectiveTrustPath = trustPolicyPath !== undefined ? trustPolicyPath : resolvedPaths.TRUST_POLICY_PATH || null;
  let effectiveRemotePrefsPath;
  if (remotePrefsPath !== undefined) {
    effectiveRemotePrefsPath = remotePrefsPath;
  } else if (addonsDir) {
    effectiveRemotePrefsPath = path.join(path.dirname(path.resolve(addonsDir)), DEFAULT_REMOTE_PREFS_FILENAME);
  } else {
    effectiveRemotePrefsPath = resolvedPaths.REMOTE_PREFS_PATH || null;
  }
  const effectiveSettingsDir =
    settingsDataDir ||
    (effectiveAddonsDir ? path.dirname(path.resolve(effectiveAddonsDir)) : resolvedPaths.HOST_DATA_DIR || null);

  const activeFsPort = fsPort || createNodeFileSystemPort();
  const enabledCheck =
    typeof isEnabled === 'function'
      ? isEnabled
      : (pluginId) => {
          if (!effectiveConfigPath) {
            return true;
          }
          // Delegate directly to readFileBoundedNoFollowSync-backed config reader (never fs.existsSync)
          // so dangling symlinks / NTFS junctions fail closed instead of defaulting to enabled.
          return isPluginEnabledInConfig(effectiveConfigPath, pluginId);
        };

  const rawEntries = loadRawManifestsFromDir(effectiveAddonsDir);
  const plan = planAddonExecution(rawEntries, {
    pluginsRootDir: effectivePluginsRoot,
    checkFilesExist: true,
    hostProfileId: profile.id,
    hostSurface: profile.surface || null,
    compatibleHostProfiles: Array.isArray(profile.compatibleHostProfiles) ? profile.compatibleHostProfiles : null,
    supportedCapabilities: Array.isArray(profile.supportedCapabilities) ? profile.supportedCapabilities : [CAPABILITIES.RENDERER],
    hostVersion,
    forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [],
    fsPort: activeFsPort,
    isEnabled: enabledCheck,
  });

  const policyRes = loadTrustPolicyFile(effectiveTrustPath);
  const policy = policyRes.policy;
  const remotePrefs = effectiveRemotePrefsPath ? readRemotePreferencesFile(effectiveRemotePrefsPath) : { ok: true, addons: {} };

  const packed = [];
  const rejected = (plan.rejected || []).map((r) => ({
    pluginId: r.pluginId || null,
    reason: r.reason,
    errors: Array.isArray(r.errors) ? r.errors.slice() : [],
  }));
  const disabled = (plan.disabled || []).map((d) => ({
    pluginId: d.pluginId || null,
    reason: d.reason,
  }));
  const skippedMainHookPlugins = [];

  const excludeOfflineConfigBridge = profile.excludeOfflineConfigBridge !== false && includeOfflineConfigBridge !== true;

  for (const addon of plan.active || []) {
    if (excludeOfflineConfigBridge && isOfflineConfigBridgeAddon(addon.manifest, profile.id)) {
      rejected.push({
        pluginId: addon.pluginId,
        reason: 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE',
        errors: ['Addon declares desktop-only configBridge scopes without explicit remote-web opt-in'],
      });
      continue;
    }

    if (!isAddonEnabledInRemotePreferences(remotePrefs, addon.pluginId)) {
      disabled.push({
        pluginId: addon.pluginId,
        reason: 'DISABLED_BY_REMOTE_PREFERENCES',
      });
      continue;
    }

    if (Array.isArray(addon.skippedCapabilities) && addon.skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK)) {
      skippedMainHookPlugins.push(addon.pluginId);
    }

    const pluginRootDir = addon && addon.resolvedEntries ? addon.resolvedEntries.pluginRootDir : null;
    const bundleRoot = addon && addon.resolvedEntries ? addon.resolvedEntries.rendererBundleRoot : null;
    if (!pluginRootDir || !bundleRoot) {
      rejected.push({
        pluginId: addon.pluginId,
        reason: 'ERR_MISSING_RENDERER_ENTRY',
        errors: ['No resolved rendererBundle available for remote web packing'],
      });
      continue;
    }

    const verified = readVerifiedRendererBundle(pluginRootDir, addon.manifest, policy, {
      strictTrustPolicy,
      mainHookScript: addon.resolvedEntries.mainHookScript || null,
    });
    if (!verified.ok) {
      rejected.push({
        pluginId: addon.pluginId,
        reason: verified.reason,
        errors: [verified.error || verified.reason],
      });
      continue;
    }

    const { pluginMeta, settingsSpec } = buildPackedPluginMeta(addon, verified);

    let initialSettingsSnapshot = null;
    if (includeSettingsSnapshots === true && settingsSpec && effectiveSettingsDir) {
      const snap = readSettingsFileSnapshot(effectiveSettingsDir, settingsSpec, {
        reservedFilePaths: [effectiveTrustPath, effectiveConfigPath].filter(Boolean),
      });
      if (snap && snap.status === CONFIG_SNAPSHOT_STATUSES.OK && snap.data && typeof snap.data === 'object') {
        initialSettingsSnapshot = {
          status: CONFIG_SNAPSHOT_STATUSES.OK,
          data: snap.data,
          sha256: snap.sha256 || null,
          reason: null,
          revision: 1,
          updatedAt: null,
          persistence: PACKED_SETTINGS_PERSISTENCE.PACKED_INITIAL,
        };
      }
    }

    packed.push({
      pluginMeta,
      settingsSpec,
      initialSettingsSnapshot,
      rendererBundleSha256: verified.bundleSha256,
      entryKey: verified.snapshot.entryKey,
      bundleSnapshot: verified.snapshot,
    });
  }

  return {
    ok: true,
    profileId: profile.id,
    hostVersion,
    trustPolicyOk: policyRes.ok,
    addons: packed,
    disabled,
    rejected,
    skippedMainHookPlugins,
    stats: {
      discoveredCount: rawEntries.length,
      packedCount: packed.length,
      disabledCount: disabled.length,
      rejectedCount: rejected.length,
      skippedMainHookCount: skippedMainHookPlugins.length,
    },
  };
}

module.exports = {
  buildPackedPluginMeta,
  isOfflineConfigBridgeAddon,
  collectRemoteWebAddons,
};
