'use strict';

/**
 * Host-neutral Low-Level Filesystem Safety Helpers (SOLID #0 — Adapter Layer).
 *
 * - Rejects UNC paths, mixed-slash UNC paths (e.g. `\/host/share`, `/\host/share`),
 *   Win32 device namespace paths (`\\?\`, `\\.\`, `//?/`, `//./`, `\??\`), Windows reserved
 *   device names (including `CONIN$`, `CONOUT$`, `CLOCK$`), and NUL bytes BEFORE any `path.resolve()`
 *   or `fs.*` syscall.
 * - Walks ALL ancestor directories to filesystem root (`MAX_ANCESTOR_HOPS = 256` safety bound)
 *   without `fs.existsSync`, rejecting symlinks/NTFS junctions and non-directories.
 * - Provides bounded `O_NOFOLLOW` sync/async file readers with `lstat` + `fstat` hardlink & inode parity
 *   and one canonical atomic UTF-8 file writer.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { BOUNDED_READ_FAILURE_KINDS } = require('../core/domain-enums');

const UNSAFE_PLATFORM_PATH_PREFIX_RE = /^(?:[\\/]{2}|[\\/]\?)/;
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/;
const WINDOWS_RESERVED_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
const SYSTEM_ALIAS_SYMLINK_DIRS = new Set(['/var', '/tmp', '/etc']);
const MAX_ANCESTOR_HOPS = 256;

function normalizeTransientRetryCount(retryCount, defaultCount = DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS.length) {
  return Number.isInteger(retryCount) ? Math.max(0, retryCount) : defaultCount;
}

function buildTransientRetryDelaysMs(retryCount) {
  const normalizedRetryCount = normalizeTransientRetryCount(retryCount);
  const retryDelaysMs = [];
  for (let i = 0; i < normalizedRetryCount; i += 1) {
    retryDelaysMs.push(
      DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS[Math.min(i, DEFAULT_ATOMIC_RENAME_RETRY_DELAYS_MS.length - 1)]
    );
  }
  return retryDelaysMs;
}

function closeFdBestEffortSync(fd, fsImpl) {
  if (fd === null) return true;
  try {
    fsImpl.closeSync(fd);
    return true;
  } catch (_closeErr) {
    return false;
  }
}

async function closeFileHandleBestEffortAsync(fh) {
  if (fh === null) return true;
  try {
    await fh.close();
    return true;
  } catch (_closeErr) {
    return false;
  }
}

function chmodBestEffortSync(targetPath, mode, fsImpl) {
  if (!mode || typeof fsImpl.chmodSync !== 'function') return false;
  try {
    fsImpl.chmodSync(targetPath, mode);
    return true;
  } catch (_chmodErr) {
    return false;
  }
}

async function chmodBestEffortAsync(targetPath, mode, fsp) {
  if (!mode || typeof fsp.chmod !== 'function') return false;
  try {
    await fsp.chmod(targetPath, mode);
    return true;
  } catch (_chmodErr) {
    return false;
  }
}

function trimTrailingDotsAndSpaces(value) {
  let end = value.length;
  while (end > 0) {
    const ch = value[end - 1];
    if (ch !== '.' && ch !== ' ') break;
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function isWindowsReservedDeviceSegment(rawSeg) {
  const seg = trimTrailingDotsAndSpaces(rawSeg);
  if (!seg) return false;
  const colonIdx = seg.indexOf(':');
  const beforeColon = colonIdx === -1 ? seg : seg.slice(0, colonIdx);
  const dotIdx = beforeColon.indexOf('.');
  const baseRaw = dotIdx === -1 ? beforeColon : beforeColon.slice(0, dotIdx);
  const base = trimTrailingDotsAndSpaces(baseRaw);
  return WINDOWS_RESERVED_BASE_RE.test(base);
}

function hasDisallowedColon(trimmed) {
  const rest = trimmed.replace(/^[A-Za-z]:(?=[\\/])/, '');
  return rest.includes(':');
}

function hasWindowsReservedDeviceSegment(trimmed) {
  const segments = trimmed.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    let seg = segments[i];
    if (i === 0) seg = seg.replace(/^[A-Za-z]:/, '');
    if (isWindowsReservedDeviceSegment(seg)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns `true` when `rawPath` contains null bytes, UNC/extended prefixes, drive-relative segments, ADS colons, or Windows reserved names.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function isUnsafePlatformPath(rawPath) {
  if (typeof rawPath !== 'string') return true;
  if (/[\x00-\x1f\x7f]/.test(rawPath)) return true;
  const trimmed = rawPath.trim();
  if (!trimmed) return true;
  if (UNSAFE_PLATFORM_PATH_PREFIX_RE.test(rawPath) || UNSAFE_PLATFORM_PATH_PREFIX_RE.test(trimmed)) {
    return true;
  }
  if (WINDOWS_DRIVE_RELATIVE_RE.test(trimmed)) {
    return true;
  }
  if (hasDisallowedColon(trimmed)) {
    return true;
  }
  if (path.win32.normalize(trimmed).startsWith('\\\\')) {
    return true;
  }
  if (hasTrailingDotOrSpaceSegment(rawPath) || hasTrailingDotOrSpaceSegment(trimmed)) {
    return true;
  }
  return hasWindowsReservedDeviceSegment(trimmed);
}

/**
 * Returns `true` when any path segment ends with a Windows-ambiguous trailing dot or space.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function hasTrailingDotOrSpaceSegment(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return false;
  const segments = rawPath.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    if (seg === '.' || seg === '..') continue;
    const last = seg[seg.length - 1];
    if (last === '.' || last === ' ') {
      return true;
    }
  }
  return false;
}

/**
 * Converts a numeric or BigInt stat field into a 64-bit BigInt value, or returns `null` if absent.
 *
 * @param {unknown} value
 * @returns {bigint | null}
 */
function toBigIntStatField(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
  return null;
}

/**
 * Returns `true` when a `Stats` or `BigIntStats` record reports more than one hard link (`nlink > 1`).
 *
 * @param {Record<string, unknown> | null | undefined} st
 * @returns {boolean}
 */
function statNlinkExceedsOne(st) {
  if (!st) return false;
  if (typeof st.nlink === 'bigint') return st.nlink > 1n;
  return typeof st.nlink === 'number' && st.nlink > 1;
}

/**
 * Returns `true` when a `Stats` or `BigIntStats` record reports a byte size exceeding `limit`.
 *
 * @param {Record<string, unknown> | null | undefined} st
 * @param {number} limit
 * @returns {boolean}
 */
function statSizeExceedsLimit(st, limit) {
  if (!st) return false;
  if (typeof st.size === 'bigint') return st.size > BigInt(limit);
  return typeof st.size === 'number' && st.size > limit;
}

/**
 * Compares pre-open `lstat` and opened `fstat` 64-bit `(dev, ino)` identity without float64 truncation.
 *
 * @param {Record<string, unknown> | null | undefined} preStat
 * @param {Record<string, unknown> | null | undefined} openStat
 * @returns {boolean}
 */
function hasSameFileIdentity(preStat, openStat) {
  if (!preStat || !openStat) return false;
  const preDev = toBigIntStatField(preStat.dev);
  const openDev = toBigIntStatField(openStat.dev);
  const preIno = toBigIntStatField(preStat.ino);
  const openIno = toBigIntStatField(openStat.ino);
  if (preDev === null || openDev === null || preIno === null || openIno === null) {
    return false;
  }
  if (preIno === 0n || openIno === 0n) {
    return false;
  }
  return preDev === openDev && preIno === openIno;
}

/**
 * Performs `lstatSync` without following symlinks after validating platform path safety.
 * Returns `null` on `ENOENT`.
 *
 * @param {string} targetPath
 * @param {typeof fs} [fsImpl=fs]
 * @param {{ bigint?: boolean } | null} [options=null]
 * @returns {fs.Stats | fs.BigIntStats | null}
 */
function lstatSafeNoFollow(targetPath, fsImpl = fs, options = null) {
  if (isUnsafePlatformPath(targetPath)) {
    throw new Error('ERR_UNSAFE_PLATFORM_PATH');
  }
  try {
    return options && options.bigint === true ? fsImpl.lstatSync(targetPath, { bigint: true }) : fsImpl.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function collectAncestorDirsToCheck(targetPath) {
  if (isUnsafePlatformPath(targetPath)) {
    return null;
  }
  const abs = path.resolve(targetPath);
  if (isUnsafePlatformPath(abs)) {
    return null;
  }
  const dirs = [];
  let current = path.dirname(abs);
  for (let i = 0; i < MAX_ANCESTOR_HOPS; i += 1) {
    if (!current) return null;
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) {
      return dirs;
    }
    current = parent;
  }
  return null;
}

function isAllowedSystemAliasTarget(dirPath, linkTarget) {
  if (typeof linkTarget !== 'string' || !linkTarget) return false;
  const resolved = path.resolve(path.dirname(dirPath), linkTarget);
  return resolved === `/private${dirPath}`;
}

function isAllowedSystemAliasSymlinkSync(dirPath, st, fsImpl) {
  if (!st || typeof st.isSymbolicLink !== 'function' || !st.isSymbolicLink()) return false;
  if (!SYSTEM_ALIAS_SYMLINK_DIRS.has(dirPath)) return false;
  const readlinkFn = fsImpl && typeof fsImpl.readlinkSync === 'function' ? fsImpl.readlinkSync.bind(fsImpl) : fs.readlinkSync;
  try {
    return isAllowedSystemAliasTarget(dirPath, readlinkFn(dirPath));
  } catch (_err) {
    return false;
  }
}

async function isAllowedSystemAliasSymlinkAsync(dirPath, st, fsPromises) {
  if (!st || typeof st.isSymbolicLink !== 'function' || !st.isSymbolicLink()) return false;
  if (!SYSTEM_ALIAS_SYMLINK_DIRS.has(dirPath)) return false;
  const readlinkFn =
    fsPromises && typeof fsPromises.readlink === 'function' ? fsPromises.readlink.bind(fsPromises) : fs.promises.readlink;
  try {
    return isAllowedSystemAliasTarget(dirPath, await readlinkFn(dirPath));
  } catch (_err) {
    return false;
  }
}

function isUnsafeAncestorStat(st) {
  return Boolean(st && (st.isSymbolicLink() || (typeof st.isDirectory === 'function' && !st.isDirectory())));
}

function resolveEffectiveFsPromises(fsPromises, fsImpl) {
  if (fsPromises) return fsPromises;
  if (fsImpl !== undefined) return resolveAsyncFsPromises(fsImpl);
  return fs.promises;
}

/**
 * Walks all ancestor directories of `targetPath` up to filesystem root and returns `true`
 * if any ancestor is a symlink, NTFS junction, non-directory, or exceeds the hop bound.
 *
 * @param {string} targetPath
 * @param {{ fsImpl?: typeof fs }} [options]
 * @returns {boolean}
 */
function hasUnsafeAncestorDirectory(targetPath, { fsImpl = fs } = {}) {
  const dirs = collectAncestorDirsToCheck(targetPath);
  if (!dirs) return true;
  for (let i = 0; i < dirs.length; i += 1) {
    const dir = dirs[i];
    const st = lstatSafeNoFollow(dir, fsImpl);
    if (isUnsafeAncestorStat(st) && !isAllowedSystemAliasSymlinkSync(dir, st, fsImpl)) {
      return true;
    }
  }
  return false;
}

/**
 * Asynchronously calls `lstat` without following symlinks and returns `null` only on `ENOENT`.
 *
 * @param {string} targetPath
 * @param {typeof fs.promises} [fsPromises=fs.promises]
 * @param {{ bigint?: boolean } | null} [options=null]
 * @returns {Promise<fs.Stats | fs.BigIntStats | null>}
 */
async function lstatSafeNoFollowAsync(targetPath, fsPromises = fs.promises, options = null) {
  if (isUnsafePlatformPath(targetPath)) {
    throw new Error('ERR_UNSAFE_PLATFORM_PATH');
  }
  try {
    return options && options.bigint === true ? await fsPromises.lstat(targetPath, { bigint: true }) : await fsPromises.lstat(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Asynchronously walks all ancestor directories of `targetPath` up to filesystem root and
 * returns `true` if any ancestor is a symlink, NTFS junction, non-directory, or exceeds hop limits.
 *
 * @param {string} targetPath
 * @param {{ fsPromises?: typeof fs.promises, fsImpl?: typeof fs }} [options]
 * @returns {Promise<boolean>}
 */
async function hasUnsafeAncestorDirectoryAsync(targetPath, { fsPromises, fsImpl } = {}) {
  const effectiveFsp = resolveEffectiveFsPromises(fsPromises, fsImpl);
  if (!effectiveFsp) {
    return hasUnsafeAncestorDirectory(targetPath, { fsImpl: fsImpl || fs });
  }
  const dirs = collectAncestorDirsToCheck(targetPath);
  if (!dirs) return true;
  for (let i = 0; i < dirs.length; i += 1) {
    const dir = dirs[i];
    const st = await lstatSafeNoFollowAsync(dir, effectiveFsp);
    if (isUnsafeAncestorStat(st) && !(await isAllowedSystemAliasSymlinkAsync(dir, st, effectiveFsp))) {
      return true;
    }
  }
  return false;
}

function makeBoundedReadFailure(kind, err = undefined) {
  return err === undefined
    ? { ok: false, kind, buffer: null, text: null, stat: null }
    : { ok: false, kind, err, buffer: null, text: null, stat: null };
}

function validateBoundedReadInputs(filePath, maxBytes) {
  if (!filePath || typeof filePath !== 'string' || isUnsafePlatformPath(filePath)) {
    return { failure: makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH), limit: 0 };
  }
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { failure: makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE), limit: 0 };
  }
  return { failure: null, limit: Math.floor(maxBytes) };
}

function classifyPreStatFailure(preStat) {
  if (!preStat) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.ENOENT);
  if (typeof preStat.isSymbolicLink === 'function' && preStat.isSymbolicLink()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (typeof preStat.isFile === 'function' && !preStat.isFile()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR);
  }
  if (statNlinkExceedsOne(preStat)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.HARDLINK);
  }
  return null;
}

function classifyOpenedStatFailure(preStat, st, limit) {
  if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (!st.isFile()) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR);
  if (statNlinkExceedsOne(st)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.HARDLINK);
  }
  if (!hasSameFileIdentity(preStat, st)) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
  }
  if (statSizeExceedsLimit(st, limit)) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE);
  return null;
}

function classifyOpenReadError(err) {
  if (err && err.code === 'ENOENT') return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.ENOENT, err);
  if (err && err.code === 'ELOOP') return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK, err);
  return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.READ_FAILED, err);
}

function makeBoundedReadSuccess(readBuf, total, limit, encoding, st) {
  if (total > limit) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.TOO_LARGE);
  const buffer = readBuf.subarray(0, total);
  return { ok: true, kind: null, buffer, text: encoding ? buffer.toString(encoding) : null, stat: st };
}

/**
 * Synchronously reads a regular, non-symlink, non-hardlinked file up to `maxBytes` using
 * ancestor validation, pre-open `lstat`, `O_NOFOLLOW`, and `fstat` inode parity.
 *
 * @param {string} filePath
 * @param {{ maxBytes: number, fsImpl?: typeof fs, encoding?: BufferEncoding | null, headOnly?: boolean }} [options]
 * @returns {{ ok: boolean, kind: string | null, buffer: Buffer | null, text: string | null, stat: Record<string, unknown> | null, err?: unknown }}
 */
function readFileBoundedNoFollowSync(
  filePath,
  { maxBytes, fsImpl = fs, encoding = null, headOnly = false } = {}
) {
  const { failure: inputFailure, limit } = validateBoundedReadInputs(filePath, maxBytes);
  if (inputFailure) return inputFailure;
  let preStat = null;
  try {
    if (hasUnsafeAncestorDirectory(filePath, { fsImpl })) {
      return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
    }
    preStat = lstatSafeNoFollow(filePath, fsImpl, { bigint: true });
  } catch (err) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.STAT_FAILED, err);
  }
  const preFailure = classifyPreStatFailure(preStat);
  if (preFailure) return preFailure;

  let fd = null;
  try {
    const readFlags = (fs.constants.O_RDONLY || 0) | (fs.constants.O_NOFOLLOW || 0);
    fd = fsImpl.openSync(filePath, readFlags);
    const st = fsImpl.fstatSync(fd, { bigint: true });
    const openFailure = classifyOpenedStatFailure(preStat, st, limit);
    if (openFailure) return openFailure;
    if (headOnly) return { ok: true, kind: null, buffer: null, text: null, stat: st };
    const readBuf = Buffer.allocUnsafe(limit + 1);
    let total = 0;
    while (total <= limit) {
      const n = fsImpl.readSync(fd, readBuf, total, readBuf.length - total, total);
      if (n <= 0) break;
      total += n;
    }
    return makeBoundedReadSuccess(readBuf, total, limit, encoding, st);
  } catch (err) {
    return classifyOpenReadError(err);
  } finally {
    closeFdBestEffortSync(fd, fsImpl);
  }
}

/**
 * Asynchronously reads a regular, non-symlink, non-hardlinked file up to `maxBytes` without
 * blocking the Node.js event loop, enforcing ancestor checks, pre-open `lstat`, `O_NOFOLLOW`,
 * and `fstat` inode parity.
 *
 * @param {string} filePath
 * @param {{ maxBytes: number, fsPromises?: typeof fs.promises, fsImpl?: typeof fs, encoding?: BufferEncoding | null, headOnly?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, kind: string | null, buffer: Buffer | null, text: string | null, stat: Record<string, unknown> | null, err?: unknown }>}
 */
async function readFileBoundedNoFollowAsync(
  filePath,
  { maxBytes, fsPromises, fsImpl, encoding = null, headOnly = false } = {}
) {
  const effectiveFsp = resolveEffectiveFsPromises(fsPromises, fsImpl);
  if (!effectiveFsp) {
    return readFileBoundedNoFollowSync(filePath, { maxBytes, fsImpl: fsImpl || fs, encoding, headOnly });
  }
  const { failure: inputFailure, limit } = validateBoundedReadInputs(filePath, maxBytes);
  if (inputFailure) return inputFailure;
  let preStat = null;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(filePath, { fsPromises: effectiveFsp })) return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.SYMLINK);
    preStat = await lstatSafeNoFollowAsync(filePath, effectiveFsp, { bigint: true });
  } catch (err) {
    return makeBoundedReadFailure(BOUNDED_READ_FAILURE_KINDS.STAT_FAILED, err);
  }
  const preFailure = classifyPreStatFailure(preStat);
  if (preFailure) return preFailure;

  let fh = null;
  try {
    const readFlags = (fs.constants.O_RDONLY || 0) | (fs.constants.O_NOFOLLOW || 0);
    fh = await effectiveFsp.open(filePath, readFlags);
    const st = await fh.stat({ bigint: true });
    const openFailure = classifyOpenedStatFailure(preStat, st, limit);
    if (openFailure) return openFailure;
    if (headOnly) return { ok: true, kind: null, buffer: null, text: null, stat: st };
    const readBuf = Buffer.allocUnsafe(limit + 1);
    let total = 0;
    while (total <= limit) {
      const { bytesRead } = await fh.read(readBuf, total, readBuf.length - total, total);
      if (bytesRead <= 0) break;
      total += bytesRead;
    }
    return makeBoundedReadSuccess(readBuf, total, limit, encoding, st);
  } catch (err) {
    return classifyOpenReadError(err);
  } finally {
    await closeFileHandleBestEffortAsync(fh);
  }
}

function failAtomicWrite(code, throwOnError) {
  if (throwOnError) {
    throw new Error(code);
  }
  return { ok: false, reason: code };
}

/**
 * Atomically writes a UTF-8 file via an exclusive temp file (`flag: 'wx'`) and rename after
 * verifying ancestor directories and target symlink/non-file safety.
 *
 * @param {string} filePath
 * @param {unknown} content
 * @param {Record<string, unknown>} [opts={}]
 * @returns {{ ok: boolean, reason: string | null }}
 */
function writeAtomicUtf8FileSafe(filePath, content, opts = {}) {
  const {
    fsImpl = fs,
    maxBytes = null,
    mode = 0o600,
    dirMode = 0o700,
    tmpPrefix = 'atomic',
    errPrefix = 'ERR_ATOMIC_FILE',
    retryCount = 4,
    chmodAfterRename = false,
    errCodeSymlink = null,
    errCodeTooLarge = null,
    errCodePathMissing = null,
    errCodeWriteFailed = null,
    throwOnError = false,
  } = opts;

  const missingCode = errCodePathMissing || `${errPrefix}_PATH_MISSING`;
  const symlinkCode = errCodeSymlink || `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
  const tooLargeCode = errCodeTooLarge || `${errPrefix}_TOO_LARGE`;
  const writeFailedCode = errCodeWriteFailed || `${errPrefix}_WRITE_FAILED`;

  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return failAtomicWrite(missingCode, throwOnError);
  }
  let tmpPath = null;
  try {
    if (isUnsafePlatformPath(filePath) || hasUnsafeAncestorDirectory(filePath, { fsImpl })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const text = typeof content === 'string' ? content : String(content ?? '');
    if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && Buffer.byteLength(text, 'utf8') > maxBytes) {
      return failAtomicWrite(tooLargeCode, throwOnError);
    }

    const absPath = path.resolve(filePath);
    const dir = path.dirname(absPath);
    fsImpl.mkdirSync(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
    if (hasUnsafeAncestorDirectory(absPath, { fsImpl })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    chmodBestEffortSync(dir, dirMode, fsImpl);

    const existingStat = lstatSafeNoFollow(absPath, fsImpl, { bigint: true });
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile() || statNlinkExceedsOne(existingStat))) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const tmpName = `.${tmpPrefix}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    tmpPath = path.join(dir, tmpName);
    fsImpl.writeFileSync(tmpPath, text, { encoding: 'utf8', mode, flag: 'wx' });
    if (chmodAfterRename) {
      chmodBestEffortSync(tmpPath, mode, fsImpl);
    }
    renameWithTransientRetrySync(tmpPath, absPath, {
      fsImpl,
      retryCount: normalizeTransientRetryCount(retryCount),
    });
    return { ok: true, reason: null };
  } catch (err) {
    unlinkTempNoFollowSafe(tmpPath, fsImpl);
    if (throwOnError) throw err;
    return { ok: false, reason: writeFailedCode };
  }
}

/**
 * Asynchronously writes a UTF-8 file atomically via an exclusive temp file (`flag: 'wx'`) and
 * non-blocking rename after verifying ancestor directories and target symlink/non-file safety.
 *
 * @param {string} filePath
 * @param {unknown} content
 * @param {Record<string, unknown>} [opts={}]
 * @returns {Promise<{ ok: boolean, reason: string | null }>}
 */
async function writeAtomicUtf8FileSafeAsync(filePath, content, opts = {}) {
  const {
    fsImpl = fs,
    fsPromises = null,
    maxBytes = null,
    mode = 0o600,
    dirMode = 0o700,
    tmpPrefix = 'atomic',
    errPrefix = 'ERR_ATOMIC_FILE',
    retryCount = 4,
    chmodAfterRename = false,
    errCodeSymlink = null,
    errCodeTooLarge = null,
    errCodePathMissing = null,
    errCodeWriteFailed = null,
    throwOnError = false,
  } = opts;
  const effectiveFsImpl = fsPromises ? (fsPromises === fs.promises ? fs : { promises: fsPromises }) : fsImpl;
  const fsp = fsPromises || resolveAsyncFsPromises(fsImpl);
  if (!fsp) {
    return writeAtomicUtf8FileSafe(filePath, content, opts);
  }
  const missingCode = errCodePathMissing || `${errPrefix}_PATH_MISSING`;
  const symlinkCode = errCodeSymlink || `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
  const tooLargeCode = errCodeTooLarge || `${errPrefix}_TOO_LARGE`;
  const writeFailedCode = errCodeWriteFailed || `${errPrefix}_WRITE_FAILED`;

  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    return failAtomicWrite(missingCode, throwOnError);
  }
  if (isUnsafePlatformPath(filePath)) {
    return failAtomicWrite(symlinkCode, throwOnError);
  }
  const text = typeof content === 'string' ? content : String(content ?? '');
  const byteLen = Buffer.byteLength(text, 'utf8');
  if (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 && byteLen > maxBytes) {
    return failAtomicWrite(tooLargeCode, throwOnError);
  }

  let tmpPath = null;
  try {
    const absPath = path.resolve(filePath);
    const dir = path.dirname(absPath);
    if (await hasUnsafeAncestorDirectoryAsync(absPath, { fsPromises: fsp })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    await fsp.mkdir(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
    if (await hasUnsafeAncestorDirectoryAsync(absPath, { fsPromises: fsp })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    await chmodBestEffortAsync(dir, dirMode, fsp);

    const existingStat = await lstatSafeNoFollowAsync(absPath, fsp, { bigint: true });
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile() || statNlinkExceedsOne(existingStat))) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const tmpName = `.${tmpPrefix}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    tmpPath = path.join(dir, tmpName);
    await fsp.writeFile(tmpPath, text, { encoding: 'utf8', mode, flag: 'wx' });
    if (chmodAfterRename) {
      await chmodBestEffortAsync(tmpPath, mode, fsp);
    }
    await renameWithTransientRetryAsync(tmpPath, absPath, {
      fsImpl: effectiveFsImpl,
      retryDelaysMs: buildTransientRetryDelaysMs(retryCount),
    });
    return { ok: true, reason: null };
  } catch (err) {
    await unlinkTempNoFollowSafeAsync(tmpPath, effectiveFsImpl);
    if (throwOnError) throw err;
    return { ok: false, reason: writeFailedCode };
  }
}

function sleepRetryMs(delayMs) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0) return Promise.resolve();
  // Keep active write/lock retry timer referenced so standalone processes cannot silently exit 0 mid-retry.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

let syncSleepWaitBuf = null;
let lastSyncSleepFallbackCode = null;

/**
 * Synchronously pauses execution for up to `delayMs` milliseconds without CPU spin-looping.
 *
 * @param {number} delayMs
 * @returns {void}
 */
function sleepSyncMs(delayMs) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0) return;
  if (typeof SharedArrayBuffer === 'function' && typeof Atomics === 'object' && typeof Atomics.wait === 'function') {
    try {
      if (!syncSleepWaitBuf) {
        syncSleepWaitBuf = new Int32Array(new SharedArrayBuffer(4));
      }
      Atomics.wait(syncSleepWaitBuf, 0, 0, ms);
      return;
    } catch (waitErr) {
      lastSyncSleepFallbackCode = waitErr && typeof waitErr.code === 'string' && waitErr.code ? waitErr.code : 'ATOMICS_WAIT_FAILED';
    }
  }
  const end = Date.now() + Math.min(ms, 50);
  while (Date.now() < end) {
    // Bounded fallback sleep when Atomics.wait throws or is unavailable.
  }
  void lastSyncSleepFallbackCode;
}

/**
 * Returns the error code recorded by the most recent synchronous sleep fallback.
 *
 * @returns {string | null}
 */
function getLastSyncSleepFallbackCode() {
  return lastSyncSleepFallbackCode;
}

/**
 * Synchronously renames `tmpPath` onto `finalTarget`, retrying transient Windows/POSIX lock errors.
 *
 * @param {string} tmpPath
 * @param {string} finalTarget
 * @param {{ fsImpl?: typeof fs, retryCount?: number }} [options]
 * @returns {void}
 */
function renameWithTransientRetrySync(tmpPath, finalTarget, { fsImpl = fs, retryCount = 4 } = {}) {
  const maxRetries = normalizeTransientRetryCount(retryCount);
  const retryDelaysMs = buildTransientRetryDelaysMs(maxRetries);
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      fsImpl.renameSync(tmpPath, finalTarget);
      return;
    } catch (err) {
      if (!err || !TRANSIENT_RENAME_CODES.has(err.code) || attempt >= maxRetries) {
        throw err;
      }
      sleepSyncMs(retryDelaysMs[attempt]);
    }
  }
}

/**
 * Returns the async `fs.promises` facade when using real `node:fs` or a custom async override.
 *
 * @param {typeof fs} [fsImpl=fs]
 * @returns {typeof fs.promises | null}
 */
function resolveAsyncFsPromises(fsImpl = fs) {
  if (fsImpl === fs) return fs.promises;
  if (fsImpl && fsImpl.promises && fsImpl.promises !== fs.promises) {
    return fsImpl.promises;
  }
  return null;
}

function resolveAsyncRenameFn(fsImpl) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (fsp && typeof fsp.rename === 'function') {
    return fsp.rename.bind(fsp);
  }
  return null;
}

function resolveRealpathFn(fsImpl) {
  if (fsImpl && fsImpl.realpathSync && typeof fsImpl.realpathSync.native === 'function') {
    return fsImpl.realpathSync.native.bind(fsImpl.realpathSync);
  }
  if (fsImpl && typeof fsImpl.realpathSync === 'function') {
    return fsImpl.realpathSync.bind(fsImpl);
  }
  return null;
}

function flipPathAsciiCase(targetPath) {
  const lower = targetPath.toLowerCase();
  if (lower !== targetPath) return lower;
  const upper = targetPath.toUpperCase();
  if (upper !== targetPath) return upper;
  return null;
}

/**
 * Asynchronously renames `tmpPath` onto `finalTarget`, yielding non-blockingly between transient retries.
 *
 * @param {string} tmpPath
 * @param {string} finalTarget
 * @param {{ fsImpl?: typeof fs, retryDelaysMs?: readonly number[] }} [options]
 * @returns {Promise<void>}
 */
async function renameWithTransientRetryAsync(
  tmpPath,
  finalTarget,
  { fsImpl = fs, retryDelaysMs = [30, 60, 120, 240] } = {}
) {
  const renameAsync = resolveAsyncRenameFn(fsImpl);
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      if (renameAsync) {
        await renameAsync(tmpPath, finalTarget);
      } else {
        fsImpl.renameSync(tmpPath, finalTarget);
      }
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !TRANSIENT_RENAME_CODES.has(err.code) || attempt >= retryDelaysMs.length) {
        throw err;
      }
      await sleepRetryMs(retryDelaysMs[attempt]);
    }
  }
  if (lastErr) throw lastErr;
}

/**
 * Best-effort asynchronously removes a sibling temp file if it still exists without following symlinks.
 *
 * @param {string} tmpPath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {Promise<boolean>}
 */
async function unlinkTempNoFollowSafeAsync(tmpPath, fsImpl = fs) {
  if (!tmpPath || typeof tmpPath !== 'string' || isUnsafePlatformPath(tmpPath)) return false;
  const fsp = resolveAsyncFsPromises(fsImpl);
  try {
    if (fsp && typeof fsp.lstat === 'function' && typeof fsp.unlink === 'function') {
      let st = null;
      try {
        st = await fsp.lstat(tmpPath, { bigint: true });
      } catch (_missErr) {
        return false;
      }
      if (!st) return false;
      if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) return false;
      if (typeof st.isFile === 'function' && !st.isFile()) return false;
      if (statNlinkExceedsOne(st)) return false;
      await fsp.unlink(tmpPath);
      return true;
    }
    const st = lstatSafeNoFollow(tmpPath, fsImpl, { bigint: true });
    if (st && !(typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) && !(typeof st.isFile === 'function' && !st.isFile()) && !statNlinkExceedsOne(st)) {
      fsImpl.unlinkSync(tmpPath);
      return true;
    }
    return false;
  } catch (_cleanupErr) {
    return false;
  }
}

const DANGEROUS_SPAWN_ENV_PREFIXES = Object.freeze([
  'LD_',
  'DYLD_',
  'GIT_CONFIG_',
  'NPM_CONFIG_',
  'BASH_FUNC_',
  'CORECLR_',
  'COMPLUS_',
  'OPENSSL_',
]);

const DANGEROUS_PROTO_ENV_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const DANGEROUS_SPAWN_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ASAR',
  'ELECTRON_DISABLE_SANDBOX',
  'ELECTRON_OVERRIDE_DIST_PATH',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'NODE_REDIRECT_WARNINGS',
  'NODE_REPL_EXTERNAL_MODULE',
  'NODE_DEBUG',
  'NODE_DEBUG_NATIVE',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'NODE_USE_ENV_PROXY',
  'NODE_COMPILE_CACHE',
  'NODE_V8_COVERAGE',
  'NODE_ICU_DATA',
  'ELECTRON_LOG_FILE',
  'CHROME_DEVEL_SANDBOX',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'FTP_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SSLKEYLOGFILE',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'GCONV_PATH',
  'GLIBC_TUNABLES',
  'HOSTALIASES',
  'LOCPATH',
  'NLSPATH',
  'COMSPEC',
  'PATHEXT',
  'PSMODULEPATH',
  'APPINIT_DLLS',
  'UV_THREADPOOL_SIZE',
  'GIT_SSH_COMMAND',
  'GIT_SSH',
  'GIT_EXEC_PATH',
  'GIT_PAGER',
  'GIT_EDITOR',
  'GIT_ASKPASS',
  'GIT_EXTERNAL_DIFF',
  'GIT_PROXY_COMMAND',
  'GIT_SSL_NO_VERIFY',
  'GIT_SSL_CAINFO',
  'GIT_SSL_CAPATH',
  'GIT_TEMPLATE_DIR',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_SEQUENCE_EDITOR',
  'GIT_HOOKS_PATH',
  'SSH_ASKPASS',
  'BASH_ENV',
  'ENV',
  'SHELLOPTS',
  'BASHOPTS',
  'PROMPT_COMMAND',
  'PS4',
  'CDPATH',
  'IFS',
  'ZDOTDIR',
  'FPATH',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
  'CLASSPATH',
  'DOTNET_STARTUP_HOOKS',
  'DOTNET_ADDITIONAL_DEPS',
  'PYTHONHOME',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PYTHONUSERBASE',
  'PYTHONBREAKPOINT',
  'PYTHONINSPECT',
  'RUBYOPT',
  'RUBYLIB',
  'GEM_PATH',
  'GEM_HOME',
  'PERL5OPT',
  'PERL5LIB',
  'PERL5DB',
  'PERL5DB_CMD',
  'PERL5SHELL',
]);

/**
 * Returns a null-prototype shallow copy of `baseEnv` with dangerous dynamic-loader, runtime,
 * CA-override, shell-hook, and prototype-pollution environment variables stripped case-insensitively.
 *
 * @param {Record<string, string | undefined> | null | undefined} [baseEnv=process.env]
 * @returns {Record<string, string>}
 */
function sanitizeChildSpawnEnv(baseEnv = process.env) {
  const clean = Object.create(null);
  if (!baseEnv || typeof baseEnv !== 'object') return clean;
  for (const key of Object.keys(baseEnv)) {
    if (DANGEROUS_PROTO_ENV_KEYS.has(key)) continue;
    const val = baseEnv[key];
    if (val === undefined) continue;
    const upper = key.toUpperCase();
    if (DANGEROUS_SPAWN_ENV_KEYS.has(upper)) continue;
    if (DANGEROUS_SPAWN_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = String(val);
  }
  return clean;
}

/**
 * Probes the underlying filesystem directly (without OS name sniffing) to determine whether
 * `probePath` (or its nearest existing ancestor) resolves case-insensitively on its current mount.
 *
 * @param {string} probePath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function isFilesystemCaseInsensitiveAtPath(probePath, fsImpl = fs) {
  if (typeof probePath !== 'string' || !probePath || isUnsafePlatformPath(probePath)) return false;
  let current = path.resolve(probePath);
  let stOrig = null;
  for (let depth = 0; depth < 32; depth += 1) {
    if (isUnsafePlatformPath(current)) return false;
    try {
      stOrig = lstatSafeNoFollow(current, fsImpl, { bigint: true });
    } catch (err) {
      if (err && (err.code === 'ENAMETOOLONG' || err.code === 'ENOTDIR')) {
        stOrig = null;
      } else {
        throw err;
      }
    }
    if (stOrig) break;
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  if (!stOrig) return false;
  const flipped = flipPathAsciiCase(current);
  if (!flipped) return false;
  let stFlip = null;
  try {
    stFlip = lstatSafeNoFollow(flipped, fsImpl, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENAMETOOLONG' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
  if (!stFlip) return false;
  return hasSameFileIdentity(stOrig, stFlip);
}

/**
 * Asynchronously probes the underlying filesystem without OS name sniffing to determine whether
 * `probePath` (or its nearest existing ancestor) resolves case-insensitively on its current mount.
 *
 * @param {string} probePath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {Promise<boolean>}
 */
async function isFilesystemCaseInsensitiveAtPathAsync(probePath, fsImpl = fs) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return isFilesystemCaseInsensitiveAtPath(probePath, fsImpl);
  if (typeof probePath !== 'string' || !probePath || isUnsafePlatformPath(probePath)) return false;
  let current = path.resolve(probePath);
  let stOrig = null;
  for (let depth = 0; depth < 32; depth += 1) {
    if (isUnsafePlatformPath(current)) return false;
    try {
      stOrig = await lstatSafeNoFollowAsync(current, fsp, { bigint: true });
    } catch (err) {
      if (err && (err.code === 'ENAMETOOLONG' || err.code === 'ENOTDIR')) {
        stOrig = null;
      } else {
        throw err;
      }
    }
    if (stOrig) break;
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  if (!stOrig) return false;
  const flipped = flipPathAsciiCase(current);
  if (!flipped) return false;
  let stFlip = null;
  try {
    stFlip = await lstatSafeNoFollowAsync(flipped, fsp, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENAMETOOLONG' || err.code === 'ENOTDIR')) return false;
    throw err;
  }
  if (!stFlip) return false;
  return hasSameFileIdentity(stOrig, stFlip);
}

/**
 * Checks whether two paths refer to the same filesystem entry using standard `path.relative`
 * and BigInt `(dev, ino)` / `realpathSync.native` capability probes without OS name branching.
 *
 * @param {string} pathA
 * @param {string} pathB
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function arePathsEquivalentOnFs(pathA, pathB, fsImpl = fs) {
  if (typeof pathA !== 'string' || typeof pathB !== 'string' || !pathA || !pathB) return false;
  if (isUnsafePlatformPath(pathA) || isUnsafePlatformPath(pathB)) return false;
  const resA = path.resolve(pathA);
  const resB = path.resolve(pathB);
  if (isUnsafePlatformPath(resA) || isUnsafePlatformPath(resB)) return false;
  if (path.relative(resA, resB) === '') return true;
  let stA = null;
  let stB = null;
  try {
    stA = lstatSafeNoFollow(resA, fsImpl, { bigint: true });
    stB = lstatSafeNoFollow(resB, fsImpl, { bigint: true });
  } catch (_statErr) {
    return false;
  }
  if (stA && stB) {
    return hasSameFileIdentity(stA, stB);
  }
  try {
    const realFn = resolveRealpathFn(fsImpl);
    if (realFn) {
      return path.relative(realFn(resA), realFn(resB)) === '';
    }
  } catch (_realErr) {
    return false;
  }
  return false;
}

/**
 * Best-effort removes a sibling temp file if it still exists without following symlinks.
 *
 * @param {string} tmpPath
 * @param {typeof fs} [fsImpl=fs]
 * @returns {boolean}
 */
function unlinkTempNoFollowSafe(tmpPath, fsImpl = fs) {
  if (!tmpPath || typeof tmpPath !== 'string' || isUnsafePlatformPath(tmpPath)) return false;
  try {
    const st = lstatSafeNoFollow(tmpPath, fsImpl, { bigint: true });
    if (st && !(typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) && !(typeof st.isFile === 'function' && !st.isFile()) && !statNlinkExceedsOne(st)) {
      fsImpl.unlinkSync(tmpPath);
      return true;
    }
    return false;
  } catch (_cleanupErr) {
    return false;
  }
}

/**
 * Returns a self-contained JS source snippet exposing the canonical `isUnsafePlatformPath` and
 * `hasUnsafeAncestorDirectory` helpers for standalone bootstrap scripts that run before the host tree is loaded.
 *
 * @returns {string}
 */
function buildStandaloneFsSafetyBootstrapSnippet() {
  return [
    `const UNSAFE_PLATFORM_PATH_PREFIX_RE = ${UNSAFE_PLATFORM_PATH_PREFIX_RE.toString()};`,
    `const WINDOWS_DRIVE_RELATIVE_RE = ${WINDOWS_DRIVE_RELATIVE_RE.toString()};`,
    `const WINDOWS_RESERVED_BASE_RE = ${WINDOWS_RESERVED_BASE_RE.toString()};`,
    `const SYSTEM_ALIAS_SYMLINK_DIRS = new Set(${JSON.stringify(Array.from(SYSTEM_ALIAS_SYMLINK_DIRS))});`,
    `const MAX_ANCESTOR_HOPS = ${MAX_ANCESTOR_HOPS};`,
    trimTrailingDotsAndSpaces.toString(),
    isWindowsReservedDeviceSegment.toString(),
    hasDisallowedColon.toString(),
    hasWindowsReservedDeviceSegment.toString(),
    hasTrailingDotOrSpaceSegment.toString(),
    isUnsafePlatformPath.toString(),
    lstatSafeNoFollow.toString(),
    collectAncestorDirsToCheck.toString(),
    isAllowedSystemAliasTarget.toString(),
    isAllowedSystemAliasSymlinkSync.toString(),
    isUnsafeAncestorStat.toString(),
    hasUnsafeAncestorDirectory.toString(),
  ].join('\n');
}

module.exports = {
  WINDOWS_RESERVED_BASE_RE,
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  toBigIntStatField,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  sleepSyncMs,
  getLastSyncSleepFallbackCode,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  isFilesystemCaseInsensitiveAtPathAsync,
  arePathsEquivalentOnFs,
  buildStandaloneFsSafetyBootstrapSnippet,
};
