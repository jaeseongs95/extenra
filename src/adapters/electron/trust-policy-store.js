'use strict';
const { BOUNDED_READ_FAILURE_KINDS, RENDERER_ENTRY_MODES } = require('../../core/domain-enums');

/**
 * FileSystem implementation of `TrustPolicyPort` (`${HOST_DATA_DIR}/trust-policy.json`).
 *
 * - Locked, atomic writes via `fs-lock-atomic.js`.
 * - Zero writes inside `~/.gemini/config/plugins/`.
 * - Computes deterministic single-buffer renderer SHA-256 and realpath-confined
 *   mainHook directory bundle SHA-256 for explicit CLI pinning (`addon-host trust approve`).
 */

const fs = require('node:fs');
const path = require('node:path');
const { evaluateTrustDecision } = require('../../core/trust-policy-port');
const { validatePluginId } = require('../../core/manifest-validator');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../fs-lock-atomic');
const {
  loadTrustPolicyFile,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
} = require('../../runtime/main/trust-verifier');
const { normalizeSafeReasonCode } = require('../../core/diagnostic-normalizer');
const { validateMainHookScriptRelPath } = require('../../runtime/shared/renderer-bundle-snapshot');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  readFileBoundedNoFollowSync,
} = require('../fs-safety');
const { parseSafeJson } = require('../../runtime/shared/safe-json');

const MAX_MANIFEST_BYTES = 512 * 1024;
const ENTRY_PROBE_CODES = Object.freeze({
  UNSAFE: 'UNSAFE',
  MISSING: 'MISSING',
  NOT_DIR: 'NOT_DIR',
  NOT_FILE: 'NOT_FILE',
});

function resolveSafeNoFollowEntry(targetPath, expectedKind) {
  if (
    typeof targetPath !== 'string' ||
    !targetPath ||
    isUnsafePlatformPath(targetPath) ||
    hasUnsafeAncestorDirectory(targetPath)
  ) {
    return { ok: false, code: ENTRY_PROBE_CODES.UNSAFE };
  }
  let stat;
  try {
    stat = lstatSafeNoFollow(targetPath, fs, { bigint: true });
  } catch (_err) {
    return { ok: false, code: ENTRY_PROBE_CODES.UNSAFE };
  }
  if (!stat) return { ok: false, code: ENTRY_PROBE_CODES.MISSING };
  if (stat.isSymbolicLink()) return { ok: false, code: BOUNDED_READ_FAILURE_KINDS.SYMLINK };
  if (expectedKind === 'dir' && !stat.isDirectory()) return { ok: false, code: ENTRY_PROBE_CODES.NOT_DIR };
  if (expectedKind === 'file' && (!stat.isFile() || statNlinkExceedsOne(stat))) {
    return { ok: false, code: stat.isFile() ? BOUNDED_READ_FAILURE_KINDS.HARDLINK : ENTRY_PROBE_CODES.NOT_FILE };
  }
  try {
    return { ok: true, stat, realPath: fs.realpathSync(targetPath) };
  } catch (_err) {
    return { ok: false, code: ENTRY_PROBE_CODES.MISSING };
  }
}

function isOutsideRealDir(baseRealDir, targetRealPath) {
  const rel = path.relative(baseRealDir, targetRealPath);
  return !rel || rel.startsWith('..') || path.isAbsolute(rel);
}

/**
 * Resolves trust policy paths.
 *
 * @param {unknown} ctx
 * @returns {Record<string, unknown>}
 */
function resolveTrustPolicyPaths(ctx) {
  const paths = (ctx && ctx.paths) || {};
  const hostDataDir =
    paths.HOST_DATA_DIR ||
    (paths.LOADER_SCRIPT_PATH && path.dirname(paths.LOADER_SCRIPT_PATH)) ||
    (paths.ADDONS_DIR && path.dirname(paths.ADDONS_DIR));
  const trustPolicyPath = paths.TRUST_POLICY_PATH || path.join(hostDataDir, 'trust-policy.json');
  const lockPath = paths.ADDONS_LOCK_PATH || path.join(hostDataDir, 'addon-host-addons.lock');
  return { trustPolicyPath, lockPath, pluginsRootDir: paths.PLUGINS_ROOT_DIR, addonsDir: paths.ADDONS_DIR };
}

/**
 * Creates and returns a configured electron trust policy port instance.
 *
 * @returns {Record<string, unknown>}
 */
function createElectronTrustPolicyPort() {
  return Object.freeze({
    loadPolicy(ctx) {
      const { trustPolicyPath } = resolveTrustPolicyPaths(ctx);
      return loadTrustPolicyFile(trustPolicyPath);
    },

    verifyPluginTrust(ctx, manifest, digests, { strictTrustPolicy = true } = {}) {
      const { trustPolicyPath } = resolveTrustPolicyPaths(ctx);
      const loaded = loadTrustPolicyFile(trustPolicyPath);
      if (!loaded.ok) {
        return { ok: false, reason: loaded.reason, error: loaded.error };
      }
      return evaluateTrustDecision(manifest, digests, loaded.policy, { strictTrustPolicy });
    },

    approvePlugin(ctx, pluginId, manifest = null) {
      const idCheck = validatePluginId(pluginId);
      if (!idCheck.ok) {
        return { ok: false, reason: idCheck.reason };
      }
      const { trustPolicyPath, lockPath, pluginsRootDir, addonsDir } = resolveTrustPolicyPaths(ctx);
      const lockRes = acquireExclusiveLockDetailed(lockPath, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
      let activeManifest = manifest;
      if (!activeManifest && addonsDir) {
        const addonsDirEntry = resolveSafeNoFollowEntry(addonsDir, 'dir');
        if (!addonsDirEntry.ok) {
          return {
            ok: false,
            reason:
              addonsDirEntry.code === ENTRY_PROBE_CODES.MISSING ? 'ERR_MANIFEST_NOT_REGISTERED' : 'ERR_MANIFEST_UNSAFE_PATH',
            pluginId,
          };
        }
        const manifestEntry = resolveSafeNoFollowEntry(path.join(addonsDirEntry.realPath, `${pluginId}.json`), 'file');
        if (!manifestEntry.ok) {
          return {
            ok: false,
            reason:
              manifestEntry.code === ENTRY_PROBE_CODES.MISSING ? 'ERR_MANIFEST_NOT_REGISTERED' : 'ERR_MANIFEST_UNSAFE_PATH',
            pluginId,
          };
        }
        if (
          manifestEntry.stat.size > MAX_MANIFEST_BYTES ||
          isOutsideRealDir(addonsDirEntry.realPath, manifestEntry.realPath)
        ) {
          return { ok: false, reason: 'ERR_MANIFEST_UNSAFE_PATH', pluginId };
        }
        const manifestRead = readFileBoundedNoFollowSync(manifestEntry.realPath, {
          maxBytes: MAX_MANIFEST_BYTES,
          encoding: 'utf8',
        });
        if (!manifestRead.ok) {
          return { ok: false, reason: 'ERR_MANIFEST_UNSAFE_PATH', pluginId };
        }
        try {
          activeManifest = parseSafeJson(manifestRead.text);
        } catch (_err) {
          return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON', pluginId };
        }
      }
      if (!activeManifest || activeManifest.pluginId !== pluginId) {
        return { ok: false, reason: 'ERR_MANIFEST_PLUGIN_ID_MISMATCH', pluginId };
      }

      const pluginsRootEntry = resolveSafeNoFollowEntry(pluginsRootDir, 'dir');
      if (!pluginsRootEntry.ok) {
        return { ok: false, reason: 'ERR_PLUGIN_ROOT_UNSAFE_PATH', pluginId };
      }

      const pluginRoot = path.join(pluginsRootDir, pluginId);
      const pluginRootEntry = resolveSafeNoFollowEntry(pluginRoot, 'dir');
      if (!pluginRootEntry.ok) {
        let reason = 'ERR_PLUGIN_DIR_UNSAFE_PATH';
        if (pluginRootEntry.code === ENTRY_PROBE_CODES.MISSING) {
          reason = 'ERR_PLUGIN_DIR_NOT_FOUND';
        } else if (
          pluginRootEntry.code === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
          pluginRootEntry.code === ENTRY_PROBE_CODES.NOT_DIR
        ) {
          reason = 'ERR_PLUGIN_DIR_SYMLINK_FORBIDDEN';
        }
        return { ok: false, reason, pluginId };
      }
      if (isOutsideRealDir(pluginsRootEntry.realPath, pluginRootEntry.realPath)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE', pluginId };
      }

      const entry = activeManifest.entry || {};
      if (entry.mainHookScript !== undefined && entry.mainHookScript !== null) {
        try {
          validateMainHookScriptRelPath(pluginRootEntry.realPath, entry.mainHookScript);
        } catch (mhErr) {
          const reason = normalizeSafeReasonCode(mhErr && mhErr.message, 'ERR_BUNDLE_UNSAFE_PATH');
          return { ok: false, reason, pluginId };
        }
      }
      let rendererBundleSha256 = null;
      let mainHookBundleSha256 = null;
      const rendererMode =
        entry.rendererBundle && typeof entry.rendererBundle === 'object'
          ? RENDERER_ENTRY_MODES.BUNDLE
          : RENDERER_ENTRY_MODES.NONE;

      if (rendererMode === RENDERER_ENTRY_MODES.BUNDLE) {
        try {
          const snap = snapshotRendererBundleInMemory(pluginRoot, entry.rendererBundle, {
            mainHookScript: entry.mainHookScript || null,
          });
          rendererBundleSha256 = snap.bundleSha256;
        } catch (err) {
          const reason = normalizeSafeReasonCode(err && err.message, 'ERR_BUNDLE_SNAPSHOT_FAILED');
          return { ok: false, reason, pluginId };
        }
      }

      if (entry.mainHookScript) {
        try {
          const snap = snapshotPluginBundleInMemory(pluginRoot);
          mainHookBundleSha256 = snap.bundleSha256;
        } catch (err) {
          return {
            ok: false,
            reason: 'ERR_MAIN_HOOK_SNAPSHOT_FAILED',
            error: err && err.message ? err.message : String(err),
          };
        }
      }

        const loaded = loadTrustPolicyFile(trustPolicyPath);
        if (!loaded.ok) {
          return { ok: false, reason: loaded.reason, error: loaded.error };
        }
        const policy = loaded.policy || { schemaVersion: 2, approved: {} };
        policy.schemaVersion = 2;
        const record = {
          pluginId,
          version: activeManifest.version || '0.0.0',
          rendererMode,
          rendererBundleSha256,
          mainHookBundleSha256,
          approvedAt: new Date().toISOString(),
        };
        policy.approved[pluginId] = record;
        writeAtomicSync(trustPolicyPath, JSON.stringify(policy, null, 2) + '\n');
        return { ok: true, trustPolicyPath, record };
      } finally {
        releaseExclusiveLock(lockPath, lockRes.token);
      }
    },

    revokePlugin(ctx, pluginId) {
      const idCheck = validatePluginId(pluginId);
      if (!idCheck.ok) {
        return { ok: false, reason: idCheck.reason };
      }
      const { trustPolicyPath, lockPath } = resolveTrustPolicyPaths(ctx);
      const lockRes = acquireExclusiveLockDetailed(lockPath, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const loaded = loadTrustPolicyFile(trustPolicyPath);
        if (!loaded.ok) {
          return { ok: false, reason: loaded.reason, error: loaded.error };
        }
        const policy = loaded.policy || { schemaVersion: 2, approved: {} };
        policy.schemaVersion = 2;
        const existed = Object.hasOwn(policy.approved, pluginId);
        if (existed) {
          delete policy.approved[pluginId];
          writeAtomicSync(trustPolicyPath, JSON.stringify(policy, null, 2) + '\n');
        }
        return { ok: true, pluginId, revoked: existed };
      } finally {
        releaseExclusiveLock(lockPath, lockRes.token);
      }
    },

    listApproved(ctx) {
      const { trustPolicyPath } = resolveTrustPolicyPaths(ctx);
      const loaded = loadTrustPolicyFile(trustPolicyPath);
      return {
        ok: loaded.ok,
        missing: Boolean(loaded.missing),
        reason: loaded.reason || null,
        error: loaded.error || null,
        trustPolicyPath,
        approved: Object.values((loaded.policy && loaded.policy.approved) || {}),
      };
    },
  });
}

module.exports = {
  resolveTrustPolicyPaths,
  createElectronTrustPolicyPort,
};
