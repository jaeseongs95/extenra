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
  hasUnsafeAncestorDirectoryAsync,
  toBigIntStatField,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('./fs-safety');
const { LOCK_ERROR_CODES, LOCK_RECLAIM_STATES, BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');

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

function extractStatIdentity(st) {
  if (!st) return null;
  const dev = toBigIntStatField(st.dev);
  const ino = toBigIntStatField(st.ino);
  if (dev === null && ino === null) return null;
  return { dev, ino };
}

function matchesRecordedIdentity(recorded, currentStat) {
  if (!recorded) return true;
  return hasSameFileIdentity(recorded, currentStat);
}

function readLockOwnerRecordSafe(lockPath) {
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  try {
    const res = readFileBoundedNoFollowSync(ownerFile, { maxBytes: 4096, encoding: 'utf8' });
    if (!res.ok || typeof res.text !== 'string') {
      return null;
    }
    const parsed = JSON.parse(res.text);
    if (!parsed || typeof parsed.token !== 'string') return null;
    return { token: parsed.token, stat: res.stat };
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
  if (!existing) return LOCK_RECLAIM_STATES.RETRY;
  if (existing.isSymbolicLink()) return BOUNDED_READ_FAILURE_KINDS.SYMLINK;
  if (!existing.isDirectory()) return LOCK_RECLAIM_STATES.BUSY;
  const lastActivityMs = getLockLastActivityMs(lockPath, existing);
  if (Date.now() - lastActivityMs <= effectiveStaleMs) {
    return LOCK_RECLAIM_STATES.BUSY;
  }
  // Atomically rename the stale directory out of the way so at most one contender reclaims it.
  const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.renameSync(lockPath, staleTmp);
  } catch (_renameErr) {
    return LOCK_RECLAIM_STATES.BUSY;
  }
  try {
    fs.rmSync(staleTmp, { recursive: true, force: true });
  } catch (_rmErr) {}
  return LOCK_RECLAIM_STATES.RETRY;
}

function isSafeOwnerFileStat(st) {
  if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) || !st.isFile()) {
    return false;
  }
  return !statNlinkExceedsOne(st) && !statSizeExceedsLimit(st, 4096);
}

function touchOwnedLockDirectoryBestEffort(lockPath, now) {
  if (typeof fs.lutimesSync !== 'function') return;
  try {
    fs.lutimesSync(lockPath, now, now);
  } catch (_lutimesErr) {
    // owner.json futimesSync already refreshed getLockLastActivityMs() without following symlinks.
  }
}

function verifyOwnedLockFdMatchesToken(fd, ownerPreStat, token, expectedIdentity) {
  const st = fs.fstatSync(fd, { bigint: true });
  if (!isSafeOwnerFileStat(st) || !hasSameFileIdentity(ownerPreStat, st)) return false;
  if (expectedIdentity && expectedIdentity.owner && !matchesRecordedIdentity(expectedIdentity.owner, st)) {
    return false;
  }
  const byteSize = Number(st.size);
  const buf = Buffer.allocUnsafe(Math.max(1, byteSize));
  const n = fs.readSync(fd, buf, 0, byteSize, 0);
  const parsed = JSON.parse(buf.subarray(0, n).toString('utf8'));
  return Boolean(parsed && parsed.token === token);
}

function resolveVerifiedOwnedLockDir(lockPath, expectedIdentity) {
  if (!lockPath || typeof lockPath !== 'string' || isUnsafePlatformPath(lockPath) || hasUnsafeAncestorDirectory(lockPath)) {
    return null;
  }
  const dirStat = lstatSafeNoFollow(lockPath, fs, { bigint: true });
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  if (expectedIdentity && expectedIdentity.dir && !matchesRecordedIdentity(expectedIdentity.dir, dirStat)) {
    return null;
  }
  return dirStat;
}

function refreshOwnedLockActivitySafe(lockPath, token, expectedIdentity = null) {
  if (!resolveVerifiedOwnedLockDir(lockPath, expectedIdentity)) return false;
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  if (isUnsafePlatformPath(ownerFile) || hasUnsafeAncestorDirectory(ownerFile)) return false;
  const ownerPreStat = lstatSafeNoFollow(ownerFile, fs, { bigint: true });
  if (!isSafeOwnerFileStat(ownerPreStat)) return false;
  let fd = null;
  try {
    const flags = (fs.constants.O_RDWR || 0) | (fs.constants.O_NOFOLLOW || 0);
    fd = fs.openSync(ownerFile, flags);
    if (!verifyOwnedLockFdMatchesToken(fd, ownerPreStat, token, expectedIdentity)) return false;
    const now = new Date();
    fs.futimesSync(fd, now, now);
    touchOwnedLockDirectoryBestEffort(lockPath, now);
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

function createLockHeartbeat(lockPath, token, effectiveStaleMs, expectedIdentity = null) {
  const intervalMs = Math.max(500, Math.min(15000, Math.floor(effectiveStaleMs / 3)));
  const timer = setInterval(() => {
    const current = activeLockReleases.get(token);
    if (!current) {
      clearInterval(timer);
      return;
    }
    if (!refreshOwnedLockActivitySafe(lockPath, token, expectedIdentity)) {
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

function cleanupOwnedLockDir(lockPath, token, expectedIdentity = null) {
  try {
    const st = lstatSafeNoFollow(lockPath, fs, { bigint: true });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    if (expectedIdentity && expectedIdentity.dir && !matchesRecordedIdentity(expectedIdentity.dir, st)) {
      return;
    }
    const ownerRec = readLockOwnerRecordSafe(lockPath);
    if (!ownerRec || ownerRec.token !== token) {
      // Strict equality required: if owner record is missing (another process just mkdirSync'd before
      // writing owner.json) or belongs to another holder, NEVER delete the directory.
      return;
    }
    if (expectedIdentity && expectedIdentity.owner && !matchesRecordedIdentity(expectedIdentity.owner, ownerRec.stat)) {
      return;
    }
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      const ownerStat = lstatSafeNoFollow(ownerFile, fs, { bigint: true });
      if (
        ownerStat &&
        !ownerStat.isSymbolicLink() &&
        ownerStat.isFile() &&
        (!expectedIdentity || !expectedIdentity.owner || matchesRecordedIdentity(expectedIdentity.owner, ownerStat))
      ) {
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
    const sentinelStat = lstatSafeNoFollow(sentinelPath, fs, { bigint: true });
    if (
      sentinelStat &&
      (sentinelStat.isSymbolicLink() ||
        !sentinelStat.isFile() ||
        statNlinkExceedsOne(sentinelStat))
    ) {
      return {
        ok: false,
        code: LOCK_ERROR_CODES.SYMLINK_REJECTED,
        error: 'Symlink, hardlink, or non-file sentinel forbidden',
      };
    }

    const st = lstatSafeNoFollow(lockPath, fs, { bigint: true });
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
      }
      if (st.isFile()) {
        if (statNlinkExceedsOne(st)) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Hardlink lockPath forbidden' };
        }
        if (Date.now() - Number(st.mtimeMs) <= effectiveStaleMs) {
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
        if (outcome === LOCK_RECLAIM_STATES.BUSY) {
          return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
        }
      }
    }
    if (!acquired) {
      return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
    }

    const token = crypto.randomBytes(12).toString('hex');
    const dirIdentity = extractStatIdentity(lstatSafeNoFollow(lockPath, fs, { bigint: true }));
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      fs.writeFileSync(
        ownerFile,
        JSON.stringify({
          pid: process.pid,
          token,
          acquiredAt: Date.now(),
          dirDev: dirIdentity && dirIdentity.dev !== null ? dirIdentity.dev.toString() : null,
          dirIno: dirIdentity && dirIdentity.ino !== null ? dirIdentity.ino.toString() : null,
        }),
        { encoding: 'utf8', mode: 0o600, flag: 'wx' }
      );
    } catch (ownerErr) {
      try {
        fs.rmdirSync(lockPath);
      } catch (_rmErr) {}
      throw ownerErr;
    }
    const ownerIdentity = extractStatIdentity(lstatSafeNoFollow(ownerFile, fs, { bigint: true }));
    const expectedIdentity = { dir: dirIdentity, owner: ownerIdentity };

    const timer = createLockHeartbeat(lockPath, token, effectiveStaleMs, expectedIdentity);
    ensureExitCleanupHook();
    activeLockReleases.set(token, {
      lockPath,
      release() {
        clearInterval(timer);
        cleanupOwnedLockDir(lockPath, token, expectedIdentity);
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

async function readLockOwnerRecordSafeAsync(lockPath, fsp = fs.promises) {
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  try {
    const res = await readFileBoundedNoFollowAsync(ownerFile, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp });
    if (!res.ok || typeof res.text !== 'string') return null;
    const parsed = JSON.parse(res.text);
    if (!parsed || typeof parsed.token !== 'string') return null;
    return { token: parsed.token, stat: res.stat };
  } catch (_err) {
    return null;
  }
}

async function getLockLastActivityMsAsync(lockPath, dirStat, fsp = fs.promises) {
  let latestMs = dirStat && Number.isFinite(Number(dirStat.mtimeMs)) ? Number(dirStat.mtimeMs) : 0;
  try {
    const ownerStat = await lstatSafeNoFollowAsync(path.join(lockPath, OWNER_METADATA_FILE), fsp);
    if (ownerStat && Number.isFinite(ownerStat.mtimeMs) && ownerStat.mtimeMs > latestMs) {
      latestMs = ownerStat.mtimeMs;
    }
  } catch (_err) {
    // owner.json may not exist yet during concurrent lock creation.
  }
  return latestMs;
}

async function tryAtomicReclaimStaleDirAsync(lockPath, effectiveStaleMs, fsp = fs.promises) {
  const existing = await lstatSafeNoFollowAsync(lockPath, fsp);
  if (!existing) return LOCK_RECLAIM_STATES.RETRY;
  if (existing.isSymbolicLink()) return BOUNDED_READ_FAILURE_KINDS.SYMLINK;
  if (!existing.isDirectory()) return LOCK_RECLAIM_STATES.BUSY;
  const lastActivityMs = await getLockLastActivityMsAsync(lockPath, existing, fsp);
  if (Date.now() - lastActivityMs <= effectiveStaleMs) {
    return LOCK_RECLAIM_STATES.BUSY;
  }
  const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    await fsp.rename(lockPath, staleTmp);
  } catch (_renameErr) {
    return LOCK_RECLAIM_STATES.BUSY;
  }
  try {
    await fsp.rm(staleTmp, { recursive: true, force: true });
  } catch (_rmErr) {
    // Best-effort cleanup of reclaimed stale lock directory.
  }
  return LOCK_RECLAIM_STATES.RETRY;
}

async function cleanupOwnedLockDirAsync(lockPath, token, expectedIdentity = null, fsp = fs.promises) {
  try {
    const st = await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true });
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    if (expectedIdentity && expectedIdentity.dir && !matchesRecordedIdentity(expectedIdentity.dir, st)) {
      return;
    }
    const ownerRec = await readLockOwnerRecordSafeAsync(lockPath, fsp);
    if (!ownerRec || ownerRec.token !== token) return;
    if (expectedIdentity && expectedIdentity.owner && !matchesRecordedIdentity(expectedIdentity.owner, ownerRec.stat)) {
      return;
    }
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      const ownerStat = await lstatSafeNoFollowAsync(ownerFile, fsp, { bigint: true });
      if (
        ownerStat &&
        !ownerStat.isSymbolicLink() &&
        ownerStat.isFile() &&
        (!expectedIdentity || !expectedIdentity.owner || matchesRecordedIdentity(expectedIdentity.owner, ownerStat))
      ) {
        await fsp.unlink(ownerFile);
      }
    } catch (_unlinkErr) {
      // Best-effort owner file cleanup before rmdir.
    }
    await fsp.rmdir(lockPath);
  } catch (_err) {
    // Lock already removed or reclaimed.
  }
}

/**
 * Asynchronously acquires an exclusive cross-process directory lock with non-blocking fs.promises I/O,
 * matching the symlink/hardlink/stale-reclaim invariants of `acquireExclusiveLockDetailed`.
 *
 * @param {string} lockPath
 * @param {number} [staleMs=60000]
 * @param {{ fsPromises?: typeof fs.promises, retryDelaysMs?: readonly number[] }} [options]
 * @returns {Promise<{ ok: boolean, token?: string, code?: string, fsCode?: string, error?: string }>}
 */
async function acquireExclusiveLockDetailedAsync(lockPath, staleMs = 60000, options = {}) {
  if (!lockPath || typeof lockPath !== 'string') {
    return { ok: false, code: LOCK_ERROR_CODES.PATH_MISSING, error: 'Missing lockPath' };
  }
  const fsp = (options && options.fsPromises) || fs.promises;
  const retryDelaysMs = Array.isArray(options && options.retryDelaysMs) ? options.retryDelaysMs : [15, 30, 60, 120, 200];
  const effectiveStaleMs = Math.max(Number(staleMs) || 60000, 2000);
  try {
    if (isUnsafePlatformPath(lockPath)) {
      throw new Error('ERR_UNSAFE_PLATFORM_PATH');
    }
    if (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises: fsp })) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    await fsp.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises: fsp })) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }

    const sentinelPath = `${lockPath}.target`;
    const sentinelStat = await lstatSafeNoFollowAsync(sentinelPath, fsp, { bigint: true });
    if (
      sentinelStat &&
      (sentinelStat.isSymbolicLink() || !sentinelStat.isFile() || statNlinkExceedsOne(sentinelStat))
    ) {
      return {
        ok: false,
        code: LOCK_ERROR_CODES.SYMLINK_REJECTED,
        error: 'Symlink, hardlink, or non-file sentinel forbidden',
      };
    }

    const st = await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true });
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
      }
      if (st.isFile()) {
        if (statNlinkExceedsOne(st)) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Hardlink lockPath forbidden' };
        }
        if (Date.now() - Number(st.mtimeMs) <= effectiveStaleMs) {
          return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Active legacy file lock present' };
        }
        try {
          await fsp.unlink(lockPath);
        } catch (unlinkErr) {
          if (!unlinkErr || unlinkErr.code !== 'ENOENT') throw unlinkErr;
        }
      }
    }

    let acquired = false;
    const totalAttempts = retryDelaysMs.length + 2;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        await fsp.mkdir(lockPath, { mode: 0o700 });
        acquired = true;
        break;
      } catch (mkErr) {
        if (!mkErr || mkErr.code !== 'EEXIST') throw mkErr;
        const outcome = await tryAtomicReclaimStaleDirAsync(lockPath, effectiveStaleMs, fsp);
        if (outcome === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
        }
        if (outcome === LOCK_RECLAIM_STATES.BUSY) {
          if (attempt < retryDelaysMs.length) {
            await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
            continue;
          }
          return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
        }
      }
    }
    if (!acquired) {
      return { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Lock file is already being held' };
    }

    const token = crypto.randomBytes(12).toString('hex');
    const dirIdentity = extractStatIdentity(await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true }));
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      await fsp.writeFile(
        ownerFile,
        JSON.stringify({
          pid: process.pid,
          token,
          acquiredAt: Date.now(),
          dirDev: dirIdentity && dirIdentity.dev !== null ? dirIdentity.dev.toString() : null,
          dirIno: dirIdentity && dirIdentity.ino !== null ? dirIdentity.ino.toString() : null,
        }),
        { encoding: 'utf8', mode: 0o600, flag: 'wx' }
      );
    } catch (ownerErr) {
      try {
        await fsp.rmdir(lockPath);
      } catch (_rmErr) {
        // Best-effort cleanup of empty lock dir after owner write failure.
      }
      throw ownerErr;
    }
    const ownerIdentity = extractStatIdentity(await lstatSafeNoFollowAsync(ownerFile, fsp, { bigint: true }));
    const expectedIdentity = { dir: dirIdentity, owner: ownerIdentity };

    const timer = createLockHeartbeat(lockPath, token, effectiveStaleMs, expectedIdentity);
    ensureExitCleanupHook();
    activeLockReleases.set(token, {
      lockPath,
      release() {
        clearInterval(timer);
        cleanupOwnedLockDir(lockPath, token, expectedIdentity);
      },
      async releaseAsync() {
        clearInterval(timer);
        await cleanupOwnedLockDirAsync(lockPath, token, expectedIdentity, fsp);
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
 * Asynchronously releases a previously acquired exclusive lock without blocking the event loop.
 *
 * @param {string} lockPath
 * @param {string | null | undefined} token
 * @returns {Promise<void>}
 */
async function releaseExclusiveLockAsync(lockPath, token) {
  if (!token) return;
  const entry = activeLockReleases.get(token);
  if (!entry) return;
  if (lockPath && entry.lockPath !== lockPath) return;
  activeLockReleases.delete(token);
  try {
    if (typeof entry.releaseAsync === 'function') {
      await entry.releaseAsync();
    } else {
      entry.release();
    }
  } catch (_err) {
    // Best-effort lock release.
  }
}

module.exports = {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  acquireExclusiveLock,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  writeAtomicSync,
};
