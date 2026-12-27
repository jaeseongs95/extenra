'use strict';

const {
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  STORAGE_PERSISTENCE_MODES,
} = require('../../core/domain-enums');

function safeStorageErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

/**
 * Host-Owned Durable Plugin KV Storage Store (`HOST_DATA_DIR/plugin-storage/<pluginId>.json`) — v3.4.0.
 *
 * Gives every active plugin (restricted or trusted) durable file-backed `ctx.storage` persistence
 * that survives Electron Desktop random-port origin rotations (`127.0.0.1:<port>`), app restarts,
 * and host updates — without relying on origin-bound `window.localStorage`.
 *
 * Security invariants:
 * - Zero external dependencies, vendor-neutral (SOLID #0).
 * - Strict `PLUGIN_ID_RE` validation, `lstatSync` + `realpathSync` symlink/junction rejection
 *   (never `existsSync` before `lstatSync`).
 * - Prototype-pollution-safe JSON parsing (`parseSafeJson`) and strict per-plugin byte quota.
 * - Atomic temp-file write (`0o600`) + rename with transient Windows lock retry.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DANGEROUS_KEYS, parseSafeJson: parseSharedSafeJson, isUnsafeProtoKeyError } = require('../shared/safe-json');
const { validatePluginId } = require('../../core/manifest-validator');
const FORBIDDEN_KEYS = new Set(DANGEROUS_KEYS);
const SYNC_SLEEP_BUFFER = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

function sleepSyncMs(delayMs, recordDiag = null) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0 || !SYNC_SLEEP_BUFFER || typeof Atomics === 'undefined' || typeof Atomics.wait !== 'function') return;
  try {
    Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, ms);
  } catch (err) {
    const code = safeStorageErrCode(err, 'ERR_SLEEP_UNSUPPORTED');
    if (typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'STORAGE_SYNC_SLEEP_FALLBACK', code);
    }
  }
}
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
  statNlinkExceedsOne,
} = require('./fs-safety');

const MIN_STORAGE_MAX_BYTES = 1024;
const MAX_STORAGE_MAX_BYTES = 262144;
const DEFAULT_STORAGE_MAX_BYTES = 65536;

/**
 * Clamps max bytes.
 *
 * @param {number | string | null | undefined} raw
 * @returns {number}
 */
function clampMaxBytes(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_STORAGE_MAX_BYTES;
  return Math.max(MIN_STORAGE_MAX_BYTES, Math.min(MAX_STORAGE_MAX_BYTES, Math.floor(n)));
}

function lstatOrNull(fsImpl, targetPath) {
  return lstatSafeNoFollow(targetPath, fsImpl, { bigint: true });
}

function isInsideDir(baseReal, targetReal) {
  const rel = path.relative(baseReal, targetReal);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseSafeJson(rawText) {
  try {
    return parseSharedSafeJson(rawText);
  } catch (err) {
    if (isUnsafeProtoKeyError(err)) {
      const protoErr = new Error('ERR_STORAGE_UNSAFE_PROTO_KEY', { cause: err });
      protoErr.code = 'ERR_STORAGE_UNSAFE_PROTO_KEY';
      throw protoErr;
    }
    throw err;
  }
}

function classifyStorageJsonError(err) {
  return err && (err.code === 'ERR_STORAGE_UNSAFE_PROTO_KEY' || isUnsafeProtoKeyError(err))
    ? 'ERR_STORAGE_UNSAFE_PROTO_KEY'
    : 'ERR_STORAGE_INVALID_JSON';
}

function validateStorageFileStat(st) {
  if (st.isSymbolicLink() || !st.isFile()) return 'ERR_STORAGE_SYMLINK_FORBIDDEN';
  if (statNlinkExceedsOne(st)) return 'ERR_STORAGE_HARDLINK_FORBIDDEN';
  return null;
}

function validateResolvePluginFileArgs(storageDir, pluginId) {
  if (typeof pluginId !== 'string' || !validatePluginId(pluginId).ok) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, filePath: null, realDir: null };
  }
  if (!storageDir || typeof storageDir !== 'string') {
    return { ok: false, reason: 'ERR_STORAGE_DIR_UNAVAILABLE', filePath: null, realDir: null };
  }
  return null;
}

function mapStorageReadFailureResult(readRes) {
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
    return { ok: true, data: {}, reason: null };
  }
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
    return { ok: false, data: null, reason: 'ERR_STORAGE_SYMLINK_FORBIDDEN' };
  }
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) {
    return { ok: false, data: null, reason: 'ERR_STORAGE_HARDLINK_FORBIDDEN' };
  }
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR) {
    return { ok: false, data: null, reason: 'ERR_STORAGE_NOT_REGULAR_FILE' };
  }
  if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
    return { ok: false, data: null, reason: 'ERR_STORAGE_QUOTA_EXCEEDED' };
  }
  return { ok: false, data: null, reason: 'ERR_STORAGE_READ_FAILED' };
}

function parseReadBucketResult(readRes) {
  if (!readRes.ok) return mapStorageReadFailureResult(readRes);
  try {
    const parsed = parseSafeJson(readRes.buffer.toString('utf8'));
    const normalized = normalizeBucketObject(parsed);
    if (!normalized) {
      return { ok: false, data: null, reason: 'ERR_STORAGE_INVALID_JSON' };
    }
    return { ok: true, data: normalized, reason: null };
  } catch (err) {
    return { ok: false, data: null, reason: classifyStorageJsonError(err) };
  }
}

function prepareWriteBucketPayload(rawJson, limit) {
  if (typeof rawJson !== 'string') {
    return { ok: false, result: { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_INVALID_JSON' } };
  }
  if (Buffer.byteLength(rawJson, 'utf8') > limit) {
    return { ok: false, result: { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_QUOTA_EXCEEDED' } };
  }
  let normalized;
  try {
    const parsed = parseSafeJson(rawJson);
    normalized = normalizeBucketObject(parsed);
    if (!normalized) {
      return { ok: false, result: { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_INVALID_JSON' } };
    }
  } catch (err) {
    return { ok: false, result: { ok: false, data: null, sha256: null, reason: classifyStorageJsonError(err) } };
  }
  const formattedBuf = Buffer.from(JSON.stringify(normalized), 'utf8');
  if (formattedBuf.length > limit) {
    return { ok: false, result: { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_QUOTA_EXCEEDED' } };
  }
  return { ok: true, normalized, formattedBuf };
}

function isTransientRenameError(err) {
  const code = err && err.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

function ensureSafeStorageDir(storageDir, fsImpl) {
  if (isUnsafePlatformPath(storageDir)) {
    return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
  }
  const resolved = path.resolve(storageDir);
  if (hasUnsafeAncestorDirectory(resolved, { fsImpl })) {
    return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
  }
  const existing = lstatOrNull(fsImpl, resolved);
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
  } else {
    fsImpl.mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(resolved, { fsImpl })) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
    const created = lstatOrNull(fsImpl, resolved);
    if (!created || created.isSymbolicLink() || !created.isDirectory()) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
  }
  const realDir = fsImpl.realpathSync(resolved);
  return { ok: true, reason: null, realDir };
}

async function ensureSafeStorageDirAsync(storageDir, fsp) {
  if (isUnsafePlatformPath(storageDir)) {
    return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
  }
  const resolved = path.resolve(storageDir);
  if (await hasUnsafeAncestorDirectoryAsync(resolved, { fsPromises: fsp })) {
    return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
  }
  const existing = await lstatSafeNoFollowAsync(resolved, fsp, { bigint: true });
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
  } else {
    await fsp.mkdir(resolved, { recursive: true, mode: 0o700 });
    if (await hasUnsafeAncestorDirectoryAsync(resolved, { fsPromises: fsp })) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
    const created = await lstatSafeNoFollowAsync(resolved, fsp, { bigint: true });
    if (!created || created.isSymbolicLink() || !created.isDirectory()) {
      return { ok: false, reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN', realDir: null };
    }
  }
  const realDir = await fsp.realpath(resolved);
  return { ok: true, reason: null, realDir };
}

function resolvePluginFile(storageDir, pluginId, fsImpl, recordDiag) {
  const argErr = validateResolvePluginFileArgs(storageDir, pluginId);
  if (argErr) return argErr;
  let dirCheck;
  try {
    dirCheck = ensureSafeStorageDir(storageDir, fsImpl);
  } catch (err) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_DIR_ERR', safeStorageErrCode(err, 'ERR_STORAGE_DIR_FAILED'));
    return { ok: false, reason: 'ERR_STORAGE_DIR_FAILED', filePath: null, realDir: null };
  }
  if (!dirCheck.ok) {
    return { ok: false, reason: dirCheck.reason, filePath: null, realDir: null };
  }
  const filePath = path.join(dirCheck.realDir, `${pluginId}.json`);
  if (path.dirname(filePath) !== dirCheck.realDir) {
    return { ok: false, reason: 'ERR_STORAGE_PATH_ESCAPE', filePath: null, realDir: null };
  }
  let st;
  try {
    st = lstatOrNull(fsImpl, filePath);
  } catch (err) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_STAT_ERR', safeStorageErrCode(err, 'ERR_STORAGE_STAT_FAILED'));
    return { ok: false, reason: 'ERR_STORAGE_STAT_FAILED', filePath: null, realDir: null };
  }
  if (st) {
    const statReason = validateStorageFileStat(st);
    if (statReason) return { ok: false, reason: statReason, filePath: null, realDir: null };
    try {
      const realFile = fsImpl.realpathSync(filePath);
      if (!isInsideDir(dirCheck.realDir, realFile)) {
        return { ok: false, reason: 'ERR_STORAGE_PATH_ESCAPE', filePath: null, realDir: null };
      }
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_REALPATH_ERR', safeStorageErrCode(err, 'ERR_STORAGE_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_STORAGE_REALPATH_FAILED', filePath: null, realDir: null };
    }
  }
  return { ok: true, reason: null, filePath, realDir: dirCheck.realDir, exists: Boolean(st) };
}

async function resolvePluginFileAsync(storageDir, pluginId, fsp, recordDiag) {
  const argErr = validateResolvePluginFileArgs(storageDir, pluginId);
  if (argErr) return argErr;
  let dirCheck;
  try {
    dirCheck = await ensureSafeStorageDirAsync(storageDir, fsp);
  } catch (err) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_DIR_ERR', safeStorageErrCode(err, 'ERR_STORAGE_DIR_FAILED'));
    return { ok: false, reason: 'ERR_STORAGE_DIR_FAILED', filePath: null, realDir: null };
  }
  if (!dirCheck.ok) {
    return { ok: false, reason: dirCheck.reason, filePath: null, realDir: null };
  }
  const filePath = path.join(dirCheck.realDir, `${pluginId}.json`);
  if (path.dirname(filePath) !== dirCheck.realDir) {
    return { ok: false, reason: 'ERR_STORAGE_PATH_ESCAPE', filePath: null, realDir: null };
  }
  let st;
  try {
    st = await lstatSafeNoFollowAsync(filePath, fsp, { bigint: true });
  } catch (err) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_STAT_ERR', safeStorageErrCode(err, 'ERR_STORAGE_STAT_FAILED'));
    return { ok: false, reason: 'ERR_STORAGE_STAT_FAILED', filePath: null, realDir: null };
  }
  if (st) {
    const statReason = validateStorageFileStat(st);
    if (statReason) return { ok: false, reason: statReason, filePath: null, realDir: null };
    try {
      const realFile = await fsp.realpath(filePath);
      if (!isInsideDir(dirCheck.realDir, realFile)) {
        return { ok: false, reason: 'ERR_STORAGE_PATH_ESCAPE', filePath: null, realDir: null };
      }
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_REALPATH_ERR', safeStorageErrCode(err, 'ERR_STORAGE_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_STORAGE_REALPATH_FAILED', filePath: null, realDir: null };
    }
  }
  return { ok: true, reason: null, filePath, realDir: dirCheck.realDir, exists: Boolean(st) };
}

function normalizeBucketObject(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const now = Date.now();
  const out = Object.create(null);
  const keys = Object.keys(parsed);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (FORBIDDEN_KEYS.has(k)) continue;
    const rec = parsed[k];
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
    const rawExp = Object.hasOwn(rec, 'exp') ? rec.exp : null;
    const exp = typeof rawExp === 'number' && Number.isFinite(rawExp) ? rawExp : null;
    if (exp !== null && exp <= now) continue;
    if (!Object.hasOwn(rec, 'v')) continue;
    out[k] = { v: rec.v, exp };
  }
  return out;
}

function readOwnMaxBytes(opts) {
  return opts && typeof opts === 'object' && Object.hasOwn(opts, 'maxBytes') ? opts.maxBytes : DEFAULT_STORAGE_MAX_BYTES;
}

/**
 * Creates the persistent per-plugin key-value storage store with byte-budget enforcement and atomic writes.
 *
 * @param {{ storageDir?: string | null, fsImpl?: typeof import('node:fs'), recordDiag?: Function }} [options]
 * @returns {Record<string, Function>}
 */
function createPluginStorageStore(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const storageDir = Object.hasOwn(opts, 'storageDir') ? opts.storageDir : null;
  const fsImpl = Object.hasOwn(opts, 'fsImpl') && opts.fsImpl ? opts.fsImpl : fs;
  const recordDiag = Object.hasOwn(opts, 'recordDiag') && typeof opts.recordDiag === 'function' ? opts.recordDiag : () => {};

  function readBucket(pluginId, readOpts = {}) {
    const limit = clampMaxBytes(readOwnMaxBytes(readOpts));
    const resolved = resolvePluginFile(storageDir, pluginId, fsImpl, recordDiag);
    if (!resolved.ok) return { ok: false, data: null, reason: resolved.reason };
    if (!resolved.exists) return { ok: true, data: Object.create(null), reason: null };
    const readRes = readFileBoundedNoFollowSync(resolved.filePath, { maxBytes: limit, fsImpl });
    return parseReadBucketResult(readRes);
  }

  async function readBucketAsync(pluginId, readOpts = {}) {
    const fsp = resolveAsyncFsPromises(fsImpl);
    const maxBytes = readOwnMaxBytes(readOpts);
    if (!fsp) return readBucket(pluginId, { maxBytes });
    const limit = clampMaxBytes(maxBytes);
    const resolved = await resolvePluginFileAsync(storageDir, pluginId, fsp, recordDiag);
    if (!resolved.ok) return { ok: false, data: null, reason: resolved.reason };
    if (!resolved.exists) return { ok: true, data: Object.create(null), reason: null };
    const readRes = await readFileBoundedNoFollowAsync(resolved.filePath, { maxBytes: limit, fsPromises: fsp });
    return parseReadBucketResult(readRes);
  }

  function writeBucket(pluginId, rawJson, writeOpts = {}) {
    const prep = prepareWriteBucketPayload(rawJson, clampMaxBytes(readOwnMaxBytes(writeOpts)));
    if (!prep.ok) return prep.result;
    const { normalized, formattedBuf } = prep;

    const resolved = resolvePluginFile(storageDir, pluginId, fsImpl, recordDiag);
    if (!resolved.ok) {
      return { ok: false, data: null, sha256: null, reason: resolved.reason };
    }

    const tmpPath = path.join(
      resolved.realDir,
      `.${pluginId}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
    );
    const renameWithTransientRetry = () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          fsImpl.renameSync(tmpPath, resolved.filePath);
          return true;
        } catch (renErr) {
          if (attempt === 2 || !isTransientRenameError(renErr)) throw renErr;
          sleepSyncMs(20 * (attempt + 1), recordDiag);
        }
      }
      return false;
    };
    try {
      fsImpl.writeFileSync(tmpPath, formattedBuf, { mode: 0o600, flag: 'wx' });
      const renamed = renameWithTransientRetry();
      if (!renamed) {
        return { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_WRITE_FAILED' };
      }
      const sha256 = crypto.hash('sha256', formattedBuf, 'hex');
      return { ok: true, data: normalized, sha256, reason: null };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_WRITE_ERR', safeStorageErrCode(err, 'ERR_STORAGE_WRITE_FAILED'));
      try {
        fsImpl.rmSync(tmpPath, { force: true });
      } catch (rmErr) {
        if (rmErr && rmErr.code !== 'ENOENT') {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_TMP_CLEANUP_ERR', safeStorageErrCode(rmErr, 'ERR_TMP_CLEANUP_FAILED'));
        }
      }
      return { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_WRITE_FAILED' };
    }
  }

  async function writeBucketAsync(pluginId, rawJson, writeOpts = {}) {
    const fsp = resolveAsyncFsPromises(fsImpl);
    const maxBytes = readOwnMaxBytes(writeOpts);
    if (!fsp) return writeBucket(pluginId, rawJson, { maxBytes });
    const prep = prepareWriteBucketPayload(rawJson, clampMaxBytes(maxBytes));
    if (!prep.ok) return prep.result;
    const { normalized, formattedBuf } = prep;

    const resolved = await resolvePluginFileAsync(storageDir, pluginId, fsp, recordDiag);
    if (!resolved.ok) {
      return { ok: false, data: null, sha256: null, reason: resolved.reason };
    }

    const tmpPath = path.join(
      resolved.realDir,
      `.${pluginId}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
    );
    try {
      await fsp.writeFile(tmpPath, formattedBuf, { mode: 0o600, flag: 'wx' });
      await renameWithTransientRetryAsync(tmpPath, resolved.filePath, {
        fsImpl,
        retryDelaysMs: [20, 40, 80],
      });
      const sha256 = crypto.hash('sha256', formattedBuf, 'hex');
      return { ok: true, data: normalized, sha256, reason: null };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_STORAGE_WRITE_ERR', safeStorageErrCode(err, 'ERR_STORAGE_WRITE_FAILED'));
      await unlinkTempNoFollowSafeAsync(tmpPath, fsImpl);
      return { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_WRITE_FAILED' };
    }
  }

  function getStatus() {
    return Object.freeze({
      storageDir: storageDir ? path.resolve(storageDir) : null,
      persistenceMode: storageDir ? STORAGE_PERSISTENCE_MODES.HOST_FILE : STORAGE_PERSISTENCE_MODES.UNAVAILABLE,
    });
  }

  return Object.freeze({
    readBucket,
    readBucketAsync,
    writeBucket,
    writeBucketAsync,
    getStatus,
  });
}

module.exports = {
  DEFAULT_STORAGE_MAX_BYTES,
  clampMaxBytes,
  createPluginStorageStore,
};
