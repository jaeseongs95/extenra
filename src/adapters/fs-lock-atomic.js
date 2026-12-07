'use strict';

/**
 * Host-neutral file locking and atomic write utilities (SRP / DIP).
 * Depends ONLY on Node built-ins and `proper-lockfile` — zero Electron/ASAR/Acorn coupling.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const lockfile = require('proper-lockfile');
const { isUnsafePlatformPath, hasUnsafeAncestorDirectory, lstatSafeNoFollow } = require('../runtime/main/fs-safety');

const activeLockReleases = new Map();

function acquireExclusiveLockDetailed(lockPath, staleMs = 60000) {
  if (!lockPath || typeof lockPath !== 'string') {
    return { ok: false, code: 'ERR_LOCK_PATH_MISSING', error: 'Missing lockPath' };
  }
  const effectiveStaleMs = Math.max(Number(staleMs) || 60000, 2000);
  try {
    if (isUnsafePlatformPath(lockPath)) {
      throw new Error('ERR_UNSAFE_PLATFORM_PATH');
    }
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: 'ERR_LOCK_SYMLINK_REJECTED', error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: 'ERR_LOCK_SYMLINK_REJECTED', error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    const st = lstatSafeNoFollow(lockPath);
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, code: 'ERR_LOCK_SYMLINK_REJECTED', error: 'Symlink lockPath forbidden' };
      }
      if (st.isFile()) {
        if (Date.now() - st.mtimeMs <= effectiveStaleMs) {
          return { ok: false, code: 'LOCK_BUSY', error: 'Active legacy file lock present' };
        }
        fs.unlinkSync(lockPath);
      }
    }
    const sentinelPath = `${lockPath}.target`;
    const sentinelStat = lstatSafeNoFollow(sentinelPath);
    if (sentinelStat) {
      if (sentinelStat.isSymbolicLink() || !sentinelStat.isFile()) {
        return { ok: false, code: 'ERR_LOCK_SYMLINK_REJECTED', error: 'Symlink or non-file sentinel forbidden' };
      }
    } else {
      fs.writeFileSync(sentinelPath, '', { encoding: 'utf8', mode: 0o600 });
    }
    const release = lockfile.lockSync(sentinelPath, {
      lockfilePath: lockPath,
      stale: effectiveStaleMs,
      realpath: false,
    });
    const token = crypto.randomBytes(12).toString('hex');
    activeLockReleases.set(token, { lockPath, release });
    return { ok: true, token };
  } catch (err) {
    if (err && err.code === 'ELOCKED') {
      return { ok: false, code: 'LOCK_BUSY', error: err.message };
    }
    return {
      ok: false,
      code: 'ERR_LOCK_FS_ERROR',
      fsCode: err && err.code ? err.code : 'UNKNOWN',
      error: err && err.message ? err.message : String(err),
    };
  }
}

/**
 * Synchronously acquires an exclusive cross-process file lock with stale-lock recovery.
 * Returns the opaque lock token (for `releaseExclusiveLock(lockPath, token)`), or `null` when unavailable.
 *
 * @param {string} lockPath
 * @param {number} [staleMs=60000]
 * @returns {string | null}
 */
function acquireExclusiveLock(lockPath, staleMs = 60000) {
  const res = acquireExclusiveLockDetailed(lockPath, staleMs);
  return res.ok ? res.token : null;
}

function releaseExclusiveLock(lockPath, token) {
  if (!token) return;
  const entry = activeLockReleases.get(token);
  if (!entry) return;
  if (lockPath && entry.lockPath !== lockPath) return;
  activeLockReleases.delete(token);
  try {
    entry.release();
  } catch (_err) {}
}

/**
 * Atomically writes text or binary data to `targetPath` via a sibling temp file and rename.
 *
 * @param {string} targetPath
 * @param {string | Buffer | Uint8Array} data
 * @param {{ isBinary?: boolean }} [options]
 * @returns {void}
 */
function writeAtomicSync(targetPath, data, { isBinary = false } = {}) {
  if (!targetPath || typeof targetPath !== 'string' || isUnsafePlatformPath(targetPath) || hasUnsafeAncestorDirectory(targetPath)) {
    throw new Error('ERR_ATOMIC_WRITE_UNSAFE_PATH');
  }
  const existingTarget = lstatSafeNoFollow(targetPath);
  if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isFile())) {
    throw new Error('ERR_ATOMIC_WRITE_SYMLINK_REJECTED');
  }
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  if (hasUnsafeAncestorDirectory(targetPath)) {
    throw new Error('ERR_ATOMIC_WRITE_UNSAFE_PATH');
  }
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    if (isBinary) {
      fs.writeFileSync(tmpPath, data);
    } else {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf8', mode: 0o600 });
    }
    fs.renameSync(tmpPath, targetPath);
  } finally {
    try {
      if (lstatSafeNoFollow(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (_err) {}
  }
}

module.exports = {
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
};
