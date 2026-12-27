'use strict';

const {
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  SECRETS_PERSISTENCE_MODES,
  LOCK_ERROR_CODES,
} = require('../../core/domain-enums');

/**
 * Main-Process OS-Encrypted Secrets Vault backed by Electron `safeStorage` (v3.3.0 — SOLID #0).
 *
 * Security invariants:
 * 1. Fail-closed: NEVER falls back to plaintext disk persistence when OS encryption
 *    (`safeStorage.isEncryptionAvailable()`) is unavailable.
 * 2. Stores encrypted blobs strictly inside host-reserved `secrets-vault.json` (`0o600`,
 *    symlink-rejected, realpath-confined, atomic temp+rename write, 2 MiB file cap).
 * 3. Per-plugin namespace isolation + manifest quota enforcement (`maxKeys`, `maxBytes`).
 * 4. Opt-in read gating: `getSecret()` rejects with `ERR_SECRETS_READ_NOT_ALLOWED` unless
 *    `binding.allowRead === true`; host-internal `resolveSecretForHost()` serves main-process
 *    `net.fetch` `secretHeaders` injection without exposing plaintext to renderer World 998.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseSafeJson, isUnsafeProtoKeyError } = require('../shared/safe-json');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  toBigIntStatField,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
} = require('./fs-safety');
const {
  enqueueLockPathOp,
  withExclusiveFileLockSync,
  withExclusiveFileLockAsync,
} = require('../../adapters/fs-lock-atomic');
const {
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  validateSecretKey,
  validateSecretValue,
} = require('../../core/secrets-policy');
const { validatePluginId } = require('../../core/manifest-validator');

const DEFAULT_SECRETS_VAULT_FILENAME = 'secrets-vault.json';
const MAX_VAULT_FILE_BYTES = 2 * 1024 * 1024;
const WRITE_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);

function clampMaxKeys(raw) {
  if (!Number.isInteger(raw)) return DEFAULT_MAX_SECRET_KEYS;
  return Math.max(1, Math.min(MAX_SECRET_KEYS_LIMIT, raw));
}

function clampMaxBytes(raw) {
  if (!Number.isInteger(raw)) return DEFAULT_MAX_SECRET_BYTES;
  return Math.max(MIN_MAX_SECRET_BYTES, Math.min(MAX_SECRET_BYTES_LIMIT, raw));
}

/**
 * Creates a blank in-memory secrets vault document.
 *
 * @returns {{ schemaVersion: number, backend: string, plugins: Record<string, Record<string, unknown>> }}
 */
function createEmptyVault() {
  return {
    schemaVersion: 1,
    backend: 'electron-safeStorage',
    plugins: Object.create(null),
  };
}

function cloneEncryptedVaultData(data) {
  const plugins = Object.create(null);
  if (data && data.plugins && typeof data.plugins === 'object') {
    for (const [pid, entries] of Object.entries(data.plugins)) {
      if (!validatePluginId(pid).ok || !entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
      const cleanEntries = Object.create(null);
      for (const [k, rec] of Object.entries(entries)) {
        if (!rec || typeof rec !== 'object' || Array.isArray(rec) || !Object.hasOwn(rec, 'enc') || typeof rec.enc !== 'string' || !rec.enc) continue;
        const rawByteLen = Object.hasOwn(rec, 'byteLen') ? rec.byteLen : undefined;
        cleanEntries[k] = {
          enc: rec.enc,
          byteLen: Number.isInteger(rawByteLen) && rawByteLen >= 0 ? rawByteLen : 0,
          updatedAt: Object.hasOwn(rec, 'updatedAt') && typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
        };
      }
      plugins[pid] = cleanEntries;
    }
  }
  return {
    schemaVersion: 1,
    backend: 'electron-safeStorage',
    plugins,
  };
}

/**
 * Creates the per-plugin encrypted secrets vault backed by Electron `safeStorage` or an injected cipher port.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createSecretsVault({
  vaultPath = null,
  safeStorage = null,
  fsImpl = fs,
  recordDiag = () => {},
} = {}) {
  let cachedVault = null;
  const UNSUPPORTED_CHMOD_CODES = new Set(['ENOSYS', 'EOPNOTSUPP', 'EINVAL']);
  const safeErrCode = (err, fallback) => {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
    return code || fallback;
  };
  function isAvailable() {
    try {
      return Boolean(
        safeStorage &&
          typeof safeStorage.isEncryptionAvailable === 'function' &&
          safeStorage.isEncryptionAvailable() === true &&
          typeof safeStorage.encryptString === 'function' &&
          typeof safeStorage.decryptString === 'function'
      );
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_AVAILABILITY_ERR', safeErrCode(err, 'ERR_SECRETS_AVAILABILITY_FAILED'));
      return false;
    }
  }

  function resolveConfinedVaultPath() {
    if (!vaultPath || typeof vaultPath !== 'string' || !vaultPath.trim()) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_PATH_UNAVAILABLE' };
    }
    const rawTrimmed = vaultPath.trim();
    if (isUnsafePlatformPath(vaultPath) || isUnsafePlatformPath(rawTrimmed)) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_INVALID_PATH' };
    }
    const resolvedTarget = path.resolve(rawTrimmed);
    const resolvedDir = path.dirname(resolvedTarget);
    const fileName = path.basename(resolvedTarget);
    if (!fileName || fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_INVALID_PATH' };
    }
    return { ok: true, resolvedDir, resolvedTarget, fileName };
  }

  function validateVaultLstatForRead(lstat) {
    if (lstat.isSymbolicLink()) return 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN';
    if (!lstat.isFile()) return 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE';
    if (statNlinkExceedsOne(lstat)) return 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN';
    if (statSizeExceedsLimit(lstat, MAX_VAULT_FILE_BYTES)) return 'ERR_SECRETS_VAULT_TOO_LARGE';
    return null;
  }

  function extractVaultCacheMeta(lstat) {
    const dev = toBigIntStatField(lstat.dev);
    const ino = toBigIntStatField(lstat.ino);
    const size = toBigIntStatField(lstat.size);
    const mtimeKey =
      typeof lstat.mtimeNs === 'bigint'
        ? `ns:${lstat.mtimeNs.toString()}`
        : Number.isFinite(lstat.mtimeMs)
          ? `ms:${lstat.mtimeMs}`
          : null;
    const ctimeKey =
      typeof lstat.ctimeNs === 'bigint'
        ? `ns:${lstat.ctimeNs.toString()}`
        : Number.isFinite(lstat.ctimeMs)
          ? `ms:${lstat.ctimeMs}`
          : null;
    return {
      dev,
      ino,
      size,
      mtimeKey,
      ctimeKey,
      canCache: mtimeKey !== null && size !== null && ino !== null,
    };
  }

  function getCachedVaultIfMatching(resolvedTarget, meta) {
    if (
      meta.canCache &&
      cachedVault &&
      cachedVault.targetPath === resolvedTarget &&
      cachedVault.dev === meta.dev &&
      cachedVault.ino === meta.ino &&
      cachedVault.size === meta.size &&
      cachedVault.mtimeKey === meta.mtimeKey &&
      cachedVault.ctimeKey === meta.ctimeKey
    ) {
      return {
        ok: true,
        exists: true,
        data: cloneEncryptedVaultData(cachedVault.data),
      };
    }
    return null;
  }

  function parseReadResIntoVault(readRes, resolvedTarget, meta) {
    if (!readRes.ok) {
      cachedVault = null;
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
        return { ok: true, exists: false, data: createEmptyVault() };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN', data: null };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN', data: null };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE', data: null };
      }
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_TOO_LARGE', data: null };
      }
      return { ok: false, reason: 'ERR_SECRETS_VAULT_READ_FAILED', data: null };
    }

    let parsed;
    try {
      parsed = parseSafeJson(readRes.text);
    } catch (err) {
      cachedVault = null;
      const code = isUnsafeProtoKeyError(err)
        ? 'ERR_SECRETS_VAULT_UNSAFE_PROTO_KEY'
        : 'ERR_SECRETS_VAULT_CORRUPTED';
      return { ok: false, reason: code, data: null };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.hasOwn(parsed, 'schemaVersion') || parsed.schemaVersion !== 1) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_CORRUPTED', data: null };
    }

    const plugins = Object.create(null);
    if (!Object.hasOwn(parsed, 'plugins') || !parsed.plugins || typeof parsed.plugins !== 'object' || Array.isArray(parsed.plugins)) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CORRUPTED', 'ERR_SECRETS_VAULT_INVALID_PLUGINS_ROOT');
      return { ok: false, reason: 'ERR_SECRETS_VAULT_CORRUPTED', data: null };
    }
    for (const [pid, entries] of Object.entries(parsed.plugins)) {
      if (!validatePluginId(pid).ok || !entries || typeof entries !== 'object' || Array.isArray(entries)) {
        cachedVault = null;
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CORRUPTED', 'ERR_SECRETS_VAULT_INVALID_PLUGIN_ENTRY');
        return { ok: false, reason: 'ERR_SECRETS_VAULT_CORRUPTED', data: null };
      }
      const cleanEntries = Object.create(null);
      for (const [k, rec] of Object.entries(entries)) {
        const kc = validateSecretKey(k);
        if (!kc.ok || kc.key !== k || !rec || typeof rec !== 'object' || Array.isArray(rec) || !Object.hasOwn(rec, 'enc') || typeof rec.enc !== 'string' || !rec.enc) {
          cachedVault = null;
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CORRUPTED', 'ERR_SECRETS_VAULT_INVALID_SECRET_ENTRY');
          return { ok: false, reason: 'ERR_SECRETS_VAULT_CORRUPTED', data: null };
        }
        const rawByteLen = Object.hasOwn(rec, 'byteLen') ? rec.byteLen : undefined;
        cleanEntries[kc.key] = {
          enc: rec.enc,
          byteLen: Number.isInteger(rawByteLen) && rawByteLen >= 0 ? rawByteLen : 0,
          updatedAt: Object.hasOwn(rec, 'updatedAt') && typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
        };
      }
      plugins[pid] = cleanEntries;
    }

    const resultData = {
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins,
    };
    if (meta.canCache) {
      cachedVault = {
        targetPath: resolvedTarget,
        dev: meta.dev,
        ino: meta.ino,
        size: meta.size,
        mtimeKey: meta.mtimeKey,
        ctimeKey: meta.ctimeKey,
        data: cloneEncryptedVaultData(resultData),
      };
    }
    return { ok: true, exists: true, data: resultData };
  }

  function readVaultFile() {
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) {
      cachedVault = null;
      return { ok: false, reason: pathInfo.reason, data: null };
    }
    const { resolvedDir, resolvedTarget } = pathInfo;
    try {
      if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
        cachedVault = null;
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN', data: null };
      }
    } catch (ancErr) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_STAT_ERR', safeErrCode(ancErr, 'ERR_SECRETS_VAULT_STAT_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED', data: null };
    }
    let lstat;
    try {
      lstat = fsImpl.lstatSync(resolvedTarget, { bigint: true });
    } catch (err) {
      cachedVault = null;
      if (err && err.code === 'ENOENT') {
        return { ok: true, exists: false, data: createEmptyVault() };
      }
      return { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED', data: null };
    }
    const statReason = validateVaultLstatForRead(lstat);
    if (statReason) {
      cachedVault = null;
      return { ok: false, reason: statReason, data: null };
    }
    const meta = extractVaultCacheMeta(lstat);
    const hit = getCachedVaultIfMatching(resolvedTarget, meta);
    if (hit) return hit;

    let realDir;
    let realTarget;
    try {
      realDir = fsImpl.realpathSync(resolvedDir);
      realTarget = fsImpl.realpathSync(resolvedTarget);
    } catch (err) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_REALPATH_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_REALPATH_FAILED', data: null };
    }
    const rel = path.relative(realDir, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.dirname(realTarget) !== realDir) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_PATH_ESCAPE', data: null };
    }

    const readRes = readFileBoundedNoFollowSync(realTarget, {
      maxBytes: MAX_VAULT_FILE_BYTES,
      fsImpl,
      encoding: 'utf8',
    });
    return parseReadResIntoVault(readRes, resolvedTarget, meta);
  }

  async function readVaultFileAsync() {
    const fsp = resolveAsyncFsPromises(fsImpl);
    if (!fsp) return readVaultFile();
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) {
      cachedVault = null;
      return { ok: false, reason: pathInfo.reason, data: null };
    }
    const { resolvedDir, resolvedTarget } = pathInfo;
    try {
      if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) {
        cachedVault = null;
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN', data: null };
      }
    } catch (ancErr) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_STAT_ERR', safeErrCode(ancErr, 'ERR_SECRETS_VAULT_STAT_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED', data: null };
    }
    let lstat;
    try {
      lstat = await fsp.lstat(resolvedTarget, { bigint: true });
    } catch (err) {
      cachedVault = null;
      if (err && err.code === 'ENOENT') {
        return { ok: true, exists: false, data: createEmptyVault() };
      }
      return { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED', data: null };
    }
    const statReason = validateVaultLstatForRead(lstat);
    if (statReason) {
      cachedVault = null;
      return { ok: false, reason: statReason, data: null };
    }
    const meta = extractVaultCacheMeta(lstat);
    const hit = getCachedVaultIfMatching(resolvedTarget, meta);
    if (hit) return hit;

    let realDir;
    let realTarget;
    try {
      realDir = await fsp.realpath(resolvedDir);
      realTarget = await fsp.realpath(resolvedTarget);
    } catch (err) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_REALPATH_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_REALPATH_FAILED', data: null };
    }
    const rel = path.relative(realDir, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.dirname(realTarget) !== realDir) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_PATH_ESCAPE', data: null };
    }

    const readRes = await readFileBoundedNoFollowAsync(realTarget, {
      maxBytes: MAX_VAULT_FILE_BYTES,
      fsPromises: fsp,
      encoding: 'utf8',
    });
    return parseReadResIntoVault(readRes, resolvedTarget, meta);
  }

  function serializeVaultPayload(vaultObj) {
    const plainPlugins = {};
    for (const [pid, entries] of Object.entries(vaultObj.plugins || {})) {
      const entryKeys = Object.keys(entries || {});
      if (entryKeys.length === 0) continue;
      plainPlugins[pid] = {};
      for (const k of entryKeys.sort((a, b) => (a < b ? -1 : Number(a > b)))) {
        plainPlugins[pid][k] = entries[k];
      }
    }
    const serialized =
      JSON.stringify(
        {
          schemaVersion: 1,
          backend: 'electron-safeStorage',
          plugins: plainPlugins,
        },
        null,
        2
      ) + '\n';
    const buf = Buffer.from(serialized, 'utf8');
    if (buf.length > MAX_VAULT_FILE_BYTES) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_TOO_LARGE' };
    }
    return { ok: true, plainPlugins, buf };
  }

  function validateExistingTargetStatForWrite(lstat) {
    if (lstat.isSymbolicLink()) return 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN';
    if (!lstat.isFile()) return 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE';
    if (statNlinkExceedsOne(lstat)) return 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN';
    return null;
  }

  function updateCachedVaultAfterStat(resolvedTarget, afterStat, plainPlugins) {
    if (afterStat && !afterStat.isSymbolicLink() && afterStat.isFile() && !statNlinkExceedsOne(afterStat)) {
      const meta = extractVaultCacheMeta(afterStat);
      if (meta.canCache) {
        cachedVault = {
          targetPath: resolvedTarget,
          dev: meta.dev,
          ino: meta.ino,
          size: meta.size,
          mtimeKey: meta.mtimeKey,
          ctimeKey: meta.ctimeKey,
          data: cloneEncryptedVaultData({ plugins: plainPlugins }),
        };
        return;
      }
    }
    cachedVault = null;
  }

  function isRealVaultTargetConfined(realDir, realTarget) {
    const rel = path.relative(realDir, realTarget);
    return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && path.dirname(realTarget) === realDir);
  }

  function buildPreparedVaultWriteResult(resolvedTarget, realDir, fileName, buf, plainPlugins) {
    return {
      ok: true,
      resolvedTarget,
      finalTarget: path.join(realDir, fileName),
      tmpPath: path.join(realDir, `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`),
      buf,
      plainPlugins,
    };
  }

  function prepareVaultWriteInputs(vaultObj) {
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) return { ok: false, reason: pathInfo.reason };
    const payload = serializeVaultPayload(vaultObj);
    if (!payload.ok) return payload;
    return { ok: true, ...pathInfo, ...payload };
  }

  function checkRealVaultTargetConfinement(realDir, realTarget) {
    if (!isRealVaultTargetConfined(realDir, realTarget)) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_PATH_ESCAPE' };
    }
    return null;
  }

  function mapVaultStatError(err) {
    return !err || err.code !== 'ENOENT' ? { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED' } : null;
  }

  function mapVaultLockError(lockRes) {
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.SYMLINK_REJECTED) {
      return 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN';
    }
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.LOCK_BUSY) {
      return 'ERR_SECRETS_VAULT_LOCK_BUSY';
    }
    return 'ERR_SECRETS_VAULT_WRITE_FAILED';
  }

  function failVaultWrite(reason) {
    cachedVault = null;
    return { ok: false, reason };
  }

  function prepareVaultWrite(vaultObj) {
    const pre = prepareVaultWriteInputs(vaultObj);
    if (!pre.ok) return { ok: false, reason: pre.reason };
    const { resolvedDir, resolvedTarget, fileName, plainPlugins, buf } = pre;

    try {
      if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) return failVaultWrite('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      fsImpl.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
      if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) return failVaultWrite('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      if (typeof fsImpl.chmodSync === 'function') {
        try {
          fsImpl.chmodSync(resolvedDir, 0o700);
        } catch (dirChmodErr) {
          if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code)) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CHMOD_ERR', safeErrCode(dirChmodErr, 'ERR_CHMOD_FAILED'));
          }
        }
      }
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_WRITE_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_WRITE_FAILED'));
      return failVaultWrite('ERR_SECRETS_VAULT_WRITE_FAILED');
    }

    let realDir;
    try {
      realDir = fsImpl.realpathSync(resolvedDir);
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_REALPATH_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_REALPATH_FAILED' };
    }

    try {
      const lstat = fsImpl.lstatSync(resolvedTarget, { bigint: true });
      const stReason = validateExistingTargetStatForWrite(lstat);
      if (stReason) return { ok: false, reason: stReason };
      const confErr = checkRealVaultTargetConfinement(realDir, fsImpl.realpathSync(resolvedTarget));
      if (confErr) return confErr;
    } catch (err) {
      const stErr = mapVaultStatError(err);
      if (stErr) return stErr;
    }
    return buildPreparedVaultWriteResult(resolvedTarget, realDir, fileName, buf, plainPlugins);
  }

  async function prepareVaultWriteAsync(vaultObj, fsp) {
    const pre = prepareVaultWriteInputs(vaultObj);
    if (!pre.ok) return { ok: false, reason: pre.reason };
    const { resolvedDir, resolvedTarget, fileName, plainPlugins, buf } = pre;

    try {
      if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) return failVaultWrite('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      await fsp.mkdir(resolvedDir, { recursive: true, mode: 0o700 });
      if (await hasUnsafeAncestorDirectoryAsync(resolvedTarget, { fsPromises: fsp })) return failVaultWrite('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      if (typeof fsp.chmod === 'function') {
        try {
          await fsp.chmod(resolvedDir, 0o700);
        } catch (dirChmodErr) {
          if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code)) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CHMOD_ERR', safeErrCode(dirChmodErr, 'ERR_CHMOD_FAILED'));
          }
        }
      }
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_WRITE_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_WRITE_FAILED'));
      return failVaultWrite('ERR_SECRETS_VAULT_WRITE_FAILED');
    }

    let realDir;
    try {
      realDir = await fsp.realpath(resolvedDir);
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_REALPATH_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_REALPATH_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_REALPATH_FAILED' };
    }

    try {
      const lstat = await fsp.lstat(resolvedTarget, { bigint: true });
      const stReason = validateExistingTargetStatForWrite(lstat);
      if (stReason) return { ok: false, reason: stReason };
      const confErr = checkRealVaultTargetConfinement(realDir, await fsp.realpath(resolvedTarget));
      if (confErr) return confErr;
    } catch (err) {
      const stErr = mapVaultStatError(err);
      if (stErr) return stErr;
    }
    return buildPreparedVaultWriteResult(resolvedTarget, realDir, fileName, buf, plainPlugins);
  }

  function finalizeVaultWriteSuccess(resolvedTarget, finalTarget, plainPlugins) {
    try {
      if (typeof fsImpl.chmodSync === 'function') {
        fsImpl.chmodSync(finalTarget, 0o600);
      }
    } catch (chmodErr) {
      if (chmodErr && !UNSUPPORTED_CHMOD_CODES.has(chmodErr.code)) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CHMOD_ERR', safeErrCode(chmodErr, 'ERR_CHMOD_FAILED'));
      }
    }
    try {
      const afterStat = lstatSafeNoFollow(resolvedTarget, fsImpl, { bigint: true });
      updateCachedVaultAfterStat(resolvedTarget, afterStat, plainPlugins);
    } catch (stAfterErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CACHE_STAT_ERR', safeErrCode(stAfterErr, 'ERR_STAT_FAILED'));
      cachedVault = null;
    }
    return { ok: true, reason: null };
  }

  async function finalizeVaultWriteSuccessAsync(resolvedTarget, finalTarget, plainPlugins, fsp) {
    try {
      if (typeof fsp.chmod === 'function') {
        await fsp.chmod(finalTarget, 0o600);
      }
    } catch (chmodErr) {
      if (chmodErr && !UNSUPPORTED_CHMOD_CODES.has(chmodErr.code)) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CHMOD_ERR', safeErrCode(chmodErr, 'ERR_CHMOD_FAILED'));
      }
    }
    try {
      const afterStat = await lstatSafeNoFollowAsync(resolvedTarget, fsp, { bigint: true });
      updateCachedVaultAfterStat(resolvedTarget, afterStat, plainPlugins);
    } catch (stAfterErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_CACHE_STAT_ERR', safeErrCode(stAfterErr, 'ERR_STAT_FAILED'));
      cachedVault = null;
    }
    return { ok: true, reason: null };
  }

  function writeVaultFileAtomic(vaultObj) {
    const prep = prepareVaultWrite(vaultObj);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const { resolvedTarget, finalTarget, tmpPath, buf, plainPlugins } = prep;
    try {
      fsImpl.writeFileSync(tmpPath, buf, { mode: 0o600, flag: 'wx' });
      renameWithTransientRetrySync(tmpPath, finalTarget, { fsImpl, retryCount: WRITE_RETRY_DELAYS_MS.length });
      return finalizeVaultWriteSuccess(resolvedTarget, finalTarget, plainPlugins);
    } catch (err) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_WRITE_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_WRITE_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_WRITE_FAILED' };
    } finally {
      unlinkTempNoFollowSafe(tmpPath, fsImpl);
    }
  }

  async function writeVaultFileAtomicAsync(vaultObj) {
    const customFsp = resolveAsyncFsPromises(fsImpl);
    const prep = customFsp ? await prepareVaultWriteAsync(vaultObj, customFsp) : prepareVaultWrite(vaultObj);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const { resolvedTarget, finalTarget, tmpPath, buf, plainPlugins } = prep;
    try {
      if (customFsp && typeof customFsp.writeFile === 'function') {
        await customFsp.writeFile(tmpPath, buf, { mode: 0o600, flag: 'wx' });
      } else {
        fsImpl.writeFileSync(tmpPath, buf, { mode: 0o600, flag: 'wx' });
      }
      await renameWithTransientRetryAsync(tmpPath, finalTarget, { fsImpl, retryDelaysMs: WRITE_RETRY_DELAYS_MS });
      return customFsp
        ? await finalizeVaultWriteSuccessAsync(resolvedTarget, finalTarget, plainPlugins, customFsp)
        : finalizeVaultWriteSuccess(resolvedTarget, finalTarget, plainPlugins);
    } catch (err) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_WRITE_ERR', safeErrCode(err, 'ERR_SECRETS_VAULT_WRITE_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_VAULT_WRITE_FAILED' };
    } finally {
      await unlinkTempNoFollowSafeAsync(tmpPath, fsImpl);
    }
  }

  function validateBinding(pluginId, binding) {
    if (typeof pluginId !== 'string' || !validatePluginId(pluginId).ok) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
    }
    if (!binding || typeof binding !== 'object') {
      return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
    }
    return {
      ok: true,
      pluginId,
      maxKeys: clampMaxKeys(Object.hasOwn(binding, 'maxKeys') ? binding.maxKeys : undefined),
      maxBytes: clampMaxBytes(Object.hasOwn(binding, 'maxBytes') ? binding.maxBytes : undefined),
      allowRead: Object.hasOwn(binding, 'allowRead') && binding.allowRead === true,
    };
  }

  function applySetSecretOnLoadedVault(b, kc, vc, loaded) {
    if (!loaded.ok) return { ok: false, reason: loaded.reason };
    const vault = loaded.data;
    if (!vault.plugins[b.pluginId]) {
      vault.plugins[b.pluginId] = Object.create(null);
    }
    const bucket = vault.plugins[b.pluginId];
    const existingKeys = Object.keys(bucket);
    const isNewKey = !Object.hasOwn(bucket, kc.key);
    if (isNewKey && existingKeys.length >= b.maxKeys) {
      return { ok: false, reason: 'ERR_SECRETS_MAX_KEYS_EXCEEDED' };
    }

    let projectedBytes = vc.byteLength;
    for (let i = 0; i < existingKeys.length; i += 1) {
      const k = existingKeys[i];
      if (k === kc.key) continue;
      projectedBytes += Number(bucket[k] && bucket[k].byteLen) || 0;
    }
    if (projectedBytes > b.maxBytes) {
      return { ok: false, reason: 'ERR_SECRETS_QUOTA_EXCEEDED' };
    }

    let encBase64;
    try {
      const cipherBuf = safeStorage.encryptString(vc.value);
      encBase64 = Buffer.isBuffer(cipherBuf)
        ? cipherBuf.toString('base64')
        : Buffer.from(cipherBuf).toString('base64');
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_ENCRYPT_FAILED', safeErrCode(err, 'ERR_SECRETS_ENCRYPT_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_ENCRYPT_FAILED' };
    }

    const updatedAt = new Date().toISOString();
    bucket[kc.key] = {
      enc: encBase64,
      byteLen: vc.byteLength,
      updatedAt,
    };
    return { ok: true, vault, key: kc.key, updatedAt };
  }

  function validateSetSecretInputs(pluginId, binding, rawKey, rawValue) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, reason: kc.reason };
    const vc = validateSecretValue(rawValue);
    if (!vc.ok) return { ok: false, reason: vc.reason };
    if (!isAvailable()) {
      return { ok: false, reason: 'ERR_SECRETS_ENCRYPTION_UNAVAILABLE' };
    }
    return { ok: true, b, kc, vc };
  }

  function withVaultWriteLockSync(task, failBuilder) {
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) {
      cachedVault = null;
      return failBuilder(pathInfo.reason);
    }
    try {
      if (hasUnsafeAncestorDirectory(pathInfo.resolvedTarget, { fsImpl })) {
        cachedVault = null;
        return failBuilder('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      }
    } catch (ancErr) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_STAT_ERR', safeErrCode(ancErr, 'ERR_SECRETS_VAULT_STAT_FAILED'));
      return failBuilder('ERR_SECRETS_VAULT_STAT_FAILED');
    }
    if (fsImpl !== fs) {
      cachedVault = null;
      return task();
    }
    return withExclusiveFileLockSync(
      `${pathInfo.resolvedTarget}.lock`,
      () => {
        cachedVault = null;
        return task();
      },
      { onLockError: (lockRes) => failBuilder(mapVaultLockError(lockRes)) }
    );
  }

  async function withVaultWriteLockAsync(task, failBuilder) {
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) {
      cachedVault = null;
      return failBuilder(pathInfo.reason);
    }
    const customFsp = resolveAsyncFsPromises(fsImpl);
    try {
      const unsafe = customFsp
        ? await hasUnsafeAncestorDirectoryAsync(pathInfo.resolvedTarget, { fsPromises: customFsp })
        : hasUnsafeAncestorDirectory(pathInfo.resolvedTarget, { fsImpl });
      if (unsafe) {
        cachedVault = null;
        return failBuilder('ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      }
    } catch (ancErr) {
      cachedVault = null;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_VAULT_STAT_ERR', safeErrCode(ancErr, 'ERR_SECRETS_VAULT_STAT_FAILED'));
      return failBuilder('ERR_SECRETS_VAULT_STAT_FAILED');
    }
    const lockPath = `${pathInfo.resolvedTarget}.lock`;
    if (fsImpl !== fs) {
      return enqueueLockPathOp(lockPath, async () => {
        cachedVault = null;
        return task();
      });
    }
    return withExclusiveFileLockAsync(
      lockPath,
      async () => {
        cachedVault = null;
        return task();
      },
      { fsPromises: fs.promises, onLockError: (lockRes) => failBuilder(mapVaultLockError(lockRes)) }
    );
  }

  function setSecret(pluginId, binding, rawKey, rawValue) {
    const v = validateSetSecretInputs(pluginId, binding, rawKey, rawValue);
    if (!v.ok) return { ok: false, reason: v.reason };
    return withVaultWriteLockSync(
      () => {
        const prep = applySetSecretOnLoadedVault(v.b, v.kc, v.vc, readVaultFile());
        if (!prep.ok) return { ok: false, reason: prep.reason };
        const writeRes = writeVaultFileAtomic(prep.vault);
        if (!writeRes.ok) {
          return { ok: false, reason: writeRes.reason };
        }
        return {
          ok: true,
          key: prep.key,
          persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED,
          updatedAt: prep.updatedAt,
          reason: null,
        };
      },
      (reason) => ({ ok: false, reason })
    );
  }

  async function setSecretAsync(pluginId, binding, rawKey, rawValue) {
    const v = validateSetSecretInputs(pluginId, binding, rawKey, rawValue);
    if (!v.ok) return { ok: false, reason: v.reason };
    return withVaultWriteLockAsync(
      async () => {
        const prep = applySetSecretOnLoadedVault(v.b, v.kc, v.vc, await readVaultFileAsync());
        if (!prep.ok) return { ok: false, reason: prep.reason };
        const writeRes = await writeVaultFileAtomicAsync(prep.vault);
        if (!writeRes.ok) {
          return { ok: false, reason: writeRes.reason };
        }
        return {
          ok: true,
          key: prep.key,
          persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED,
          updatedAt: prep.updatedAt,
          reason: null,
        };
      },
      (reason) => ({ ok: false, reason })
    );
  }

  function validateSecretKeyRequest(pluginId, binding, rawKey, requireAllowRead = false) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, reason: b.reason };
    if (requireAllowRead && !b.allowRead) return { ok: false, reason: 'ERR_SECRETS_READ_NOT_ALLOWED' };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, reason: kc.reason };
    return { ok: true, pluginId: b.pluginId, key: kc.key };
  }

  function currentPersistenceMode() {
    return isAvailable() ? SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED : SECRETS_PERSISTENCE_MODES.UNAVAILABLE;
  }

  function formatHasSecretFromLoaded(loaded, pluginId, key) {
    if (!loaded.ok) return { ok: false, exists: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[pluginId];
    return {
      ok: true,
      exists: Boolean(bucket && Object.hasOwn(bucket, key)),
      persistence: currentPersistenceMode(),
      reason: null,
    };
  }

  function formatListKeysFromLoaded(loaded, pluginId) {
    if (!loaded.ok) return { ok: false, keys: [], reason: loaded.reason };
    const bucket = loaded.data.plugins[pluginId];
    const keys = bucket ? Object.keys(bucket).sort((a, b) => (a < b ? -1 : Number(a > b))) : [];
    return { ok: true, keys, persistence: currentPersistenceMode(), reason: null };
  }

  function prepareDeleteFromLoaded(loaded, pluginId, key) {
    if (!loaded.ok) return { done: true, result: { ok: false, deleted: false, reason: loaded.reason } };
    const bucket = loaded.data.plugins[pluginId];
    if (!bucket || !Object.hasOwn(bucket, key)) {
      return { done: true, result: { ok: true, deleted: false, reason: null } };
    }
    delete bucket[key];
    return { done: false, vault: loaded.data };
  }

  function formatDeleteWriteResult(writeRes) {
    return writeRes.ok ? { ok: true, deleted: true, reason: null } : { ok: false, deleted: false, reason: writeRes.reason };
  }

  function hasSecret(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, exists: false, reason: req.reason };
    return formatHasSecretFromLoaded(readVaultFile(), req.pluginId, req.key);
  }

  function listSecretKeys(pluginId, binding) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, keys: [], reason: b.reason };
    return formatListKeysFromLoaded(readVaultFile(), b.pluginId);
  }

  function deleteSecret(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, deleted: false, reason: req.reason };
    return withVaultWriteLockSync(
      () => {
        const prep = prepareDeleteFromLoaded(readVaultFile(), req.pluginId, req.key);
        if (prep.done) return prep.result;
        return formatDeleteWriteResult(writeVaultFileAtomic(prep.vault));
      },
      (reason) => ({ ok: false, deleted: false, reason })
    );
  }

  async function deleteSecretAsync(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, deleted: false, reason: req.reason };
    return withVaultWriteLockAsync(
      async () => {
        const prep = prepareDeleteFromLoaded(await readVaultFileAsync(), req.pluginId, req.key);
        if (prep.done) return prep.result;
        return formatDeleteWriteResult(await writeVaultFileAtomicAsync(prep.vault));
      },
      (reason) => ({ ok: false, deleted: false, reason })
    );
  }

  function decryptRecord(rec) {
    if (!isAvailable()) {
      return { ok: false, reason: 'ERR_SECRETS_ENCRYPTION_UNAVAILABLE' };
    }
    try {
      const plain = safeStorage.decryptString(Buffer.from(rec.enc, 'base64'));
      if (typeof plain !== 'string') {
        return { ok: false, reason: 'ERR_SECRETS_DECRYPT_FAILED' };
      }
      return { ok: true, value: plain };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_DECRYPT_FAILED', safeErrCode(err, 'ERR_SECRETS_DECRYPT_FAILED'));
      return { ok: false, reason: 'ERR_SECRETS_DECRYPT_FAILED' };
    }
  }

  function formatGetSecretFromLoaded(loaded, pluginId, key) {
    if (!loaded.ok) return { ok: false, exists: false, value: undefined, reason: loaded.reason };
    const bucket = loaded.data.plugins[pluginId];
    if (!bucket || !Object.hasOwn(bucket, key)) {
      return { ok: true, exists: false, value: undefined, persistence: currentPersistenceMode(), reason: null };
    }
    const dec = decryptRecord(bucket[key]);
    if (!dec.ok) return { ok: false, exists: true, value: undefined, reason: dec.reason };
    return { ok: true, exists: true, value: dec.value, persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED, reason: null };
  }

  function formatResolveSecretFromLoaded(loaded, pluginId, key) {
    if (!loaded.ok) return { ok: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[pluginId];
    if (!bucket || !Object.hasOwn(bucket, key)) {
      return { ok: false, reason: `ERR_SECRET_NOT_FOUND:${key}` };
    }
    return decryptRecord(bucket[key]);
  }

  function getSecret(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey, true);
    if (!req.ok) return { ok: false, exists: false, value: undefined, reason: req.reason };
    return formatGetSecretFromLoaded(readVaultFile(), req.pluginId, req.key);
  }

  /**
   * Main-process-only resolver for `net.fetch` `secretHeaders` injection.
   * Does NOT require `binding.allowRead === true`, keeping plaintext out of World 998.
   *
   * @param {string} pluginId
   * @param {unknown} binding
   * @param {string} rawKey
   * @returns {Record<string, unknown>}
   */
  function resolveSecretForHost(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, reason: req.reason };
    return formatResolveSecretFromLoaded(readVaultFile(), req.pluginId, req.key);
  }

  function getStatus() {
    const loaded = readVaultFile();
    return {
      available: isAvailable(),
      backend: 'electron-safeStorage',
      vaultFile: vaultPath ? path.basename(vaultPath) : null,
      pluginCount: loaded.ok && loaded.data ? Object.keys(loaded.data.plugins).length : 0,
    };
  }

  async function hasSecretAsync(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, exists: false, reason: req.reason };
    return formatHasSecretFromLoaded(await readVaultFileAsync(), req.pluginId, req.key);
  }

  async function listSecretKeysAsync(pluginId, binding) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, keys: [], reason: b.reason };
    return formatListKeysFromLoaded(await readVaultFileAsync(), b.pluginId);
  }

  async function getSecretAsync(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey, true);
    if (!req.ok) return { ok: false, exists: false, value: undefined, reason: req.reason };
    return formatGetSecretFromLoaded(await readVaultFileAsync(), req.pluginId, req.key);
  }

  async function resolveSecretForHostAsync(pluginId, binding, rawKey) {
    const req = validateSecretKeyRequest(pluginId, binding, rawKey);
    if (!req.ok) return { ok: false, reason: req.reason };
    return formatResolveSecretFromLoaded(await readVaultFileAsync(), req.pluginId, req.key);
  }

  return Object.freeze({
    isAvailable,
    setSecret,
    setSecretAsync,
    hasSecret,
    hasSecretAsync,
    listSecretKeys,
    listSecretKeysAsync,
    deleteSecret,
    deleteSecretAsync,
    getSecret,
    getSecretAsync,
    resolveSecretForHost,
    resolveSecretForHostAsync,
    getStatus,
  });
}

module.exports = {
  DEFAULT_SECRETS_VAULT_FILENAME,
  MAX_VAULT_FILE_BYTES,
  createSecretsVault,
};
