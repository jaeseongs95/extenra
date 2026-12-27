'use strict';

const { CORE_ERROR_CODES, UPDATE_TARGETS } = require('../../core/domain-enums');

/**
 * Electron implementation of `AddonStorePort` (ISP / DIP / SRP).
 *
 * - Owns manifest directory planning, locked atomic registration/unregistration,
 *   and duplicate non-canonical manifest cleanup with strict ADDONS_DIR confinement.
 * - ZERO host loader / runtime file rewrites during register/unregister:
 *   `HostLifecyclePort` is the single writer of `LOADER_SCRIPT_PATH` & `RUNTIME_DIR`.
 * - Strictly decoupled from archive patching and AST parsing.
 */

const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../../../package.json');
const { validateAddonManifest, validatePluginId } = require('../../core/manifest-validator');
const { detectSlotConflicts } = require('../../core/slot-registry');
const { createNodeFileSystemPort } = require('../node-fs-port');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  writeAtomicSync,
} = require('../fs-lock-atomic');
const {
  loadRawManifestsFromDir,
  collectExecutableAddons,
} = require('./host-loader-builder');
const { loadRawManifestsFromDirAsync } = require('../manifest-loader');
const { installAddonFromGitHub } = require('../../runtime/main/github-addon-installer');
const { DEFAULT_TRUSTED_SOURCES_FILENAME } = require('../../runtime/main/trusted-asset-verifier');
const { createUpdateManager } = require('../../runtime/main/update-manager');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
} = require('../fs-safety');

/**
 * Removes a manifest file or symlink entry without following symlinks or unsafe ancestor directories.
 *
 * @param {string} filePath
 * @returns {boolean}
 */
function removeManifestEntryNoFollow(filePath) {
  if (isUnsafePlatformPath(filePath) || hasUnsafeAncestorDirectory(filePath)) {
    return false;
  }
  const st = lstatSafeNoFollow(filePath);
  if (!st) return false;
  if (st.isSymbolicLink()) {
    try {
      fs.unlinkSync(filePath);
      return true;
    } catch (unlinkErr) {
      if (unlinkErr && (unlinkErr.code === 'EPERM' || unlinkErr.code === 'EISDIR')) {
        fs.rmdirSync(filePath);
        return true;
      }
      throw unlinkErr;
    }
  }
  if (st.isFile()) {
    if (statNlinkExceedsOne(st)) {
      return false;
    }
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}

function isDirectChildOfDir(dirPath, candidatePath) {
  const resolvedDir = path.resolve(dirPath);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedDir, resolvedCandidate);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

/**
 * Creates and returns a configured electron addon store port instance.
 *
 * @param {{ fsPort?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createElectronAddonStorePort({ fsPort = null } = {}) {
  const activeFsPort = fsPort || createNodeFileSystemPort();

  function createCliUpdateManager(ctx, opts = {}) {
    const { activeProfile, paths } = ctx;
    const hostDataDir =
      paths.HOST_DATA_DIR || (paths.ADDONS_DIR ? path.dirname(path.resolve(paths.ADDONS_DIR)) : null);
    const trustedSourcesPath =
      opts.trustedSourcesPath ||
      (hostDataDir ? path.join(hostDataDir, DEFAULT_TRUSTED_SOURCES_FILENAME) : null);
    return createUpdateManager({
      hostVersion: opts.hostVersion || pkg.version,
      hostDataDir,
      trustedSourcesPath,
      loaderScriptPath: paths.LOADER_SCRIPT_PATH || null,
      runtimeBaseDir: paths.RUNTIME_DIR || (hostDataDir ? path.join(hostDataDir, 'runtime') : null),
      addonsDir: paths.ADDONS_DIR,
      pluginsRootDir: paths.PLUGINS_ROOT_DIR,
      profile: activeProfile || {},
      fsPort: activeFsPort,
      loadRawManifests: loadRawManifestsFromDir,
      loadRawManifestsAsync: loadRawManifestsFromDirAsync,
      trustedSourcesPolicy: opts.trustedSourcesPolicy || null,
      httpsModule: opts.httpsModule || null,
      fetchJson: opts.fetchJson || null,
      fetchBuffer: opts.fetchBuffer || null,
      disableScheduler: true,
    });
  }

  return Object.freeze({
    planAddons(ctx, { checkFilesExist = true, hostVersion = pkg.version } = {}) {
      const { activeProfile, paths } = ctx;
      return collectExecutableAddons(paths, {
        checkFilesExist,
        hostProfileId: activeProfile.id,
        hostSurface: activeProfile.surface || null,
        compatibleHostProfiles: activeProfile.compatibleHostProfiles,
        supportedCapabilities: activeProfile.supportedCapabilities,
        forbiddenNetHosts: activeProfile.forbiddenNetHosts,
        hostVersion,
        fsPort: activeFsPort,
      });
    },

    validateManifest(
      ctx,
      manifest,
      { checkFilesExist = false, hostVersion = pkg.version } = {}
    ) {
      const { activeProfile, paths } = ctx;
      return validateAddonManifest(manifest, {
        pluginsRootDir: paths.PLUGINS_ROOT_DIR,
        checkFilesExist,
        hostProfileId: activeProfile.id,
        hostSurface: activeProfile.surface || null,
        compatibleHostProfiles: activeProfile.compatibleHostProfiles,
        supportedCapabilities: activeProfile.supportedCapabilities,
        forbiddenNetHosts: activeProfile.forbiddenNetHosts,
        hostVersion,
        fsPort: activeFsPort,
      });
    },

    registerManifest(
      ctx,
      manifest,
      {
        hostVersion = pkg.version,
      } = {}
    ) {
      const { activeProfile, paths } = ctx;
      const lockRes = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const check = validateAddonManifest(manifest, {
          pluginsRootDir: paths.PLUGINS_ROOT_DIR,
          checkFilesExist: true,
          hostProfileId: activeProfile.id,
          hostSurface: activeProfile.surface || null,
          compatibleHostProfiles: activeProfile.compatibleHostProfiles,
          supportedCapabilities: activeProfile.supportedCapabilities,
          forbiddenNetHosts: activeProfile.forbiddenNetHosts,
          hostVersion,
          fsPort: activeFsPort,
        });
        if (!check.ok) {
          return { ok: false, reason: check.reason, errors: check.errors };
        }
        const existingEntries = loadRawManifestsFromDir(paths.ADDONS_DIR);
        const existingOther = existingEntries
          .map((e) => e.manifest)
          .filter((m) => m && typeof m.pluginId === 'string' && m.pluginId !== manifest.pluginId);
        const slotCheck = detectSlotConflicts([...existingOther, check.manifest]);
        if (!slotCheck.ok) {
          return { ok: false, reason: slotCheck.conflicts[0].code, conflicts: slotCheck.conflicts };
        }

        const targetPath = path.join(paths.ADDONS_DIR, `${manifest.pluginId}.json`);
        if (!isDirectChildOfDir(paths.ADDONS_DIR, targetPath)) {
          return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
        }
        for (const entry of existingEntries) {
          if (
            entry.manifest &&
            entry.manifest.pluginId === manifest.pluginId &&
            path.resolve(entry.source) !== path.resolve(targetPath) &&
            isDirectChildOfDir(paths.ADDONS_DIR, entry.source) &&
            lstatSafeNoFollow(entry.source)
          ) {
            removeManifestEntryNoFollow(entry.source);
          }
        }

        writeAtomicSync(targetPath, JSON.stringify(manifest, null, 2) + '\n');
        return {
          ok: true,
          pluginId: manifest.pluginId,
          trustLevel: check.trustLevel,
          requiresTrustApproval: Boolean(check.requiresTrustApproval),
          manifestPath: targetPath,
        };
      } finally {
        releaseExclusiveLock(paths.ADDONS_LOCK_PATH, lockRes.token);
      }
    },

    unregisterManifest(ctx, pluginId) {
      const { paths } = ctx;
      const idCheck = validatePluginId(pluginId);
      if (!idCheck.ok) {
        return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, detail: idCheck.reason };
      }
      const targetPath = path.join(paths.ADDONS_DIR, `${pluginId}.json`);
      if (!isDirectChildOfDir(paths.ADDONS_DIR, targetPath)) {
        return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
      }
      if (isUnsafePlatformPath(paths.ADDONS_DIR) || hasUnsafeAncestorDirectory(paths.ADDONS_DIR)) {
        return { ok: false, reason: 'ERR_ADDONS_DIR_SYMLINK_FORBIDDEN' };
      }
      const addonsDirStat = lstatSafeNoFollow(paths.ADDONS_DIR);
      if (addonsDirStat && (addonsDirStat.isSymbolicLink() || !addonsDirStat.isDirectory())) {
        return { ok: false, reason: 'ERR_ADDONS_DIR_SYMLINK_FORBIDDEN' };
      }

      const lockRes = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const toDelete = new Set();
        if (lstatSafeNoFollow(targetPath)) {
          toDelete.add(path.resolve(targetPath));
        }
        for (const entry of loadRawManifestsFromDir(paths.ADDONS_DIR)) {
          if (
            entry.manifest &&
            entry.manifest.pluginId === pluginId &&
            isDirectChildOfDir(paths.ADDONS_DIR, entry.source) &&
            lstatSafeNoFollow(entry.source)
          ) {
            toDelete.add(path.resolve(entry.source));
          }
        }
        if (toDelete.size === 0) {
          return { ok: true, removed: false, pluginId };
        }
        let removedCount = 0;
        for (const filePath of toDelete) {
          if (removeManifestEntryNoFollow(filePath)) {
            removedCount += 1;
          }
        }
        return { ok: true, removed: removedCount > 0, removedCount, pluginId };
      } finally {
        releaseExclusiveLock(paths.ADDONS_LOCK_PATH, lockRes.token);
      }
    },

    async installFromGitHub(
      ctx,
      repoUrl,
      {
        ref = null,
        hostVersion = pkg.version,
        trustedSourcesPath = null,
        trustedSourcesPolicy = null,
        httpsModule = null,
        fetchJson = null,
        fetchBuffer = null,
      } = {}
    ) {
      const { activeProfile, paths } = ctx;
      const lockRes = await acquireExclusiveLockDetailedAsync(paths.ADDONS_LOCK_PATH, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const hostDataDir =
          paths.HOST_DATA_DIR || (paths.ADDONS_DIR ? path.dirname(path.resolve(paths.ADDONS_DIR)) : null);
        const resolvedTrustedPath =
          trustedSourcesPath ||
          (hostDataDir ? path.join(hostDataDir, DEFAULT_TRUSTED_SOURCES_FILENAME) : null);
        const cliUpdMgr = createCliUpdateManager(ctx, {
          hostVersion,
          trustedSourcesPath: resolvedTrustedPath,
          trustedSourcesPolicy,
        });
        const existingSourcesRes = await cliUpdMgr.getPluginSourcesAsync();
        const res = await installAddonFromGitHub({
          repoUrl,
          ref,
          addonsDir: paths.ADDONS_DIR,
          pluginsRootDir: paths.PLUGINS_ROOT_DIR,
          profile: activeProfile || {},
          hostVersion,
          trustedSourcesPath: resolvedTrustedPath,
          trustedSourcesPolicy,
          existingPluginSources: existingSourcesRes ? existingSourcesRes.plugins : {},
          fsPort: activeFsPort,
          httpsModule,
          fetchJson,
          fetchBuffer,
          loadRawManifestsAsync: loadRawManifestsFromDirAsync,
        });
        if (res && res.ok && res.pluginId) {
          const recRes = await cliUpdMgr.recordPluginSourceAsync(res.pluginId, res);
          if (!recRes || recRes.ok === false) {
            return {
              ...res,
              sourceRecorded: false,
              sourceRecordReason: (recRes && recRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED',
            };
          }
          return { ...res, sourceRecorded: true };
        }
        return res;
      } finally {
        await releaseExclusiveLockAsync(paths.ADDONS_LOCK_PATH, lockRes.token);
      }
    },

    async checkUpdates(ctx, opts = {}) {
      const mgr = createCliUpdateManager(ctx, opts);
      return mgr.checkAllUpdates({
        target: opts.target || UPDATE_TARGETS.ALL,
        pluginId: opts.pluginId || null,
      });
    },

    async updatePlugin(ctx, pluginId, opts = {}) {
      const { paths } = ctx;
      const lockRes = await acquireExclusiveLockDetailedAsync(paths.ADDONS_LOCK_PATH, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const mgr = createCliUpdateManager(ctx, opts);
        return await mgr.applyPluginUpdate(pluginId, {
          ref: opts.ref || null,
          allowDowngrade: Boolean(opts.allowDowngrade),
        });
      } finally {
        await releaseExclusiveLockAsync(paths.ADDONS_LOCK_PATH, lockRes.token);
      }
    },

    bindPluginSource(ctx, pluginId, repoUrl, opts = {}) {
      const mgr = createCliUpdateManager(ctx, opts);
      return mgr.bindPluginSource(pluginId, repoUrl);
    },

    manageTrustedSources(ctx, patch = null, opts = {}) {
      const mgr = createCliUpdateManager(ctx, opts);
      if (!patch) {
        return mgr.getTrustedSources();
      }
      return mgr.updateTrustedSources(patch);
    },
  });
}

module.exports = {
  createElectronAddonStorePort,
  removeManifestEntryNoFollow,
};
