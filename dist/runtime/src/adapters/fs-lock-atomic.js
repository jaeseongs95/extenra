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
  renameWithTransientRetrySync,
  sleepSyncMs,
  isFilesystemCaseInsensitiveAtPathAsync,
  arePathsEquivalentOnFs,
} = require('./fs-safety');
const { parseSafeJson } = require('../runtime/shared/safe-json');
const { LOCK_ERROR_CODES, LOCK_RECLAIM_STATES, BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');

const OWNER_METADATA_FILE = 'owner.json';
const DEFAULT_JSON_STORE_LOCK_RETRIES_MS = Object.freeze([10, 20, 40, 80, 120, 200, 300]);
const MAX_LOCK_DIAGNOSTICS = 32;
const activeLockReleases = new Map();
const inProcessLockQueues = new Map();
let lockQueueKeyChain = Promise.resolve();
const recentLockDiagnostics = [];
let exitCleanupRegistered = false;

function recordLockWarning(op, err) {
  const code = err && typeof err.code === 'string' && err.code ? err.code : 'UNKNOWN';
  const message = err && err.message ? err.message : String(err || code);
  if (recentLockDiagnostics.length >= MAX_LOCK_DIAGNOSTICS) {
    recentLockDiagnostics.shift();
  }
  recentLockDiagnostics.push({ op, code, message, at: Date.now() });
}

async function normalizeLockQueueKeyAsync(lockPath) {
  const resolved = path.resolve(String(lockPath || ''));
  return (await isFilesystemCaseInsensitiveAtPathAsync(resolved)) ? resolved.toLowerCase() : resolved;
}

function isMatchingLockPath(entry, lockPath) {
  if (!lockPath) return true;
  if (entry.lockPath === lockPath) return true;
  if (entry.canonicalLockPath && path.resolve(lockPath) === entry.canonicalLockPath) return true;
  return arePathsEquivalentOnFs(entry.lockPath, lockPath);
}

/**
 * Serializes asynchronous operations targeting the same logical lock path within the current
 * process (preventing in-process cross-instance contention before cross-process lock acquisition).
 *
 * @template T
 * @param {string} lockPath
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function enqueueLockPathOp(lockPath, task) {
  const keyPromise = lockQueueKeyChain.then(async () => {
    const key = await normalizeLockQueueKeyAsync(lockPath);
    const prev = inProcessLockQueues.get(key) || Promise.resolve();
    let resolveTaskDone;
    const gate = new Promise((resolve) => {
      resolveTaskDone = resolve;
    });
    const settled = prev.then(
      () => gate,
      () => gate
    );
    const cleanup = () => {
      if (inProcessLockQueues.get(key) === settled) {
        inProcessLockQueues.delete(key);
      }
    };
    settled.then(cleanup, cleanup);
    inProcessLockQueues.set(key, settled);
    return { prev, resolveTaskDone };
  });
  // Serialize ONLY key resolution and queue registration so distinct lock paths run in parallel and nested calls cannot deadlock.
  lockQueueKeyChain = keyPromise.then(
    () => undefined,
    () => undefined
  );
  return keyPromise.then(async ({ prev, resolveTaskDone }) => {
    await prev.catch(() => undefined);
    try {
      return await task();
    } finally {
      resolveTaskDone();
    }
  });
}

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

function parseLockOwnerReadResult(res) {
  if (!res.ok || typeof res.text !== 'string') return null;
  const parsed = parseSafeJson(res.text);
  if (!parsed || typeof parsed.token !== 'string') return null;
  const pid = Number.isInteger(parsed.pid) && parsed.pid > 0 ? parsed.pid : null;
  return { token: parsed.token, pid, stat: res.stat };
}

function isProcessAliveConservative(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readLockOwnerRecordSafe(lockPath) {
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  try {
    return parseLockOwnerReadResult(readFileBoundedNoFollowSync(ownerFile, { maxBytes: 4096, encoding: 'utf8' }));
  } catch (_err) {
    return null;
  }
}

function computeLatestActivityMs(dirStat, ownerStat) {
  let latestMs = dirStat && Number.isFinite(Number(dirStat.mtimeMs)) ? Number(dirStat.mtimeMs) : 0;
  if (ownerStat && Number.isFinite(ownerStat.mtimeMs) && ownerStat.mtimeMs > latestMs) {
    latestMs = ownerStat.mtimeMs;
  }
  return latestMs;
}

function getLockLastActivityMs(lockPath, dirStat) {
  let ownerStat = null;
  try {
    ownerStat = lstatSafeNoFollow(path.join(lockPath, OWNER_METADATA_FILE));
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      recordLockWarning('OWNER_STAT_FAILED', err);
      return Date.now();
    }
  }
  return computeLatestActivityMs(dirStat, ownerStat);
}

function classifyExistingLockDirForReclaim(existing) {
  if (!existing) return LOCK_RECLAIM_STATES.RETRY;
  if (existing.isSymbolicLink()) return BOUNDED_READ_FAILURE_KINDS.SYMLINK;
  if (!existing.isDirectory()) return LOCK_RECLAIM_STATES.BUSY;
  return null;
}

function buildStaleLockTempPath(lockPath) {
  return `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
}

function isReclaimSnapshotStillStale(existing, recheckDir, ownerBefore, ownerAfter, lastActivityMs, effectiveStaleMs) {
  if (!recheckDir || !hasSameFileIdentity(existing, recheckDir)) return false;
  if (Date.now() - lastActivityMs <= effectiveStaleMs) return false;
  if (ownerBefore && isProcessAliveConservative(ownerBefore.pid)) return false;
  if (ownerAfter && isProcessAliveConservative(ownerAfter.pid)) return false;
  if (ownerBefore && ownerBefore.token) {
    return Boolean(ownerAfter && ownerAfter.token === ownerBefore.token);
  }
  return !ownerAfter;
}

function cleanupOrphanStaleDirSync(staleTmp, movedDir) {
  try {
    const staleCheck = lstatSafeNoFollow(staleTmp, fs, { bigint: true });
    if (staleCheck && !staleCheck.isSymbolicLink() && staleCheck.isDirectory() && hasSameFileIdentity(movedDir, staleCheck)) {
      fs.rmSync(staleTmp, { recursive: true, force: true });
    }
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT') {
      recordLockWarning('RECLAIM_RM_FAILED', rmErr);
    }
  }
}

async function cleanupOrphanStaleDirAsync(staleTmp, movedDir, fsp) {
  try {
    const staleCheck = await lstatSafeNoFollowAsync(staleTmp, fsp, { bigint: true });
    if (staleCheck && !staleCheck.isSymbolicLink() && staleCheck.isDirectory() && hasSameFileIdentity(movedDir, staleCheck)) {
      await fsp.rm(staleTmp, { recursive: true, force: true });
    }
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT') {
      recordLockWarning('RECLAIM_RM_FAILED', rmErr);
    }
  }
}

function tryAtomicReclaimStaleDir(lockPath, effectiveStaleMs) {
  const existing = lstatSafeNoFollow(lockPath, fs, { bigint: true });
  const early = classifyExistingLockDirForReclaim(existing);
  if (early) return early;
  const ownerBefore = readLockOwnerRecordSafe(lockPath);
  const lastActivityMs = getLockLastActivityMs(lockPath, existing);
  if (Date.now() - lastActivityMs <= effectiveStaleMs) return LOCK_RECLAIM_STATES.BUSY;

  const recheckDir = lstatSafeNoFollow(lockPath, fs, { bigint: true });
  if (!recheckDir) return LOCK_RECLAIM_STATES.RETRY;
  const ownerRecheck = readLockOwnerRecordSafe(lockPath);
  const recheckActivityMs = getLockLastActivityMs(lockPath, recheckDir);
  if (!isReclaimSnapshotStillStale(existing, recheckDir, ownerBefore, ownerRecheck, recheckActivityMs, effectiveStaleMs)) {
    return LOCK_RECLAIM_STATES.BUSY;
  }

  const staleTmp = buildStaleLockTempPath(lockPath);
  try {
    fs.renameSync(lockPath, staleTmp);
  } catch (_renameErr) {
    return LOCK_RECLAIM_STATES.BUSY;
  }

  const movedDir = lstatSafeNoFollow(staleTmp, fs, { bigint: true });
  const movedOwner = movedDir ? readLockOwnerRecordSafe(staleTmp) : null;
  const movedActivityMs = movedDir ? getLockLastActivityMs(staleTmp, movedDir) : Date.now();
  if (!isReclaimSnapshotStillStale(existing, movedDir, ownerBefore, movedOwner, movedActivityMs, effectiveStaleMs)) {
    try {
      if (!lstatSafeNoFollow(lockPath, fs, { bigint: true })) {
        fs.renameSync(staleTmp, lockPath);
      } else {
        cleanupOrphanStaleDirSync(staleTmp, movedDir);
      }
    } catch (restoreErr) {
      recordLockWarning('RECLAIM_RESTORE_FAILED', restoreErr);
      cleanupOrphanStaleDirSync(staleTmp, movedDir);
    }
    return LOCK_RECLAIM_STATES.BUSY;
  }

  try {
    fs.rmSync(staleTmp, { recursive: true, force: true });
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT') {
      recordLockWarning('RECLAIM_RM_FAILED', rmErr);
    }
  }
  return LOCK_RECLAIM_STATES.RETRY;
}

function isSafeOwnerFileStat(st) {
  if (!st || (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) || !st.isFile()) {
    return false;
  }
  return !statNlinkExceedsOne(st) && !statSizeExceedsLimit(st, 4096);
}

function touchOwnedLockDirectoryBestEffort(lockPath, now) {
  if (typeof fs.lutimesSync !== 'function') return false;
  try {
    fs.lutimesSync(lockPath, now, now);
    return true;
  } catch (lutimesErr) {
    recordLockWarning('DIR_LUTIMES_FAILED', lutimesErr);
    return false;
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
  const parsed = parseSafeJson(buf.subarray(0, n).toString('utf8'));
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
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          recordLockWarning('OWNER_FD_CLOSE_FAILED', closeErr);
        }
      }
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

function isOwnedLockDirStatValid(st, expectedIdentity) {
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  return !(expectedIdentity && expectedIdentity.dir && !matchesRecordedIdentity(expectedIdentity.dir, st));
}

function isOwnedLockRecordMatching(ownerRec, token, expectedIdentity) {
  if (!ownerRec || ownerRec.token !== token) return false;
  return !(expectedIdentity && expectedIdentity.owner && !matchesRecordedIdentity(expectedIdentity.owner, ownerRec.stat));
}

function isOwnedOwnerFileSafeToUnlink(ownerStat, expectedIdentity) {
  return Boolean(
    ownerStat &&
      !ownerStat.isSymbolicLink() &&
      ownerStat.isFile() &&
      (!expectedIdentity || !expectedIdentity.owner || matchesRecordedIdentity(expectedIdentity.owner, ownerStat))
  );
}

function cleanupOwnedLockDir(lockPath, token, expectedIdentity = null) {
  try {
    const st = lstatSafeNoFollow(lockPath, fs, { bigint: true });
    if (!isOwnedLockDirStatValid(st, expectedIdentity)) return;
    if (!isOwnedLockRecordMatching(readLockOwnerRecordSafe(lockPath), token, expectedIdentity)) return;
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      if (isOwnedOwnerFileSafeToUnlink(lstatSafeNoFollow(ownerFile, fs, { bigint: true }), expectedIdentity)) {
        fs.unlinkSync(ownerFile);
      }
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code !== 'ENOENT') {
        recordLockWarning('OWNER_UNLINK_FAILED', unlinkErr);
      }
    }
    fs.rmdirSync(lockPath);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      recordLockWarning('LOCK_RMDIR_FAILED', err);
    }
  }
}

function checkLockSentinelStat(sentinelStat) {
  if (sentinelStat && (sentinelStat.isSymbolicLink() || !sentinelStat.isFile() || statNlinkExceedsOne(sentinelStat))) {
    return {
      ok: false,
      code: LOCK_ERROR_CODES.SYMLINK_REJECTED,
      error: 'Symlink, hardlink, or non-file sentinel forbidden',
    };
  }
  return null;
}

function classifyExistingLockPathStat(st, effectiveStaleMs) {
  if (!st) return { action: 'none' };
  if (st.isSymbolicLink()) {
    return { action: 'reject', result: { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' } };
  }
  if (st.isFile()) {
    if (statNlinkExceedsOne(st)) {
      return { action: 'reject', result: { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Hardlink lockPath forbidden' } };
    }
    if (Date.now() - Number(st.mtimeMs) <= effectiveStaleMs) {
      return { action: 'reject', result: { ok: false, code: LOCK_ERROR_CODES.LOCK_BUSY, error: 'Active legacy file lock present' } };
    }
    return { action: 'unlink_legacy' };
  }
  return { action: 'none' };
}

function buildLockOwnerJson(token, dirIdentity) {
  return JSON.stringify({
    pid: process.pid,
    token,
    acquiredAt: Date.now(),
    dirDev: dirIdentity && dirIdentity.dev !== null ? dirIdentity.dev.toString() : null,
    dirIno: dirIdentity && dirIdentity.ino !== null ? dirIdentity.ino.toString() : null,
  });
}

function registerAcquiredLockHandle(lockPath, token, effectiveStaleMs, expectedIdentity, fsp = null) {
  const timer = createLockHeartbeat(lockPath, token, effectiveStaleMs, expectedIdentity);
  ensureExitCleanupHook();
  const handle = {
    lockPath,
    canonicalLockPath: path.resolve(lockPath),
    release() {
      clearInterval(timer);
      cleanupOwnedLockDir(lockPath, token, expectedIdentity);
    },
  };
  if (fsp) {
    handle.releaseAsync = async () => {
      clearInterval(timer);
      await cleanupOwnedLockDirAsync(lockPath, token, expectedIdentity, fsp);
    };
  }
  activeLockReleases.set(token, handle);
  return { ok: true, token };
}

function buildAcquireFsError(err) {
  return {
    ok: false,
    code: LOCK_ERROR_CODES.FS_ERROR,
    fsCode: err && err.code ? err.code : 'UNKNOWN',
    error: err && err.message ? err.message : String(err),
  };
}

const DEFAULT_SYNC_LOCK_RETRIES_MS = Object.freeze([15, 30, 60]);

function normalizeRetryDelaysMs(rawDelays, defaultDelays) {
  if (!Array.isArray(rawDelays)) return defaultDelays;
  const out = [];
  for (let i = 0; i < rawDelays.length; i += 1) {
    const n = Number(rawDelays[i]);
    if (Number.isFinite(n) && n >= 0) {
      out.push(Math.min(5000, Math.floor(n)));
    }
  }
  return out;
}

/**
 * Synchronously acquires an exclusive cross-process directory lock with symlink/hardlink checks,
 * atomic stale-lock recovery, finite backoff retry, and structured failure codes.
 *
 * @param {string} lockPath
 * @param {number} [staleMs=60000]
 * @param {{ retryDelaysMs?: readonly number[] }} [options={}]
 * @returns {{ ok: boolean, token?: string, code?: string, fsCode?: string, error?: string }}
 */
function acquireExclusiveLockDetailed(lockPath, staleMs = 60000, options = {}) {
  if (!lockPath || typeof lockPath !== 'string') {
    return { ok: false, code: LOCK_ERROR_CODES.PATH_MISSING, error: 'Missing lockPath' };
  }
  const effectiveStaleMs = Math.max(Number(staleMs) || 60000, 2000);
  const retryDelaysMs = normalizeRetryDelaysMs(options && options.retryDelaysMs, DEFAULT_SYNC_LOCK_RETRIES_MS);
  try {
    if (isUnsafePlatformPath(lockPath)) return buildAcquireFsError(new Error('ERR_UNSAFE_PLATFORM_PATH'));
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    fs.mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(lockPath)) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }

    const sentinelErr = checkLockSentinelStat(lstatSafeNoFollow(`${lockPath}.target`, fs, { bigint: true }));
    if (sentinelErr) return sentinelErr;

    const existingAction = classifyExistingLockPathStat(lstatSafeNoFollow(lockPath, fs, { bigint: true }), effectiveStaleMs);
    if (existingAction.action === 'reject') return existingAction.result;
    if (existingAction.action === 'unlink_legacy') {
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') return buildAcquireFsError(unlinkErr);
      }
    }

    let acquired = false;
    const totalAttempts = retryDelaysMs.length + 2;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        fs.mkdirSync(lockPath, { mode: 0o700 });
        acquired = true;
        break;
      } catch (mkErr) {
        if (!mkErr || mkErr.code !== 'EEXIST') return buildAcquireFsError(mkErr);
        const outcome = tryAtomicReclaimStaleDir(lockPath, effectiveStaleMs);
        if (outcome === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
          return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Symlink lockPath forbidden' };
        }
        if (outcome === LOCK_RECLAIM_STATES.BUSY) {
          if (attempt < retryDelaysMs.length) {
            sleepSyncMs(retryDelaysMs[attempt]);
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
    const dirIdentity = extractStatIdentity(lstatSafeNoFollow(lockPath, fs, { bigint: true }));
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      fs.writeFileSync(ownerFile, buildLockOwnerJson(token, dirIdentity), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (ownerErr) {
      try {
        const ownerSt = lstatSafeNoFollow(ownerFile, fs, { bigint: true });
        if (ownerSt && !ownerSt.isSymbolicLink() && ownerSt.isFile() && !statNlinkExceedsOne(ownerSt)) {
          fs.unlinkSync(ownerFile);
        }
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') {
          recordLockWarning('LOCK_ROLLBACK_UNLINK_FAILED', unlinkErr);
        }
      }
      try {
        fs.rmdirSync(lockPath);
      } catch (rmErr) {
        recordLockWarning('LOCK_ROLLBACK_RMDIR_FAILED', rmErr);
      }
      return buildAcquireFsError(ownerErr);
    }
    const ownerIdentity = extractStatIdentity(lstatSafeNoFollow(ownerFile, fs, { bigint: true }));
    return registerAcquiredLockHandle(lockPath, token, effectiveStaleMs, { dir: dirIdentity, owner: ownerIdentity });
  } catch (err) {
    return buildAcquireFsError(err);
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
  if (!isMatchingLockPath(entry, lockPath)) return;
  activeLockReleases.delete(token);
  try {
    entry.release();
  } catch (err) {
    recordLockWarning('LOCK_RELEASE_FAILED', err);
  }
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
  const existingTarget = lstatSafeNoFollow(targetPath, fs, { bigint: true });
  if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isFile() || statNlinkExceedsOne(existingTarget))) {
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
    renameWithTransientRetrySync(tmpPath, targetPath, { retryCount: maxAttempts - 1 });
  } finally {
    try {
      if (lstatSafeNoFollow(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        recordLockWarning('ATOMIC_TMP_UNLINK_FAILED', err);
      }
    }
  }
}

async function readLockOwnerRecordSafeAsync(lockPath, fsp = fs.promises) {
  const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
  try {
    return parseLockOwnerReadResult(
      await readFileBoundedNoFollowAsync(ownerFile, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp })
    );
  } catch (_err) {
    return null;
  }
}

async function getLockLastActivityMsAsync(lockPath, dirStat, fsp = fs.promises) {
  let ownerStat = null;
  try {
    ownerStat = await lstatSafeNoFollowAsync(path.join(lockPath, OWNER_METADATA_FILE), fsp);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      recordLockWarning('OWNER_STAT_FAILED', err);
      return Date.now();
    }
  }
  return computeLatestActivityMs(dirStat, ownerStat);
}

async function tryAtomicReclaimStaleDirAsync(lockPath, effectiveStaleMs, fsp = fs.promises) {
  const existing = await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true });
  const early = classifyExistingLockDirForReclaim(existing);
  if (early) return early;
  const ownerBefore = await readLockOwnerRecordSafeAsync(lockPath, fsp);
  const lastActivityMs = await getLockLastActivityMsAsync(lockPath, existing, fsp);
  if (Date.now() - lastActivityMs <= effectiveStaleMs) return LOCK_RECLAIM_STATES.BUSY;

  const recheckDir = await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true });
  if (!recheckDir) return LOCK_RECLAIM_STATES.RETRY;
  const ownerRecheck = await readLockOwnerRecordSafeAsync(lockPath, fsp);
  const recheckActivityMs = await getLockLastActivityMsAsync(lockPath, recheckDir, fsp);
  if (!isReclaimSnapshotStillStale(existing, recheckDir, ownerBefore, ownerRecheck, recheckActivityMs, effectiveStaleMs)) {
    return LOCK_RECLAIM_STATES.BUSY;
  }

  const staleTmp = buildStaleLockTempPath(lockPath);
  try {
    await fsp.rename(lockPath, staleTmp);
  } catch (_renameErr) {
    return LOCK_RECLAIM_STATES.BUSY;
  }

  const movedDir = await lstatSafeNoFollowAsync(staleTmp, fsp, { bigint: true });
  const movedOwner = movedDir ? await readLockOwnerRecordSafeAsync(staleTmp, fsp) : null;
  const movedActivityMs = movedDir ? await getLockLastActivityMsAsync(staleTmp, movedDir, fsp) : Date.now();
  if (!isReclaimSnapshotStillStale(existing, movedDir, ownerBefore, movedOwner, movedActivityMs, effectiveStaleMs)) {
    try {
      if (!(await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true }))) {
        await fsp.rename(staleTmp, lockPath);
      } else {
        await cleanupOrphanStaleDirAsync(staleTmp, movedDir, fsp);
      }
    } catch (restoreErr) {
      recordLockWarning('RECLAIM_RESTORE_FAILED', restoreErr);
      await cleanupOrphanStaleDirAsync(staleTmp, movedDir, fsp);
    }
    return LOCK_RECLAIM_STATES.BUSY;
  }

  try {
    await fsp.rm(staleTmp, { recursive: true, force: true });
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT') {
      recordLockWarning('RECLAIM_RM_FAILED', rmErr);
    }
  }
  return LOCK_RECLAIM_STATES.RETRY;
}

async function cleanupOwnedLockDirAsync(lockPath, token, expectedIdentity = null, fsp = fs.promises) {
  try {
    const st = await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true });
    if (!isOwnedLockDirStatValid(st, expectedIdentity)) return;
    if (!isOwnedLockRecordMatching(await readLockOwnerRecordSafeAsync(lockPath, fsp), token, expectedIdentity)) return;
    const ownerFile = path.join(lockPath, OWNER_METADATA_FILE);
    try {
      if (isOwnedOwnerFileSafeToUnlink(await lstatSafeNoFollowAsync(ownerFile, fsp, { bigint: true }), expectedIdentity)) {
        await fsp.unlink(ownerFile);
      }
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code !== 'ENOENT') {
        recordLockWarning('OWNER_UNLINK_FAILED', unlinkErr);
      }
    }
    await fsp.rmdir(lockPath);
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      recordLockWarning('LOCK_RMDIR_FAILED', err);
    }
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
  const retryDelaysMs = normalizeRetryDelaysMs(options && options.retryDelaysMs, [15, 30, 60, 120, 200]);
  const effectiveStaleMs = Math.max(Number(staleMs) || 60000, 2000);
  try {
    if (isUnsafePlatformPath(lockPath)) return buildAcquireFsError(new Error('ERR_UNSAFE_PLATFORM_PATH'));
    if (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises: fsp })) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }
    await fsp.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
    if (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises: fsp })) {
      return { ok: false, code: LOCK_ERROR_CODES.SYMLINK_REJECTED, error: 'Unsafe lock ancestor symlink or non-directory' };
    }

    const sentinelErr = checkLockSentinelStat(await lstatSafeNoFollowAsync(`${lockPath}.target`, fsp, { bigint: true }));
    if (sentinelErr) return sentinelErr;

    const existingAction = classifyExistingLockPathStat(
      await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true }),
      effectiveStaleMs
    );
    if (existingAction.action === 'reject') return existingAction.result;
    if (existingAction.action === 'unlink_legacy') {
      try {
        await fsp.unlink(lockPath);
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') return buildAcquireFsError(unlinkErr);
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
        if (!mkErr || mkErr.code !== 'EEXIST') return buildAcquireFsError(mkErr);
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
      await fsp.writeFile(ownerFile, buildLockOwnerJson(token, dirIdentity), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (ownerErr) {
      try {
        const ownerSt = await lstatSafeNoFollowAsync(ownerFile, fsp, { bigint: true });
        if (ownerSt && !ownerSt.isSymbolicLink() && ownerSt.isFile() && !statNlinkExceedsOne(ownerSt)) {
          await fsp.unlink(ownerFile);
        }
      } catch (unlinkErr) {
        if (!unlinkErr || unlinkErr.code !== 'ENOENT') {
          recordLockWarning('LOCK_ROLLBACK_UNLINK_FAILED', unlinkErr);
        }
      }
      try {
        await fsp.rmdir(lockPath);
      } catch (rmErr) {
        recordLockWarning('LOCK_ROLLBACK_RMDIR_FAILED', rmErr);
      }
      return buildAcquireFsError(ownerErr);
    }
    const ownerIdentity = extractStatIdentity(await lstatSafeNoFollowAsync(ownerFile, fsp, { bigint: true }));
    return registerAcquiredLockHandle(lockPath, token, effectiveStaleMs, { dir: dirIdentity, owner: ownerIdentity }, fsp);
  } catch (err) {
    return buildAcquireFsError(err);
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
  if (!isMatchingLockPath(entry, lockPath)) return;
  activeLockReleases.delete(token);
  try {
    if (typeof entry.releaseAsync === 'function') {
      await entry.releaseAsync();
    } else {
      entry.release();
    }
  } catch (err) {
    recordLockWarning('LOCK_RELEASE_FAILED', err);
  }
}

/**
 * Synchronously executes `task` while holding an exclusive cross-process directory lock on `lockPath`.
 *
 * @template T
 * @param {string} lockPath
 * @param {() => T} task
 * @param {{ staleMs?: number, onLockError?: (lockRes: Record<string, unknown>) => T }} [options]
 * @returns {T}
 */
function withExclusiveFileLockSync(lockPath, task, { staleMs = 30000, onLockError } = {}) {
  const lockRes = acquireExclusiveLockDetailed(lockPath, staleMs);
  if (!lockRes.ok) {
    if (typeof onLockError === 'function') return onLockError(lockRes);
    return { ok: false, reason: lockRes.code, error: lockRes.error };
  }
  try {
    return task(lockRes);
  } finally {
    releaseExclusiveLock(lockPath, lockRes.token);
  }
}

/**
 * Asynchronously executes `task` serialized per lock path in-process and guarded by an
 * exclusive cross-process directory lock on `lockPath`.
 *
 * @template T
 * @param {string} lockPath
 * @param {() => Promise<T>} task
 * @param {{ staleMs?: number, fsPromises?: typeof fs.promises, retryDelaysMs?: readonly number[], onLockError?: (lockRes: Record<string, unknown>) => T }} [options]
 * @returns {Promise<T>}
 */
async function withExclusiveFileLockAsync(
  lockPath,
  task,
  { staleMs = 30000, fsPromises, retryDelaysMs = DEFAULT_JSON_STORE_LOCK_RETRIES_MS, onLockError } = {}
) {
  return enqueueLockPathOp(lockPath, async () => {
    const lockRes = await acquireExclusiveLockDetailedAsync(lockPath, staleMs, {
      fsPromises,
      retryDelaysMs,
    });
    if (!lockRes.ok) {
      if (typeof onLockError === 'function') return onLockError(lockRes);
      return { ok: false, reason: lockRes.code, error: lockRes.error };
    }
    try {
      return await task(lockRes);
    } finally {
      await releaseExclusiveLockAsync(lockPath, lockRes.token);
    }
  });
}

/**
 * Returns a shallow copy of recent bounded advisory-lock diagnostic entries.
 *
 * @returns {Array<Record<string, unknown>>}
 */
function getLockDiagnostics() {
  return recentLockDiagnostics.slice();
}

module.exports = {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  acquireExclusiveLock,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  enqueueLockPathOp,
  withExclusiveFileLockSync,
  withExclusiveFileLockAsync,
  writeAtomicSync,
  getLockDiagnostics,
};
