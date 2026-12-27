'use strict';

/**
 * Unidirectional Read-Only Host Settings File Bridge (v2.1.0 — zero external dependencies).
 *
 * - Reads declared flat JSON settings files strictly inside host-owned `settingsDataDir`
 *   (NEVER inside `~/.gemini/config/plugins/`).
 * - Enforces symlink rejection (`lstatSync`), regular-file check, `realpathSync` confinement,
 *   static + runtime reserved host file protection, pre- and post-read `maxBytes` cap,
 *   and prototype-pollution-safe JSON parsing (`parseSafeJson`).
 * - Maintains at most ONE debounced `fs.watch` on `settingsDataDir` while >= 1 active trusted
 *   plugin declares `settingsBridge`, deduplicating notifications by `(status, sha256, reason)`.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseSafeJson, isUnsafeProtoKeyError } = require('../shared/safe-json');
const { isReservedSettingsFileName } = require('../../core/manifest-validator');
const { findPlaintextSecretInObject } = require('../../core/secrets-policy');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { BOUNDED_READ_FAILURE_KINDS, CONFIG_SNAPSHOT_STATUSES, CORE_ERROR_CODES, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  readFileBoundedNoFollowAsync,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
  isFilesystemCaseInsensitiveAtPath,
  isFilesystemCaseInsensitiveAtPathAsync,
} = require('./fs-safety');

const DEFAULT_MAX_BYTES = 65536;
const MIN_MAX_BYTES = 1024;
const MAX_MAX_BYTES = 262144;
const DEFAULT_DEBOUNCE_MS = 150;
const TRANSIENT_LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const DEFAULT_TRANSIENT_RETRY_DELAYS_MS = Object.freeze([80, 160, 320]);
const DEFAULT_POST_ERROR_RETRY_DELAYS_MS = Object.freeze([1000, 2000]);
const WRITE_RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
const DEFAULT_WATCHER_RECONNECT_BASE_MS = 500;
const DEFAULT_WATCHER_RECONNECT_MAX_MS = 5000;

/**
 * Waits asynchronously for async ms.
 *
 * @param {number} delayMs
 * @returns {Promise<void>}
 */
function sleepAsyncMs(delayMs) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0) return Promise.resolve();
  // Keep active write/lock retry timer referenced so standalone processes cannot exit 0 mid-retry.
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Checks whether transient lock error.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isTransientLockError(err) {
  return Boolean(err && typeof err.code === 'string' && TRANSIENT_LOCK_CODES.has(err.code));
}

/**
 * Normalizes path key.
 *
 * @param {unknown} p
 * @param {typeof fs} [fsImpl]
 * @returns {string}
 */
function normalizePathKey(p, fsImpl = fs) {
  const resolved = path.resolve(p);
  return isFilesystemCaseInsensitiveAtPath(resolved, fsImpl) ? resolved.toLowerCase() : resolved;
}

/**
 * Asynchronously normalizes a filesystem path key using case-sensitivity capability detection.
 *
 * @param {unknown} p
 * @param {typeof fs} [fsImpl]
 * @returns {Promise<string>}
 */
async function normalizePathKeyAsync(p, fsImpl = fs) {
  const resolved = path.resolve(p);
  return (await isFilesystemCaseInsensitiveAtPathAsync(resolved, fsImpl)) ? resolved.toLowerCase() : resolved;
}

function clampMaxBytes(raw) {
  if (!Number.isInteger(raw)) return DEFAULT_MAX_BYTES;
  if (raw < MIN_MAX_BYTES) return MIN_MAX_BYTES;
  if (raw > MAX_MAX_BYTES) return MAX_MAX_BYTES;
  return raw;
}

/**
 * Computes the lowercase SHA-256 hex digest of the input.
 *
 * @param {Buffer | Uint8Array} buf
 * @returns {string}
 */
function sha256Hex(buf) {
  return crypto.hash('sha256', buf, 'hex');
}

function toSafeSettingsErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

const UNSUPPORTED_CHMOD_CODES = new Set(['ENOSYS', 'EOPNOTSUPP', 'EINVAL']);

function buildReservedSet(settingsDataDir, reservedFilePaths, fsImpl = fs, recordDiag = null) {
  const out = new Set();
  const candidates = Array.isArray(reservedFilePaths) ? reservedFilePaths.slice() : [];
  if (settingsDataDir) {
    const base = path.resolve(settingsDataDir);
    candidates.push(
      path.join(base, 'trust-policy.json'),
      path.join(base, 'config.json'),
      path.join(base, 'index.json'),
      path.join(base, 'build-manifest.json'),
      path.join(base, 'package.json')
    );
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || isUnsafePlatformPath(candidate)) continue;
    const resolved = path.resolve(candidate);
    let key;
    try {
      key = normalizePathKey(resolved, fsImpl);
    } catch (normErr) {
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_RESERVED_STAT_ERR', toSafeSettingsErrCode(normErr, 'ERR_RESERVED_STAT_FAILED'));
      }
      key = normalizePathKey(resolved);
    }
    out.add(key);
    try {
      if (lstatSafeNoFollow(resolved, fsImpl)) {
        out.add(normalizePathKey(fsImpl.realpathSync(resolved), fsImpl));
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR' && typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_RESERVED_STAT_ERR', toSafeSettingsErrCode(err, 'ERR_RESERVED_STAT_FAILED'));
      }
    }
  }
  return out;
}

async function buildReservedSetAsync(settingsDataDir, reservedFilePaths, fsImpl = fs, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return buildReservedSet(settingsDataDir, reservedFilePaths, fsImpl);
  const out = new Set();
  const candidates = Array.isArray(reservedFilePaths) ? reservedFilePaths.slice() : [];
  if (settingsDataDir) {
    const base = path.resolve(settingsDataDir);
    candidates.push(
      path.join(base, 'trust-policy.json'),
      path.join(base, 'config.json'),
      path.join(base, 'index.json'),
      path.join(base, 'build-manifest.json'),
      path.join(base, 'package.json')
    );
  }
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || isUnsafePlatformPath(candidate)) continue;
    const resolved = path.resolve(candidate);
    out.add(await normalizePathKeyAsync(resolved, fsImpl));
    try {
      if (await lstatSafeNoFollowAsync(resolved, fsp)) {
        out.add(await normalizePathKeyAsync(await fsp.realpath(resolved), fsImpl));
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR' && typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_RESERVED_STAT_ERR', toSafeSettingsErrCode(err, 'ERR_RESERVED_STAT_FAILED'));
      }
    }
  }
  return out;
}

function makeSettingsReadError(reason, updatedAt, extra = null) {
  return {
    status: CONFIG_SNAPSHOT_STATUSES.ERROR,
    data: null,
    sha256: null,
    reason,
    diagnostic: normalizeHostDiagnostic(reason),
    ...(extra && typeof extra === 'object' ? extra : {}),
    updatedAt,
  };
}

function makeSettingsWriteFailure(reason) {
  return {
    ok: false,
    reason,
    diagnostic: normalizeHostDiagnostic(reason),
    sha256: null,
  };
}

const BOUNDED_KIND_TO_SETTINGS_ERR = Object.freeze({
  [BOUNDED_READ_FAILURE_KINDS.SYMLINK]: 'ERR_SETTINGS_SYMLINK_FORBIDDEN',
  [BOUNDED_READ_FAILURE_KINDS.HARDLINK]: 'ERR_SETTINGS_HARDLINK_FORBIDDEN',
  [BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR]: 'ERR_SETTINGS_NOT_REGULAR_FILE',
  [BOUNDED_READ_FAILURE_KINDS.TOO_LARGE]: 'ERR_SETTINGS_FILE_TOO_LARGE',
});

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function validateSettingsReadPath(settingsDataDir, spec, updatedAt) {
  const rawFileName = ownProp(spec, 'fileName');
  const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
  const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
  if (!settingsDataDir || typeof settingsDataDir !== 'string' || isUnsafePlatformPath(settingsDataDir)) {
    return { ok: false, error: makeSettingsReadError('ERR_SETTINGS_DATA_DIR_UNAVAILABLE', updatedAt) };
  }
  if (!fileName || isReservedSettingsFileName(fileName) || isUnsafePlatformPath(fileName)) {
    return { ok: false, error: makeSettingsReadError('ERR_SETTINGS_RESERVED_OR_INVALID_FILE', updatedAt) };
  }
  const resolvedBase = path.resolve(settingsDataDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (path.dirname(resolvedTarget) !== resolvedBase) {
    return { ok: false, error: makeSettingsReadError('ERR_SETTINGS_PATH_ESCAPE', updatedAt) };
  }
  return { ok: true, fileName, maxBytes, resolvedBase, resolvedTarget };
}

function validateSettingsLstatForRead(lstat, maxBytes, updatedAt) {
  if (lstat.isSymbolicLink()) return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
  if (!lstat.isFile()) return makeSettingsReadError('ERR_SETTINGS_NOT_REGULAR_FILE', updatedAt);
  if (statNlinkExceedsOne(lstat)) return makeSettingsReadError('ERR_SETTINGS_HARDLINK_FORBIDDEN', updatedAt);
  if (statSizeExceedsLimit(lstat, maxBytes)) return makeSettingsReadError('ERR_SETTINGS_FILE_TOO_LARGE', updatedAt);
  return null;
}

function validateSettingsLstatForWrite(lstat) {
  if (lstat.isSymbolicLink()) return makeSettingsWriteFailure('ERR_SETTINGS_SYMLINK_FORBIDDEN');
  if (!lstat.isFile()) return makeSettingsWriteFailure('ERR_SETTINGS_NOT_REGULAR_FILE');
  if (statNlinkExceedsOne(lstat)) return makeSettingsWriteFailure('ERR_SETTINGS_HARDLINK_FORBIDDEN');
  return null;
}

function isRealTargetInBaseDir(realBase, realTarget) {
  const rel = path.relative(realBase, realTarget);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && path.dirname(realTarget) === realBase);
}

function mapSettingsBoundedReadFailure(readRes, updatedAt) {
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
    return { status: CONFIG_SNAPSHOT_STATUSES.MISSING, data: null, sha256: null, reason: 'ERR_SETTINGS_FILE_MISSING', updatedAt };
  }
  const mappedCode = Object.hasOwn(BOUNDED_KIND_TO_SETTINGS_ERR, readRes.kind) ? BOUNDED_KIND_TO_SETTINGS_ERR[readRes.kind] : null;
  if (mappedCode) return makeSettingsReadError(mappedCode, updatedAt);
  return makeSettingsReadError('ERR_SETTINGS_READ_FAILED', updatedAt, { transient: isTransientLockError(readRes.err) });
}

/**
 * Reads settings file snapshot.
 *
 * @param {string} settingsDataDir
 * @param {Record<string, unknown>} spec
 * @param {{ reservedFilePaths?: unknown[], fsImpl?: unknown, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {Record<string, unknown>}
 */
function readSettingsFileSnapshot(settingsDataDir, spec, options = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const rawReserved = ownProp(opts, 'reservedFilePaths');
  const reservedFilePaths = Array.isArray(rawReserved) ? rawReserved : [];
  const rawFs = ownProp(opts, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : null;
  const updatedAt = new Date().toISOString();
  const checked = validateSettingsReadPath(settingsDataDir, spec, updatedAt);
  if (!checked.ok) return checked.error;
  const { maxBytes, resolvedBase, resolvedTarget } = checked;

  try {
    if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
      return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
    }
  } catch (err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }

  let reservedKeys;
  let targetKey;
  try {
    reservedKeys = buildReservedSet(resolvedBase, reservedFilePaths, fsImpl);
    targetKey = normalizePathKey(resolvedTarget, fsImpl);
  } catch (err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }
  if (reservedKeys.has(targetKey)) {
    return makeSettingsReadError('ERR_SETTINGS_RESERVED_PATH', updatedAt);
  }

  let lstat;
  try {
    lstat = fsImpl.lstatSync(resolvedTarget, { bigint: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: CONFIG_SNAPSHOT_STATUSES.MISSING, data: null, sha256: null, reason: 'ERR_SETTINGS_FILE_MISSING', updatedAt };
    }
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }

  const statErr = validateSettingsLstatForRead(lstat, maxBytes, updatedAt);
  if (statErr) return statErr;

  let realBase;
  let realTarget;
  try {
    realBase = fsImpl.realpathSync(resolvedBase);
    realTarget = fsImpl.realpathSync(resolvedTarget);
  } catch (err) {
    return makeSettingsReadError('ERR_SETTINGS_REALPATH_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }

  if (!isRealTargetInBaseDir(realBase, realTarget)) {
    return makeSettingsReadError('ERR_SETTINGS_REALPATH_ESCAPE', updatedAt);
  }
  let realTargetKey;
  try {
    realTargetKey = normalizePathKey(realTarget, fsImpl);
  } catch (_err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt);
  }
  if (reservedKeys.has(realTargetKey)) {
    return makeSettingsReadError('ERR_SETTINGS_RESERVED_PATH', updatedAt);
  }

  let buf;
  let fd = null;
  try {
    const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fsImpl.openSync(realTarget, readFlags);
    const fstat = fsImpl.fstatSync(fd, { bigint: true });
    if (typeof fstat.isSymbolicLink === 'function' && fstat.isSymbolicLink()) {
      return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
    }
    if (!fstat.isFile()) return makeSettingsReadError('ERR_SETTINGS_NOT_REGULAR_FILE', updatedAt);
    if (statNlinkExceedsOne(fstat)) return makeSettingsReadError('ERR_SETTINGS_HARDLINK_FORBIDDEN', updatedAt);
    if (!hasSameFileIdentity(lstat, fstat)) return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
    if (statSizeExceedsLimit(fstat, maxBytes)) return makeSettingsReadError('ERR_SETTINGS_FILE_TOO_LARGE', updatedAt);
    const readBuf = Buffer.allocUnsafe(maxBytes + 1);
    let totalRead = 0;
    while (totalRead <= maxBytes) {
      const n = fsImpl.readSync(fd, readBuf, totalRead, readBuf.length - totalRead, totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead > maxBytes) return makeSettingsReadError('ERR_SETTINGS_FILE_TOO_LARGE', updatedAt);
    buf = readBuf.subarray(0, totalRead);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: CONFIG_SNAPSHOT_STATUSES.MISSING, data: null, sha256: null, reason: 'ERR_SETTINGS_FILE_MISSING', updatedAt };
    }
    if (err && err.code === 'ELOOP') return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
    return makeSettingsReadError('ERR_SETTINGS_READ_FAILED', updatedAt, { transient: isTransientLockError(err) });
  } finally {
    if (fd !== null) {
      try {
        fsImpl.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF' && recordDiag) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'SETTINGS_SNAPSHOT_CLOSE_ERR',
            toSafeSettingsErrCode(closeErr, 'ERR_CLOSE_FAILED')
          );
        }
      }
    }
  }

  return parseSettingsSnapshotBuffer(buf, spec, updatedAt);
}

function parseSettingsSnapshotBuffer(buf, spec, updatedAt) {
  let parsed;
  try {
    parsed = parseSafeJson(buf.toString('utf8'));
  } catch (err) {
    const code = isUnsafeProtoKeyError(err) ? CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY : CORE_ERROR_CODES.SETTINGS_INVALID_JSON;
    return makeSettingsReadError(code, updatedAt);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return makeSettingsReadError(CORE_ERROR_CODES.SETTINGS_MUST_BE_OBJECT, updatedAt);
  }
  if (!spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false)) {
    const secretHit = findPlaintextSecretInObject(parsed);
    if (secretHit.found) {
      return makeSettingsReadError(CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN, updatedAt);
    }
  }
  return {
    status: CONFIG_SNAPSHOT_STATUSES.OK,
    data: parsed,
    sha256: sha256Hex(buf),
    reason: null,
    updatedAt,
  };
}

/**
 * Asynchronously reads and validates a confined plugin settings JSON file snapshot.
 *
 * @param {string} settingsDataDir
 * @param {Record<string, unknown>} spec
 * @param {{ reservedFilePaths?: unknown[], fsImpl?: typeof fs, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function readSettingsFileSnapshotAsync(settingsDataDir, spec, options = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const rawReserved = ownProp(opts, 'reservedFilePaths');
  const reservedFilePaths = Array.isArray(rawReserved) ? rawReserved : [];
  const rawFs = ownProp(opts, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : null;
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return readSettingsFileSnapshot(settingsDataDir, spec, { reservedFilePaths, fsImpl, recordDiag });
  const updatedAt = new Date().toISOString();
  const checked = validateSettingsReadPath(settingsDataDir, spec, updatedAt);
  if (!checked.ok) return checked.error;
  const { maxBytes, resolvedBase, resolvedTarget } = checked;

  try {
    if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) {
      return makeSettingsReadError('ERR_SETTINGS_SYMLINK_FORBIDDEN', updatedAt);
    }
  } catch (err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }
  let reservedKeys;
  let targetKey;
  try {
    reservedKeys = await buildReservedSetAsync(resolvedBase, reservedFilePaths, fsImpl);
    targetKey = await normalizePathKeyAsync(resolvedTarget, fsImpl);
  } catch (_err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt);
  }
  if (reservedKeys.has(targetKey)) {
    return makeSettingsReadError('ERR_SETTINGS_RESERVED_PATH', updatedAt);
  }
  let lstat;
  try {
    lstat = await fsp.lstat(resolvedTarget, { bigint: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { status: CONFIG_SNAPSHOT_STATUSES.MISSING, data: null, sha256: null, reason: 'ERR_SETTINGS_FILE_MISSING', updatedAt };
    }
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }
  const statErr = validateSettingsLstatForRead(lstat, maxBytes, updatedAt);
  if (statErr) return statErr;

  let realBase;
  let realTarget;
  try {
    realBase = await fsp.realpath(resolvedBase);
    realTarget = await fsp.realpath(resolvedTarget);
  } catch (err) {
    return makeSettingsReadError('ERR_SETTINGS_REALPATH_FAILED', updatedAt, { transient: isTransientLockError(err) });
  }
  if (!isRealTargetInBaseDir(realBase, realTarget)) {
    return makeSettingsReadError('ERR_SETTINGS_REALPATH_ESCAPE', updatedAt);
  }
  let realTargetKey;
  try {
    realTargetKey = await normalizePathKeyAsync(realTarget, fsImpl);
  } catch (_err) {
    return makeSettingsReadError('ERR_SETTINGS_STAT_FAILED', updatedAt);
  }
  if (reservedKeys.has(realTargetKey)) {
    return makeSettingsReadError('ERR_SETTINGS_RESERVED_PATH', updatedAt);
  }
  const readRes = await readFileBoundedNoFollowAsync(realTarget, { maxBytes, fsPromises: fsp });
  if (!readRes.ok || !readRes.buffer) return mapSettingsBoundedReadFailure(readRes, updatedAt);
  return parseSettingsSnapshotBuffer(readRes.buffer, spec, updatedAt);
}

function validateAndSerializeSettingsWriteInput(settingsDataDir, spec, rawJson) {
  const rawFileName = ownProp(spec, 'fileName');
  const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
  const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
  if (!settingsDataDir || typeof settingsDataDir !== 'string' || isUnsafePlatformPath(settingsDataDir)) {
    return makeSettingsWriteFailure('ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
  }
  if (!fileName || isReservedSettingsFileName(fileName) || isUnsafePlatformPath(fileName)) {
    return makeSettingsWriteFailure('ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
  }
  if (typeof rawJson !== 'string') {
    return makeSettingsWriteFailure(CORE_ERROR_CODES.SETTINGS_INVALID_JSON);
  }
  if (Buffer.byteLength(rawJson, 'utf8') > maxBytes) {
    return makeSettingsWriteFailure('ERR_SETTINGS_FILE_TOO_LARGE');
  }
  let parsed;
  try {
    parsed = parseSafeJson(rawJson);
  } catch (err) {
    const code = isUnsafeProtoKeyError(err) ? CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY : CORE_ERROR_CODES.SETTINGS_INVALID_JSON;
    return makeSettingsWriteFailure(code);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return makeSettingsWriteFailure(CORE_ERROR_CODES.SETTINGS_MUST_BE_OBJECT);
  }
  if (!spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false)) {
    const secretHit = findPlaintextSecretInObject(parsed);
    if (secretHit.found) {
      return makeSettingsWriteFailure(CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN);
    }
  }
  const formattedBuf = Buffer.from(JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  if (formattedBuf.length > maxBytes) {
    return makeSettingsWriteFailure('ERR_SETTINGS_FILE_TOO_LARGE');
  }
  const resolvedBase = path.resolve(settingsDataDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (path.dirname(resolvedTarget) !== resolvedBase) {
    return makeSettingsWriteFailure('ERR_SETTINGS_PATH_ESCAPE');
  }
  return { ok: true, fileName, formattedBuf, resolvedBase, resolvedTarget };
}

async function prepareSettingsSnapshotWriteAsync(settingsDataDir, spec, rawJson, { reservedFilePaths = [], fsImpl = fs, recordDiag = null } = {}) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return prepareSettingsSnapshotWrite(settingsDataDir, spec, rawJson, { reservedFilePaths, fsImpl, recordDiag });
  const checked = validateAndSerializeSettingsWriteInput(settingsDataDir, spec, rawJson);
  if (!checked.ok) return checked;
  const { fileName, formattedBuf, resolvedBase, resolvedTarget } = checked;

  let reservedKeys;
  let targetKey;
  try {
    reservedKeys = await buildReservedSetAsync(resolvedBase, reservedFilePaths, fsImpl, recordDiag);
    targetKey = await normalizePathKeyAsync(resolvedTarget, fsImpl);
  } catch (_err) {
    return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
  }
  if (reservedKeys.has(targetKey)) {
    return makeSettingsWriteFailure('ERR_SETTINGS_RESERVED_PATH');
  }
  try {
    if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) {
      return makeSettingsWriteFailure('ERR_SETTINGS_SYMLINK_FORBIDDEN');
    }
  } catch (ancErr) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_ANCESTOR_ERR', toSafeSettingsErrCode(ancErr, 'ERR_SETTINGS_STAT_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
  }
  try {
    await fsp.mkdir(resolvedBase, { recursive: true, mode: 0o700 });
    if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) {
      return makeSettingsWriteFailure('ERR_SETTINGS_SYMLINK_FORBIDDEN');
    }
    if (typeof fsp.chmod === 'function') {
      try {
        await fsp.chmod(resolvedBase, 0o700);
      } catch (dirChmodErr) {
        if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code) && typeof recordDiag === 'function') {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_CHMOD_ERR', toSafeSettingsErrCode(dirChmodErr, 'ERR_CHMOD_FAILED'));
        }
      }
    }
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_MKDIR_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_WRITE_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_WRITE_FAILED');
  }

  let realBase;
  try {
    realBase = await fsp.realpath(resolvedBase);
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_REALPATH_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_REALPATH_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_FAILED');
  }

  let exists = false;
  try {
    const lstat = await fsp.lstat(resolvedTarget, { bigint: true });
    exists = true;
    const writeStatErr = validateSettingsLstatForWrite(lstat);
    if (writeStatErr) return writeStatErr;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_STAT_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_STAT_FAILED'));
      return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
    }
  }
  if (exists) {
    let realTarget;
    try {
      realTarget = await fsp.realpath(resolvedTarget);
    } catch (err) {
      if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_REALPATH_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_REALPATH_FAILED'));
      return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_FAILED');
    }
    if (!isRealTargetInBaseDir(realBase, realTarget)) {
      return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_ESCAPE');
    }
    let realTargetKey;
    try {
      realTargetKey = await normalizePathKeyAsync(realTarget, fsImpl);
    } catch (_err) {
      return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
    }
    if (reservedKeys.has(realTargetKey)) {
      return makeSettingsWriteFailure('ERR_SETTINGS_RESERVED_PATH');
    }
  }

  const finalTarget = path.join(realBase, fileName);
  const tmpPath = path.join(realBase, `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
  return { ok: true, formattedBuf, finalTarget, tmpPath };
}

function prepareSettingsSnapshotWrite(settingsDataDir, spec, rawJson, { reservedFilePaths = [], fsImpl = fs, recordDiag = null } = {}) {
  const checked = validateAndSerializeSettingsWriteInput(settingsDataDir, spec, rawJson);
  if (!checked.ok) return checked;
  const { fileName, formattedBuf, resolvedBase, resolvedTarget } = checked;

  let reservedKeys;
  let targetKey;
  try {
    reservedKeys = buildReservedSet(resolvedBase, reservedFilePaths, fsImpl, recordDiag);
    targetKey = normalizePathKey(resolvedTarget, fsImpl);
  } catch (_err) {
    return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
  }
  if (reservedKeys.has(targetKey)) {
    return makeSettingsWriteFailure('ERR_SETTINGS_RESERVED_PATH');
  }

  try {
    if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
      return makeSettingsWriteFailure('ERR_SETTINGS_SYMLINK_FORBIDDEN');
    }
  } catch (ancErr) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_ANCESTOR_ERR', toSafeSettingsErrCode(ancErr, 'ERR_SETTINGS_STAT_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
  }

  try {
    fsImpl.mkdirSync(resolvedBase, { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
      return makeSettingsWriteFailure('ERR_SETTINGS_SYMLINK_FORBIDDEN');
    }
    if (typeof fsImpl.chmodSync === 'function') {
      try {
        fsImpl.chmodSync(resolvedBase, 0o700);
      } catch (dirChmodErr) {
        if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code) && typeof recordDiag === 'function') {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_CHMOD_ERR', toSafeSettingsErrCode(dirChmodErr, 'ERR_CHMOD_FAILED'));
        }
      }
    }
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_MKDIR_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_WRITE_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_WRITE_FAILED');
  }

  let realBase;
  try {
    realBase = fsImpl.realpathSync(resolvedBase);
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_REALPATH_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_REALPATH_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_FAILED');
  }

  let exists = false;
  try {
    const lstat = fsImpl.lstatSync(resolvedTarget, { bigint: true });
    exists = true;
    const writeStatErr = validateSettingsLstatForWrite(lstat);
    if (writeStatErr) return writeStatErr;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_STAT_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_STAT_FAILED'));
      return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
    }
  }

  if (exists) {
    let realTarget;
    try {
      realTarget = fsImpl.realpathSync(resolvedTarget);
    } catch (err) {
      if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_REALPATH_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_REALPATH_FAILED'));
      return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_FAILED');
    }
    if (!isRealTargetInBaseDir(realBase, realTarget)) {
      return makeSettingsWriteFailure('ERR_SETTINGS_REALPATH_ESCAPE');
    }
    let realTargetKey;
    try {
      realTargetKey = normalizePathKey(realTarget, fsImpl);
    } catch (_err) {
      return makeSettingsWriteFailure('ERR_SETTINGS_STAT_FAILED');
    }
    if (reservedKeys.has(realTargetKey)) {
      return makeSettingsWriteFailure('ERR_SETTINGS_RESERVED_PATH');
    }
  }

  const finalTarget = path.join(realBase, fileName);
  const tmpPath = path.join(realBase, `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
  return { ok: true, formattedBuf, finalTarget, tmpPath };
}

/**
 * Writes settings file snapshot.
 *
 * @param {string} settingsDataDir
 * @param {Record<string, unknown>} spec
 * @param {string} rawJson
 * @param {{ reservedFilePaths?: unknown[], fsImpl?: unknown, recordDiag?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function writeSettingsFileSnapshot(settingsDataDir, spec, rawJson, { reservedFilePaths = [], fsImpl = fs, recordDiag = null } = {}) {
  const prep = prepareSettingsSnapshotWrite(settingsDataDir, spec, rawJson, { reservedFilePaths, fsImpl, recordDiag });
  if (!prep.ok) return prep;
  const { formattedBuf, finalTarget, tmpPath } = prep;
  try {
    fsImpl.writeFileSync(tmpPath, formattedBuf, { mode: 0o600, flag: 'wx' });
    renameWithTransientRetrySync(tmpPath, finalTarget, { fsImpl, retryCount: WRITE_RENAME_RETRY_DELAYS_MS.length });
    return { ok: true, reason: null, sha256: sha256Hex(formattedBuf) };
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_IO_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_WRITE_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_WRITE_FAILED');
  } finally {
    unlinkTempNoFollowSafe(tmpPath, fsImpl);
  }
}

/**
 * Writes settings file snapshot async.
 *
 * @param {string} settingsDataDir
 * @param {Record<string, unknown>} spec
 * @param {string} rawJson
 * @param {{ reservedFilePaths?: unknown[], fsImpl?: unknown, recordDiag?: unknown }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function writeSettingsFileSnapshotAsync(settingsDataDir, spec, rawJson, { reservedFilePaths = [], fsImpl = fs, recordDiag = null } = {}) {
  const prep = await prepareSettingsSnapshotWriteAsync(settingsDataDir, spec, rawJson, { reservedFilePaths, fsImpl, recordDiag });
  if (!prep.ok) return prep;
  const { formattedBuf, finalTarget, tmpPath } = prep;
  const fsp = resolveAsyncFsPromises(fsImpl);
  try {
    if (fsp && typeof fsp.writeFile === 'function') {
      await fsp.writeFile(tmpPath, formattedBuf, { mode: 0o600, flag: 'wx' });
    } else {
      fsImpl.writeFileSync(tmpPath, formattedBuf, { mode: 0o600, flag: 'wx' });
    }
    await renameWithTransientRetryAsync(tmpPath, finalTarget, { fsImpl, retryDelaysMs: WRITE_RENAME_RETRY_DELAYS_MS });
    return { ok: true, reason: null, sha256: sha256Hex(formattedBuf) };
  } catch (err) {
    if (typeof recordDiag === 'function') recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_WRITE_IO_ERR', toSafeSettingsErrCode(err, 'ERR_SETTINGS_WRITE_FAILED'));
    return makeSettingsWriteFailure('ERR_SETTINGS_WRITE_FAILED');
  } finally {
    await unlinkTempNoFollowSafeAsync(tmpPath, fsImpl);
  }
}

function snapshotKey(snap) {
  return `${snap.status}:${snap.sha256 || ''}:${snap.reason || ''}`;
}

/**
 * Creates the per-addon JSON settings file bridge with atomic temp-rename writes and SHA-256 optimistic concurrency.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createSettingsBridge({
  settingsDataDir = null,
  reservedFilePaths = [],
  onSnapshotChange = () => {},
  debounceMs = DEFAULT_DEBOUNCE_MS,
  transientRetryDelaysMs = DEFAULT_TRANSIENT_RETRY_DELAYS_MS,
  postErrorRetryDelaysMs = DEFAULT_POST_ERROR_RETRY_DELAYS_MS,
  watcherReconnectBaseMs = DEFAULT_WATCHER_RECONNECT_BASE_MS,
  watcherReconnectMaxMs = DEFAULT_WATCHER_RECONNECT_MAX_MS,
  fsImpl = fs,
  recordDiag = () => {},
} = {}) {
  const effectiveDebounceMs =
    Number.isInteger(debounceMs) && debounceMs >= 10 && debounceMs <= 5000 ? debounceMs : DEFAULT_DEBOUNCE_MS;
  const effectiveTransientDelays =
    Array.isArray(transientRetryDelaysMs) ? transientRetryDelaysMs.filter((n) => Number.isFinite(n) && n >= 0) : DEFAULT_TRANSIENT_RETRY_DELAYS_MS;
  const effectivePostErrorDelays =
    Array.isArray(postErrorRetryDelaysMs) ? postErrorRetryDelaysMs.filter((n) => Number.isFinite(n) && n >= 0) : DEFAULT_POST_ERROR_RETRY_DELAYS_MS;
  const effectiveReconnectBaseMs =
    Number.isFinite(watcherReconnectBaseMs) && watcherReconnectBaseMs >= 10 ? watcherReconnectBaseMs : DEFAULT_WATCHER_RECONNECT_BASE_MS;
  const effectiveReconnectMaxMs =
    Number.isFinite(watcherReconnectMaxMs) && watcherReconnectMaxMs >= effectiveReconnectBaseMs ? watcherReconnectMaxMs : DEFAULT_WATCHER_RECONNECT_MAX_MS;

  const bindings = new Map(); // pluginId -> { fileName, maxBytes, revision, lastKey, lastSnapshot, transientRetries, postErrorRetries, retryTimer }
  let watcher = null;
  let debounceTimer = null;
  let watcherReconnectTimer = null;
  let watcherReconnectAttempt = 0;
  let watcherHadFailure = false;
  let refreshInFlight = null;
  let refreshQueued = false;
  let disposed = false;

  function clearEntryRetryTimer(entry) {
    if (entry && entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
  }

  function clearWatcherReconnectTimer() {
    if (watcherReconnectTimer) {
      clearTimeout(watcherReconnectTimer);
      watcherReconnectTimer = null;
    }
  }

  function closeWatcher() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (watcher) {
      try {
        watcher.close();
      } catch (err) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'SETTINGS_WATCHER_CLOSE_ERR',
          err && err.code ? String(err.code) : 'ERR_WATCHER_CLOSE_FAILED'
        );
      }
      watcher = null;
    }
  }

  function scheduleTransientRetry(pluginId, entry, delayMs) {
    if (disposed || !entry) return;
    clearEntryRetryTimer(entry);
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      if (disposed || bindings.get(pluginId) !== entry) return;
      if (resolveAsyncFsPromises(fsImpl)) {
        void evaluateBindingAsync(pluginId, entry, { emitIfChanged: true, isScheduledRetry: true }).catch((err) => {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'SETTINGS_RETRY_ERR',
            `${pluginId}: ${err && err.code ? String(err.code) : 'ERR_SETTINGS_RETRY_FAILED'}`
          );
        });
      } else {
        evaluateBinding(pluginId, entry, { emitIfChanged: true, isScheduledRetry: true });
      }
    }, delayMs);
    if (entry.retryTimer && typeof entry.retryTimer.unref === 'function') {
      entry.retryTimer.unref();
    }
  }

  function evaluateBindingWithRaw(pluginId, entry, raw, { emitIfChanged = true, isScheduledRetry = false } = {}) {
    // Gracefully retry transient Windows file locks (EBUSY/EPERM/EACCES) before tripping Fail-Closed
    if (raw.transient) {
      const preErrorIdx = entry.transientRetries || 0;
      if (entry.lastSnapshot && preErrorIdx < effectiveTransientDelays.length) {
        entry.transientRetries = preErrorIdx + 1;
        scheduleTransientRetry(pluginId, entry, effectiveTransientDelays[preErrorIdx]);
        return { changed: false, snapshot: entry.lastSnapshot, transientDeferred: true };
      }
      // Exhausted grace retries (or initial read hit transient lock): fail closed AND schedule bounded self-healing recheck
      const postIdx = entry.postErrorRetries || 0;
      if (postIdx < effectivePostErrorDelays.length) {
        entry.postErrorRetries = postIdx + 1;
        scheduleTransientRetry(pluginId, entry, effectivePostErrorDelays[postIdx]);
      }
    } else {
      entry.transientRetries = 0;
      entry.postErrorRetries = 0;
      if (!isScheduledRetry) {
        clearEntryRetryTimer(entry);
      }
    }

    return commitBindingSnapshot(pluginId, entry, raw, emitIfChanged);
  }

  function evaluateBinding(pluginId, entry, opts = {}) {
    const raw = readSettingsFileSnapshot(settingsDataDir, entry, { reservedFilePaths, fsImpl, recordDiag });
    return evaluateBindingWithRaw(pluginId, entry, raw, opts);
  }

  async function evaluateBindingAsync(pluginId, entry, opts = {}) {
    const raw = await readSettingsFileSnapshotAsync(
      settingsDataDir,
      { fileName: entry.fileName, maxBytes: entry.maxBytes, rejectSecrets: entry.rejectSecrets },
      { reservedFilePaths, fsImpl, recordDiag }
    );
    if (disposed || bindings.get(pluginId) !== entry) {
      return { changed: false, snapshot: entry.lastSnapshot };
    }
    return evaluateBindingWithRaw(pluginId, entry, raw, opts);
  }

  function commitBindingSnapshot(pluginId, entry, raw, emitIfChanged) {
    const nextKey = snapshotKey(raw);
    if (entry.lastKey === nextKey && entry.lastSnapshot) {
      return { changed: false, snapshot: entry.lastSnapshot };
    }
    entry.revision += 1;
    const snapshot = {
      status: raw.status,
      data: raw.data,
      sha256: raw.sha256,
      reason: raw.reason,
      ...(raw.status === CONFIG_SNAPSHOT_STATUSES.ERROR
        ? { diagnostic: raw.diagnostic || normalizeHostDiagnostic(raw.reason || 'ERR_SETTINGS_READ_FAILED', { fallbackCode: 'ERR_SETTINGS_READ_FAILED' }) }
        : {}),
      revision: entry.revision,
      updatedAt: raw.updatedAt,
    };
    entry.lastKey = nextKey;
    entry.lastSnapshot = snapshot;
    if (emitIfChanged) {
      try {
        onSnapshotChange(pluginId, snapshot);
      } catch (err) {
        const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_SETTINGS_CALLBACK_FAILED' });
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_CALLBACK_ERR', diag.code);
      }
    }
    return { changed: true, snapshot };
  }

  function refreshNow() {
    if (disposed) return 0;
    let changedCount = 0;
    for (const [pluginId, entry] of bindings.entries()) {
      const res = evaluateBinding(pluginId, entry, { emitIfChanged: true });
      if (res.changed) changedCount += 1;
    }
    return changedCount;
  }

  async function refreshNowAsync() {
    if (disposed) return 0;
    if (refreshInFlight) {
      refreshQueued = true;
      return refreshInFlight;
    }
    const runPass = async () => {
      let totalChanged = 0;
      do {
        refreshQueued = false;
        if (disposed) break;
        const snapshotEntries = Array.from(bindings.entries());
        for (let i = 0; i < snapshotEntries.length; i += 1) {
          const [pluginId, entry] = snapshotEntries[i];
          if (disposed) break;
          if (bindings.get(pluginId) !== entry) continue;
          const res = await evaluateBindingAsync(pluginId, entry, { emitIfChanged: true });
          if (disposed) break;
          if (res.changed) totalChanged += 1;
        }
      } while (refreshQueued && !disposed);
      return totalChanged;
    };
    refreshInFlight = runPass().finally(() => {
      refreshInFlight = null;
    });
    return refreshInFlight;
  }

  function recordWatcherDiag(eventCode, fallbackCode, err) {
    const diag = normalizeHostDiagnostic(err, { fallbackCode });
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, eventCode, diag.code);
  }

  function triggerWatcherRefresh() {
    if (disposed || bindings.size === 0) return;
    if (resolveAsyncFsPromises(fsImpl)) {
      void refreshNowAsync().catch((err) => recordWatcherDiag('SETTINGS_BRIDGE_REFRESH_ERR', 'ERR_SETTINGS_READ_FAILED', err));
    } else {
      refreshNow();
    }
  }

  function scheduleRefresh() {
    if (disposed || bindings.size === 0) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      triggerWatcherRefresh();
    }, effectiveDebounceMs);
    if (debounceTimer && typeof debounceTimer.unref === 'function') {
      debounceTimer.unref();
    }
  }

  function scheduleWatcherReconnect() {
    if (disposed || bindings.size === 0 || watcher || watcherReconnectTimer) return;
    const delayMs = Math.min(
      effectiveReconnectBaseMs * Math.pow(2, watcherReconnectAttempt),
      effectiveReconnectMaxMs
    );
    watcherReconnectAttempt += 1;
    watcherHadFailure = true;
    watcherReconnectTimer = setTimeout(() => {
      watcherReconnectTimer = null;
      if (resolveAsyncFsPromises(fsImpl)) {
        void ensureWatcherAsync().catch((err) => recordWatcherDiag('SETTINGS_BRIDGE_WATCH_START_ERR', 'ERR_SETTINGS_WATCH_FAILED', err));
      } else {
        ensureWatcher();
      }
    }, delayMs);
    if (watcherReconnectTimer && typeof watcherReconnectTimer.unref === 'function') {
      watcherReconnectTimer.unref();
    }
  }

  function ensureWatcher() {
    if (disposed || bindings.size === 0) {
      clearWatcherReconnectTimer();
      closeWatcher();
      return;
    }
    if (watcher) return;
    if (!settingsDataDir) return;
    if (typeof settingsDataDir !== 'string' || isUnsafePlatformPath(settingsDataDir)) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_UNSAFE_PATH', 'Unsafe settingsDataDir rejected');
      clearWatcherReconnectTimer();
      closeWatcher();
      return;
    }
    let dirStat = null;
    try {
      if (hasUnsafeAncestorDirectory(settingsDataDir, { fsImpl })) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_SYMLINK_FORBIDDEN', 'Unsafe ancestor in settingsDataDir');
        clearWatcherReconnectTimer();
        closeWatcher();
        return;
      }
      dirStat = lstatSafeNoFollow(settingsDataDir, fsImpl);
    } catch (err) {
      const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_SETTINGS_STAT_FAILED' });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_STAT_ERR', diag.code);
      closeWatcher();
      scheduleWatcherReconnect();
      return;
    }
    attachSettingsDirWatcher(dirStat);
  }

  function attachSettingsDirWatcher(dirStat) {
    if (disposed || bindings.size === 0 || watcher) {
      if (disposed || bindings.size === 0) {
        clearWatcherReconnectTimer();
        closeWatcher();
      }
      return;
    }
    if (!dirStat) {
      scheduleWatcherReconnect();
      return;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_SYMLINK_FORBIDDEN', 'Non-directory or symlink settingsDataDir');
      clearWatcherReconnectTimer();
      closeWatcher();
      return;
    }
    try {
      watcher = fsImpl.watch(settingsDataDir, { persistent: false }, (_eventType, _filename) => {
        scheduleRefresh();
      });
      if (watcher && typeof watcher.on === 'function') {
        watcher.on('error', (err) => {
          recordWatcherDiag('SETTINGS_BRIDGE_WATCH_ERR', 'ERR_SETTINGS_WATCH_FAILED', err);
          closeWatcher();
          scheduleWatcherReconnect();
        });
      }
      const recovered = watcherHadFailure;
      watcherReconnectAttempt = 0;
      watcherHadFailure = false;
      clearWatcherReconnectTimer();
      if (recovered) {
        triggerWatcherRefresh();
      }
    } catch (err) {
      const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_SETTINGS_WATCH_FAILED' });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_START_ERR', diag.code);
      closeWatcher();
      scheduleWatcherReconnect();
    }
  }

  function createBindingEntry(fileName, maxBytes, revision = 0, rejectSecrets = true) {
    return {
      fileName,
      maxBytes,
      rejectSecrets: rejectSecrets !== false,
      revision,
      lastKey: null,
      lastSnapshot: null,
      transientRetries: 0,
      postErrorRetries: 0,
      retryTimer: null,
    };
  }

  function readSnapshotForPlugin(pluginId, spec) {
    if (disposed) {
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    const existing = bindings.get(pluginId);
    const rawFileName = ownProp(spec, 'fileName');
    const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
    const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
    const rejectSecrets = !spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false);
    if (existing && existing.fileName === fileName && existing.maxBytes === maxBytes && existing.rejectSecrets === rejectSecrets) {
      // Propagate detected file changes to already-bound windows instead of silently advancing lastKey
      const shouldEmit = existing.lastKey !== null;
      const res = evaluateBinding(pluginId, existing, { emitIfChanged: shouldEmit });
      ensureWatcher();
      return res.snapshot;
    }
    if (existing) clearEntryRetryTimer(existing);
    const nextEntry = createBindingEntry(fileName, maxBytes, existing ? existing.revision : 0, rejectSecrets);
    bindings.set(pluginId, nextEntry);
    const res = evaluateBinding(pluginId, nextEntry, { emitIfChanged: false });
    ensureWatcher();
    return res.snapshot;
  }

  function finalizePluginWrite(pluginId, fileName, maxBytes, rejectSecrets, writeRes) {
    if (!writeRes.ok) {
      return {
        ok: false,
        reason: writeRes.reason,
        diagnostic: writeRes.diagnostic || normalizeHostDiagnostic(writeRes.reason, { fallbackCode: 'ERR_SETTINGS_WRITE_FAILED' }),
        snapshot: null,
      };
    }
    let entry = bindings.get(pluginId);
    if (!entry || entry.fileName !== fileName || entry.maxBytes !== maxBytes || entry.rejectSecrets !== rejectSecrets) {
      if (entry) clearEntryRetryTimer(entry);
      entry = createBindingEntry(fileName, maxBytes, entry ? entry.revision : 0, rejectSecrets);
      bindings.set(pluginId, entry);
    }
    const evalRes = evaluateBinding(pluginId, entry, { emitIfChanged: true });
    ensureWatcher();
    return {
      ok: true,
      reason: null,
      snapshot: evalRes.snapshot,
    };
  }

  function writeSnapshotForPlugin(pluginId, spec, rawJson) {
    if (disposed) {
      return { ok: false, reason: 'ERR_SETTINGS_BRIDGE_DISPOSED', diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'), snapshot: null };
    }
    if (!pluginId || typeof pluginId !== 'string') {
      return { ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'), snapshot: null };
    }
    const rawFileName = ownProp(spec, 'fileName');
    const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
    const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
    const rejectSecrets = !spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false);
    const writeRes = writeSettingsFileSnapshot(settingsDataDir, { fileName, maxBytes, rejectSecrets }, rawJson, {
      reservedFilePaths,
      fsImpl,
      recordDiag,
    });
    return finalizePluginWrite(pluginId, fileName, maxBytes, rejectSecrets, writeRes);
  }

  async function ensureWatcherAsync() {
    const fsp = resolveAsyncFsPromises(fsImpl);
    if (!fsp) {
      ensureWatcher();
      return;
    }
    if (disposed || bindings.size === 0) {
      clearWatcherReconnectTimer();
      closeWatcher();
      return;
    }
    if (watcher || !settingsDataDir) return;
    if (typeof settingsDataDir !== 'string' || isUnsafePlatformPath(settingsDataDir)) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_UNSAFE_PATH', 'Unsafe settingsDataDir rejected');
      clearWatcherReconnectTimer();
      closeWatcher();
      return;
    }
    let dirStat = null;
    try {
      if (await hasUnsafeAncestorDirectoryAsync(settingsDataDir, { fsPromises: fsp })) {
        if (disposed || bindings.size === 0) {
          clearWatcherReconnectTimer();
          closeWatcher();
          return;
        }
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_SYMLINK_FORBIDDEN', 'Unsafe ancestor in settingsDataDir');
        clearWatcherReconnectTimer();
        closeWatcher();
        return;
      }
      if (disposed || bindings.size === 0 || watcher) {
        if (disposed || bindings.size === 0) {
          clearWatcherReconnectTimer();
          closeWatcher();
        }
        return;
      }
      dirStat = await lstatSafeNoFollowAsync(settingsDataDir, fsp);
    } catch (err) {
      if (disposed || bindings.size === 0) {
        clearWatcherReconnectTimer();
        closeWatcher();
        return;
      }
      const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_SETTINGS_STAT_FAILED' });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_BRIDGE_WATCH_STAT_ERR', diag.code);
      closeWatcher();
      scheduleWatcherReconnect();
      return;
    }
    if (disposed || bindings.size === 0 || watcher) {
      if (disposed || bindings.size === 0) {
        clearWatcherReconnectTimer();
        closeWatcher();
      }
      return;
    }
    attachSettingsDirWatcher(dirStat);
  }

  async function finalizePluginWriteAsync(pluginId, fileName, maxBytes, rejectSecrets, writeRes) {
    if (disposed) {
      return {
        ok: false,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        snapshot: null,
      };
    }
    if (!writeRes.ok) {
      return {
        ok: false,
        reason: writeRes.reason,
        diagnostic: writeRes.diagnostic || normalizeHostDiagnostic(writeRes.reason, { fallbackCode: 'ERR_SETTINGS_WRITE_FAILED' }),
        snapshot: null,
      };
    }
    let entry = bindings.get(pluginId);
    if (!entry || entry.fileName !== fileName || entry.maxBytes !== maxBytes || entry.rejectSecrets !== rejectSecrets) {
      if (entry) clearEntryRetryTimer(entry);
      entry = createBindingEntry(fileName, maxBytes, entry ? entry.revision : 0, rejectSecrets);
      bindings.set(pluginId, entry);
    }
    const evalRes = await evaluateBindingAsync(pluginId, entry, { emitIfChanged: true });
    if (disposed) {
      bindings.delete(pluginId);
      return {
        ok: false,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        snapshot: null,
      };
    }
    if (bindings.get(pluginId) !== entry) {
      return {
        ok: false,
        reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'),
        snapshot: null,
      };
    }
    await ensureWatcherAsync();
    if (disposed) {
      bindings.delete(pluginId);
      return {
        ok: false,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        snapshot: null,
      };
    }
    if (bindings.get(pluginId) !== entry) {
      return {
        ok: false,
        reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'),
        snapshot: null,
      };
    }
    return { ok: true, reason: null, snapshot: evalRes.snapshot };
  }

  async function writeSnapshotForPluginAsync(pluginId, spec, rawJson) {
    if (disposed) {
      return { ok: false, reason: 'ERR_SETTINGS_BRIDGE_DISPOSED', diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'), snapshot: null };
    }
    if (!pluginId || typeof pluginId !== 'string') {
      return { ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'), snapshot: null };
    }
    const rawFileName = ownProp(spec, 'fileName');
    const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
    const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
    const rejectSecrets = !spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false);
    const writeRes = await writeSettingsFileSnapshotAsync(settingsDataDir, { fileName, maxBytes, rejectSecrets }, rawJson, {
      reservedFilePaths,
      fsImpl,
      recordDiag,
    });
    return finalizePluginWriteAsync(pluginId, fileName, maxBytes, rejectSecrets, writeRes);
  }

  function reconcilePluginBindingEntries(activeTrustedBindings) {
    const nextIds = new Set();
    const toEvaluate = [];
    for (const item of activeTrustedBindings || []) {
      const itemPluginId = ownProp(item, 'pluginId');
      const itemFileName = ownProp(item, 'fileName');
      if (typeof itemPluginId !== 'string' || typeof itemFileName !== 'string' || !itemFileName) continue;
      const pluginId = itemPluginId;
      const fileName = itemFileName.trim();
      const maxBytes = clampMaxBytes(ownProp(item, 'maxBytes'));
      const rejectSecrets = !(Object.hasOwn(item, 'rejectSecrets') && item.rejectSecrets === false);
      nextIds.add(pluginId);
      const existing = bindings.get(pluginId);
      if (!existing || existing.fileName !== fileName || existing.maxBytes !== maxBytes || existing.rejectSecrets !== rejectSecrets) {
        if (existing) clearEntryRetryTimer(existing);
        const entry = createBindingEntry(fileName, maxBytes, existing ? existing.revision : 0, rejectSecrets);
        bindings.set(pluginId, entry);
        toEvaluate.push({ pluginId, entry });
      }
    }
    for (const oldId of Array.from(bindings.keys())) {
      if (!nextIds.has(oldId)) {
        clearEntryRetryTimer(bindings.get(oldId));
        bindings.delete(oldId);
      }
    }
    return toEvaluate;
  }

  function syncPlugins(activeTrustedBindings = []) {
    if (disposed) return;
    const toEvaluate = reconcilePluginBindingEntries(activeTrustedBindings);
    for (let i = 0; i < toEvaluate.length; i += 1) {
      evaluateBinding(toEvaluate[i].pluginId, toEvaluate[i].entry, { emitIfChanged: false });
    }
    ensureWatcher();
  }

  async function syncPluginsAsync(activeTrustedBindings = []) {
    if (disposed) return;
    const toEvaluate = reconcilePluginBindingEntries(activeTrustedBindings);
    for (let i = 0; i < toEvaluate.length; i += 1) {
      await evaluateBindingAsync(toEvaluate[i].pluginId, toEvaluate[i].entry, { emitIfChanged: false });
    }
    await ensureWatcherAsync();
  }

  function getLastSnapshot(pluginId) {
    if (disposed || typeof pluginId !== 'string' || !pluginId) return null;
    const entry = bindings.get(pluginId);
    if (!entry) return null;
    return entry.lastSnapshot || null;
  }

  function getStatus() {
    return {
      settingsDataDir: settingsDataDir || null,
      watcherActive: Boolean(watcher),
      watcherReconnectPending: Boolean(watcherReconnectTimer),
      boundPluginCount: bindings.size,
      boundPlugins: Array.from(bindings.entries()).map(([pluginId, e]) => ({
        pluginId,
        fileName: e.fileName,
        maxBytes: e.maxBytes,
        revision: e.revision,
        status: e.lastSnapshot ? e.lastSnapshot.status : null,
      })),
    };
  }

  function dispose() {
    disposed = true;
    refreshQueued = false;
    clearWatcherReconnectTimer();
    closeWatcher();
    for (const entry of bindings.values()) {
      clearEntryRetryTimer(entry);
    }
    bindings.clear();
  }

  async function readSnapshotForPluginAsync(pluginId, spec) {
    if (disposed) {
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    const existing = bindings.get(pluginId);
    const rawFileName = ownProp(spec, 'fileName');
    const fileName = typeof rawFileName === 'string' ? rawFileName.trim() : '';
    const maxBytes = clampMaxBytes(ownProp(spec, 'maxBytes'));
    const rejectSecrets = !spec || !(Object.hasOwn(spec, 'rejectSecrets') && spec.rejectSecrets === false);
    let entry = existing;
    let shouldEmit = false;
    if (existing && existing.fileName === fileName && existing.maxBytes === maxBytes && existing.rejectSecrets === rejectSecrets) {
      shouldEmit = existing.lastKey !== null;
    } else {
      if (existing) clearEntryRetryTimer(existing);
      entry = createBindingEntry(fileName, maxBytes, existing ? existing.revision : 0, rejectSecrets);
      bindings.set(pluginId, entry);
    }
    const res = await evaluateBindingAsync(pluginId, entry, { emitIfChanged: shouldEmit });
    if (disposed) {
      bindings.delete(pluginId);
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    if (bindings.get(pluginId) !== entry) {
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    await ensureWatcherAsync();
    if (disposed) {
      bindings.delete(pluginId);
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_DISPOSED',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_DISPOSED'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    if (bindings.get(pluginId) !== entry) {
      return {
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        sha256: null,
        reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND',
        diagnostic: normalizeHostDiagnostic('ERR_SETTINGS_BRIDGE_NOT_BOUND'),
        revision: 0,
        updatedAt: new Date().toISOString(),
      };
    }
    return res.snapshot;
  }

  return Object.freeze({
    readSnapshotForPlugin,
    readSnapshotForPluginAsync,
    writeSnapshotForPlugin,
    writeSnapshotForPluginAsync,
    getLastSnapshot,
    syncPlugins,
    syncPluginsAsync,
    refreshNow,
    refreshNowAsync,
    getStatus,
    dispose,
  });
}

module.exports = {
  DEFAULT_MAX_BYTES,
  MIN_MAX_BYTES,
  MAX_MAX_BYTES,
  DEFAULT_DEBOUNCE_MS,
  sleepAsyncMs,
  isTransientLockError,
  normalizePathKey,
  normalizePathKeyAsync,
  sha256Hex,
  readSettingsFileSnapshot,
  readSettingsFileSnapshotAsync,
  writeSettingsFileSnapshot,
  writeSettingsFileSnapshotAsync,
  createSettingsBridge,
};
