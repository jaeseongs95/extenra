'use strict';

/**
 * Vendor-neutral UI Slot, Storage Namespace, and IPC Channel Prefix ownership & collision detector.
 * - Blocks duplicate `slotId` across plugins.
 * - Blocks exclusive slot kind collision (except `custom` slots, which are isolated per `slotId`).
 * - Blocks duplicate `isolation.storageNamespace` and colliding `isolation.ipcChannelPrefix`.
 */

const { SLOT_KINDS, SLOT_SCOPES, ACCESS_MODES, CORE_ERROR_CODES } = require('./domain-enums');

/**
 * @typedef {object} SlotRegistrySnapshot
 * @property {Record<string, string>} bySlotId
 * @property {Record<string, Array<{ pluginId: string, slotId: string, exclusive: boolean, scope: string, anchor: string | null }>>} bySlot
 * @property {Record<string, string>} storageNamespaces
 * @property {Record<string, string>} ipcPrefixes
 * @property {Record<string, string>} settingsBridgeFiles
 * @property {Record<string, string>} configScopeWriters
 */

/**
 * Creates a mutable ownership registry that detects slot, namespace, IPC, settings-file, and config-scope conflicts.
 *
 * @returns {{ registerManifestSlots: (manifest: Record<string, unknown>) => { ok: boolean, reason?: string, conflicts: Array<Record<string, unknown>> }, snapshot: () => SlotRegistrySnapshot }}
 */
function createSlotRegistry() {
  const ownersBySlotId = new Map();
  const entriesBySlotKind = new Map();
  const ownersByStorageNs = new Map();
  const ownersByIpcPrefix = new Map();
  const ownersBySettingsFile = new Map();
  const writersByConfigScope = new Map();

  function registerManifestSlots(manifest) {
    const pluginId = manifest && manifest.pluginId;
    const uiSlots = Array.isArray(manifest && manifest.uiSlots) ? manifest.uiSlots : [];
    const isolation = (manifest && manifest.isolation) || {};
    const conflicts = [];

    // 1) Duplicate slotId within the same manifest
    const localSeen = new Set();
    for (const s of uiSlots) {
      if (localSeen.has(s.slotId)) {
        conflicts.push({
          code: CORE_ERROR_CODES.SLOT_CONFLICT,
          kind: 'DUPLICATE_SLOT_ID_IN_MANIFEST',
          slot: s.slot,
          slotId: s.slotId,
          existingPluginId: pluginId,
          incomingPluginId: pluginId,
        });
      }
      localSeen.add(s.slotId);
    }

    // 2) Cross-plugin slotId and exclusive slot collisions
    for (const s of uiSlots) {
      const existingOwner = ownersBySlotId.get(s.slotId);
      if (existingOwner && existingOwner !== pluginId) {
        conflicts.push({
          code: CORE_ERROR_CODES.SLOT_CONFLICT,
          kind: 'DUPLICATE_SLOT_ID',
          slot: s.slot,
          slotId: s.slotId,
          existingPluginId: existingOwner,
          incomingPluginId: pluginId,
        });
      }

      if (s.slot !== SLOT_KINDS.CUSTOM) {
        const existingKindEntries = entriesBySlotKind.get(s.slot) || [];
        for (const ex of existingKindEntries) {
          if (ex.pluginId === pluginId) continue;
          if (ex.exclusive || Boolean(s.exclusive)) {
            conflicts.push({
              code: CORE_ERROR_CODES.SLOT_CONFLICT,
              kind: 'EXCLUSIVE_SLOT_CONFLICT',
              slot: s.slot,
              slotId: s.slotId,
              existingPluginId: ex.pluginId,
              incomingPluginId: pluginId,
            });
          }
        }
      }
    }

    // 3) Storage namespace collision using canonical v3 precedence:
    //    permissions.storage.namespace || isolation.storageNamespace || pluginId.
    //    If both explicit fields are declared with distinct values, fail closed with ERR_NAMESPACE_CONFLICT.
    const permStorageNs =
      manifest &&
      manifest.permissions &&
      typeof manifest.permissions === 'object' &&
      manifest.permissions.storage &&
      typeof manifest.permissions.storage === 'object' &&
      typeof manifest.permissions.storage.namespace === 'string' &&
      manifest.permissions.storage.namespace.trim()
        ? manifest.permissions.storage.namespace.trim()
        : null;
    const isoStorageNs =
      typeof isolation.storageNamespace === 'string' && isolation.storageNamespace.trim()
        ? isolation.storageNamespace.trim()
        : null;
    if (permStorageNs && isoStorageNs && permStorageNs !== isoStorageNs) {
      conflicts.push({
        code: CORE_ERROR_CODES.NAMESPACE_CONFLICT,
        kind: 'STORAGE_NAMESPACE_MISMATCH',
        storageNamespace: permStorageNs,
        isolationStorageNamespace: isoStorageNs,
        existingPluginId: pluginId,
        incomingPluginId: pluginId,
      });
    }
    const storageNs =
      permStorageNs ||
      isoStorageNs ||
      (typeof pluginId === 'string' && pluginId.trim() ? pluginId.trim() : null);
    if (storageNs) {
      const exNsOwner = ownersByStorageNs.get(storageNs);
      if (exNsOwner && exNsOwner !== pluginId) {
        conflicts.push({
          code: CORE_ERROR_CODES.NAMESPACE_CONFLICT,
          kind: 'STORAGE_NAMESPACE_CONFLICT',
          storageNamespace: storageNs,
          existingPluginId: exNsOwner,
          incomingPluginId: pluginId,
        });
      }
    }

    // 4) IPC channel prefix collision (exact or prefix overlap)
    const ipcPrefix = typeof isolation.ipcChannelPrefix === 'string' && isolation.ipcChannelPrefix.trim()
      ? isolation.ipcChannelPrefix.trim()
      : null;
    if (ipcPrefix) {
      for (const [existingPrefix, exIpcOwner] of ownersByIpcPrefix.entries()) {
        if (exIpcOwner === pluginId) continue;
        if (
          existingPrefix === ipcPrefix ||
          existingPrefix.startsWith(ipcPrefix) ||
          ipcPrefix.startsWith(existingPrefix)
        ) {
          conflicts.push({
            code: CORE_ERROR_CODES.IPC_PREFIX_CONFLICT,
            kind: 'IPC_CHANNEL_PREFIX_CONFLICT',
            ipcChannelPrefix: ipcPrefix,
            existingPrefix,
            existingPluginId: exIpcOwner,
            incomingPluginId: pluginId,
          });
        }
      }
    }

    // 5) Settings bridge filename collision (unique per active manifest)
    const settingsFileName =
      manifest &&
      manifest.settingsBridge &&
      typeof manifest.settingsBridge === 'object' &&
      typeof manifest.settingsBridge.fileName === 'string' &&
      manifest.settingsBridge.fileName.trim()
        ? manifest.settingsBridge.fileName.trim()
        : null;
    const settingsFileKey = settingsFileName ? settingsFileName.toLowerCase() : null;
    if (settingsFileKey) {
      const exSettingsOwner = ownersBySettingsFile.get(settingsFileKey);
      if (exSettingsOwner && exSettingsOwner !== pluginId) {
        conflicts.push({
          code: CORE_ERROR_CODES.DUPLICATE_SETTINGS_FILE,
          kind: 'DUPLICATE_SETTINGS_FILE',
          fileName: settingsFileName,
          existingPluginId: exSettingsOwner,
          incomingPluginId: pluginId,
        });
      }
    }

    // 6) Config bridge write-scope exclusivity (at most ONE active rw writer per named scopeId; multiple ro readers allowed)
    const rawConfigBridge =
      (manifest && manifest.configBridge) ||
      (manifest && manifest.permissions && typeof manifest.permissions === 'object'
        ? manifest.permissions.configBridge
        : null);
    const configScopes =
      rawConfigBridge && Array.isArray(rawConfigBridge.scopes) ? rawConfigBridge.scopes : [];
    const rwScopeIds = [];
    for (const sc of configScopes) {
      if (!sc || typeof sc.scopeId !== 'string' || !sc.scopeId.trim()) continue;
      if (sc.access === ACCESS_MODES.READ_WRITE) {
        const key = sc.scopeId.trim();
        const exWriter = writersByConfigScope.get(key);
        if (exWriter && exWriter !== pluginId) {
          conflicts.push({
            code: CORE_ERROR_CODES.DUPLICATE_CONFIG_SCOPE_WRITER,
            kind: 'DUPLICATE_CONFIG_SCOPE_WRITER',
            scopeId: key,
            existingPluginId: exWriter,
            incomingPluginId: pluginId,
          });
        }
        rwScopeIds.push(key);
      }
    }

    if (conflicts.length > 0) {
      return { ok: false, reason: conflicts[0].code, conflicts };
    }

    for (const s of uiSlots) {
      ownersBySlotId.set(s.slotId, pluginId);
      if (!entriesBySlotKind.has(s.slot)) {
        entriesBySlotKind.set(s.slot, []);
      }
      entriesBySlotKind.get(s.slot).push({
        pluginId,
        slotId: s.slotId,
        exclusive: Boolean(s.exclusive),
        scope: s.scope || SLOT_SCOPES.ADDON_OWNED,
        anchor: typeof s.anchor === 'string' && s.anchor ? s.anchor : null,
      });
    }
    if (storageNs) ownersByStorageNs.set(storageNs, pluginId);
    if (ipcPrefix) ownersByIpcPrefix.set(ipcPrefix, pluginId);
    if (settingsFileKey) ownersBySettingsFile.set(settingsFileKey, pluginId);
    for (const key of rwScopeIds) writersByConfigScope.set(key, pluginId);

    return { ok: true, conflicts: [] };
  }

  function snapshot() {
    const bySlotId = Object.create(null);
    for (const [k, v] of ownersBySlotId.entries()) bySlotId[k] = v;
    const bySlot = Object.create(null);
    for (const [k, v] of entriesBySlotKind.entries()) bySlot[k] = v.map((x) => ({ ...x }));
    const storageNamespaces = Object.create(null);
    for (const [k, v] of ownersByStorageNs.entries()) storageNamespaces[k] = v;
    const ipcPrefixes = Object.create(null);
    for (const [k, v] of ownersByIpcPrefix.entries()) ipcPrefixes[k] = v;
    const settingsBridgeFiles = Object.create(null);
    for (const [k, v] of ownersBySettingsFile.entries()) settingsBridgeFiles[k] = v;
    const configScopeWriters = Object.create(null);
    for (const [k, v] of writersByConfigScope.entries()) configScopeWriters[k] = v;
    return { bySlotId, bySlot, storageNamespaces, ipcPrefixes, settingsBridgeFiles, configScopeWriters };
  }

  return {
    registerManifestSlots,
    snapshot,
  };
}

/**
 * Runs batch slot/namespace/IPC conflict detection across a sequence of normalized manifests.
 *
 * @param {Array<Record<string, unknown>>} manifests
 * @returns {{ ok: boolean, conflicts: Array<Record<string, unknown>>, slots: SlotRegistrySnapshot }}
 */
function detectSlotConflicts(manifests) {
  const registry = createSlotRegistry();
  const allConflicts = [];
  for (const m of manifests || []) {
    const res = registry.registerManifestSlots(m);
    if (!res.ok) {
      allConflicts.push(...res.conflicts);
    }
  }
  return {
    ok: allConflicts.length === 0,
    conflicts: allConflicts,
    slots: registry.snapshot(),
  };
}

module.exports = {
  createSlotRegistry,
  detectSlotConflicts,
};
