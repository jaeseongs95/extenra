'use strict';

/**
 * Pure vendor- & runtime-neutral `AddonManifest.v3` normalizer (SRP / DIP).
 *
 * Rules:
 * - Requires `schemaVersion === 3` (Extenra v5.0.0 dropped v1/v2 manifest support).
 * - UI slots default `shadow: true` unless explicitly `shadow: false`.
 * - `document-transform` slots are ALWAYS forced to `shadow: false`.
 * - `settingsBridge.rejectSecrets` defaults to `true` (Default-Deny) unless explicitly `false`.
 */

const {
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
 * @typedef {object} NormalizedAddonManifest
 * @property {3} schemaVersion
 * @property {3} apiVersion
 * @property {3} sourceSchemaVersion
 * @property {string} pluginId
 * @property {string} displayName
 * @property {string} version
 * @property {number} loadOrder
 * @property {'restricted' | 'trusted'} [trustLevel]
 * @property {string[]} capabilities
 * @property {Record<string, unknown>} entry
 * @property {NormalizedUiSlot[]} uiSlots
 * @property {Record<string, unknown>} isolation
 * @property {Record<string, unknown> | null} settingsBridge
 * @property {Record<string, unknown> | null} configBridge
 * @property {Record<string, unknown>} permissions
 * @property {Record<string, unknown> | null} update
 * @property {{ rendererSha256: string | null, mainHookBundleSha256: string | null }} integrity
 */

/**
 * Normalizes a single UI slot definition into the canonical v3 slot shape.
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

/**
 * Normalizes an `AddonManifest.v3` permissions block with safe defaults and clamped limits.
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

/**
 * Normalizes a validated `AddonManifest.v3` object into the canonical runtime manifest shape.
 *
 * @param {Record<string, unknown>} manifest
 * @returns {NormalizedAddonManifest}
 */
function normalizeManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('ERR_INVALID_MANIFEST_FOR_NORMALIZATION');
  }
  if (manifest.schemaVersion !== 3) {
    throw new Error(CORE_ERROR_CODES.UNSUPPORTED_MANIFEST_SCHEMA_VERSION);
  }
  const rawSlots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  const rawIsolation =
    manifest.isolation && typeof manifest.isolation === 'object' && !Array.isArray(manifest.isolation)
      ? manifest.isolation
      : {};
  let rawSettingsBridge = null;
  if (
    manifest.settingsBridge &&
    typeof manifest.settingsBridge === 'object' &&
    typeof manifest.settingsBridge.fileName === 'string' &&
    manifest.settingsBridge.fileName.length > 0
  ) {
    rawSettingsBridge = {
      fileName: manifest.settingsBridge.fileName,
      maxBytes:
        Number.isInteger(manifest.settingsBridge.maxBytes) &&
        manifest.settingsBridge.maxBytes >= 1024 &&
        manifest.settingsBridge.maxBytes <= 262144
          ? manifest.settingsBridge.maxBytes
          : 65536,
      rejectSecrets: manifest.settingsBridge.rejectSecrets !== false,
    };
  }

  const rawConfigSource =
    manifest.configBridge ||
    (manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions.configBridge : null);
  let rawConfigBridge = null;
  if (
    rawConfigSource &&
    typeof rawConfigSource === 'object' &&
    Array.isArray(rawConfigSource.scopes) &&
    rawConfigSource.scopes.length > 0
  ) {
    rawConfigBridge = {
      scopes: rawConfigSource.scopes
        .filter((s) => s && typeof s === 'object' && typeof s.scopeId === 'string' && s.scopeId.length > 0)
        .map((s) => ({
          scopeId: s.scopeId,
          access: s.access === ACCESS_MODES.READ_WRITE ? ACCESS_MODES.READ_WRITE : ACCESS_MODES.READ_ONLY,
          maxBytes:
            Number.isInteger(s.maxBytes) && s.maxBytes >= 1024 && s.maxBytes <= 262144 ? s.maxBytes : 262144,
        })),
    };
  }

  const normalizedSlots = rawSlots.map((s) => normalizeSlot(s));
  const normalizedPermissions = normalizePermissionsV3(manifest, rawConfigBridge);
  let rawUpdate = null;
  if (manifest.update && typeof manifest.update === 'object' && !Array.isArray(manifest.update)) {
    rawUpdate = {
      github: typeof manifest.update.github === 'string' ? manifest.update.github.trim() : null,
      assetName: typeof manifest.update.assetName === 'string' ? manifest.update.assetName.trim() : null,
      checksumAsset: typeof manifest.update.checksumAsset === 'string' ? manifest.update.checksumAsset.trim() : null,
      channel: manifest.update.channel === UPDATE_CHANNELS.PRERELEASE ? UPDATE_CHANNELS.PRERELEASE : UPDATE_CHANNELS.STABLE,
    };
  }

  return {
    ...manifest,
    schemaVersion: 3,
    apiVersion: 3,
    sourceSchemaVersion: 3,
    loadOrder: typeof manifest.loadOrder === 'number' ? manifest.loadOrder : 100,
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
    configBridge: rawConfigBridge && rawConfigBridge.scopes.length > 0 ? rawConfigBridge : null,
    permissions: normalizedPermissions,
    update: rawUpdate,
    integrity:
      manifest.integrity && typeof manifest.integrity === 'object'
        ? {
            rendererSha256: manifest.integrity.rendererSha256 || null,
            mainHookBundleSha256: manifest.integrity.mainHookBundleSha256 || null,
          }
        : {
            rendererSha256: null,
            mainHookBundleSha256: null,
          },
  };
}

module.exports = {
  normalizeSlot,
  normalizePermissionsV3,
  normalizeManifest,
};
