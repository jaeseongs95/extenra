'use strict';
const { BOUNDED_READ_FAILURE_KINDS } = require('../../core/domain-enums');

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
  sha256Hex,
  loadTrustPolicyFile,
  snapshotPluginBundleInMemory,
} = require('../../runtime/main/trust-verifier');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  readFileBoundedNoFollowSync,
} = require('../../runtime/main/fs-safety');
const { parseSafeJson } = require('../../runtime/shared/safe-json');

const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_RENDERER_SCRIPT_BYTES = 8 * 1024 * 1024;

function resolveSafeNoFollowEntry(targetPath, expectedKind) {
  if (
    typeof targetPath !== 'string' ||
    !targetPath ||
    isUnsafePlatformPath(targetPath) ||
    hasUnsafeAncestorDirectory(targetPath)
  ) {
    return { ok: false, code: 'UNSAFE' };
  }
  let stat;
  try {
    stat = lstatSafeNoFollow(targetPath);
  } catch (_err) {
    return { ok: false, code: 'UNSAFE' };
  }
  if (!stat) return { ok: false, code: 'MISSING' };
  if (stat.isSymbolicLink()) return { ok: false, code: BOUNDED_READ_FAILURE_KINDS.SYMLINK };
  if (expectedKind === 'dir' && !stat.isDirectory()) return { ok: false, code: 'NOT_DIR' };
  if (expectedKind === 'file' && (!stat.isFile() || (typeof stat.nlink === 'number' && stat.nlink > 1))) {
    return { ok: false, code: stat.isFile() ? BOUNDED_READ_FAILURE_KINDS.HARDLINK : 'NOT_FILE' };
  }
  try {
    return { ok: true, stat, realPath: fs.realpathSync(targetPath) };
  } catch (_err) {
    return { ok: false, code: 'MISSING' };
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
      let activeManifest = manifest;
      if (!activeManifest && addonsDir) {
        const addonsDirEntry = resolveSafeNoFollowEntry(addonsDir, 'dir');
        if (!addonsDirEntry.ok) {
          return {
            ok: false,
            reason: addonsDirEntry.code === 'MISSING' ? 'ERR_MANIFEST_NOT_REGISTERED' : 'ERR_MANIFEST_UNSAFE_PATH',
            pluginId,
          };
        }
        const manifestEntry = resolveSafeNoFollowEntry(path.join(addonsDirEntry.realPath, `${pluginId}.json`), 'file');
        if (!manifestEntry.ok) {
          return {
            ok: false,
            reason: manifestEntry.code === 'MISSING' ? 'ERR_MANIFEST_NOT_REGISTERED' : 'ERR_MANIFEST_UNSAFE_PATH',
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
        if (pluginRootEntry.code === 'MISSING') {
          reason = 'ERR_PLUGIN_DIR_NOT_FOUND';
        } else if (pluginRootEntry.code === BOUNDED_READ_FAILURE_KINDS.SYMLINK || pluginRootEntry.code === 'NOT_DIR') {
          reason = 'ERR_PLUGIN_DIR_SYMLINK_FORBIDDEN';
        }
        return { ok: false, reason, pluginId };
      }
      if (isOutsideRealDir(pluginsRootEntry.realPath, pluginRootEntry.realPath)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE', pluginId };
      }

      const entry = activeManifest.entry || {};
      let rendererSha256 = null;
      let mainHookBundleSha256 = null;

      if (entry.rendererScript) {
        if (typeof entry.rendererScript !== 'string' || isUnsafePlatformPath(entry.rendererScript)) {
          return { ok: false, reason: 'ERR_RENDERER_SYMLINK_ESCAPE', pluginId };
        }
        const rendererEntry = resolveSafeNoFollowEntry(
          path.resolve(pluginRootEntry.realPath, entry.rendererScript),
          'file'
        );
        if (!rendererEntry.ok) {
          let reason = 'ERR_RENDERER_SYMLINK_ESCAPE';
          if (rendererEntry.code === 'MISSING') {
            reason = 'ERR_RENDERER_SCRIPT_NOT_FOUND';
          } else if (rendererEntry.code === 'NOT_FILE') {
            reason = 'ERR_RENDERER_SCRIPT_NOT_FILE';
          }
          return { ok: false, reason, pluginId };
        }
        if (isOutsideRealDir(pluginRootEntry.realPath, rendererEntry.realPath)) {
          return { ok: false, reason: 'ERR_RENDERER_SYMLINK_ESCAPE', pluginId };
        }
        const rendererRead = readFileBoundedNoFollowSync(rendererEntry.realPath, {
          maxBytes: MAX_RENDERER_SCRIPT_BYTES,
        });
        if (!rendererRead.ok) {
          const reason =
            rendererRead.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT ? 'ERR_RENDERER_SCRIPT_NOT_FOUND' : 'ERR_RENDERER_SYMLINK_ESCAPE';
          return { ok: false, reason, pluginId };
        }
        rendererSha256 = sha256Hex(rendererRead.buffer);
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

      const lockRes = acquireExclusiveLockDetailed(lockPath, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const loaded = loadTrustPolicyFile(trustPolicyPath);
        // D-03: Never overwrite/wipe a corrupted trust-policy.json on approve/revoke!
        if (!loaded.ok) {
          return { ok: false, reason: loaded.reason, error: loaded.error };
        }
        const policy = loaded.policy || { schemaVersion: 1, approved: {} };
        const record = {
          pluginId,
          version: activeManifest.version || '0.0.0',
          rendererSha256,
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
        const policy = loaded.policy || { schemaVersion: 1, approved: {} };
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
