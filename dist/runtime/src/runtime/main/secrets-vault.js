'use strict';

const {
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  SECRETS_PERSISTENCE_MODES,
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
const { parseSafeJson } = require('../shared/safe-json');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  toBigIntStatField,
  readFileBoundedNoFollowSync,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
} = require('./fs-safety');
const {
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  validateSecretKey,
  validateSecretValue,
} = require('../../core/secrets-policy');

const DEFAULT_SECRETS_VAULT_FILENAME = 'secrets-vault.json';
const MAX_VAULT_FILE_BYTES = 2 * 1024 * 1024;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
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
      if (!PLUGIN_ID_RE.test(pid) || !entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
      const cleanEntries = Object.create(null);
      for (const [k, rec] of Object.entries(entries)) {
        if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.enc !== 'string' || !rec.enc) continue;
        cleanEntries[k] = {
          enc: rec.enc,
          byteLen: Number.isInteger(rec.byteLen) && rec.byteLen >= 0 ? rec.byteLen : 0,
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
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
  function isAvailable() {
    try {
      return Boolean(
        safeStorage &&
          typeof safeStorage.isEncryptionAvailable === 'function' &&
          safeStorage.isEncryptionAvailable() === true &&
          typeof safeStorage.encryptString === 'function' &&
          typeof safeStorage.decryptString === 'function'
      );
    } catch (_err) {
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
    } catch (_ancErr) {
      cachedVault = null;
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
    if (lstat.isSymbolicLink()) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN', data: null };
    }
    if (!lstat.isFile()) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE', data: null };
    }
    if (statNlinkExceedsOne(lstat)) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN', data: null };
    }
    if (statSizeExceedsLimit(lstat, MAX_VAULT_FILE_BYTES)) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_TOO_LARGE', data: null };
    }

    const lstatDev = toBigIntStatField(lstat.dev);
    const lstatIno = toBigIntStatField(lstat.ino);
    const lstatSize = toBigIntStatField(lstat.size);
    const lstatMtimeKey =
      typeof lstat.mtimeNs === 'bigint'
        ? `ns:${lstat.mtimeNs.toString()}`
        : Number.isFinite(lstat.mtimeMs)
          ? `ms:${lstat.mtimeMs}`
          : null;
    const lstatCtimeKey =
      typeof lstat.ctimeNs === 'bigint'
        ? `ns:${lstat.ctimeNs.toString()}`
        : Number.isFinite(lstat.ctimeMs)
          ? `ms:${lstat.ctimeMs}`
          : null;
    const canCache = lstatMtimeKey !== null && lstatSize !== null && lstatIno !== null;
    if (
      canCache &&
      cachedVault &&
      cachedVault.targetPath === resolvedTarget &&
      cachedVault.dev === lstatDev &&
      cachedVault.ino === lstatIno &&
      cachedVault.size === lstatSize &&
      cachedVault.mtimeKey === lstatMtimeKey &&
      cachedVault.ctimeKey === lstatCtimeKey
    ) {
      return {
        ok: true,
        exists: true,
        data: cloneEncryptedVaultData(cachedVault.data),
      };
    }

    let realDir;
    let realTarget;
    try {
      realDir = fsImpl.realpathSync(resolvedDir);
      realTarget = fsImpl.realpathSync(resolvedTarget);
    } catch (_err) {
      cachedVault = null;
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
    const raw = readRes.text;

    let parsed;
    try {
      parsed = parseSafeJson(raw);
    } catch (err) {
      cachedVault = null;
      const code =
        err && err.message === 'ERR_UNSAFE_JSON_PROTO_KEY'
          ? 'ERR_SECRETS_VAULT_UNSAFE_PROTO_KEY'
          : 'ERR_SECRETS_VAULT_CORRUPTED';
      return { ok: false, reason: code, data: null };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schemaVersion !== 1) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_CORRUPTED', data: null };
    }

    const plugins = Object.create(null);
    if (parsed.plugins && typeof parsed.plugins === 'object' && !Array.isArray(parsed.plugins)) {
      for (const [pid, entries] of Object.entries(parsed.plugins)) {
        if (!PLUGIN_ID_RE.test(pid) || !entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
        const cleanEntries = Object.create(null);
        for (const [k, rec] of Object.entries(entries)) {
          const kc = validateSecretKey(k);
          if (!kc.ok || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
          if (typeof rec.enc !== 'string' || !rec.enc) continue;
          cleanEntries[kc.key] = {
            enc: rec.enc,
            byteLen: Number.isInteger(rec.byteLen) && rec.byteLen >= 0 ? rec.byteLen : 0,
            updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
          };
        }
        plugins[pid] = cleanEntries;
      }
    }

    const resultData = {
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins,
    };
    if (canCache) {
      cachedVault = {
        targetPath: resolvedTarget,
        dev: lstatDev,
        ino: lstatIno,
        size: lstatSize,
        mtimeKey: lstatMtimeKey,
        ctimeKey: lstatCtimeKey,
        data: cloneEncryptedVaultData(resultData),
      };
    }

    return {
      ok: true,
      exists: true,
      data: resultData,
    };
  }

  function prepareVaultWrite(vaultObj) {
    const pathInfo = resolveConfinedVaultPath();
    if (!pathInfo.ok) {
      return { ok: false, reason: pathInfo.reason };
    }
    const { resolvedDir, resolvedTarget, fileName } = pathInfo;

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

    try {
      if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
        cachedVault = null;
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN' };
      }
      fsImpl.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
      if (hasUnsafeAncestorDirectory(resolvedTarget, { fsImpl })) {
        cachedVault = null;
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN' };
      }
      if (typeof fsImpl.chmodSync === 'function') {
        try {
          fsImpl.chmodSync(resolvedDir, 0o700);
        } catch (_dirChmodErr) {}
      }
    } catch (_err) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_WRITE_FAILED' };
    }

    let realDir;
    try {
      realDir = fsImpl.realpathSync(resolvedDir);
    } catch (_err) {
      return { ok: false, reason: 'ERR_SECRETS_VAULT_REALPATH_FAILED' };
    }

    try {
      const lstat = fsImpl.lstatSync(resolvedTarget, { bigint: true });
      if (lstat.isSymbolicLink()) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN' };
      }
      if (!lstat.isFile()) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE' };
      }
      if (statNlinkExceedsOne(lstat)) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN' };
      }
      const realTarget = fsImpl.realpathSync(resolvedTarget);
      const rel = path.relative(realDir, realTarget);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.dirname(realTarget) !== realDir) {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_PATH_ESCAPE' };
      }
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        return { ok: false, reason: 'ERR_SECRETS_VAULT_STAT_FAILED' };
      }
    }

    const finalTarget = path.join(realDir, fileName);
    const tmpPath = path.join(realDir, `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
    return { ok: true, resolvedTarget, finalTarget, tmpPath, buf, plainPlugins };
  }

  function finalizeVaultWriteSuccess(resolvedTarget, finalTarget, plainPlugins) {
    try {
      if (typeof fsImpl.chmodSync === 'function') {
        fsImpl.chmodSync(finalTarget, 0o600);
      }
    } catch (_chmodErr) {}
    try {
      const afterStat = lstatSafeNoFollow(resolvedTarget, fsImpl, { bigint: true });
      const afterDev = afterStat ? toBigIntStatField(afterStat.dev) : null;
      const afterIno = afterStat ? toBigIntStatField(afterStat.ino) : null;
      const afterSize = afterStat ? toBigIntStatField(afterStat.size) : null;
      const afterMtimeKey =
        afterStat && typeof afterStat.mtimeNs === 'bigint'
          ? `ns:${afterStat.mtimeNs.toString()}`
          : afterStat && Number.isFinite(afterStat.mtimeMs)
            ? `ms:${afterStat.mtimeMs}`
            : null;
      const afterCtimeKey =
        afterStat && typeof afterStat.ctimeNs === 'bigint'
          ? `ns:${afterStat.ctimeNs.toString()}`
          : afterStat && Number.isFinite(afterStat.ctimeMs)
            ? `ms:${afterStat.ctimeMs}`
            : null;
      if (
        afterStat &&
        !afterStat.isSymbolicLink() &&
        afterStat.isFile() &&
        !statNlinkExceedsOne(afterStat) &&
        afterMtimeKey !== null &&
        afterSize !== null &&
        afterIno !== null
      ) {
        cachedVault = {
          targetPath: resolvedTarget,
          dev: afterDev,
          ino: afterIno,
          size: afterSize,
          mtimeKey: afterMtimeKey,
          ctimeKey: afterCtimeKey,
          data: cloneEncryptedVaultData({ plugins: plainPlugins }),
        };
      } else {
        cachedVault = null;
      }
    } catch (_stAfterErr) {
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
    } catch (_err) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_WRITE_FAILED' };
    } finally {
      unlinkTempNoFollowSafe(tmpPath, fsImpl);
    }
  }

  async function writeVaultFileAtomicAsync(vaultObj) {
    const prep = prepareVaultWrite(vaultObj);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const { resolvedTarget, finalTarget, tmpPath, buf, plainPlugins } = prep;
    const customFsp = resolveAsyncFsPromises(fsImpl);
    try {
      if (customFsp && typeof customFsp.writeFile === 'function') {
        await customFsp.writeFile(tmpPath, buf, { mode: 0o600, flag: 'wx' });
      } else {
        fsImpl.writeFileSync(tmpPath, buf, { mode: 0o600, flag: 'wx' });
      }
      await renameWithTransientRetryAsync(tmpPath, finalTarget, { fsImpl, retryDelaysMs: WRITE_RETRY_DELAYS_MS });
      return finalizeVaultWriteSuccess(resolvedTarget, finalTarget, plainPlugins);
    } catch (_err) {
      cachedVault = null;
      return { ok: false, reason: 'ERR_SECRETS_VAULT_WRITE_FAILED' };
    } finally {
      await unlinkTempNoFollowSafeAsync(tmpPath, fsImpl);
    }
  }

  function validateBinding(pluginId, binding) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
    }
    if (!binding || typeof binding !== 'object') {
      return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
    }
    return {
      ok: true,
      pluginId,
      maxKeys: clampMaxKeys(binding.maxKeys),
      maxBytes: clampMaxBytes(binding.maxBytes),
      allowRead: binding.allowRead === true,
    };
  }

  function prepareSetSecret(pluginId, binding, rawKey, rawValue) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, reason: kc.reason };
    const vc = validateSecretValue(rawValue);
    if (!vc.ok) return { ok: false, reason: vc.reason };
    if (!isAvailable()) {
      return { ok: false, reason: 'ERR_SECRETS_ENCRYPTION_UNAVAILABLE' };
    }

    const loaded = readVaultFile();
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
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_ENCRYPT_FAILED', err && err.message ? err.message : String(err));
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

  function setSecret(pluginId, binding, rawKey, rawValue) {
    const prep = prepareSetSecret(pluginId, binding, rawKey, rawValue);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const writeRes = writeVaultFileAtomic(prep.vault);
    if (!writeRes.ok) {
      return { ok: false, reason: writeRes.reason };
    }
    return { ok: true, key: prep.key, persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED, updatedAt: prep.updatedAt, reason: null };
  }

  async function setSecretAsync(pluginId, binding, rawKey, rawValue) {
    const prep = prepareSetSecret(pluginId, binding, rawKey, rawValue);
    if (!prep.ok) return { ok: false, reason: prep.reason };
    const writeRes = await writeVaultFileAtomicAsync(prep.vault);
    if (!writeRes.ok) {
      return { ok: false, reason: writeRes.reason };
    }
    return { ok: true, key: prep.key, persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED, updatedAt: prep.updatedAt, reason: null };
  }

  function hasSecret(pluginId, binding, rawKey) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, exists: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, exists: false, reason: kc.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, exists: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    const exists = Boolean(bucket && Object.hasOwn(bucket, kc.key));
    return {
      ok: true,
      exists,
      persistence: isAvailable() ? SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED : SECRETS_PERSISTENCE_MODES.UNAVAILABLE,
      reason: null,
    };
  }

  function listSecretKeys(pluginId, binding) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, keys: [], reason: b.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, keys: [], reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    const keys = bucket ? Object.keys(bucket) : [];
    keys.sort((a, b) => (a < b ? -1 : Number(a > b)));
    return {
      ok: true,
      keys,
      persistence: isAvailable() ? SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED : SECRETS_PERSISTENCE_MODES.UNAVAILABLE,
      reason: null,
    };
  }

  function deleteSecret(pluginId, binding, rawKey) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, deleted: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, deleted: false, reason: kc.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, deleted: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    if (!bucket || !Object.hasOwn(bucket, kc.key)) {
      return { ok: true, deleted: false, reason: null };
    }
    delete bucket[kc.key];
    const writeRes = writeVaultFileAtomic(loaded.data);
    if (!writeRes.ok) {
      return { ok: false, deleted: false, reason: writeRes.reason };
    }
    return { ok: true, deleted: true, reason: null };
  }

  async function deleteSecretAsync(pluginId, binding, rawKey) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, deleted: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, deleted: false, reason: kc.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, deleted: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    if (!bucket || !Object.hasOwn(bucket, kc.key)) {
      return { ok: true, deleted: false, reason: null };
    }
    delete bucket[kc.key];
    const writeRes = await writeVaultFileAtomicAsync(loaded.data);
    if (!writeRes.ok) {
      return { ok: false, deleted: false, reason: writeRes.reason };
    }
    return { ok: true, deleted: true, reason: null };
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
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SECRETS_DECRYPT_FAILED', err && err.message ? err.message : String(err));
      return { ok: false, reason: 'ERR_SECRETS_DECRYPT_FAILED' };
    }
  }

  function getSecret(pluginId, binding, rawKey) {
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, exists: false, value: undefined, reason: b.reason };
    if (!b.allowRead) {
      return { ok: false, exists: false, value: undefined, reason: 'ERR_SECRETS_READ_NOT_ALLOWED' };
    }
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, exists: false, value: undefined, reason: kc.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, exists: false, value: undefined, reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    if (!bucket || !Object.hasOwn(bucket, kc.key)) {
      return { ok: true, exists: false, value: undefined, persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED, reason: null };
    }
    const dec = decryptRecord(bucket[kc.key]);
    if (!dec.ok) {
      return { ok: false, exists: true, value: undefined, reason: dec.reason };
    }
    return { ok: true, exists: true, value: dec.value, persistence: SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED, reason: null };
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
    const b = validateBinding(pluginId, binding);
    if (!b.ok) return { ok: false, reason: b.reason };
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return { ok: false, reason: kc.reason };
    const loaded = readVaultFile();
    if (!loaded.ok) return { ok: false, reason: loaded.reason };
    const bucket = loaded.data.plugins[b.pluginId];
    if (!bucket || !Object.hasOwn(bucket, kc.key)) {
      return { ok: false, reason: `ERR_SECRET_NOT_FOUND:${kc.key}` };
    }
    return decryptRecord(bucket[kc.key]);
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

  return Object.freeze({
    isAvailable,
    setSecret,
    setSecretAsync,
    hasSecret,
    listSecretKeys,
    deleteSecret,
    deleteSecretAsync,
    getSecret,
    resolveSecretForHost,
    getStatus,
  });
}

module.exports = {
  DEFAULT_SECRETS_VAULT_FILENAME,
  MAX_VAULT_FILE_BYTES,
  createSecretsVault,
};
