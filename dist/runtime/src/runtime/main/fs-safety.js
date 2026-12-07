'use strict';

/**
 * Shared Main-Process Filesystem Safety Helpers (v3.8.4 — SOLID #0).
 *
 * - Rejects UNC paths, mixed-slash UNC paths (e.g. `\/host/share`, `/\host/share`),
 *   Win32 device namespace paths (`\\?\`, `\\.\`, `//?/`, `//./`, `\??\`), and NUL bytes
 *   BEFORE any `path.resolve()` or `fs.*` syscall.
 * - Walks ALL ancestor directories to filesystem root (`maxDepth` removed; capped at 256
 *   safety bound) without `fs.existsSync`, rejecting symlinks/NTFS junctions and non-directories.
 * - Provides one canonical atomic UTF-8 file writer for all main-process configuration and store writers.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UNSAFE_PLATFORM_PATH_PREFIX_RE = /^(?:[\\/]{2}|\\\?)/;
const WINDOWS_DRIVE_RELATIVE_RE = /^[A-Za-z]:(?![\\/])/;
const WINDOWS_RESERVED_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const TRANSIENT_RENAME_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DARWIN_SYSTEM_SYMLINK_DIRS = new Set(['/var', '/tmp', '/etc']);
const MAX_ANCESTOR_HOPS = 256;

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
  if (rawPath.includes('\0')) return true;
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
  return hasWindowsReservedDeviceSegment(trimmed);
}

function lstatSafeNoFollow(targetPath, fsImpl = fs) {
  if (isUnsafePlatformPath(targetPath)) {
    throw new Error('ERR_UNSAFE_PLATFORM_PATH');
  }
  try {
    return fsImpl.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function hasUnsafeAncestorDirectory(targetPath, { fsImpl = fs, platform = process.platform } = {}) {
  if (isUnsafePlatformPath(targetPath)) {
    return true;
  }
  const abs = path.resolve(targetPath);
  if (isUnsafePlatformPath(abs)) {
    return true;
  }
  let current = path.dirname(abs);
  for (let i = 0; i < MAX_ANCESTOR_HOPS; i += 1) {
    if (!current) break;
    if (!(platform === 'darwin' && DARWIN_SYSTEM_SYMLINK_DIRS.has(current))) {
      const st = lstatSafeNoFollow(current, fsImpl);
      if (st && (st.isSymbolicLink() || (typeof st.isDirectory === 'function' && !st.isDirectory()))) {
        return true;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

function failAtomicWrite(code, throwOnError) {
  if (throwOnError) {
    throw new Error(code);
  }
  return { ok: false, reason: code };
}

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
    if (typeof maxBytes === 'number' && maxBytes > 0 && Buffer.byteLength(text, 'utf8') > maxBytes) {
      return failAtomicWrite(tooLargeCode, throwOnError);
    }

    const absPath = path.resolve(filePath);
    const dir = path.dirname(absPath);
    fsImpl.mkdirSync(dir, dirMode ? { recursive: true, mode: dirMode } : { recursive: true });
    if (hasUnsafeAncestorDirectory(absPath, { fsImpl })) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }
    if (dirMode && typeof fsImpl.chmodSync === 'function') {
      try {
        fsImpl.chmodSync(dir, dirMode);
      } catch (_dirChmodErr) {}
    }

    const existingStat = lstatSafeNoFollow(absPath, fsImpl);
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isFile())) {
      return failAtomicWrite(symlinkCode, throwOnError);
    }

    const tmpName = `.${tmpPrefix}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    tmpPath = path.join(dir, tmpName);
    const maxAttempts = Math.max(1, Number.isInteger(retryCount) ? retryCount : 1);

    fsImpl.writeFileSync(tmpPath, text, { encoding: 'utf8', mode });
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        fsImpl.renameSync(tmpPath, absPath);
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
    if (chmodAfterRename && typeof fsImpl.chmodSync === 'function') {
      try {
        fsImpl.chmodSync(absPath, mode);
      } catch (_chmodErr) {}
    }
    return { ok: true, reason: null };
  } catch (err) {
    if (tmpPath) {
      try {
        if (lstatSafeNoFollow(tmpPath, fsImpl)) fsImpl.unlinkSync(tmpPath);
      } catch (_cleanupErr) {}
    }
    if (throwOnError) throw err;
    return { ok: false, reason: err && err.message ? err.message : writeFailedCode };
  }
}

module.exports = {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
};
