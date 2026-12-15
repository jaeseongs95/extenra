'use strict';

/**
 * Vendor- & runtime-neutral Addon Lifecycle Coordinator.
 * - Validates every AddonManifest.v4 manifest against precompiled standalone JSON schema,
 *   injected FileSystemPort confinement, host compatibility, and Default-Deny trust policy.
 * - Normalizes every active manifest into the unified v4 representation.
 * - Deterministic sorting by (loadOrder ASC, pluginId ASC).
 * - Filters out disabled plugins via injected `isEnabled(pluginId)` read-only gate.
 * - Isolates invalid manifests and slot/namespace/IPC conflicts without blocking healthy peers.
 */

const { validateAddonManifest, validateAddonManifestAsync } = require('./manifest-validator');
const { createSlotRegistry } = require('./slot-registry');
const { ADDON_DISABLE_REASONS } = require('./domain-enums');

/**
 * @typedef {'SKIPPED_DISABLED'} DisabledAddonReason
 */

/**
 * @typedef {object} AddonExecutionPlanOptions
 * @property {string | null} [pluginsRootDir=null]
 * @property {boolean} [checkFilesExist=false]
 * @property {string | null} [hostProfileId=null]
 * @property {string | null} [hostSurface=null]
 * @property {string[] | null} [compatibleHostProfiles=null]
 * @property {string[] | null} [supportedCapabilities=null]
 * @property {string} [hostVersion]
 * @property {string[] | null} [forbiddenNetHosts=null]
 * @property {import('./fs-port').FileSystemPort | null} [fsPort=null]
 * @property {(pluginId: string) => boolean} [isEnabled]
 */

/**
 * @typedef {object} AddonExecutionPlan
 * @property {Array<Record<string, unknown>>} active - Validated, enabled, conflict-free addons sorted by `(loadOrder, pluginId)`.
 * @property {Array<{ source: string, pluginId: string, reason: DisabledAddonReason }>} disabled - Validated addons disabled by host config.
 * @property {Array<{ source: string, pluginId: string | null, reason: string, errors?: string[], conflicts?: Array<Record<string, unknown>> }>} rejected - Invalid or conflicting addons isolated from peers.
 * @property {import('./slot-registry').SlotRegistrySnapshot} slots - Final slot/namespace/IPC ownership snapshot.
 */

/**
 * Validates, normalizes, orders, filters, and resolves conflicts across raw addon manifest entries.
 *
 * @param {Array<{ source?: string, manifest?: Record<string, unknown> } | Record<string, unknown>>} rawManifestEntries
 * @param {AddonExecutionPlanOptions} [options]
 * @returns {AddonExecutionPlan}
 */
function planAddonExecution(
  rawManifestEntries,
  {
    pluginsRootDir = null,
    checkFilesExist = false,
    hostProfileId = null,
    hostSurface = null,
    compatibleHostProfiles = null,
    supportedCapabilities = null,
    hostVersion = undefined,
    forbiddenNetHosts = null,
    fsPort = null,
    isEnabled = () => true,
  } = {}
) {
  const validItems = [];
  const rejected = [];

  for (const item of rawManifestEntries || []) {
    const source = item && item.source ? item.source : 'unknown';
    const raw = item && item.manifest !== undefined ? item.manifest : item;
    const check = validateAddonManifest(raw, {
      pluginsRootDir,
      checkFilesExist,
      hostProfileId,
      hostSurface,
      compatibleHostProfiles,
      supportedCapabilities,
      hostVersion,
      forbiddenNetHosts,
      fsPort,
    });
    if (!check.ok) {
      rejected.push({
        source,
        pluginId: raw && typeof raw.pluginId === 'string' ? raw.pluginId : null,
        reason: check.reason,
        errors: check.errors || [],
      });
      continue;
    }
    validItems.push({ source, ...check });
  }

  validItems.sort((a, b) => {
    if (a.loadOrder !== b.loadOrder) return a.loadOrder - b.loadOrder;
    if (a.pluginId < b.pluginId) return -1;
    if (a.pluginId > b.pluginId) return 1;
    return a.source < b.source ? -1 : Number(a.source > b.source);
  });

  const slotRegistry = createSlotRegistry();
  const seenPluginIds = new Set();
  const active = [];
  const disabled = [];

  for (const item of validItems) {
    if (seenPluginIds.has(item.pluginId)) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: 'ERR_DUPLICATE_PLUGIN_ID',
        errors: [`Duplicate manifest for pluginId "${item.pluginId}"`],
      });
      continue;
    }
    seenPluginIds.add(item.pluginId);
    let enabled = false;
    try {
      enabled = Boolean(isEnabled(item.pluginId));
    } catch (err) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: 'ERR_LIFECYCLE_ENABLE_CHECK_FAILED',
        errors: [err && err.message ? err.message : String(err)],
      });
      continue;
    }
    if (!enabled) {
      disabled.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: ADDON_DISABLE_REASONS.SKIPPED_DISABLED,
      });
      continue;
    }

    const slotCheck = slotRegistry.registerManifestSlots(item.manifest);
    if (!slotCheck.ok) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: slotCheck.reason,
        conflicts: slotCheck.conflicts,
      });
      continue;
    }

    active.push(item);
  }

  return {
    active,
    disabled,
    rejected,
    slots: slotRegistry.snapshot(),
  };
}

/**
 * Asynchronously validates, normalizes, orders, filters, and resolves conflicts across raw addon
 * manifest entries using non-blocking `FileSystemPort` async methods and optional async `isEnabled`.
 *
 * @param {Array<{ source?: string, manifest?: Record<string, unknown> } | Record<string, unknown>>} rawManifestEntries
 * @param {AddonExecutionPlanOptions} [options]
 * @returns {Promise<AddonExecutionPlan>}
 */
async function planAddonExecutionAsync(
  rawManifestEntries,
  {
    pluginsRootDir = null,
    checkFilesExist = false,
    hostProfileId = null,
    hostSurface = null,
    compatibleHostProfiles = null,
    supportedCapabilities = null,
    hostVersion = undefined,
    forbiddenNetHosts = null,
    fsPort = null,
    isEnabled = () => true,
  } = {}
) {
  const validItems = [];
  const rejected = [];

  for (const item of rawManifestEntries || []) {
    const source = item && item.source ? item.source : 'unknown';
    const raw = item && item.manifest !== undefined ? item.manifest : item;
    const check = await validateAddonManifestAsync(raw, {
      pluginsRootDir,
      checkFilesExist,
      hostProfileId,
      hostSurface,
      compatibleHostProfiles,
      supportedCapabilities,
      hostVersion,
      forbiddenNetHosts,
      fsPort,
    });
    if (!check.ok) {
      rejected.push({
        source,
        pluginId: raw && typeof raw.pluginId === 'string' ? raw.pluginId : null,
        reason: check.reason,
        errors: check.errors || [],
      });
      continue;
    }
    validItems.push({ source, ...check });
  }

  validItems.sort((a, b) => {
    if (a.loadOrder !== b.loadOrder) return a.loadOrder - b.loadOrder;
    if (a.pluginId < b.pluginId) return -1;
    if (a.pluginId > b.pluginId) return 1;
    return a.source < b.source ? -1 : Number(a.source > b.source);
  });

  const slotRegistry = createSlotRegistry();
  const seenPluginIds = new Set();
  const active = [];
  const disabled = [];

  for (const item of validItems) {
    if (seenPluginIds.has(item.pluginId)) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: 'ERR_DUPLICATE_PLUGIN_ID',
        errors: [`Duplicate manifest for pluginId "${item.pluginId}"`],
      });
      continue;
    }
    seenPluginIds.add(item.pluginId);
    let enabled = false;
    try {
      enabled = Boolean(await isEnabled(item.pluginId));
    } catch (err) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: 'ERR_LIFECYCLE_ENABLE_CHECK_FAILED',
        errors: [err && err.message ? err.message : String(err)],
      });
      continue;
    }
    if (!enabled) {
      disabled.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: ADDON_DISABLE_REASONS.SKIPPED_DISABLED,
      });
      continue;
    }

    const slotCheck = slotRegistry.registerManifestSlots(item.manifest);
    if (!slotCheck.ok) {
      rejected.push({
        source: item.source,
        pluginId: item.pluginId,
        reason: slotCheck.reason,
        conflicts: slotCheck.conflicts,
      });
      continue;
    }

    active.push(item);
  }

  return {
    active,
    disabled,
    rejected,
    slots: slotRegistry.snapshot(),
  };
}

module.exports = {
  planAddonExecution,
  planAddonExecutionAsync,
};
