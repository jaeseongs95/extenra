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
