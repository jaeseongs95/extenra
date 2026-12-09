'use strict';

/**
 * Host-neutral exclusive file locking and atomic write utilities (SRP / DIP).
 * Zero external dependencies — built purely on Node.js 24 `node:fs` atomic directory
 * creation (`mkdirSync`), token-verified ownership metadata, atomic stale-lock reclaim,
 * and `O_NOFOLLOW`/hardlink/symlink defenses.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  readFileBoundedNoFollowSync,
} = require('./fs-safety');
const { LOCK_ERROR_CODES, BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');

const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const OWNER_METADATA_FILE = 'owner.json';
const activeLockReleases = new Map();
let exitCleanupRegistered = false;

function ensureExitCleanupHook() {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once('exit', () => {
    for (const [token, entry] of Array.from(activeLockReleases.entries())) {
      releaseExclusiveLock(entry.lockPath, token);
    }
  });
}

function readLockOwnerTokenSafe(lockPath) {
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  try {
    const res = readFileBoundedNoFollowSync(ownerFile, { maxBytes: 4096, encoding: 'utf8' });
    if (!res.ok || typeof res.text !== 'string') {
      return null;
    }
    const parsed = JSON.parse(res.text);
    return parsed && typeof parsed.token === 'string' ? parsed.token : null;
  } catch (_err) {
    return null;
  }
}

function getLockLastActivityMs(lockPath, dirStat) {
  let latestMs = dirStat && Number.isFinite(dirStat.mtimeMs) ? dirStat.mtimeMs : 0;
  try {
    const ownerStat = lstatSafeNoFollow(path.join(lockPath, OWNER_METADATA_FILE));
    if (ownerStat && Number.isFinite(ownerStat.mtimeMs) && ownerStat.mtimeMs > latestMs) {
      latestMs = ownerStat.mtimeMs;
    }
  } catch (_err) {}
  return latestMs;
}

function tryAtomicReclaimStaleDir(lockPath, effectiveStaleMs) {
  const existing = lstatSafeNoFollow(lockPath);
  if (!existing) return 'RETRY';
  if (existing.isSymbolicLink()) return BOUNDED_READ_FAILURE_KINDS.SYMLINK;
  if (!existing.isDirectory()) return 'BUSY';
  const lastActivityMs = getLockLastActivityMs(lockPath, existing);
  if (Date.now() - lastActivityMs <= effectiveStaleMs) {
    return 'BUSY';
  }
  // Atomically rename the stale directory out of the way so at most one contender reclaims it.
  const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.renameSync(lockPath, staleTmp);
  } catch (_renameErr) {
    return 'BUSY';
  }
  try {
    fs.rmSync(staleTmp, { recursive: true, force: true });
  } catch (_rmErr) {}
  return 'RETRY';
}

function refreshOwnedLockActivitySafe(lockPath, token) {
  if (!lockPath || typeof lockPath !== 'string' || isUnsafePlatformPath(lockPath) || hasUnsafeAncestorDirectory(lockPath)) {
    return false;
  }
  const dirStat = lstatSafeNoFollow(lockPath);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return false;
  }
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  if (isUnsafePlatformPath(ownerFile) || hasUnsafeAncestorDirectory(ownerFile)) {
    return false;
  }
  const ownerPreStat = lstatSafeNoFollow(ownerFile);
  if (
    !ownerPreStat ||
    ownerPreStat.isSymbolicLink() ||
    !ownerPreStat.isFile() ||
    (typeof ownerPreStat.nlink === 'number' && ownerPreStat.nlink > 1) ||
    ownerPreStat.size > 4096
  ) {
    return false;
  }
  let fd = null;
  try {
    const flags = (fs.constants.O_RDWR || 0) | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(ownerFile, flags);
    const st = fs.fstatSync(fd);
    if (
      !st ||
      (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) ||
      !st.isFile() ||
      (typeof st.nlink === 'number' && st.nlink > 1) ||
      st.size > 4096 ||
      (typeof ownerPreStat.ino === 'number' &&
        ownerPreStat.ino !== 0 &&
        typeof st.ino === 'number' &&
        st.ino !== 0 &&
        ownerPreStat.ino !== st.ino)
    ) {
      return false;
    }
    const buf = Buffer.allocUnsafe(Math.max(1, st.size));
    const n = fs.readSync(fd, buf, 0, st.size, 0);
    const parsed = JSON.parse(buf.subarray(0, n).toString('utf8'));
    if (!parsed || parsed.token !== token) {
      return false;
    }
    const now = new Date();
    fs.futimesSync(fd, now, now);
    if (typeof fs.lutimesSync === 'function') {
      try {
        fs.lutimesSync(lockPath, now, now);
      } catch (_lutimesErr) {
        // owner.json futimesSync already refreshed getLockLastActivityMs() without following symlinks.
      }
    }
    return true;
  } catch (_err) {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_closeErr) {}
    }
  }
}

function createLockHeartbeat(lockPath, token, effectiveStaleMs) {
  const intervalMs = Math.max(500, Math.min(15000, Math.floor(effectiveStaleMs / 3)));
  const timer = setInterval(() => {
    const current = activeLockReleases.get(token);
    if (!current) {
      clearInterval(timer);
      return;
    }
    if (!refreshOwnedLockActivitySafe(lockPath, token)) {
      // Lock directory reclaimed by another process, compromised, or removed — stop heartbeat safely.
      clearInterval(timer);
      activeLockReleases.delete(token);
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  return timer;
}

function cleanupOwnedLockDir(lockPath, token) {
  try {
    const st = lstatSafeNoFollow(lockPath);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    const diskToken = readLockOwnerTokenSafe(lockPath);
    if (diskToken !== token) {
      // Strict equality required: if diskToken is null (another process just mkdirSync'd before writing
      // owner.json) or belongs to another holder, NEVER delete the directory.
      return;
    }
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      const ownerStat = lstatSafeNoFollow(ownerFile);
      if (ownerStat && !ownerStat.isSymbolicLink() && ownerStat.isFile()) {
        fs.unlinkSync(ownerFile);
      }
    } catch (_unlinkErr) {}
    fs.rmdirSync(lockPath);
  } catch (_err) {}
}

/**
 * Synchronously acquires an exclusive cross-process directory lock with symlink/hardlink checks,
 * atomic stale-lock recovery, and structured failure codes.
 *
 * @param {string} lockPath
 * @param {number} [staleMs=60000]
 * @returns {{ ok: boolean, token?: string, code?: string, fsCode?: string, error?: string }}
 */
function acquireExclusiveLockDetailed(lockPath, staleMs = 60000) {
  if (!lockPath || typeof lockPath !== 'string') {
    return { ok: false, code: LOCK_ERROR_CODES.PATH_MISSING, error: 'Missing lockPath' };
  }
  const effectiveStaleMs = Math.max(Number(staleMs) || 60000, 2000);
  try {
    if (isUnsafePlatformPath(lockPath)) {
      throw new Error('ERR_UNSAFE_PLATFORM_PATH');
    }
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }

    // Reject planted legacy sentinel symlinks, hardlinks (nlink > 1), or non-regular entries.
    const sentinelPath = `${lockPath}.target`;
    const sentinelStat = lstatSafeNoFollow(sentinelPath);
    if (
      sentinelStat &&
      (sentinelStat.isSymbolicLink() ||
        !sentinelStat.isFile() ||
        (typeof sentinelStat.nlink === 'number' && sentinelStat.nlink > 1))
    ) {
      return {
        ok: false,
        code: LOCK_ERROR_CODES.SYMLINK_REJECTED,
        error: 'Symlink, hardlink, or non-file sentinel forbidden',
      };
    }

    const st = lstatSafeNoFollow(lockPath);
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
      }
      if (st.isFile()) {
        if (typeof st.nlink === 'number' && st.nlink > 1) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Hardlink lockPath forbidden' };
        }
        if (Date.now() - st.mtimeMs <= effectiveStaleMs) {
          return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Active legacy file lock present' };
        }
        try {
          fs.unlinkSync(lockPath);
        } catch (unlinkErr) {
          if (!unlinkErr || unlinkErr.code !== 'ENOENT') throw unlinkErr;
        }
      }
    }

    let acquired = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        fs.mkdirSync(lockPath, { mode: 0o700 });
        acquired = true;
        break;
      } catch (mkErr) {
        if (!mkErr || mkErr.code !== 'EEXIST') {
          throw mkErr;
        }
        const outcome = tryAtomicReclaimStaleDir(lockPath, effectiveStaleMs);
        if (outcome === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
        }
        if (outcome === 'BUSY') {
          return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
        }
      }
    }
    if (!acquired) {
      return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
    }

    const token = crypto.randomBytes(12).toString('hex');
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      fs.writeFileSync(
        ownerFile,
        JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }),
        { encoding: 'utf8', mode: 0o600, flag: 'wx' }
      );
    } catch (ownerErr) {
      try {
        fs.rmdirSync(lockPath);
      } catch (_rmErr) {}
      throw ownerErr;
    }

    const timer = createLockHeartbeat(lockPath, token, effectiveStaleMs);
    ensureExitCleanupHook();
    activeLockReleases.set(token, {
      lockPath,
      release() {
        clearInterval(timer);
        cleanupOwnedLockDir(lockPath, token);
      },
    });
    return { ok: true, token };
  } catch (err) {
    return {
      ok: false,
      code: LOCK_ERROR_CODES.FS_ERROR,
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

/**
 * Releases a previously acquired exclusive lock matching both `lockPath` and `token`.
 *
 * @param {string} lockPath
 * @param {string | null | undefined} token
 * @returns {void}
 */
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
 * Atomically writes text or binary data to `targetPath` via an exclusive sibling temp file (`O_EXCL`) and rename.
 *
 * @param {string} targetPath
 * @param {string | Buffer | Uint8Array} data
 * @param {{ isBinary?: boolean, mode?: number, retryCount?: number }} [options]
 * @returns {void}
 */
function writeAtomicSync(targetPath, data, { isBinary = false, mode = 0o600, retryCount = 4 } = {}) {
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
  const maxAttempts = Math.max(1, Number.isInteger(retryCount) ? retryCount : 1);
  try {
    if (isBinary) {
      fs.writeFileSync(tmpPath, data, { mode, flag: 'wx' });
    } else {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf8', mode, flag: 'wx' });
    }
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        fs.renameSync(tmpPath, targetPath);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (!err || !TRANSIENT_RENAME_CODES.has(err.code)) {
          throw err;
        }
      }
    }
    if (lastErr) throw lastErr;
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
