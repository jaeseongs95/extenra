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

const _ReflectApply = Reflect.apply;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Boolean = Boolean;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);

function readOwn(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

const _ObjectDefineProperty = Object.defineProperty;

function pushOwn(arr, val) {
  const desc = _ObjectCreate(null);
  desc.value = val;
  desc.writable = true;
  desc.enumerable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

function copyOwnArray(src) {
  const out = [];
  if (!_ArrayIsArray(src)) return out;
  for (let i = 0; i < src.length; i += 1) {
    if (_ObjectHasOwn(src, i)) {
      pushOwn(out, src[i]);
    }
  }
  return out;
}

function copyOwnValueSafe(val, depth = 0) {
  if (depth > 8) return null;
  if (val === null || typeof val !== 'object') return val;
  if (_ArrayIsArray(val)) {
    const out = [];
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        pushOwn(out, copyOwnValueSafe(val[i], depth + 1));
      }
    }
    return out;
  }
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = copyOwnValueSafe(val[k], depth + 1);
  }
  return out;
}

function arrayIncludesOwn(arr, target) {
  if (!_ArrayIsArray(arr)) return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (_ObjectHasOwn(arr, i) && arr[i] === target) return true;
  }
  return false;
}

/**
 * Builds packed plugin meta.
 *
 * @param {unknown} addon
 * @param {unknown} verified
 * @returns {Record<string, unknown>}
 */
function buildPackedPluginMeta(addon, verified) {
  const rawManifest = readOwn(addon, 'manifest', null);
  const manifest = rawManifest && typeof rawManifest === 'object' ? rawManifest : {};
  const effectiveTrustLevel = readOwn(verified, 'effectiveTrustLevel', null);
  const rawSettingsBridge = readOwn(manifest, 'settingsBridge', null);
  const sbFileName =
    rawSettingsBridge && typeof rawSettingsBridge === 'object' ? readOwn(rawSettingsBridge, 'fileName', null) : null;
  const settingsSpec =
    typeof sbFileName === 'string' && sbFileName.length > 0
      ? {
          fileName: sbFileName,
          maxBytes: readOwn(rawSettingsBridge, 'maxBytes', undefined),
          rejectSecrets: readOwn(rawSettingsBridge, 'rejectSecrets', true) !== false,
        }
      : null;
  const hasSettingsBridge = _Boolean(settingsSpec && effectiveTrustLevel === TRUST_LEVELS.TRUSTED);

  const rawConfigBridge = readOwn(manifest, 'configBridge', null);
  const rawConfigScopes =
    rawConfigBridge && typeof rawConfigBridge === 'object' ? readOwn(rawConfigBridge, 'scopes', null) : null;
  const ownConfigScopes = _ArrayIsArray(rawConfigScopes) ? copyOwnArray(rawConfigScopes) : [];
  const configSpec =
    ownConfigScopes.length > 0
      ? rawConfigBridge
      : null;
  const hasConfigBridge = _Boolean(configSpec && effectiveTrustLevel === TRUST_LEVELS.TRUSTED);
  const configScopes = [];
  if (hasConfigBridge) {
    for (let i = 0; i < ownConfigScopes.length; i += 1) {
      const s = ownConfigScopes[i];
      if (!s || typeof s !== 'object') continue;
      configScopes[configScopes.length] = {
        scopeId: readOwn(s, 'scopeId', undefined),
        access: readOwn(s, 'access', undefined),
        maxBytes: readOwn(s, 'maxBytes', undefined),
      };
    }
  }

  // Forward apiVersion and Remote-Web-sanitized permissions (omitting desktop-only bindings).
  const rawPermsCandidate = readOwn(manifest, 'permissions', null);
  const rawPerms = rawPermsCandidate && typeof rawPermsCandidate === 'object' ? rawPermsCandidate : null;
  let remotePermissions = null;
  if (rawPerms) {
    remotePermissions = {};
    const rawUi = readOwn(rawPerms, 'ui', null);
    if (rawUi && typeof rawUi === 'object') remotePermissions.ui = copyOwnValueSafe(rawUi);
    const rawStorage = readOwn(rawPerms, 'storage', null);
    if (rawStorage && typeof rawStorage === 'object') remotePermissions.storage = copyOwnValueSafe(rawStorage);
    const rawSecrets = readOwn(rawPerms, 'secrets', null);
    if (rawSecrets && typeof rawSecrets === 'object' && effectiveTrustLevel === TRUST_LEVELS.TRUSTED) {
      remotePermissions.secrets = {
        maxKeys: readOwn(rawSecrets, 'maxKeys', undefined),
        maxBytes: readOwn(rawSecrets, 'maxBytes', undefined),
        allowRead: readOwn(rawSecrets, 'allowRead', false) === true,
      };
    }
    const rawEvents = readOwn(rawPerms, 'events', null);
    if (rawEvents && typeof rawEvents === 'object') remotePermissions.events = copyOwnValueSafe(rawEvents);
    const rawServices = readOwn(rawPerms, 'services', null);
    if (rawServices && typeof rawServices === 'object') remotePermissions.services = copyOwnValueSafe(rawServices);
    const rawNet = readOwn(rawPerms, 'net', null);
    if (rawNet && typeof rawNet === 'object') {
      const rawHttpsHosts = readOwn(rawNet, 'httpsHosts', null);
      const rawLocalLoopback = readOwn(rawNet, 'localLoopback', null);
      remotePermissions.net = {
        httpsHosts: _ArrayIsArray(rawHttpsHosts) ? copyOwnArray(rawHttpsHosts) : [],
        localLoopback:
          effectiveTrustLevel === TRUST_LEVELS.TRUSTED && _ArrayIsArray(rawLocalLoopback)
            ? copyOwnArray(rawLocalLoopback)
            : [],
        ...(readOwn(rawNet, 'userApprovedHttps', false) === true ? { userApprovedHttps: true } : {}),
      };
    }
    const rawDom = readOwn(rawPerms, 'dom', null);
    if (rawDom && typeof rawDom === 'object') {
      const rawAnchors = readOwn(rawDom, 'anchors', null);
      remotePermissions.dom = {
        anchors: _ArrayIsArray(rawAnchors) ? copyOwnArray(rawAnchors) : [],
        documentTransform: _Boolean(
          readOwn(rawDom, 'documentTransform', false) && effectiveTrustLevel === TRUST_LEVELS.TRUSTED
        ),
      };
    }
  }

  const pluginId = readOwn(addon, 'pluginId', null);
  const rawDisplayName = readOwn(manifest, 'displayName', null);
  const rawVersion = readOwn(manifest, 'version', null);
  const rawUiSlots = readOwn(manifest, 'uiSlots', null);
  const rawIsolation = readOwn(manifest, 'isolation', null);
  const rawSkipped = readOwn(addon, 'skippedCapabilities', null);

  return {
    pluginMeta: {
      pluginId,
      displayName: typeof rawDisplayName === 'string' && _StringTrim(rawDisplayName) ? _StringTrim(rawDisplayName) : pluginId,
      version: rawVersion || '0.0.0',
      apiVersion: 3,
      schemaVersion: 4,
      sourceSchemaVersion: 4,
      trustLevel: effectiveTrustLevel,
      hasDocumentTransformSlot: _Boolean(readOwn(addon, 'hasDocumentTransformSlot', false)),
      hasSettingsBridge,
      hasConfigBridge,
      configScopes,
      uiSlots: _ArrayIsArray(rawUiSlots) ? copyOwnArray(rawUiSlots) : [],
      isolation: rawIsolation && typeof rawIsolation === 'object' ? copyOwnValueSafe(rawIsolation) : {},
      skippedCapabilities: _ArrayIsArray(rawSkipped) ? copyOwnArray(rawSkipped) : [],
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
  const rawConfigBridge = readOwn(manifest, 'configBridge', null);
  const rawScopes =
    rawConfigBridge && typeof rawConfigBridge === 'object' ? readOwn(rawConfigBridge, 'scopes', null) : null;
  const hasConfigBridge = _Boolean(_ArrayIsArray(rawScopes) && rawScopes.length > 0);
  if (!hasConfigBridge) return false;
  const rawCompat = readOwn(manifest, 'compatibility', null);
  const compat = rawCompat && typeof rawCompat === 'object' ? rawCompat : null;
  const compatHostProfile = compat ? readOwn(compat, 'hostProfile', null) : null;
  const compatHostProfiles = compat ? readOwn(compat, 'hostProfiles', null) : null;
  const explicitRemoteOptIn = _Boolean(
    compat &&
      ((typeof compatHostProfile === 'string' && compatHostProfile === profileId) ||
        arrayIncludesOwn(compatHostProfiles, profileId))
  );
  return !explicitRemoteOptIn;
}

/**
 * Collects, validates, and SHA-256-verifies eligible renderer addons for Remote Web bundle packing.
 *
 * @param {Record<string, unknown> | null} [rawOptions=null]
 * @returns {Record<string, unknown>}
 */
function collectRemoteWebAddons(rawOptions = null) {
  const profile = readOwn(rawOptions, 'profile', undefined);
  const addonsDir = readOwn(rawOptions, 'addonsDir', null);
  const pluginsRootDir = readOwn(rawOptions, 'pluginsRootDir', null);
  const configJsonPath = readOwn(rawOptions, 'configJsonPath', undefined);
  const trustPolicyPath = readOwn(rawOptions, 'trustPolicyPath', undefined);
  const remotePrefsPath = readOwn(rawOptions, 'remotePrefsPath', undefined);
  const settingsDataDir = readOwn(rawOptions, 'settingsDataDir', null);
  const hostVersion = readOwn(rawOptions, 'hostVersion', HOST_VERSION);
  const strictTrustPolicy = readOwn(rawOptions, 'strictTrustPolicy', true) !== false;
  const includeSettingsSnapshots = readOwn(rawOptions, 'includeSettingsSnapshots', false) === true;
  const includeOfflineConfigBridge = readOwn(rawOptions, 'includeOfflineConfigBridge', false) === true;
  const fsPort = readOwn(rawOptions, 'fsPort', null);
  const isEnabled = readOwn(rawOptions, 'isEnabled', null);
  const env = readOwn(rawOptions, 'env', process.env);

  assertValidHostProfile(profile);

  const resolvePathsFn = readOwn(profile, 'resolvePaths', null);
  const resolvedPathsRaw = typeof resolvePathsFn === 'function' ? _ReflectApply(resolvePathsFn, profile, [env]) : {};
  const resolvedPaths = resolvedPathsRaw && typeof resolvedPathsRaw === 'object' ? resolvedPathsRaw : {};
  const effectiveAddonsDir = addonsDir || readOwn(resolvedPaths, 'ADDONS_DIR', null);
  const effectivePluginsRoot = pluginsRootDir || readOwn(resolvedPaths, 'PLUGINS_ROOT_DIR', null);
  const effectiveConfigPath = configJsonPath !== undefined ? configJsonPath : readOwn(resolvedPaths, 'CONFIG_JSON_PATH', null);
  const effectiveTrustPath = trustPolicyPath !== undefined ? trustPolicyPath : readOwn(resolvedPaths, 'TRUST_POLICY_PATH', null);
  let effectiveRemotePrefsPath;
  if (remotePrefsPath !== undefined) {
    effectiveRemotePrefsPath = remotePrefsPath;
  } else if (addonsDir) {
    effectiveRemotePrefsPath = path.join(path.dirname(path.resolve(addonsDir)), DEFAULT_REMOTE_PREFS_FILENAME);
  } else {
    effectiveRemotePrefsPath = readOwn(resolvedPaths, 'REMOTE_PREFS_PATH', null);
  }
  const effectiveSettingsDir =
    settingsDataDir ||
    (effectiveAddonsDir ? path.dirname(path.resolve(effectiveAddonsDir)) : readOwn(resolvedPaths, 'HOST_DATA_DIR', null));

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
  const profileId = readOwn(profile, 'id', null);
  const rawCompatibleProfiles = readOwn(profile, 'compatibleHostProfiles', null);
  const rawSupportedCaps = readOwn(profile, 'supportedCapabilities', null);
  const rawForbiddenHosts = readOwn(profile, 'forbiddenNetHosts', null);
  const plan = planAddonExecution(rawEntries, {
    pluginsRootDir: effectivePluginsRoot,
    checkFilesExist: true,
    hostProfileId: profileId,
    hostSurface: readOwn(profile, 'surface', null),
    compatibleHostProfiles: _ArrayIsArray(rawCompatibleProfiles) ? copyOwnArray(rawCompatibleProfiles) : null,
    supportedCapabilities: _ArrayIsArray(rawSupportedCaps) ? copyOwnArray(rawSupportedCaps) : [CAPABILITIES.RENDERER],
    hostVersion,
    forbiddenNetHosts: _ArrayIsArray(rawForbiddenHosts) ? copyOwnArray(rawForbiddenHosts) : [],
    fsPort: activeFsPort,
    isEnabled: enabledCheck,
  });

  const policyRes = loadTrustPolicyFile(effectiveTrustPath);
  const policy = readOwn(policyRes, 'policy', null);
  const remotePrefs = effectiveRemotePrefsPath ? readRemotePreferencesFile(effectiveRemotePrefsPath) : { ok: true, addons: {} };

  const packed = [];
  const rawRejected = copyOwnArray(readOwn(plan, 'rejected', []));
  const rejected = [];
  for (let i = 0; i < rawRejected.length; i += 1) {
    const r = rawRejected[i];
    if (!r || typeof r !== 'object') continue;
    const rErrors = readOwn(r, 'errors', null);
    rejected[rejected.length] = {
      pluginId: readOwn(r, 'pluginId', null),
      reason: readOwn(r, 'reason', null),
      errors: _ArrayIsArray(rErrors) ? copyOwnArray(rErrors) : [],
    };
  }
  const rawDisabled = copyOwnArray(readOwn(plan, 'disabled', []));
  const disabled = [];
  for (let i = 0; i < rawDisabled.length; i += 1) {
    const d = rawDisabled[i];
    if (!d || typeof d !== 'object') continue;
    disabled[disabled.length] = {
      pluginId: readOwn(d, 'pluginId', null),
      reason: readOwn(d, 'reason', null),
    };
  }
  const skippedMainHookPlugins = [];

  const excludeOfflineConfigBridge =
    readOwn(profile, 'excludeOfflineConfigBridge', true) !== false && includeOfflineConfigBridge !== true;

  const activeAddons = copyOwnArray(readOwn(plan, 'active', []));
  for (let i = 0; i < activeAddons.length; i += 1) {
    const addon = activeAddons[i];
    if (!addon || typeof addon !== 'object') continue;
    const pluginId = readOwn(addon, 'pluginId', null);
    const addonManifest = readOwn(addon, 'manifest', null);
    if (excludeOfflineConfigBridge && isOfflineConfigBridgeAddon(addonManifest, profileId)) {
      rejected[rejected.length] = {
        pluginId,
        reason: 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE',
        errors: ['Addon declares desktop-only configBridge scopes without explicit remote-web opt-in'],
      };
      continue;
    }

    if (!isAddonEnabledInRemotePreferences(remotePrefs, pluginId)) {
      disabled[disabled.length] = {
        pluginId,
        reason: 'DISABLED_BY_REMOTE_PREFERENCES',
      };
      continue;
    }

    const skippedCaps = readOwn(addon, 'skippedCapabilities', null);
    if (arrayIncludesOwn(skippedCaps, CAPABILITIES.MAIN_HOOK)) {
      skippedMainHookPlugins[skippedMainHookPlugins.length] = pluginId;
    }

    const resolvedEntries = readOwn(addon, 'resolvedEntries', null);
    const pluginRootDir =
      resolvedEntries && typeof resolvedEntries === 'object' ? readOwn(resolvedEntries, 'pluginRootDir', null) : null;
    const bundleRoot =
      resolvedEntries && typeof resolvedEntries === 'object' ? readOwn(resolvedEntries, 'rendererBundleRoot', null) : null;
    if (!pluginRootDir || !bundleRoot) {
      rejected[rejected.length] = {
        pluginId,
        reason: 'ERR_MISSING_RENDERER_ENTRY',
        errors: ['No resolved rendererBundle available for remote web packing'],
      };
      continue;
    }

    const verified = readVerifiedRendererBundle(pluginRootDir, addonManifest, policy, {
      strictTrustPolicy,
      mainHookScript: resolvedEntries ? readOwn(resolvedEntries, 'mainHookScript', null) : null,
    });
    if (!verified || readOwn(verified, 'ok', false) !== true) {
      const vReason = verified ? readOwn(verified, 'reason', null) : 'ERR_TRUST_VERIFICATION_FAILED';
      const vErr = verified ? readOwn(verified, 'error', null) : null;
      rejected[rejected.length] = {
        pluginId,
        reason: vReason,
        errors: [vErr || vReason],
      };
      continue;
    }

    const { pluginMeta, settingsSpec } = buildPackedPluginMeta(addon, verified);

    let initialSettingsSnapshot = null;
    if (includeSettingsSnapshots === true && settingsSpec && effectiveSettingsDir) {
      const reservedFilePaths = [];
      if (effectiveTrustPath) reservedFilePaths[reservedFilePaths.length] = effectiveTrustPath;
      if (effectiveConfigPath) reservedFilePaths[reservedFilePaths.length] = effectiveConfigPath;
      const snap = readSettingsFileSnapshot(effectiveSettingsDir, settingsSpec, {
        reservedFilePaths,
      });
      const snapData = readOwn(snap, 'data', null);
      if (snap && readOwn(snap, 'status', null) === CONFIG_SNAPSHOT_STATUSES.OK && snapData && typeof snapData === 'object') {
        initialSettingsSnapshot = {
          status: CONFIG_SNAPSHOT_STATUSES.OK,
          data: snapData,
          sha256: readOwn(snap, 'sha256', null),
          reason: null,
          revision: 1,
          updatedAt: null,
          persistence: PACKED_SETTINGS_PERSISTENCE.PACKED_INITIAL,
        };
      }
    }

    const verifiedSnap = readOwn(verified, 'snapshot', null);
    packed[packed.length] = {
      pluginMeta,
      settingsSpec,
      initialSettingsSnapshot,
      rendererBundleSha256: readOwn(verified, 'bundleSha256', null),
      entryKey: verifiedSnap ? readOwn(verifiedSnap, 'entryKey', null) : null,
      bundleSnapshot: verifiedSnap,
    };
  }

  return {
    ok: true,
    profileId,
    hostVersion,
    trustPolicyOk: readOwn(policyRes, 'ok', false) === true,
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
