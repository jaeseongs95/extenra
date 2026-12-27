'use strict';

/**
 * Declarative Named-Scope Host Config Bridge (v2.3.0 — Option A, zero external dependencies).
 *
 * - Exposes ONLY host-profile-defined named config scopes (`cfg.configScopes`) to trusted
 *   addons whose manifest explicitly declares `configBridge.scopes`.
 * - Enforces:
 *   1. Host-side `(wcId, pluginId)` binding + `ro`/`rw` intersection (fail-closed).
 *   2. Ancestor directory symlink/junction guard (`lstatSync` up `ancestorSymlinkDepth`).
 *   3. Target symlink rejection (`lstatSync`), regular-file check, `realpathSync` confinement,
 *      and reserved host control file protection (`trust-policy.json`, `config.json`, etc.).
 *   4. Bounded single-fd reads (`maxBytes <= 262144`) + prototype-pollution-safe JSON parsing
 *      with optional raw-text recovery (`status: CONFIG_SNAPSHOT_STATUSES.CORRUPT`, `rawText`, `sha256`).
 *   5. Advisory lockfile (`openSync(..., 'wx', 0o600)` with stale recovery), optimistic
 *      concurrency CAS (`expectedSha256` -> `ERR_CONFIG_CAS_CONFLICT`), private rotating
 *      backups (`maxBackups`), temp-file `fsyncSync`, and retryable atomic `renameSync`.
 *   6. Bounded read-only `plugin-files` directory scans (`maxPlugins`, symlink-rejected).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseSafeJson, isUnsafeProtoKeyError } = require('../shared/safe-json');
const { sleepAsyncMs, isTransientLockError, normalizePathKey, normalizePathKeyAsync, sha256Hex } = require('./settings-bridge');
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
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  unlinkTempNoFollowSafeAsync,
  resolveAsyncFsPromises,
  isFilesystemCaseInsensitiveAtPath,
  isFilesystemCaseInsensitiveAtPathAsync,
} = require('./fs-safety');
const { invokePostWriteRpc, invokeLoopbackConnectRpcJson } = require('./config-post-write-rpc');
const { normalizeScopeActionSpec, executeScopeAction } = require('./config-scope-actions');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { BOUNDED_READ_FAILURE_KINDS, CONFIG_SCOPE_KINDS, ACCESS_MODES, CONFIG_SNAPSHOT_STATUSES, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');

const DEFAULT_MAX_BYTES = 262144;
const MIN_MAX_BYTES = 1024;
const MAX_MAX_BYTES = 262144;
const DEFAULT_MAX_PLUGINS = 128;
const MAX_MAX_PLUGINS = 256;
const DEFAULT_MAX_BACKUPS = 10;
const DEFAULT_ANCESTOR_SYMLINK_DEPTH = 2;
const DEFAULT_STALE_LOCK_MS = 30000;
const WRITE_RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
const ADVISORY_LOCK_RETRY_DELAYS_MS = Object.freeze([20, 40, 80, 120, 160]);
const SYNC_SLEEP_BUFFER = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;
const UNSUPPORTED_CHMOD_CODES = new Set(['ENOSYS', 'EOPNOTSUPP', 'EINVAL']);
const activeAdvisoryLockTokens = new Set();

function toClosedConfigErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

function isLockPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !(err && err.code === 'ESRCH');
  }
}

function writeFullBufferSync(fd, buf, fsImpl, shortWriteErrCode) {
  let offset = 0;
  while (offset < buf.length) {
    const written = fsImpl.writeSync(fd, buf, offset, buf.length - offset, offset);
    if (typeof written !== 'number' || !Number.isFinite(written) || written <= 0) {
      throw new Error(shortWriteErrCode);
    }
    offset += written;
  }
}

function emitConfigDiag(recordDiag, event, err, fallbackCode) {
  if (typeof recordDiag === 'function') {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, event, toClosedConfigErrCode(err, fallbackCode));
  }
}

function sleepSyncMs(delayMs, recordDiag = null) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0 || !SYNC_SLEEP_BUFFER || typeof Atomics === 'undefined' || typeof Atomics.wait !== 'function') return;
  try {
    Atomics.wait(SYNC_SLEEP_BUFFER, 0, 0, ms);
  } catch (err) {
    emitConfigDiag(recordDiag, 'CONFIG_SLEEP_ERR', err, 'ERR_SLEEP_UNSUPPORTED');
  }
}

function makeParseResult(ok, status, { data = null, rawText = null, sha256 = null, reason = null } = {}) {
  return { ok, status, data, rawText, sha256, reason };
}

function makeFileScopeSnapshot(
  scopeId,
  updatedAt,
  { ok = false, status = CONFIG_SNAPSHOT_STATUSES.ERROR, data = null, rawText = null, sha256 = null, reason = null, displayPath = null } = {}
) {
  const diagnostic =
    reason || !ok || status === CONFIG_SNAPSHOT_STATUSES.ERROR || status === CONFIG_SNAPSHOT_STATUSES.CORRUPT
      ? normalizeHostDiagnostic(reason || 'ERR_CONFIG_READ_FAILED', { fallbackCode: 'ERR_CONFIG_READ_FAILED' })
      : null;
  return {
    ok,
    scopeId,
    kind: CONFIG_SCOPE_KINDS.FILE,
    status,
    data,
    rawText,
    sha256,
    reason,
    ...(diagnostic ? { diagnostic } : {}),
    updatedAt,
    ...(displayPath ? { displayPath } : {}),
  };
}

function makePluginFilesScopeSnapshot(
  scopeId,
  updatedAt,
  { ok = false, status = CONFIG_SNAPSHOT_STATUSES.ERROR, items = [], truncated = false, reason = null, displayPath = null } = {}
) {
  const diagnostic =
    reason || !ok || status === CONFIG_SNAPSHOT_STATUSES.ERROR
      ? normalizeHostDiagnostic(reason || 'ERR_CONFIG_READ_FAILED', { fallbackCode: 'ERR_CONFIG_READ_FAILED' })
      : null;
  return {
    ok,
    scopeId,
    kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES,
    status,
    items,
    truncated,
    reason,
    ...(diagnostic ? { diagnostic } : {}),
    updatedAt,
    ...(displayPath ? { displayPath } : {}),
  };
}

function makePluginFileItem(
  pluginId,
  { status = CONFIG_SNAPSHOT_STATUSES.ERROR, data = null, rawText = null, sha256 = null, reason = null, meta = null } = {}
) {
  const diagnostic =
    reason || status === CONFIG_SNAPSHOT_STATUSES.ERROR || status === CONFIG_SNAPSHOT_STATUSES.CORRUPT
      ? normalizeHostDiagnostic(reason || 'ERR_CONFIG_READ_FAILED', { fallbackCode: 'ERR_CONFIG_READ_FAILED' })
      : null;
  return { pluginId, status, data, rawText, sha256, reason, ...(diagnostic ? { diagnostic } : {}), ...(meta ? { meta } : {}) };
}

function makeWriteFailureResult(reason, currentSnap = null) {
  return {
    ok: false,
    reason,
    diagnostic: normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_CONFIG_WRITE_FAILED' }),
    currentSha256: currentSnap ? currentSnap.sha256 : null,
    snapshot: currentSnap || null,
  };
}

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function shortenHomePath(rawPath, fsImpl = fs) {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  const candidates = [];
  for (const h of [os.homedir(), process.env.USERPROFILE, process.env.HOME]) {
    if (typeof h === 'string' && h.trim()) {
      const rh = path.resolve(h.trim());
      if (!candidates.includes(rh)) candidates.push(rh);
    }
  }
  for (const home of candidates) {
    let caseInsensitive = false;
    try {
      caseInsensitive = isFilesystemCaseInsensitiveAtPath(home, fsImpl);
    } catch (_err) {
      caseInsensitive = false;
    }
    const cmpResolved = caseInsensitive ? resolved.toLowerCase() : resolved;
    const cmpHome = caseInsensitive ? home.toLowerCase() : home;
    if (cmpResolved === cmpHome) return '~';
    const prefix = cmpHome.endsWith(path.sep) ? cmpHome : `${cmpHome}${path.sep}`;
    if (cmpResolved.startsWith(prefix)) {
      return `~/${resolved.slice(prefix.length).replace(/\\/g, '/')}`;
    }
  }
  return resolved.replace(/\\/g, '/');
}

async function shortenHomePathAsync(rawPath, fsImpl = fs) {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) return null;
  const resolved = path.resolve(trimmed);
  const candidates = [];
  for (const h of [os.homedir(), process.env.USERPROFILE, process.env.HOME]) {
    if (typeof h === 'string' && h.trim()) {
      const rh = path.resolve(h.trim());
      if (!candidates.includes(rh)) candidates.push(rh);
    }
  }
  for (const home of candidates) {
    let caseInsensitive = false;
    try {
      caseInsensitive = await isFilesystemCaseInsensitiveAtPathAsync(home, fsImpl);
    } catch (_err) {
      caseInsensitive = false;
    }
    const cmpResolved = caseInsensitive ? resolved.toLowerCase() : resolved;
    const cmpHome = caseInsensitive ? home.toLowerCase() : home;
    if (cmpResolved === cmpHome) return '~';
    const prefix = cmpHome.endsWith(path.sep) ? cmpHome : `${cmpHome}${path.sep}`;
    if (cmpResolved.startsWith(prefix)) {
      return `~/${resolved.slice(prefix.length).replace(/\\/g, '/')}`;
    }
  }
  return resolved.replace(/\\/g, '/');
}

/**
 * Asynchronously derives a display-friendly path for a config scope descriptor without blocking I/O.
 *
 * @param {Record<string, unknown>} spec
 * @param {unknown} [fsImpl]
 * @returns {Promise<string | null>}
 */
async function deriveScopeDisplayPathAsync(spec, fsImpl = fs) {
  if (!spec || typeof spec !== 'object') return null;
  const displayPath = ownProp(spec, 'displayPath');
  if (typeof displayPath === 'string' && displayPath.trim()) {
    return displayPath.trim();
  }
  const kind = ownProp(spec, 'kind');
  const filePath = ownProp(spec, 'path');
  if (kind === CONFIG_SCOPE_KINDS.FILE && typeof filePath === 'string' && filePath.trim()) {
    return shortenHomePathAsync(filePath, fsImpl);
  }
  const rootDir = ownProp(spec, 'rootDir');
  const fileName = ownProp(spec, 'fileName');
  if (
    kind === CONFIG_SCOPE_KINDS.PLUGIN_FILES &&
    typeof rootDir === 'string' &&
    rootDir.trim() &&
    typeof fileName === 'string' &&
    fileName.trim()
  ) {
    return `${await shortenHomePathAsync(rootDir, fsImpl)}/<plugin>/${fileName.trim()}`;
  }
  return null;
}

/**
 * Derives scope display path.
 *
 * @param {Record<string, unknown>} spec
 * @param {Record<string, unknown>} [fsImpl]
 * @returns {string | null}
 */
function deriveScopeDisplayPath(spec, fsImpl = fs) {
  if (!spec || typeof spec !== 'object') return null;
  const displayPath = ownProp(spec, 'displayPath');
  if (typeof displayPath === 'string' && displayPath.trim()) {
    return displayPath.trim();
  }
  const kind = ownProp(spec, 'kind');
  const filePath = ownProp(spec, 'path');
  if (kind === CONFIG_SCOPE_KINDS.FILE && typeof filePath === 'string' && filePath.trim()) {
    return shortenHomePath(filePath, fsImpl);
  }
  const rootDir = ownProp(spec, 'rootDir');
  const fileName = ownProp(spec, 'fileName');
  if (
    kind === CONFIG_SCOPE_KINDS.PLUGIN_FILES &&
    typeof rootDir === 'string' &&
    rootDir.trim() &&
    typeof fileName === 'string' &&
    fileName.trim()
  ) {
    return `${shortenHomePath(rootDir, fsImpl)}/<plugin>/${fileName.trim()}`;
  }
  return null;
}

function clampMaxBytes(raw, ceiling = MAX_MAX_BYTES) {
  const maxAllowed = Math.min(MAX_MAX_BYTES, Number.isInteger(ceiling) && ceiling >= MIN_MAX_BYTES ? ceiling : MAX_MAX_BYTES);
  if (!Number.isInteger(raw)) return Math.min(DEFAULT_MAX_BYTES, maxAllowed);
  if (raw < MIN_MAX_BYTES) return MIN_MAX_BYTES;
  if (raw > maxAllowed) return maxAllowed;
  return raw;
}

async function buildReservedSetAsync(reservedFilePaths, fsImpl = fs, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return buildReservedSet(reservedFilePaths, fsImpl, recordDiag);
  const out = new Set();
  const candidates = Array.isArray(reservedFilePaths) ? reservedFilePaths : [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || isUnsafePlatformPath(candidate)) continue;
    const resolved = path.resolve(candidate);
    out.add(await normalizePathKeyAsync(resolved, fsImpl));
    try {
      if (await lstatSafeNoFollowAsync(resolved, fsp, { bigint: true })) {
        out.add(await normalizePathKeyAsync(await fsp.realpath(resolved), fsImpl));
      }
    } catch (_err) {
      if (_err && _err.code !== 'ENOENT' && _err.code !== 'ENOTDIR') {
        emitConfigDiag(recordDiag, 'CONFIG_RESERVED_STAT_ERR', _err, 'ERR_RESERVED_STAT');
      }
    }
  }
  return out;
}

function buildReservedSet(reservedFilePaths, fsImpl = fs, recordDiag = null) {
  const out = new Set();
  const candidates = Array.isArray(reservedFilePaths) ? reservedFilePaths : [];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim() || isUnsafePlatformPath(candidate)) continue;
    const resolved = path.resolve(candidate);
    out.add(normalizePathKey(resolved, fsImpl));
    try {
      if (lstatSafeNoFollow(resolved, fsImpl)) {
        out.add(normalizePathKey(fsImpl.realpathSync(resolved), fsImpl));
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        emitConfigDiag(recordDiag, 'CONFIG_RESERVED_STAT_ERR', err, 'ERR_RESERVED_STAT');
      }
    }
  }
  return out;
}

/**
 * Checks ancestor symlinks.
 *
 * @param {string} targetPath
 * @param {number} _depth
 * @param {unknown} [fsImpl]
 * @returns {Record<string, unknown>}
 */
function checkAncestorSymlinks(targetPath, _depth, fsImpl = fs) {
  if (isUnsafePlatformPath(targetPath)) {
    return { ok: false, reason: 'ERR_CONFIG_UNSAFE_PATH' };
  }
  try {
    if (!hasUnsafeAncestorDirectory(targetPath, { fsImpl })) {
      return { ok: true, reason: null };
    }
  } catch (_err) {
    return { ok: false, reason: 'ERR_CONFIG_STAT_FAILED' };
  }
  let current = path.dirname(path.resolve(targetPath));
  for (let i = 0; i < 256; i += 1) {
    if (!current) break;
    const parent = path.dirname(current);
    try {
      const st = lstatSafeNoFollow(current, fsImpl);
      if (st) {
        if (st.isSymbolicLink()) {
          return { ok: false, reason: 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' };
        }
        if (!st.isDirectory()) {
          return { ok: false, reason: 'ERR_CONFIG_NOT_DIRECTORY' };
        }
      }
    } catch (_err) {
      return { ok: false, reason: 'ERR_CONFIG_STAT_FAILED' };
    }
    if (parent === current) break;
    current = parent;
  }
  return { ok: false, reason: 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' };
}

async function checkAncestorSymlinksAsync(targetPath, _depth, fsImpl = fs) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return checkAncestorSymlinks(targetPath, _depth, fsImpl);
  if (isUnsafePlatformPath(targetPath)) {
    return { ok: false, reason: 'ERR_CONFIG_UNSAFE_PATH' };
  }
  try {
    if (!(await hasUnsafeAncestorDirectoryAsync(targetPath, { fsPromises: fsp }))) {
      return { ok: true, reason: null };
    }
  } catch (_err) {
    return { ok: false, reason: 'ERR_CONFIG_STAT_FAILED' };
  }
  let current = path.dirname(path.resolve(targetPath));
  for (let i = 0; i < 256; i += 1) {
    if (!current) break;
    const parent = path.dirname(current);
    try {
      const st = await lstatSafeNoFollowAsync(current, fsp);
      if (st) {
        if (st.isSymbolicLink()) return { ok: false, reason: 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' };
        if (!st.isDirectory()) return { ok: false, reason: 'ERR_CONFIG_NOT_DIRECTORY' };
      }
    } catch (_err) {
      return { ok: false, reason: 'ERR_CONFIG_STAT_FAILED' };
    }
    if (parent === current) break;
    current = parent;
  }
  return { ok: false, reason: 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' };
}

const BOUNDED_KIND_TO_CONFIG_ERR = Object.freeze({
  [BOUNDED_READ_FAILURE_KINDS.SYMLINK]: 'ERR_CONFIG_SYMLINK_FORBIDDEN',
  [BOUNDED_READ_FAILURE_KINDS.HARDLINK]: 'ERR_CONFIG_HARDLINK_FORBIDDEN',
  [BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR]: 'ERR_CONFIG_NOT_REGULAR_FILE',
  [BOUNDED_READ_FAILURE_KINDS.TOO_LARGE]: 'ERR_CONFIG_FILE_TOO_LARGE',
  [BOUNDED_READ_FAILURE_KINDS.STAT_FAILED]: 'ERR_CONFIG_STAT_FAILED',
});

function mapBoundedReadResultToConfig(res) {
  if (res.ok && res.buffer) {
    return { ok: true, status: CONFIG_SNAPSHOT_STATUSES.OK, buf: res.buffer, reason: null };
  }
  if (res.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
    return { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, buf: null, reason: null };
  }
  const reason = Object.hasOwn(BOUNDED_KIND_TO_CONFIG_ERR, res.kind)
    ? BOUNDED_KIND_TO_CONFIG_ERR[res.kind]
    : 'ERR_CONFIG_READ_FAILED';
  return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason };
}

async function readRegularFileBoundedAsync(filePath, maxBytes, fsImpl = fs, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return readRegularFileBounded(filePath, maxBytes, fsImpl, recordDiag);
  const res = await readFileBoundedNoFollowAsync(filePath, { maxBytes, fsPromises: fsp });
  return mapBoundedReadResultToConfig(res);
}

function readRegularFileBounded(filePath, maxBytes, fsImpl = fs, recordDiag = null) {
  let lstat;
  try {
    lstat = fsImpl.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, buf: null, reason: null };
    }
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_STAT_FAILED' };
  }

  if (lstat.isSymbolicLink()) {
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' };
  }
  if (!lstat.isFile()) {
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_NOT_REGULAR_FILE' };
  }
  if (statNlinkExceedsOne(lstat)) {
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_HARDLINK_FORBIDDEN' };
  }
  if (statSizeExceedsLimit(lstat, maxBytes)) {
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_FILE_TOO_LARGE' };
  }

  let fd = null;
  try {
    const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
    fd = fsImpl.openSync(filePath, readFlags);
    const fstat = fsImpl.fstatSync(fd, { bigint: true });
    if (typeof fstat.isSymbolicLink === 'function' && fstat.isSymbolicLink()) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' };
    }
    if (!fstat.isFile()) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_NOT_REGULAR_FILE' };
    }
    if (statNlinkExceedsOne(fstat)) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_HARDLINK_FORBIDDEN' };
    }
    if (!hasSameFileIdentity(lstat, fstat)) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' };
    }
    if (statSizeExceedsLimit(fstat, maxBytes)) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_FILE_TOO_LARGE' };
    }
    const readBuf = Buffer.allocUnsafe(maxBytes + 1);
    let totalRead = 0;
    while (totalRead <= maxBytes) {
      const n = fsImpl.readSync(fd, readBuf, totalRead, readBuf.length - totalRead, totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead > maxBytes) {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_FILE_TOO_LARGE' };
    }
    return { ok: true, status: CONFIG_SNAPSHOT_STATUSES.OK, buf: readBuf.subarray(0, totalRead), reason: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, buf: null, reason: null };
    }
    if (err && err.code === 'ELOOP') {
      return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' };
    }
    return { ok: false, status: CONFIG_SNAPSHOT_STATUSES.ERROR, buf: null, reason: 'ERR_CONFIG_READ_FAILED' };
  } finally {
    if (fd !== null) {
      try {
        fsImpl.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          emitConfigDiag(recordDiag, 'CONFIG_READ_CLOSE_ERR', closeErr, 'ERR_CLOSE_FAILED');
        }
      }
    }
  }
}

function parseJsonObjectWithRecovery(buf, { allowRawRecovery = false } = {}) {
  const sha256 = sha256Hex(buf);
  const rawText = buf.toString('utf8');
  let parsed;
  try {
    parsed = parseSafeJson(rawText);
  } catch (err) {
    if (isUnsafeProtoKeyError(err)) {
      return makeParseResult(false, CONFIG_SNAPSHOT_STATUSES.ERROR, { sha256, reason: 'ERR_CONFIG_UNSAFE_PROTO_KEY' });
    }
    if (allowRawRecovery) {
      return makeParseResult(true, CONFIG_SNAPSHOT_STATUSES.CORRUPT, { rawText, sha256, reason: 'ERR_CONFIG_INVALID_JSON' });
    }
    return makeParseResult(false, CONFIG_SNAPSHOT_STATUSES.ERROR, { sha256, reason: 'ERR_CONFIG_INVALID_JSON' });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    if (allowRawRecovery) {
      return makeParseResult(true, CONFIG_SNAPSHOT_STATUSES.CORRUPT, { rawText, sha256, reason: 'ERR_CONFIG_MUST_BE_OBJECT' });
    }
    return makeParseResult(false, CONFIG_SNAPSHOT_STATUSES.ERROR, { sha256, reason: 'ERR_CONFIG_MUST_BE_OBJECT' });
  }

  return makeParseResult(true, CONFIG_SNAPSHOT_STATUSES.OK, { data: parsed, sha256 });
}

function validateFileScopeTarget(scopeId, hostScope, updatedAt, displayPath) {
  const targetPath = hostScope && typeof hostScope.path === 'string' ? hostScope.path.trim() : '';
  if (!targetPath) {
    return { ok: false, snapshot: makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_SCOPE_PATH_MISSING', displayPath }) };
  }
  if (isUnsafePlatformPath(targetPath)) {
    return { ok: false, snapshot: makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_UNSAFE_PATH', displayPath }) };
  }
  const resolvedTarget = path.resolve(targetPath);
  return { ok: true, resolvedTarget, resolvedParent: path.dirname(resolvedTarget) };
}

function validateFileScopeLstat(scopeId, lstat, updatedAt, displayPath) {
  if (lstat.isSymbolicLink()) return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN', displayPath });
  if (!lstat.isFile()) return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_NOT_REGULAR_FILE', displayPath });
  return null;
}

function finalizeFileScopeRead(scopeId, hostScope, readRes, updatedAt, displayPath) {
  if (!readRes.ok) return makeFileScopeSnapshot(scopeId, updatedAt, { reason: readRes.reason, displayPath });
  if (readRes.status === CONFIG_SNAPSHOT_STATUSES.MISSING) {
    return makeFileScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, displayPath });
  }
  const parsed = parseJsonObjectWithRecovery(readRes.buf, {
    allowRawRecovery: Object.hasOwn(hostScope, 'allowRawRecovery') && hostScope.allowRawRecovery === true,
  });
  return makeFileScopeSnapshot(scopeId, updatedAt, { ...parsed, displayPath });
}

/**
 * Reads file scope snapshot.
 *
 * @param {string} scopeId
 * @param {unknown} hostScope
 * @param {number} effectiveMaxBytes
 * @param {{ reservedKeys?: unknown, fsImpl?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function readFileScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const updatedAt = new Date().toISOString();
  const displayPath = deriveScopeDisplayPath(hostScope, fsImpl);
  const targetCheck = validateFileScopeTarget(scopeId, hostScope, updatedAt, displayPath);
  if (!targetCheck.ok) return targetCheck.snapshot;
  const { resolvedTarget, resolvedParent } = targetCheck;

  const ancestorCheck = checkAncestorSymlinks(resolvedTarget, ownProp(hostScope, 'ancestorSymlinkDepth'), fsImpl);
  if (!ancestorCheck.ok) return makeFileScopeSnapshot(scopeId, updatedAt, { reason: ancestorCheck.reason, displayPath });
  if (reservedKeys) {
    let targetKey;
    try {
      targetKey = normalizePathKey(resolvedTarget, fsImpl);
    } catch (_err) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
    }
    if (reservedKeys.has(targetKey)) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_RESERVED_PATH', displayPath });
    }
  }

  let lstat;
  try {
    lstat = fsImpl.lstatSync(resolvedTarget);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return makeFileScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, displayPath });
    }
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
  }
  const lstatErr = validateFileScopeLstat(scopeId, lstat, updatedAt, displayPath);
  if (lstatErr) return lstatErr;

  let realParent;
  let realTarget;
  try {
    realParent = fsImpl.realpathSync(resolvedParent);
    realTarget = fsImpl.realpathSync(resolvedTarget);
  } catch (_err) {
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_FAILED', displayPath });
  }
  if (path.dirname(realTarget) !== realParent) {
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_ESCAPE', displayPath });
  }
  if (reservedKeys) {
    let realTargetKey;
    try {
      realTargetKey = normalizePathKey(realTarget, fsImpl);
    } catch (_err) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
    }
    if (reservedKeys.has(realTargetKey)) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_RESERVED_PATH', displayPath });
    }
  }
  const readRes = readRegularFileBounded(realTarget, effectiveMaxBytes, fsImpl, recordDiag);
  return finalizeFileScopeRead(scopeId, hostScope, readRes, updatedAt, displayPath);
}

async function readFileScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return readFileScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
  const updatedAt = new Date().toISOString();
  const displayPath = await deriveScopeDisplayPathAsync(hostScope, fsImpl);
  const targetCheck = validateFileScopeTarget(scopeId, hostScope, updatedAt, displayPath);
  if (!targetCheck.ok) return targetCheck.snapshot;
  const { resolvedTarget, resolvedParent } = targetCheck;

  const ancestorCheck = await checkAncestorSymlinksAsync(resolvedTarget, hostScope.ancestorSymlinkDepth, fsImpl);
  if (!ancestorCheck.ok) return makeFileScopeSnapshot(scopeId, updatedAt, { reason: ancestorCheck.reason, displayPath });
  if (reservedKeys) {
    let targetKey;
    try {
      targetKey = await normalizePathKeyAsync(resolvedTarget, fsImpl);
    } catch (_err) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
    }
    if (reservedKeys.has(targetKey)) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_RESERVED_PATH', displayPath });
    }
  }

  let lstat;
  try {
    lstat = await fsp.lstat(resolvedTarget);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return makeFileScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, displayPath });
    }
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
  }
  const lstatErr = validateFileScopeLstat(scopeId, lstat, updatedAt, displayPath);
  if (lstatErr) return lstatErr;

  let realParent;
  let realTarget;
  try {
    realParent = await fsp.realpath(resolvedParent);
    realTarget = await fsp.realpath(resolvedTarget);
  } catch (_err) {
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_FAILED', displayPath });
  }
  if (path.dirname(realTarget) !== realParent) {
    return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_ESCAPE', displayPath });
  }
  if (reservedKeys) {
    let realTargetKey;
    try {
      realTargetKey = await normalizePathKeyAsync(realTarget, fsImpl);
    } catch (_err) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
    }
    if (reservedKeys.has(realTargetKey)) {
      return makeFileScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_RESERVED_PATH', displayPath });
    }
  }
  const readRes = await readRegularFileBoundedAsync(realTarget, effectiveMaxBytes, fsImpl, recordDiag);
  return finalizeFileScopeRead(scopeId, hostScope, readRes, updatedAt, displayPath);
}

function isSafeSingleFileName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\');
}

function extractSiblingMetaFromReadRes(readRes) {
  if (!readRes.ok || readRes.status !== CONFIG_SNAPSHOT_STATUSES.OK || !readRes.buf) return null;
  const parsed = parseSafeJson(readRes.buf.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out = {};
  if (typeof parsed.displayName === 'string' && parsed.displayName.trim()) {
    out.displayName = parsed.displayName.trim();
  } else if (typeof parsed.name === 'string' && parsed.name.trim()) {
    out.displayName = parsed.name.trim();
  }
  if (typeof parsed.version === 'string' && parsed.version.trim()) {
    out.version = parsed.version.trim();
  }
  return Object.keys(out).length > 0 ? out : null;
}

function readConfinedSiblingMeta(realPluginDir, metaFileName, reservedKeys, fsImpl, recordDiag = null) {
  if (!isSafeSingleFileName(metaFileName)) return null;
  const candidate = path.join(realPluginDir, metaFileName);
  try {
    if (reservedKeys && reservedKeys.has(normalizePathKey(candidate, fsImpl))) return null;
    const st = fsImpl.lstatSync(candidate);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 32768) return null;
    const realMeta = fsImpl.realpathSync(candidate);
    if (path.dirname(realMeta) !== realPluginDir) return null;
    return extractSiblingMetaFromReadRes(readRegularFileBounded(realMeta, 32768, fsImpl, recordDiag));
  } catch (_err) {
    if (_err && _err.code !== 'ENOENT' && _err.code !== 'ENOTDIR') {
      emitConfigDiag(recordDiag, 'CONFIG_META_READ_ERR', _err, 'ERR_META_READ');
    }
    return null;
  }
}

async function readConfinedSiblingMetaAsync(realPluginDir, metaFileName, reservedKeys, fsImpl, fsp, recordDiag = null) {
  if (!isSafeSingleFileName(metaFileName)) return null;
  const candidate = path.join(realPluginDir, metaFileName);
  try {
    if (reservedKeys && reservedKeys.has(await normalizePathKeyAsync(candidate, fsImpl))) return null;
    const st = await fsp.lstat(candidate);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 32768) return null;
    const realMeta = await fsp.realpath(candidate);
    if (path.dirname(realMeta) !== realPluginDir) return null;
    return extractSiblingMetaFromReadRes(await readRegularFileBoundedAsync(realMeta, 32768, fsImpl, recordDiag));
  } catch (_err) {
    if (_err && _err.code !== 'ENOENT' && _err.code !== 'ENOTDIR') {
      emitConfigDiag(recordDiag, 'CONFIG_META_READ_ERR', _err, 'ERR_META_READ');
    }
    return null;
  }
}

function parsePluginFilesScopeSpec(hostScope) {
  const rootDir = hostScope && typeof hostScope.rootDir === 'string' ? hostScope.rootDir.trim() : '';
  const fileName = hostScope && typeof hostScope.fileName === 'string' ? hostScope.fileName.trim() : '';
  const metaFileName = hostScope && typeof hostScope.metaFileName === 'string' ? hostScope.metaFileName.trim() : '';
  const maxPlugins =
    Number.isInteger(hostScope && hostScope.maxPlugins) && hostScope.maxPlugins > 0
      ? Math.min(hostScope.maxPlugins, MAX_MAX_PLUGINS)
      : DEFAULT_MAX_PLUGINS;
  const valid = Boolean(rootDir && isSafeSingleFileName(fileName) && !isUnsafePlatformPath(rootDir) && !isUnsafePlatformPath(fileName));
  return { valid, rootDir, fileName, metaFileName, maxPlugins };
}

function validatePluginFilesRootStat(scopeId, rootStat, updatedAt, displayPath) {
  if (rootStat.isSymbolicLink()) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN', displayPath });
  }
  if (!rootStat.isDirectory()) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_NOT_DIRECTORY', displayPath });
  }
  return null;
}

function validatePluginFileLstatReason(fileLstat) {
  if (fileLstat.isSymbolicLink()) return 'ERR_CONFIG_SYMLINK_FORBIDDEN';
  if (!fileLstat.isFile()) return 'ERR_CONFIG_NOT_REGULAR_FILE';
  return null;
}

/**
 * Reads plugin files scope snapshot.
 *
 * @param {string} scopeId
 * @param {unknown} hostScope
 * @param {number} effectiveMaxBytes
 * @param {{ reservedKeys?: unknown, fsImpl?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function readPluginFilesScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const updatedAt = new Date().toISOString();
  const displayPath = deriveScopeDisplayPath(hostScope, fsImpl);
  const spec = parsePluginFilesScopeSpec(hostScope);
  if (!spec.valid) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_SCOPE_INVALID', displayPath });
  }
  const { rootDir, fileName, metaFileName, maxPlugins } = spec;

  const resolvedRoot = path.resolve(rootDir);
  let rootStat;
  try {
    rootStat = lstatSafeNoFollow(resolvedRoot, fsImpl);
    if (!rootStat) {
      return makePluginFilesScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, displayPath });
    }
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
  }

  const rootStatErr = validatePluginFilesRootStat(scopeId, rootStat, updatedAt, displayPath);
  if (rootStatErr) return rootStatErr;

  const rootAncestorCheck = checkAncestorSymlinks(resolvedRoot, null, fsImpl);
  if (!rootAncestorCheck.ok) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: rootAncestorCheck.reason, displayPath });
  }

  let realRoot;
  try {
    realRoot = fsImpl.realpathSync(resolvedRoot);
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_FAILED', displayPath });
  }

  let names;
  try {
    names = fsImpl.readdirSync(realRoot).sort((a, b) => (a < b ? -1 : Number(a > b)));
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_READ_FAILED', displayPath });
  }

  const items = [];
  let scannedDirs = 0;
  let scannedEntries = 0;
  const maxEntries = Math.max(maxPlugins * 8, 1024);
  let truncated = false;

  for (const name of names) {
    scannedEntries += 1;
    if (scannedEntries > maxEntries) {
      truncated = true;
      break;
    }
    const candidateDir = path.join(realRoot, name);
    let dirStat;
    try {
      dirStat = fsImpl.lstatSync(candidateDir);
    } catch (statErr) {
      if (statErr && statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR') {
        items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      }
      continue;
    }
    if (dirStat.isSymbolicLink()) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' }));
      continue;
    }
    if (!dirStat.isDirectory()) continue;

    scannedDirs += 1;
    if (scannedDirs > maxPlugins) {
      truncated = true;
      break;
    }

    let realPluginDir;
    try {
      realPluginDir = fsImpl.realpathSync(candidateDir);
    } catch (_rpErr) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_FAILED' }));
      continue;
    }
    if (path.dirname(realPluginDir) !== realRoot) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_ESCAPE' }));
      continue;
    }

    const candidateFile = path.join(realPluginDir, fileName);
    try {
      if (reservedKeys && reservedKeys.has(normalizePathKey(candidateFile, fsImpl))) {
        items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_RESERVED_PATH' }));
        continue;
      }
    } catch (_err) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      continue;
    }

    let fileLstat;
    try {
      fileLstat = fsImpl.lstatSync(candidateFile);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      continue;
    }

    const fileLstatReason = validatePluginFileLstatReason(fileLstat);
    if (fileLstatReason) {
      items.push(makePluginFileItem(name, { reason: fileLstatReason }));
      continue;
    }

    let realFile;
    try {
      realFile = fsImpl.realpathSync(candidateFile);
    } catch (_err) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_FAILED' }));
      continue;
    }
    if (path.dirname(realFile) !== realPluginDir) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_ESCAPE' }));
      continue;
    }

    const readRes = readRegularFileBounded(realFile, effectiveMaxBytes, fsImpl, recordDiag);
    if (!readRes.ok) {
      items.push(makePluginFileItem(name, { reason: readRes.reason }));
      continue;
    }
    if (readRes.status === CONFIG_SNAPSHOT_STATUSES.MISSING) continue;

    const parsed = parseJsonObjectWithRecovery(readRes.buf, {
      allowRawRecovery: Object.hasOwn(hostScope, 'allowRawRecovery') && hostScope.allowRawRecovery === true,
    });
    const meta = readConfinedSiblingMeta(realPluginDir, metaFileName, reservedKeys, fsImpl, recordDiag);
    items.push(makePluginFileItem(name, { ...parsed, meta }));
  }

  return makePluginFilesScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.OK, items, truncated, displayPath });
}

/**
 * Asynchronously reads a `plugin-files` config scope snapshot using non-blocking `fs.promises` I/O.
 *
 * @param {string} scopeId
 * @param {unknown} hostScope
 * @param {number} effectiveMaxBytes
 * @param {{ reservedKeys?: unknown, fsImpl?: unknown, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function readPluginFilesScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) {
    return readPluginFilesScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
  }
  const updatedAt = new Date().toISOString();
  const displayPath = await deriveScopeDisplayPathAsync(hostScope, fsImpl);
  const spec = parsePluginFilesScopeSpec(hostScope);
  if (!spec.valid) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_SCOPE_INVALID', displayPath });
  }
  const { rootDir, fileName, metaFileName, maxPlugins } = spec;

  const resolvedRoot = path.resolve(rootDir);
  let rootStat;
  try {
    rootStat = await lstatSafeNoFollowAsync(resolvedRoot, fsp);
    if (!rootStat) {
      return makePluginFilesScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.MISSING, displayPath });
    }
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_STAT_FAILED', displayPath });
  }

  const rootStatErr = validatePluginFilesRootStat(scopeId, rootStat, updatedAt, displayPath);
  if (rootStatErr) return rootStatErr;

  const rootAncestorCheck = await checkAncestorSymlinksAsync(resolvedRoot, null, fsImpl);
  if (!rootAncestorCheck.ok) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: rootAncestorCheck.reason, displayPath });
  }

  let realRoot;
  try {
    realRoot = await fsp.realpath(resolvedRoot);
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_REALPATH_FAILED', displayPath });
  }

  let names;
  try {
    names = (await fsp.readdir(realRoot)).sort((a, b) => (a < b ? -1 : Number(a > b)));
  } catch (_err) {
    return makePluginFilesScopeSnapshot(scopeId, updatedAt, { reason: 'ERR_CONFIG_READ_FAILED', displayPath });
  }

  const items = [];
  let scannedDirs = 0;
  let scannedEntries = 0;
  const maxEntries = Math.max(maxPlugins * 8, 1024);
  let truncated = false;

  for (const name of names) {
    scannedEntries += 1;
    if (scannedEntries > maxEntries) {
      truncated = true;
      break;
    }
    const candidateDir = path.join(realRoot, name);
    let dirStat;
    try {
      dirStat = await fsp.lstat(candidateDir);
    } catch (statErr) {
      if (statErr && statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR') {
        items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      }
      continue;
    }
    if (dirStat.isSymbolicLink()) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_SYMLINK_FORBIDDEN' }));
      continue;
    }
    if (!dirStat.isDirectory()) continue;

    scannedDirs += 1;
    if (scannedDirs > maxPlugins) {
      truncated = true;
      break;
    }

    let realPluginDir;
    try {
      realPluginDir = await fsp.realpath(candidateDir);
    } catch (_rpErr) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_FAILED' }));
      continue;
    }
    if (path.dirname(realPluginDir) !== realRoot) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_ESCAPE' }));
      continue;
    }

    const candidateFile = path.join(realPluginDir, fileName);
    try {
      if (reservedKeys && reservedKeys.has(await normalizePathKeyAsync(candidateFile, fsImpl))) {
        items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_RESERVED_PATH' }));
        continue;
      }
    } catch (_err) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      continue;
    }

    let fileLstat;
    try {
      fileLstat = await fsp.lstat(candidateFile);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_STAT_FAILED' }));
      continue;
    }

    const fileLstatReason = validatePluginFileLstatReason(fileLstat);
    if (fileLstatReason) {
      items.push(makePluginFileItem(name, { reason: fileLstatReason }));
      continue;
    }

    let realFile;
    try {
      realFile = await fsp.realpath(candidateFile);
    } catch (_err) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_FAILED' }));
      continue;
    }
    if (path.dirname(realFile) !== realPluginDir) {
      items.push(makePluginFileItem(name, { reason: 'ERR_CONFIG_REALPATH_ESCAPE' }));
      continue;
    }

    const readRes = await readRegularFileBoundedAsync(realFile, effectiveMaxBytes, fsImpl, recordDiag);
    if (!readRes.ok) {
      items.push(makePluginFileItem(name, { reason: readRes.reason }));
      continue;
    }
    if (readRes.status === CONFIG_SNAPSHOT_STATUSES.MISSING) continue;

    const parsed = parseJsonObjectWithRecovery(readRes.buf, {
      allowRawRecovery: Object.hasOwn(hostScope, 'allowRawRecovery') && hostScope.allowRawRecovery === true,
    });
    const meta = await readConfinedSiblingMetaAsync(realPluginDir, metaFileName, reservedKeys, fsImpl, fsp, recordDiag);
    items.push(makePluginFileItem(name, { ...parsed, meta }));
  }

  return makePluginFilesScopeSnapshot(scopeId, updatedAt, { ok: true, status: CONFIG_SNAPSHOT_STATUSES.OK, items, truncated, displayPath });
}

function releaseOwnedAdvisoryLock(lockPath, token, ownIdentity, fsImpl, recordDiag = null) {
  let verifiedOwned = false;
  try {
    const readRes = readFileBoundedNoFollowSync(lockPath, {
      maxBytes: 4096,
      encoding: 'utf8',
      fsImpl,
    });
    if (readRes.ok && typeof readRes.text === 'string') {
      const parsed = parseSafeJson(readRes.text);
      const tokenMatches = Boolean(parsed && typeof parsed === 'object' && parsed.token === token);
      const identityMatches = !ownIdentity || !readRes.stat || hasSameFileIdentity(ownIdentity, readRes.stat);
      verifiedOwned = tokenMatches && identityMatches;
    }
  } catch (_readErr) {
    verifiedOwned = false;
  }
  if (verifiedOwned) {
    try {
      fsImpl.unlinkSync(lockPath);
    } catch (uErr) {
      if (uErr && uErr.code !== 'ENOENT') {
        emitConfigDiag(recordDiag, 'CONFIG_LOCK_UNLINK_ERR', uErr, 'ERR_LOCK_UNLINK');
      }
    }
  }
}

function isAdvisoryLockReadOwned(readRes, token, ownIdentity) {
  if (!readRes.ok || typeof readRes.text !== 'string') return false;
  const parsed = parseSafeJson(readRes.text);
  const tokenMatches = Boolean(parsed && typeof parsed === 'object' && parsed.token === token);
  const identityMatches = !ownIdentity || !readRes.stat || hasSameFileIdentity(ownIdentity, readRes.stat);
  return tokenMatches && identityMatches;
}

function extractLockFileIdentity(st) {
  const dev = st ? toBigIntStatField(st.dev) : null;
  const ino = st ? toBigIntStatField(st.ino) : null;
  return dev !== null || (ino !== null && ino !== 0n) ? { dev, ino } : null;
}

function buildAdvisoryLockMeta(token) {
  return Buffer.from(JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }) + '\n', 'utf8');
}

function classifyAdvisoryLockError(err) {
  if (isTransientLockError(err)) return { ok: false, retry: true, immediate: false, reason: 'ERR_CONFIG_LOCK_FAILED' };
  return { ok: false, retry: false, reason: 'ERR_CONFIG_LOCK_FAILED' };
}

function isAdvisoryLockStaleReclaimable(readRes, staleLockMs, recordDiag = null) {
  if (!readRes || !readRes.stat) return false;
  const st = readRes.stat;
  if (st.isSymbolicLink && st.isSymbolicLink()) return false;
  if (Date.now() - Number(st.mtimeMs || 0) <= staleLockMs) return false;
  if (readRes.ok && typeof readRes.text === 'string') {
    try {
      const parsed = parseSafeJson(readRes.text);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.token === 'string' && activeAdvisoryLockTokens.has(parsed.token)) {
          return false;
        }
        if (Number.isInteger(parsed.pid) && parsed.pid > 0 && parsed.pid !== process.pid && isLockPidAlive(parsed.pid)) {
          return false;
        }
      }
    } catch (parseErr) {
      if (parseErr && parseErr.code !== 'ERR_UNSAFE_PROTO_KEY') {
        emitConfigDiag(recordDiag, 'CONFIG_LOCK_PARSE_ERR', parseErr, 'ERR_LOCK_PARSE');
      }
    }
  }
  return true;
}

function parseAdvisoryLockToken(readRes, recordDiag = null) {
  if (!readRes || !readRes.ok || typeof readRes.text !== 'string') return null;
  try {
    const parsed = parseSafeJson(readRes.text);
    return parsed && typeof parsed === 'object' && typeof parsed.token === 'string' ? parsed.token : null;
  } catch (parseErr) {
    if (parseErr && parseErr.code !== 'ERR_UNSAFE_PROTO_KEY') {
      emitConfigDiag(recordDiag, 'CONFIG_LOCK_PARSE_ERR', parseErr, 'ERR_LOCK_PARSE');
    }
    return null;
  }
}

function isSameAdvisoryLockSnapshot(initialStat, initialToken, currentStat, currentReadRes, staleLockMs, recordDiag = null) {
  if (!currentStat || (typeof currentStat.isSymbolicLink === 'function' && currentStat.isSymbolicLink())) return false;
  if (Date.now() - Number(currentStat.mtimeMs || 0) <= staleLockMs) return false;
  if (Number(currentStat.mtimeMs) !== Number(initialStat.mtimeMs)) return false;
  const initialId = extractLockFileIdentity(initialStat);
  if (initialId && !hasSameFileIdentity(initialId, currentStat)) return false;
  const currentToken = parseAdvisoryLockToken(currentReadRes, recordDiag);
  if (initialToken !== currentToken) return false;
  return isAdvisoryLockStaleReclaimable({ ...currentReadRes, stat: currentReadRes.stat || currentStat }, staleLockMs, recordDiag);
}

function tryAcquireAdvisoryLockOnce(lockPath, staleLockMs, fsImpl, recordDiag = null) {
  try {
    const fd = fsImpl.openSync(lockPath, 'wx', 0o600);
    const token = crypto.randomBytes(16).toString('hex');
    let ownIdentity = null;
    let writeFailed = false;
    try {
      const meta = buildAdvisoryLockMeta(token);
      writeFullBufferSync(fd, meta, fsImpl, 'ERR_CONFIG_LOCK_SHORT_WRITE');
      if (typeof fsImpl.fstatSync === 'function') {
        ownIdentity = extractLockFileIdentity(fsImpl.fstatSync(fd, { bigint: true }));
      }
    } catch (_writeErr) {
      writeFailed = true;
    } finally {
      try {
        fsImpl.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          writeFailed = true;
          emitConfigDiag(recordDiag, 'CONFIG_LOCK_CLOSE_ERR', closeErr, 'ERR_LOCK_CLOSE');
        }
      }
    }
    if (writeFailed) {
      unlinkTempNoFollowSafe(lockPath, fsImpl);
      return { ok: false, retry: false, reason: 'ERR_CONFIG_LOCK_FAILED' };
    }
    activeAdvisoryLockTokens.add(token);
    let released = false;
    return {
      ok: true,
      token,
      release() {
        if (released) return;
        released = true;
        activeAdvisoryLockTokens.delete(token);
        releaseOwnedAdvisoryLock(lockPath, token, ownIdentity, fsImpl, recordDiag);
      },
    };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      try {
        const st = fsImpl.lstatSync(lockPath, { bigint: true });
        if (!st.isSymbolicLink() && Date.now() - Number(st.mtimeMs || 0) > staleLockMs) {
          const readRes = readFileBoundedNoFollowSync(lockPath, { maxBytes: 4096, encoding: 'utf8', fsImpl });
          if (isAdvisoryLockStaleReclaimable({ ...readRes, stat: readRes.stat || st }, staleLockMs, recordDiag)) {
            const initialToken = parseAdvisoryLockToken(readRes, recordDiag);
            const afterSt = fsImpl.lstatSync(lockPath, { bigint: true });
            const afterReadRes = readFileBoundedNoFollowSync(lockPath, { maxBytes: 4096, encoding: 'utf8', fsImpl });
            if (isSameAdvisoryLockSnapshot(st, initialToken, afterSt, afterReadRes, staleLockMs, recordDiag)) {
              const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
              if (typeof fsImpl.renameSync === 'function') {
                fsImpl.renameSync(lockPath, staleTmp);
                let restoreNeeded = false;
                try {
                  const movedSt = fsImpl.lstatSync(staleTmp, { bigint: true });
                  const movedReadRes = readFileBoundedNoFollowSync(staleTmp, { maxBytes: 4096, encoding: 'utf8', fsImpl });
                  restoreNeeded = !isSameAdvisoryLockSnapshot(st, initialToken, movedSt, movedReadRes, staleLockMs, recordDiag);
                } catch (verifyErr) {
                  emitConfigDiag(recordDiag, 'CONFIG_LOCK_INSPECT_ERR', verifyErr, 'ERR_LOCK_INSPECT');
                  restoreNeeded = true;
                }
                if (restoreNeeded) {
                  let restored = false;
                  try {
                    if (!lstatSafeNoFollow(lockPath, fsImpl, { bigint: true })) {
                      fsImpl.renameSync(staleTmp, lockPath);
                      restored = true;
                    }
                  } catch (restoreErr) {
                    emitConfigDiag(recordDiag, 'CONFIG_LOCK_RESTORE_ERR', restoreErr, 'ERR_LOCK_RESTORE');
                  }
                  if (!restored) {
                    try {
                      fsImpl.unlinkSync(staleTmp);
                    } catch (rmRestoredErr) {
                      if (rmRestoredErr && rmRestoredErr.code !== 'ENOENT') {
                        emitConfigDiag(recordDiag, 'CONFIG_STALE_UNLINK_ERR', rmRestoredErr, 'ERR_STALE_UNLINK');
                      }
                    }
                  }
                  return { ok: false, retry: true, immediate: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
                }
                try {
                  fsImpl.unlinkSync(staleTmp);
                } catch (rmStaleErr) {
                  if (rmStaleErr && rmStaleErr.code !== 'ENOENT') {
                    emitConfigDiag(recordDiag, 'CONFIG_STALE_UNLINK_ERR', rmStaleErr, 'ERR_STALE_UNLINK');
                  }
                }
              } else {
                fsImpl.unlinkSync(lockPath);
              }
              return { ok: false, retry: true, immediate: true, reason: 'ERR_CONFIG_LOCK_BUSY' };
            }
          }
        }
      } catch (stErr) {
        if (stErr && stErr.code !== 'ENOENT') {
          emitConfigDiag(recordDiag, 'CONFIG_LOCK_INSPECT_ERR', stErr, 'ERR_LOCK_INSPECT');
        }
      }
      return { ok: false, retry: true, immediate: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
    }
    return classifyAdvisoryLockError(err);
  }
}

function acquireAdvisoryLock(lockPath, { staleLockMs = DEFAULT_STALE_LOCK_MS, fsImpl = fs, recordDiag = null } = {}) {
  for (let attempt = 0; attempt <= ADVISORY_LOCK_RETRY_DELAYS_MS.length; attempt += 1) {
    const res = tryAcquireAdvisoryLockOnce(lockPath, staleLockMs, fsImpl, recordDiag);
    if (res.ok) return res;
    if (!res.retry) return { ok: false, reason: res.reason };
    if (res.immediate) continue;
    if (attempt < ADVISORY_LOCK_RETRY_DELAYS_MS.length) {
      sleepSyncMs(ADVISORY_LOCK_RETRY_DELAYS_MS[attempt], recordDiag);
      continue;
    }
    return { ok: false, reason: res.reason };
  }
  return { ok: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
}

async function releaseOwnedAdvisoryLockAsync(lockPath, token, ownIdentity, fsImpl, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) {
    releaseOwnedAdvisoryLock(lockPath, token, ownIdentity, fsImpl, recordDiag);
    return;
  }
  let verifiedOwned;
  try {
    const readRes = await readFileBoundedNoFollowAsync(lockPath, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp });
    verifiedOwned = isAdvisoryLockReadOwned(readRes, token, ownIdentity);
  } catch (_readErr) {
    verifiedOwned = false;
  }
  if (verifiedOwned) {
    try {
      await fsp.unlink(lockPath);
    } catch (uErr) {
      if (uErr && uErr.code !== 'ENOENT') {
        emitConfigDiag(recordDiag, 'CONFIG_LOCK_UNLINK_ERR', uErr, 'ERR_LOCK_UNLINK');
      }
    }
  }
}

async function tryAcquireAdvisoryLockOnceAsync(lockPath, staleLockMs, fsImpl, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp || typeof fsp.open !== 'function') {
    return tryAcquireAdvisoryLockOnce(lockPath, staleLockMs, fsImpl, recordDiag);
  }
  try {
    const fh = await fsp.open(lockPath, 'wx', 0o600);
    const token = crypto.randomBytes(16).toString('hex');
    let ownIdentity = null;
    let writeFailed = false;
    try {
      await fh.writeFile(buildAdvisoryLockMeta(token));
      if (typeof fh.stat === 'function') {
        ownIdentity = extractLockFileIdentity(await fh.stat({ bigint: true }));
      }
    } catch (_writeErr) {
      writeFailed = true;
    } finally {
      try {
        await fh.close();
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          writeFailed = true;
          emitConfigDiag(recordDiag, 'CONFIG_LOCK_CLOSE_ERR', closeErr, 'ERR_LOCK_CLOSE');
        }
      }
    }
    if (writeFailed) {
      await unlinkTempNoFollowSafeAsync(lockPath, fsImpl);
      return { ok: false, retry: false, reason: 'ERR_CONFIG_LOCK_FAILED' };
    }
    activeAdvisoryLockTokens.add(token);
    let released = false;
    return {
      ok: true,
      token,
      async release() {
        if (released) return;
        released = true;
        activeAdvisoryLockTokens.delete(token);
        await releaseOwnedAdvisoryLockAsync(lockPath, token, ownIdentity, fsImpl, recordDiag);
      },
    };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      try {
        const st = await fsp.lstat(lockPath, { bigint: true });
        if (!st.isSymbolicLink() && Date.now() - Number(st.mtimeMs || 0) > staleLockMs) {
          const readRes = await readFileBoundedNoFollowAsync(lockPath, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp });
          if (isAdvisoryLockStaleReclaimable({ ...readRes, stat: readRes.stat || st }, staleLockMs, recordDiag)) {
            const initialToken = parseAdvisoryLockToken(readRes, recordDiag);
            const afterSt = await fsp.lstat(lockPath, { bigint: true });
            const afterReadRes = await readFileBoundedNoFollowAsync(lockPath, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp });
            if (isSameAdvisoryLockSnapshot(st, initialToken, afterSt, afterReadRes, staleLockMs, recordDiag)) {
              const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
              if (typeof fsp.rename === 'function') {
                await fsp.rename(lockPath, staleTmp);
                let restoreNeeded = false;
                try {
                  const movedSt = await fsp.lstat(staleTmp, { bigint: true });
                  const movedReadRes = await readFileBoundedNoFollowAsync(staleTmp, { maxBytes: 4096, encoding: 'utf8', fsPromises: fsp });
                  restoreNeeded = !isSameAdvisoryLockSnapshot(st, initialToken, movedSt, movedReadRes, staleLockMs, recordDiag);
                } catch (verifyErr) {
                  emitConfigDiag(recordDiag, 'CONFIG_LOCK_INSPECT_ERR', verifyErr, 'ERR_LOCK_INSPECT');
                  restoreNeeded = true;
                }
                if (restoreNeeded) {
                  let restored = false;
                  try {
                    if (!(await lstatSafeNoFollowAsync(lockPath, fsp, { bigint: true }))) {
                      await fsp.rename(staleTmp, lockPath);
                      restored = true;
                    }
                  } catch (restoreErr) {
                    emitConfigDiag(recordDiag, 'CONFIG_LOCK_RESTORE_ERR', restoreErr, 'ERR_LOCK_RESTORE');
                  }
                  if (!restored) {
                    try {
                      await fsp.unlink(staleTmp);
                    } catch (rmRestoredErr) {
                      if (rmRestoredErr && rmRestoredErr.code !== 'ENOENT') {
                        emitConfigDiag(recordDiag, 'CONFIG_STALE_UNLINK_ERR', rmRestoredErr, 'ERR_STALE_UNLINK');
                      }
                    }
                  }
                  return { ok: false, retry: true, immediate: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
                }
                try {
                  await fsp.unlink(staleTmp);
                } catch (rmStaleErr) {
                  if (rmStaleErr && rmStaleErr.code !== 'ENOENT') {
                    emitConfigDiag(recordDiag, 'CONFIG_STALE_UNLINK_ERR', rmStaleErr, 'ERR_STALE_UNLINK');
                  }
                }
              } else {
                await fsp.unlink(lockPath);
              }
              return { ok: false, retry: true, immediate: true, reason: 'ERR_CONFIG_LOCK_BUSY' };
            }
          }
        }
      } catch (stErr) {
        if (stErr && stErr.code !== 'ENOENT') {
          emitConfigDiag(recordDiag, 'CONFIG_LOCK_INSPECT_ERR', stErr, 'ERR_LOCK_INSPECT');
        }
      }
      return { ok: false, retry: true, immediate: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
    }
    return classifyAdvisoryLockError(err);
  }
}

async function acquireAdvisoryLockAsync(lockPath, { staleLockMs = DEFAULT_STALE_LOCK_MS, fsImpl = fs, recordDiag = null } = {}) {
  for (let attempt = 0; attempt <= ADVISORY_LOCK_RETRY_DELAYS_MS.length; attempt += 1) {
    const res = await tryAcquireAdvisoryLockOnceAsync(lockPath, staleLockMs, fsImpl, recordDiag);
    if (res.ok) return res;
    if (!res.retry) return { ok: false, reason: res.reason };
    if (res.immediate) continue;
    if (attempt < ADVISORY_LOCK_RETRY_DELAYS_MS.length) {
      await sleepAsyncMs(ADVISORY_LOCK_RETRY_DELAYS_MS[attempt]);
      continue;
    }
    return { ok: false, reason: res.reason };
  }
  return { ok: false, reason: 'ERR_CONFIG_LOCK_BUSY' };
}

function writePrivateBackup(
  targetPath,
  baseName,
  backupDir,
  maxBackups,
  effectiveMaxBytes,
  fsImpl = fs,
  ancestorSymlinkDepth = DEFAULT_ANCESTOR_SYMLINK_DEPTH,
  recordDiag = null
) {
  if (!backupDir || typeof backupDir !== 'string') return { ok: true, backupFileName: null };
  const existingRead = readRegularFileBounded(targetPath, effectiveMaxBytes, fsImpl, recordDiag);
  if (!existingRead.ok) {
    return { ok: false, reason: existingRead.reason, backupFileName: null };
  }
  if (existingRead.status === CONFIG_SNAPSHOT_STATUSES.MISSING || !existingRead.buf) {
    return { ok: true, backupFileName: null };
  }

  const resolvedBackupDir = path.resolve(backupDir);
  const ancestorCheck = checkAncestorSymlinks(resolvedBackupDir, ancestorSymlinkDepth, fsImpl);
  if (!ancestorCheck.ok) {
    return {
      ok: false,
      reason:
        ancestorCheck.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
          ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
          : ancestorCheck.reason,
      backupFileName: null,
    };
  }
  try {
    const bStat = fsImpl.lstatSync(resolvedBackupDir);
    if (bStat.isSymbolicLink()) {
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN', backupFileName: null };
    }
    if (!bStat.isDirectory()) {
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY', backupFileName: null };
    }
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        try {
          fsImpl.mkdirSync(resolvedBackupDir, { recursive: true, mode: 0o700 });
        } catch (_mkErr) {
          return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
        }
        const postAnc = checkAncestorSymlinks(resolvedBackupDir, ancestorSymlinkDepth, fsImpl);
        if (!postAnc.ok) {
          return {
            ok: false,
            reason:
              postAnc.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
                ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
                : postAnc.reason,
            backupFileName: null,
          };
        }
        let postStat;
        try {
          postStat = fsImpl.lstatSync(resolvedBackupDir);
        } catch (_postStErr) {
          return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
        }
        if (postStat.isSymbolicLink()) {
          return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN', backupFileName: null };
        }
        if (!postStat.isDirectory()) {
          return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY', backupFileName: null };
        }
      } else {
        return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
      }
    }

  let realBackupDir;
  try {
    realBackupDir = fsImpl.realpathSync(resolvedBackupDir);
  } catch (_rpErr) {
    return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
  }

  const backupFileName = makeBackupFileName(baseName);
  const backupFullPath = path.join(realBackupDir, backupFileName);
  let fd = null;
  let writeFailed = false;
  try {
    fd = fsImpl.openSync(backupFullPath, 'wx', 0o600);
    writeFullBufferSync(fd, existingRead.buf, fsImpl, 'ERR_CONFIG_BACKUP_SHORT_WRITE');
    try {
      fsImpl.fsyncSync(fd);
    } catch (fsyncErr) {
      if (fsyncErr && !UNSUPPORTED_CHMOD_CODES.has(fsyncErr.code) && fsyncErr.code !== 'EROFS') {
        throw fsyncErr;
      }
    }
  } catch (wErr) {
    emitConfigDiag(recordDiag, 'CONFIG_BACKUP_WRITE_ERR', wErr, 'ERR_CONFIG_BACKUP_FAILED');
    writeFailed = true;
  } finally {
    if (fd !== null) {
      try {
        fsImpl.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          writeFailed = true;
          emitConfigDiag(recordDiag, 'CONFIG_BACKUP_CLOSE_ERR', closeErr, 'ERR_CLOSE_FAILED');
        }
      }
    }
  }
  if (writeFailed) {
    if (fd !== null) {
      unlinkTempNoFollowSafe(backupFullPath, fsImpl);
    }
    return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
  }

  // Rotate older backups beyond maxBackups
  try {
    const staleBaks = selectStaleBackupFiles(fsImpl.readdirSync(realBackupDir), baseName, maxBackups);
    for (let i = 0; i < staleBaks.length; i += 1) {
      const stalePath = path.join(realBackupDir, staleBaks[i]);
      try {
        const st = fsImpl.lstatSync(stalePath);
        if (!st.isSymbolicLink() && st.isFile()) {
          fsImpl.unlinkSync(stalePath);
        }
      } catch (delErr) {
        if (!delErr || delErr.code !== 'ENOENT') {
          emitConfigDiag(recordDiag, 'CONFIG_BACKUP_UNLINK_ERR', delErr, 'ERR_UNLINK_FAILED');
        }
      }
    }
  } catch (rotErr) {
    emitConfigDiag(recordDiag, 'CONFIG_BACKUP_ROTATE_ERR', rotErr, 'ERR_ROTATE_FAILED');
  }

  return { ok: true, backupFileName };
}

function makeBackupFileName(baseName) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${baseName}.${stamp}.${crypto.randomBytes(4).toString('hex')}.bak`;
}

const BACKUP_SUFFIX_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.[a-f0-9]{8}\.bak$/;

function isBackupFileForBase(fileName, baseName) {
  if (typeof fileName !== 'string' || typeof baseName !== 'string' || !baseName) return false;
  const prefix = `${baseName}.`;
  if (!fileName.startsWith(prefix)) return false;
  return BACKUP_SUFFIX_RE.test(fileName.slice(prefix.length));
}

function selectStaleBackupFiles(entries, baseName, maxBackups) {
  const keepCount = Number.isInteger(maxBackups) && maxBackups > 0 ? Math.min(maxBackups, 100) : DEFAULT_MAX_BACKUPS;
  const allBaks = entries
    .filter((n) => isBackupFileForBase(n, baseName))
    .sort((a, b) => (a < b ? -1 : Number(a > b)))
    .reverse();
  return allBaks.slice(keepCount);
}

function validateConfigScopeWriteInput(hostScope, effectiveMaxBytes, rawJson) {
  const targetPath = hostScope && typeof hostScope.path === 'string' ? hostScope.path.trim() : '';
  if (!targetPath) return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_PATH_MISSING') };
  if (isUnsafePlatformPath(targetPath)) return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_UNSAFE_PATH') };
  if (hostScope.backupDir && typeof hostScope.backupDir === 'string' && isUnsafePlatformPath(hostScope.backupDir)) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_UNSAFE_PATH') };
  }
  if (typeof rawJson !== 'string') return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_INVALID_JSON') };
  if (Buffer.byteLength(rawJson, 'utf8') > effectiveMaxBytes) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_FILE_TOO_LARGE') };
  }
  let parsed;
  try {
    parsed = parseSafeJson(rawJson);
  } catch (err) {
    const code = isUnsafeProtoKeyError(err) ? 'ERR_CONFIG_UNSAFE_PROTO_KEY' : 'ERR_CONFIG_INVALID_JSON';
    return { ok: false, result: makeWriteFailureResult(code) };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_MUST_BE_OBJECT') };
  }
  const formattedBuf = Buffer.from(JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  if (formattedBuf.length > effectiveMaxBytes) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_FILE_TOO_LARGE') };
  }
  const resolvedTarget = path.resolve(targetPath);
  return {
    ok: true,
    parsed,
    formattedBuf,
    resolvedTarget,
    resolvedParent: path.dirname(resolvedTarget),
    baseName: path.basename(resolvedTarget),
  };
}

function buildPreparedConfigScopePlan(parsed, formattedBuf, baseName, realParent) {
  return {
    ok: true,
    parsed,
    formattedBuf,
    baseName,
    finalTarget: path.join(realParent, baseName),
    lockPath: path.join(realParent, `.${baseName}.addon-host.lock`),
    tmpPath: path.join(realParent, `.${baseName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`),
  };
}

async function writePrivateBackupAsync(
  targetPath,
  baseName,
  backupDir,
  maxBackups,
  effectiveMaxBytes,
  fsImpl = fs,
  ancestorSymlinkDepth = DEFAULT_ANCESTOR_SYMLINK_DEPTH,
  recordDiag = null
) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) {
    return writePrivateBackup(targetPath, baseName, backupDir, maxBackups, effectiveMaxBytes, fsImpl, ancestorSymlinkDepth, recordDiag);
  }
  if (!backupDir || typeof backupDir !== 'string') return { ok: true, backupFileName: null };
  const existingRead = await readRegularFileBoundedAsync(targetPath, effectiveMaxBytes, fsImpl, recordDiag);
  if (!existingRead.ok) return { ok: false, reason: existingRead.reason, backupFileName: null };
  if (existingRead.status === CONFIG_SNAPSHOT_STATUSES.MISSING || !existingRead.buf) {
    return { ok: true, backupFileName: null };
  }
  const resolvedBackupDir = path.resolve(backupDir);
  const ancestorCheck = await checkAncestorSymlinksAsync(resolvedBackupDir, ancestorSymlinkDepth, fsImpl);
  if (!ancestorCheck.ok) {
    return {
      ok: false,
      reason: ancestorCheck.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN' : ancestorCheck.reason,
      backupFileName: null,
    };
  }
  try {
    const bStat = await fsp.lstat(resolvedBackupDir);
    if (bStat.isSymbolicLink()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN', backupFileName: null };
    if (!bStat.isDirectory()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY', backupFileName: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      try {
        await fsp.mkdir(resolvedBackupDir, { recursive: true, mode: 0o700 });
      } catch (_mkErr) {
        return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
      }
      const postAnc = await checkAncestorSymlinksAsync(resolvedBackupDir, ancestorSymlinkDepth, fsImpl);
      if (!postAnc.ok) {
        return {
          ok: false,
          reason: postAnc.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN' : postAnc.reason,
          backupFileName: null,
        };
      }
      let postStat;
      try {
        postStat = await fsp.lstat(resolvedBackupDir);
      } catch (_postStErr) {
        return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
      }
      if (postStat.isSymbolicLink()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN', backupFileName: null };
      if (!postStat.isDirectory()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY', backupFileName: null };
    } else {
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
    }
  }
  let realBackupDir;
  try {
    realBackupDir = await fsp.realpath(resolvedBackupDir);
  } catch (_rpErr) {
    return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
  }
  const backupFileName = makeBackupFileName(baseName);
  const backupFullPath = path.join(realBackupDir, backupFileName);
  let fh = null;
  let writeFailed = false;
  try {
    fh = await fsp.open(backupFullPath, 'wx', 0o600);
    await fh.writeFile(existingRead.buf);
    if (typeof fh.sync === 'function') {
      try {
        await fh.sync();
      } catch (fsyncErr) {
        if (fsyncErr && !UNSUPPORTED_CHMOD_CODES.has(fsyncErr.code) && fsyncErr.code !== 'EROFS') {
          throw fsyncErr;
        }
      }
    }
  } catch (wErr) {
    emitConfigDiag(recordDiag, 'CONFIG_BACKUP_WRITE_ERR', wErr, 'ERR_CONFIG_BACKUP_FAILED');
    writeFailed = true;
  } finally {
    if (fh !== null) {
      try {
        await fh.close();
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          writeFailed = true;
          emitConfigDiag(recordDiag, 'CONFIG_BACKUP_CLOSE_ERR', closeErr, 'ERR_CLOSE_FAILED');
        }
      }
    }
  }
  if (writeFailed) {
    if (fh !== null) {
      await unlinkTempNoFollowSafeAsync(backupFullPath, fsImpl);
    }
    return { ok: false, reason: 'ERR_CONFIG_BACKUP_FAILED', backupFileName: null };
  }
  try {
    const staleBaks = selectStaleBackupFiles(await fsp.readdir(realBackupDir), baseName, maxBackups);
    for (let i = 0; i < staleBaks.length; i += 1) {
      const stalePath = path.join(realBackupDir, staleBaks[i]);
      try {
        const st = await fsp.lstat(stalePath);
        if (!st.isSymbolicLink() && st.isFile()) {
          await fsp.unlink(stalePath);
        }
      } catch (delErr) {
        if (!delErr || delErr.code !== 'ENOENT') {
          emitConfigDiag(recordDiag, 'CONFIG_BACKUP_UNLINK_ERR', delErr, 'ERR_UNLINK_FAILED');
        }
      }
    }
  } catch (rotErr) {
    emitConfigDiag(recordDiag, 'CONFIG_BACKUP_ROTATE_ERR', rotErr, 'ERR_ROTATE_FAILED');
  }
  return { ok: true, backupFileName };
}

async function prepareConfigScopeWriteAsync(hostScope, effectiveMaxBytes, rawJson, { reservedKeys, fsImpl = fs, recordDiag = null } = {}) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (!fsp) return prepareConfigScopeWrite(hostScope, effectiveMaxBytes, rawJson, { reservedKeys, fsImpl, recordDiag });
  const checked = validateConfigScopeWriteInput(hostScope, effectiveMaxBytes, rawJson);
  if (!checked.ok) return checked;
  const { parsed, formattedBuf, resolvedTarget, resolvedParent, baseName } = checked;
  if (reservedKeys) {
    let targetKey;
    try {
      targetKey = await normalizePathKeyAsync(resolvedTarget, fsImpl);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    if (reservedKeys.has(targetKey)) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_RESERVED_PATH') };
    }
  }
  const preAncestor = await checkAncestorSymlinksAsync(resolvedTarget, hostScope.ancestorSymlinkDepth, fsImpl);
  if (!preAncestor.ok) return { ok: false, result: makeWriteFailureResult(preAncestor.reason) };
  try {
    await fsp.mkdir(resolvedParent, { recursive: true, mode: 0o700 });
    if (typeof fsp.chmod === 'function') {
      try {
        await fsp.chmod(resolvedParent, 0o700);
      } catch (dirChmodErr) {
        if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code)) {
          emitConfigDiag(recordDiag, 'CONFIG_DIR_CHMOD_ERR', dirChmodErr, 'ERR_CHMOD_FAILED');
        }
      }
    }
  } catch (_mkErr) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_WRITE_FAILED') };
  }
  const postAncestor = await checkAncestorSymlinksAsync(resolvedTarget, hostScope.ancestorSymlinkDepth, fsImpl);
  if (!postAncestor.ok) return { ok: false, result: makeWriteFailureResult(postAncestor.reason) };
  let realParent;
  try {
    realParent = await fsp.realpath(resolvedParent);
  } catch (_rpErr) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_REALPATH_FAILED') };
  }
  const plan = buildPreparedConfigScopePlan(parsed, formattedBuf, baseName, realParent);
  if (reservedKeys) {
    let finalTargetKey;
    try {
      finalTargetKey = await normalizePathKeyAsync(plan.finalTarget, fsImpl);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    if (reservedKeys.has(finalTargetKey)) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_RESERVED_PATH') };
    }
  }
  return plan;
}

function prepareConfigScopeWrite(hostScope, effectiveMaxBytes, rawJson, { reservedKeys, fsImpl = fs, recordDiag = null } = {}) {
  const checked = validateConfigScopeWriteInput(hostScope, effectiveMaxBytes, rawJson);
  if (!checked.ok) return checked;
  const { parsed, formattedBuf, resolvedTarget, resolvedParent, baseName } = checked;
  if (reservedKeys) {
    let targetKey;
    try {
      targetKey = normalizePathKey(resolvedTarget, fsImpl);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    if (reservedKeys.has(targetKey)) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_RESERVED_PATH') };
    }
  }

  const preAncestor = checkAncestorSymlinks(resolvedTarget, hostScope.ancestorSymlinkDepth, fsImpl);
  if (!preAncestor.ok) return { ok: false, result: makeWriteFailureResult(preAncestor.reason) };

  try {
    fsImpl.mkdirSync(resolvedParent, { recursive: true, mode: 0o700 });
    if (typeof fsImpl.chmodSync === 'function') {
      try {
        fsImpl.chmodSync(resolvedParent, 0o700);
      } catch (dirChmodErr) {
        if (dirChmodErr && !UNSUPPORTED_CHMOD_CODES.has(dirChmodErr.code)) {
          emitConfigDiag(recordDiag, 'CONFIG_DIR_CHMOD_ERR', dirChmodErr, 'ERR_CHMOD_FAILED');
        }
      }
    }
  } catch (_mkErr) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_WRITE_FAILED') };
  }

  const postAncestor = checkAncestorSymlinks(resolvedTarget, hostScope.ancestorSymlinkDepth, fsImpl);
  if (!postAncestor.ok) return { ok: false, result: makeWriteFailureResult(postAncestor.reason) };

  let realParent;
  try {
    realParent = fsImpl.realpathSync(resolvedParent);
  } catch (_rpErr) {
    return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_REALPATH_FAILED') };
  }

  const plan = buildPreparedConfigScopePlan(parsed, formattedBuf, baseName, realParent);
  if (reservedKeys) {
    let finalTargetKey;
    try {
      finalTargetKey = normalizePathKey(plan.finalTarget, fsImpl);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    if (reservedKeys.has(finalTargetKey)) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_RESERVED_PATH') };
    }
  }
  return plan;
}

function stageConfigWriteInsideLock(scopeId, hostScope, effectiveMaxBytes, prep, opts, { reservedKeys, fsImpl, recordDiag = null }) {
  const currentSnap = readFileScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
  const casErr = validateStageCasExpectation(currentSnap, opts);
  if (casErr) return casErr;

  const backupRes = writePrivateBackup(
    prep.finalTarget,
    prep.baseName,
    hostScope.backupDir || null,
    hostScope.maxBackups,
    effectiveMaxBytes,
    fsImpl,
    hostScope.ancestorSymlinkDepth,
    recordDiag
  );
  if (!backupRes.ok) {
    return { ok: false, currentSnap, result: makeWriteFailureResult(backupRes.reason || 'ERR_CONFIG_BACKUP_FAILED', currentSnap) };
  }

  writeTempConfigBufferSync(prep.tmpPath, prep.formattedBuf, fsImpl, recordDiag);
  return { ok: true, currentSnap, backupFileName: backupRes.backupFileName };
}

function validateStageCasExpectation(currentSnap, opts) {
  if (currentSnap.status === CONFIG_SNAPSHOT_STATUSES.ERROR) {
    return { ok: false, currentSnap, result: makeWriteFailureResult(currentSnap.reason || 'ERR_CONFIG_READ_FAILED', currentSnap) };
  }
  const hasExpected =
    opts && typeof opts === 'object' && Object.hasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined;
  if (hasExpected) {
    const expected = opts.expectedSha256;
    if (expected !== null && typeof expected !== 'string') {
      return { ok: false, currentSnap, result: makeWriteFailureResult('ERR_INVALID_EXPECTED_SHA256', currentSnap) };
    }
    if ((currentSnap.sha256 || null) !== expected) {
      return { ok: false, currentSnap, result: makeWriteFailureResult('ERR_CONFIG_CAS_CONFLICT', currentSnap) };
    }
  }
  return null;
}

function writeTempConfigBufferSync(tmpPath, formattedBuf, fsImpl, recordDiag = null) {
  let tmpFd = null;
  let primaryErr = null;
  let closeErr = null;
  try {
    tmpFd = fsImpl.openSync(tmpPath, 'wx', 0o600);
    writeFullBufferSync(tmpFd, formattedBuf, fsImpl, 'ERR_CONFIG_SHORT_WRITE');
    if (typeof fsImpl.fsyncSync === 'function') {
      try {
        fsImpl.fsyncSync(tmpFd);
      } catch (fsyncErr) {
        if (fsyncErr && !UNSUPPORTED_CHMOD_CODES.has(fsyncErr.code) && fsyncErr.code !== 'EROFS') {
          throw fsyncErr;
        }
      }
    }
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    if (tmpFd !== null) {
      try {
        fsImpl.closeSync(tmpFd);
      } catch (err) {
        if (err && err.code !== 'EBADF') {
          closeErr = err;
          emitConfigDiag(recordDiag, 'CONFIG_TMP_CLOSE_ERR', err, 'ERR_CLOSE_FAILED');
        }
      }
    }
  }
  if (!primaryErr && closeErr) {
    throw closeErr;
  }
}

function formatConfigWriteSuccessPayload(scopeId, prep, backupFileName, displayPath) {
  const updatedAt = new Date().toISOString();
  const newSha = sha256Hex(prep.formattedBuf);
  return {
    ok: true,
    reason: null,
    backupFileName,
    currentSha256: newSha,
    snapshot: makeFileScopeSnapshot(scopeId, updatedAt, {
      ok: true,
      status: CONFIG_SNAPSHOT_STATUSES.OK,
      data: prep.parsed,
      sha256: newSha,
      displayPath,
    }),
  };
}

function buildConfigWriteSuccess(scopeId, hostScope, prep, backupFileName, fsImpl = fs) {
  return formatConfigWriteSuccessPayload(scopeId, prep, backupFileName, deriveScopeDisplayPath(hostScope, fsImpl));
}

/**
 * Writes file scope snapshot.
 *
 * @param {string} scopeId
 * @param {unknown} hostScope
 * @param {number} effectiveMaxBytes
 * @param {string} rawJson
 * @param {Record<string, unknown>} [opts]
 * @param {{ reservedKeys?: unknown, fsImpl?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function writeFileScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, rawJson, opts = {}, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const prep = prepareConfigScopeWrite(hostScope, effectiveMaxBytes, rawJson, { reservedKeys, fsImpl, recordDiag });
  if (!prep.ok) return prep.result;
  const lock = acquireAdvisoryLock(prep.lockPath, { staleLockMs: hostScope.staleLockMs, fsImpl, recordDiag });
  if (!lock.ok) return makeWriteFailureResult(lock.reason);

  let currentSnap = null;
  try {
    const staged = stageConfigWriteInsideLock(scopeId, hostScope, effectiveMaxBytes, prep, opts, { reservedKeys, fsImpl, recordDiag });
    currentSnap = staged.currentSnap;
    if (!staged.ok) return staged.result;
    renameWithTransientRetrySync(prep.tmpPath, prep.finalTarget, {
      fsImpl,
      retryCount: WRITE_RENAME_RETRY_DELAYS_MS.length,
    });
    return buildConfigWriteSuccess(scopeId, hostScope, prep, staged.backupFileName, fsImpl);
  } catch (_writeErr) {
    return makeWriteFailureResult('ERR_CONFIG_WRITE_FAILED', currentSnap);
  } finally {
    unlinkTempNoFollowSafe(prep.tmpPath, fsImpl);
    lock.release();
  }
}

async function buildConfigWriteSuccessAsync(scopeId, hostScope, prep, backupFileName, fsImpl = fs) {
  return formatConfigWriteSuccessPayload(scopeId, prep, backupFileName, await deriveScopeDisplayPathAsync(hostScope, fsImpl));
}

async function writeTempConfigBufferAsync(tmpPath, formattedBuf, fsImpl, recordDiag = null) {
  const fsp = resolveAsyncFsPromises(fsImpl);
  if (fsp && typeof fsp.open === 'function') {
    let fh = null;
    let primaryErr = null;
    let closeErr = null;
    try {
      fh = await fsp.open(tmpPath, 'wx', 0o600);
      await fh.writeFile(formattedBuf);
      if (typeof fh.sync === 'function') {
        try {
          await fh.sync();
        } catch (syncErr) {
          if (syncErr && !UNSUPPORTED_CHMOD_CODES.has(syncErr.code) && syncErr.code !== 'EROFS') {
            throw syncErr;
          }
        }
      }
    } catch (err) {
      primaryErr = err;
      throw err;
    } finally {
      if (fh !== null) {
        try {
          await fh.close();
        } catch (err) {
          if (err && err.code !== 'EBADF') {
            closeErr = err;
            emitConfigDiag(recordDiag, 'CONFIG_TMP_CLOSE_ERR', err, 'ERR_CLOSE_FAILED');
          }
        }
      }
    }
    if (!primaryErr && closeErr) throw closeErr;
    return;
  }
  writeTempConfigBufferSync(tmpPath, formattedBuf, fsImpl, recordDiag);
}

async function stageConfigWriteInsideLockAsync(scopeId, hostScope, effectiveMaxBytes, prep, opts, { reservedKeys, fsImpl, recordDiag = null }) {
  const currentSnap = await readFileScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
  const casErr = validateStageCasExpectation(currentSnap, opts);
  if (casErr) return casErr;

  const backupRes = await writePrivateBackupAsync(
    prep.finalTarget,
    prep.baseName,
    hostScope.backupDir || null,
    hostScope.maxBackups,
    effectiveMaxBytes,
    fsImpl,
    hostScope.ancestorSymlinkDepth,
    recordDiag
  );
  if (!backupRes.ok) {
    return { ok: false, currentSnap, result: makeWriteFailureResult(backupRes.reason || 'ERR_CONFIG_BACKUP_FAILED', currentSnap) };
  }

  await writeTempConfigBufferAsync(prep.tmpPath, prep.formattedBuf, fsImpl, recordDiag);
  return { ok: true, currentSnap, backupFileName: backupRes.backupFileName };
}

/**
 * Writes file scope snapshot async.
 *
 * @param {string} scopeId
 * @param {unknown} hostScope
 * @param {number} effectiveMaxBytes
 * @param {string} rawJson
 * @param {Record<string, unknown>} [opts]
 * @param {{ reservedKeys?: unknown, fsImpl?: unknown, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function writeFileScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, rawJson, opts = {}, options = null) {
  const reservedKeys = ownProp(options, 'reservedKeys');
  const rawFs = ownProp(options, 'fsImpl');
  const fsImpl = rawFs !== undefined ? rawFs : fs;
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const prep = await prepareConfigScopeWriteAsync(hostScope, effectiveMaxBytes, rawJson, { reservedKeys, fsImpl, recordDiag });
  if (!prep.ok) return prep.result;
  const lock = await acquireAdvisoryLockAsync(prep.lockPath, { staleLockMs: hostScope.staleLockMs, fsImpl, recordDiag });
  if (!lock.ok) return makeWriteFailureResult(lock.reason);

  let currentSnap = null;
  try {
    const staged = await stageConfigWriteInsideLockAsync(scopeId, hostScope, effectiveMaxBytes, prep, opts, { reservedKeys, fsImpl, recordDiag });
    currentSnap = staged.currentSnap;
    if (!staged.ok) return staged.result;
    await renameWithTransientRetryAsync(prep.tmpPath, prep.finalTarget, {
      fsImpl,
      retryDelaysMs: WRITE_RENAME_RETRY_DELAYS_MS,
    });
    return await buildConfigWriteSuccessAsync(scopeId, hostScope, prep, staged.backupFileName, fsImpl);
  } catch (_writeErr) {
    return makeWriteFailureResult('ERR_CONFIG_WRITE_FAILED', currentSnap);
  } finally {
    await unlinkTempNoFollowSafeAsync(prep.tmpPath, fsImpl);
    await lock.release();
  }
}

/**
 * Creates the host config scope bridge providing access-controlled read, atomic write, and scope action APIs.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createConfigBridge(options = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const rawConfigScopes = ownProp(opts, 'configScopes');
  const configScopes = rawConfigScopes && typeof rawConfigScopes === 'object' ? rawConfigScopes : Object.create(null);
  const rawReservedFilePaths = ownProp(opts, 'reservedFilePaths');
  const reservedFilePaths = Array.isArray(rawReservedFilePaths) ? rawReservedFilePaths : [];
  const rawFsImpl = ownProp(opts, 'fsImpl');
  const fsImpl = rawFsImpl !== undefined ? rawFsImpl : fs;
  const rawPostWriteRpcRunner = ownProp(opts, 'postWriteRpcRunner');
  const postWriteRpcRunner = rawPostWriteRpcRunner !== undefined ? rawPostWriteRpcRunner : invokePostWriteRpc;
  const rawRpcJsonRunner = ownProp(opts, 'rpcJsonRunner');
  const rpcJsonRunner = rawRpcJsonRunner !== undefined ? rawRpcJsonRunner : invokeLoopbackConnectRpcJson;
  const rawOpenExternalUrl = ownProp(opts, 'openExternalUrl');
  const openExternalUrl = rawOpenExternalUrl !== undefined ? rawOpenExternalUrl : null;
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : () => {};

  const scopeMap = new Map();
  if (configScopes && typeof configScopes === 'object') {
    for (const [scopeId, spec] of Object.entries(configScopes)) {
      if (!scopeId || !spec || typeof spec !== 'object') continue;
      const specKind = ownProp(spec, 'kind');
      if (specKind !== CONFIG_SCOPE_KINDS.FILE && specKind !== CONFIG_SCOPE_KINDS.PLUGIN_FILES) continue;
      const safeSpec = Object.assign(Object.create(null), spec);
      scopeMap.set(scopeId, Object.freeze(safeSpec));
    }
  }

  function resolvePluginScopeBinding(binding, scopeId) {
    const scopes = ownProp(binding, 'scopes');
    if (!Array.isArray(scopes)) return null;
    for (const s of scopes) {
      if (s && ownProp(s, 'scopeId') === scopeId) return s;
    }
    return null;
  }

  function makeReadFailureResult(scopeId, reason, updatedAt) {
    return {
      ok: false,
      scopeId,
      status: CONFIG_SNAPSHOT_STATUSES.ERROR,
      data: null,
      rawText: null,
      sha256: null,
      reason,
      diagnostic: normalizeHostDiagnostic(reason),
      updatedAt,
    };
  }

  function resolveReadableScopeContext(binding, scopeId, updatedAt) {
    if (typeof scopeId !== 'string' || !scopeId) {
      return { ok: false, result: makeReadFailureResult('', 'ERR_INVALID_CONFIG_SCOPE_ID', updatedAt) };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      return { ok: false, result: makeReadFailureResult(scopeId, 'ERR_CONFIG_SCOPE_NOT_DECLARED', updatedAt) };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      return { ok: false, result: makeReadFailureResult(scopeId, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED', updatedAt) };
    }
    return {
      ok: true,
      hostScope,
      effectiveMaxBytes: clampMaxBytes(ownProp(pluginScope, 'maxBytes'), hostScope.maxBytes),
    };
  }

  function readScopeForPlugin(pluginId, binding, scopeId) {
    const updatedAt = new Date().toISOString();
    const resolved = resolveReadableScopeContext(binding, scopeId, updatedAt);
    if (!resolved.ok) return resolved.result;
    const { hostScope, effectiveMaxBytes } = resolved;
    try {
      const reservedKeys = buildReservedSet(reservedFilePaths, fsImpl, recordDiag);
      if (hostScope.kind === CONFIG_SCOPE_KINDS.PLUGIN_FILES) {
        return readPluginFilesScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
      }
      return readFileScopeSnapshot(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
    } catch (err) {
      const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_CONFIG_READ_FAILED' });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_READ_ERR', `${pluginId}@${scopeId}: ${diag.code}`);
      return makeReadFailureResult(scopeId, 'ERR_CONFIG_READ_FAILED', updatedAt);
    }
  }

  async function readScopeForPluginAsync(pluginId, binding, scopeId) {
    const fsp = resolveAsyncFsPromises(fsImpl);
    if (!fsp) return readScopeForPlugin(pluginId, binding, scopeId);
    const updatedAt = new Date().toISOString();
    const resolved = resolveReadableScopeContext(binding, scopeId, updatedAt);
    if (!resolved.ok) return resolved.result;
    const { hostScope, effectiveMaxBytes } = resolved;
    try {
      const reservedKeys = await buildReservedSetAsync(reservedFilePaths, fsImpl, recordDiag);
      if (hostScope.kind === CONFIG_SCOPE_KINDS.PLUGIN_FILES) {
        return await readPluginFilesScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
      }
      return await readFileScopeSnapshotAsync(scopeId, hostScope, effectiveMaxBytes, { reservedKeys, fsImpl, recordDiag });
    } catch (err) {
      const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_CONFIG_READ_FAILED' });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_READ_ERR', `${pluginId}@${scopeId}: ${diag.code}`);
      return makeReadFailureResult(scopeId, 'ERR_CONFIG_READ_FAILED', updatedAt);
    }
  }

  function resolveWritableScopeContext(binding, scopeId) {
    if (typeof scopeId !== 'string' || !scopeId) {
      return { ok: false, result: makeWriteFailureResult('ERR_INVALID_CONFIG_SCOPE_ID') };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_NOT_DECLARED') };
    }
    if (ownProp(pluginScope, 'access') !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_READ_ONLY') };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_NOT_SUPPORTED') };
    }
    if (hostScope.kind !== CONFIG_SCOPE_KINDS.FILE || hostScope.access !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_READ_ONLY') };
    }
    let reservedKeys;
    try {
      reservedKeys = buildReservedSet(reservedFilePaths, fsImpl, recordDiag);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    return {
      ok: true,
      hostScope,
      effectiveMaxBytes: clampMaxBytes(ownProp(pluginScope, 'maxBytes'), hostScope.maxBytes),
      reservedKeys,
    };
  }

  function handleScopeWriteException(pluginId, scopeId, err) {
    const diag = normalizeHostDiagnostic(err, { fallbackCode: 'ERR_CONFIG_WRITE_FAILED' });
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_WRITE_ERR', `${pluginId}@${scopeId}: ${diag.code}`);
    return makeWriteFailureResult('ERR_CONFIG_WRITE_FAILED');
  }

  function writeScopeForPlugin(pluginId, binding, scopeId, rawJson, opts = {}) {
    const ctx = resolveWritableScopeContext(binding, scopeId);
    if (!ctx.ok) return ctx.result;
    try {
      return writeFileScopeSnapshot(scopeId, ctx.hostScope, ctx.effectiveMaxBytes, rawJson, opts, {
        reservedKeys: ctx.reservedKeys,
        fsImpl,
        recordDiag,
      });
    } catch (err) {
      return handleScopeWriteException(pluginId, scopeId, err);
    }
  }

  async function resolveWritableScopeContextAsync(binding, scopeId) {
    if (typeof scopeId !== 'string' || !scopeId) {
      return { ok: false, result: makeWriteFailureResult('ERR_INVALID_CONFIG_SCOPE_ID') };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_NOT_DECLARED') };
    }
    if (ownProp(pluginScope, 'access') !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_READ_ONLY') };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_NOT_SUPPORTED') };
    }
    if (hostScope.kind !== CONFIG_SCOPE_KINDS.FILE || hostScope.access !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_SCOPE_READ_ONLY') };
    }
    let reservedKeys;
    try {
      reservedKeys = await buildReservedSetAsync(reservedFilePaths, fsImpl, recordDiag);
    } catch (_err) {
      return { ok: false, result: makeWriteFailureResult('ERR_CONFIG_STAT_FAILED') };
    }
    return {
      ok: true,
      hostScope,
      effectiveMaxBytes: clampMaxBytes(ownProp(pluginScope, 'maxBytes'), hostScope.maxBytes),
      reservedKeys,
    };
  }

  async function writeScopeForPluginAsync(pluginId, binding, scopeId, rawJson, opts = {}) {
    const ctx = await resolveWritableScopeContextAsync(binding, scopeId);
    if (!ctx.ok) return ctx.result;
    try {
      return await writeFileScopeSnapshotAsync(scopeId, ctx.hostScope, ctx.effectiveMaxBytes, rawJson, opts, {
        reservedKeys: ctx.reservedKeys,
        fsImpl,
        recordDiag,
      });
    } catch (err) {
      return handleScopeWriteException(pluginId, scopeId, err);
    }
  }

  async function runPostWriteRpcForScope(pluginId, scopeId, hostScope) {
    if (!hostScope || !hostScope.postWriteRpc) {
      return {
        supported: false,
        hostRefreshed: false,
        hostRefreshReason: 'ERR_HOST_REFRESH_UNSUPPORTED',
        hostRefreshDiagnostic: normalizeHostDiagnostic('ERR_HOST_REFRESH_UNSUPPORTED'),
      };
    }
    try {
      const rpcRes = await postWriteRpcRunner(hostScope.postWriteRpc);
      const refreshed = Boolean(rpcRes && rpcRes.hostRefreshed === true);
      const rawReason = refreshed ? null : rpcRes && rpcRes.hostRefreshReason;
      const reason = refreshed ? null : toClosedConfigErrCode({ code: rawReason }, 'ERR_HOST_REFRESH_REQUEST_FAILED');
      const diag = refreshed ? null : normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' });
      if (!refreshed) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_POST_WRITE_REFRESH_FAILED', `${pluginId}@${scopeId}: ${diag.code}`);
      }
      return {
        supported: true,
        hostRefreshed: refreshed,
        hostRefreshReason: reason,
        ...(diag ? { hostRefreshDiagnostic: diag } : {}),
      };
    } catch (_err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_POST_WRITE_REFRESH_FAILED', `${pluginId}@${scopeId}: ERR_HOST_REFRESH_REQUEST_FAILED`);
      return {
        supported: true,
        hostRefreshed: false,
        hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
        hostRefreshDiagnostic: normalizeHostDiagnostic('ERR_HOST_REFRESH_REQUEST_FAILED'),
      };
    }
  }

  async function writeScopeForPluginWithRefresh(pluginId, binding, scopeId, rawJson, opts = {}) {
    const writeRes = await writeScopeForPluginAsync(pluginId, binding, scopeId, rawJson, opts);
    if (!writeRes || writeRes.ok !== true) {
      return writeRes;
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope || !hostScope.postWriteRpc) {
      return writeRes;
    }
    const refreshRes = await runPostWriteRpcForScope(pluginId, scopeId, hostScope);
    return {
      ...writeRes,
      hostRefreshed: refreshRes.hostRefreshed,
      hostRefreshReason: refreshRes.hostRefreshReason,
      ...(refreshRes.hostRefreshDiagnostic ? { hostRefreshDiagnostic: refreshRes.hostRefreshDiagnostic } : {}),
    };
  }

  async function refreshScopeForPlugin(pluginId, binding, scopeId) {
    if (typeof scopeId !== 'string' || !scopeId) {
      const diag = normalizeHostDiagnostic('ERR_INVALID_CONFIG_SCOPE_ID');
      return { ok: false, scopeId: '', hostRefreshed: false, hostRefreshReason: 'ERR_INVALID_CONFIG_SCOPE_ID', hostRefreshDiagnostic: diag, reason: 'ERR_INVALID_CONFIG_SCOPE_ID', diagnostic: diag };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      const diag = normalizeHostDiagnostic('ERR_CONFIG_SCOPE_NOT_DECLARED');
      return { ok: false, scopeId, hostRefreshed: false, hostRefreshReason: 'ERR_CONFIG_SCOPE_NOT_DECLARED', hostRefreshDiagnostic: diag, reason: 'ERR_CONFIG_SCOPE_NOT_DECLARED', diagnostic: diag };
    }
    if (ownProp(pluginScope, 'access') !== ACCESS_MODES.READ_WRITE) {
      const diag = normalizeHostDiagnostic('ERR_CONFIG_SCOPE_READ_ONLY');
      return { ok: false, scopeId, hostRefreshed: false, hostRefreshReason: 'ERR_CONFIG_SCOPE_READ_ONLY', hostRefreshDiagnostic: diag, reason: 'ERR_CONFIG_SCOPE_READ_ONLY', diagnostic: diag };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      const diag = normalizeHostDiagnostic('ERR_CONFIG_SCOPE_NOT_SUPPORTED');
      return { ok: false, scopeId, hostRefreshed: false, hostRefreshReason: 'ERR_CONFIG_SCOPE_NOT_SUPPORTED', hostRefreshDiagnostic: diag, reason: 'ERR_CONFIG_SCOPE_NOT_SUPPORTED', diagnostic: diag };
    }
    if (hostScope.kind !== CONFIG_SCOPE_KINDS.FILE || hostScope.access !== ACCESS_MODES.READ_WRITE) {
      const diag = normalizeHostDiagnostic('ERR_CONFIG_SCOPE_READ_ONLY');
      return { ok: false, scopeId, hostRefreshed: false, hostRefreshReason: 'ERR_CONFIG_SCOPE_READ_ONLY', hostRefreshDiagnostic: diag, reason: 'ERR_CONFIG_SCOPE_READ_ONLY', diagnostic: diag };
    }
    const refreshRes = await runPostWriteRpcForScope(pluginId, scopeId, hostScope);
    return {
      ok: refreshRes.hostRefreshed,
      scopeId,
      hostRefreshed: refreshRes.hostRefreshed,
      hostRefreshReason: refreshRes.hostRefreshReason,
      ...(refreshRes.hostRefreshDiagnostic ? { hostRefreshDiagnostic: refreshRes.hostRefreshDiagnostic, diagnostic: refreshRes.hostRefreshDiagnostic } : {}),
      reason: refreshRes.hostRefreshed ? null : refreshRes.hostRefreshReason,
    };
  }

  async function invokeActionForPlugin(pluginId, binding, scopeId, actionId, payload = {}, opts = {}) {
    if (typeof scopeId !== 'string' || !scopeId) {
      return { ok: false, scopeId: '', actionId: typeof actionId === 'string' ? actionId : '', reason: 'ERR_INVALID_CONFIG_SCOPE_ID', diagnostic: normalizeHostDiagnostic('ERR_INVALID_CONFIG_SCOPE_ID') };
    }
    if (typeof actionId !== 'string' || !actionId) {
      return { ok: false, scopeId, actionId: '', reason: 'ERR_INVALID_CONFIG_ACTION_ID', diagnostic: normalizeHostDiagnostic('ERR_INVALID_CONFIG_ACTION_ID') };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      return { ok: false, scopeId, actionId, reason: 'ERR_CONFIG_SCOPE_NOT_DECLARED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_SCOPE_NOT_DECLARED') };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      return { ok: false, scopeId, actionId, reason: 'ERR_CONFIG_SCOPE_NOT_SUPPORTED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_SCOPE_NOT_SUPPORTED') };
    }
    const actionsMap = hostScope.scopeActions;
    const rawActionSpec =
      actionsMap && typeof actionsMap === 'object' && Object.hasOwn(actionsMap, actionId)
        ? actionsMap[actionId]
        : null;
    const actionSpec = normalizeScopeActionSpec(rawActionSpec);
    if (!actionSpec) {
      return { ok: false, scopeId, actionId, reason: 'ERR_CONFIG_ACTION_NOT_SUPPORTED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_ACTION_NOT_SUPPORTED') };
    }
    const requiredAccess = actionSpec.access === ACCESS_MODES.READ_ONLY ? ACCESS_MODES.READ_ONLY : ACCESS_MODES.READ_WRITE;
    if (requiredAccess === ACCESS_MODES.READ_WRITE && (ownProp(pluginScope, 'access') !== ACCESS_MODES.READ_WRITE || hostScope.access !== ACCESS_MODES.READ_WRITE)) {
      return { ok: false, scopeId, actionId, reason: 'ERR_CONFIG_SCOPE_READ_ONLY', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_SCOPE_READ_ONLY') };
    }
    try {
      const res = await executeScopeAction({
        scopeId,
        actionId,
        actionSpec,
        baseRpcSpec: hostScope.postWriteRpc || null,
        payload,
        allowOpenExternal: Boolean(ownProp(opts, 'allowOpenExternal')),
        openExternalUrl,
        rpcJsonRunner,
        postWriteRpcRunner,
        recordDiag,
      });
      if (!res || !res.ok) {
        const failDiag = normalizeHostDiagnostic((res && (res.diagnostic || res.reason)) || 'ERR_CONFIG_ACTION_FAILED', { fallbackCode: 'ERR_CONFIG_ACTION_FAILED' });
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_ACTION_FAILED', `${pluginId}@${scopeId}:${actionId}: ${failDiag.code}`);
        if (res && !res.diagnostic) {
          return { ...res, diagnostic: failDiag };
        }
      }
      return res;
    } catch (_err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BRIDGE_ACTION_FAILED', `${pluginId}@${scopeId}:${actionId}: ERR_CONFIG_ACTION_FAILED`);
      return { ok: false, scopeId, actionId, reason: 'ERR_CONFIG_ACTION_FAILED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_ACTION_FAILED') };
    }
  }

  function resolveRwFileScope(binding, scopeId) {
    if (typeof scopeId !== 'string' || !scopeId) {
      return { ok: false, reason: 'ERR_INVALID_CONFIG_SCOPE_ID' };
    }
    const pluginScope = resolvePluginScopeBinding(binding, scopeId);
    if (!pluginScope) {
      return { ok: false, reason: 'ERR_CONFIG_SCOPE_NOT_DECLARED' };
    }
    if (ownProp(pluginScope, 'access') !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, reason: 'ERR_CONFIG_SCOPE_READ_ONLY' };
    }
    const hostScope = scopeMap.get(scopeId);
    if (!hostScope) {
      return { ok: false, reason: 'ERR_CONFIG_SCOPE_NOT_SUPPORTED' };
    }
    if (hostScope.kind !== CONFIG_SCOPE_KINDS.FILE || hostScope.access !== ACCESS_MODES.READ_WRITE) {
      return { ok: false, reason: 'ERR_CONFIG_SCOPE_READ_ONLY' };
    }
    return { ok: true, pluginScope, hostScope };
  }

  function resolveBackupDirContext(hostScope) {
    const backupDir = hostScope && typeof hostScope.backupDir === 'string' ? hostScope.backupDir.trim() : '';
    const targetPath = hostScope && typeof hostScope.path === 'string' ? hostScope.path.trim() : '';
    if (!backupDir || !targetPath) {
      return { ok: false, reason: 'ERR_CONFIG_BACKUPS_UNSUPPORTED' };
    }
    if (isUnsafePlatformPath(backupDir) || isUnsafePlatformPath(targetPath)) {
      return { ok: false, reason: 'ERR_CONFIG_UNSAFE_PATH' };
    }
    const baseName = path.basename(path.resolve(targetPath));
    const resolvedBackupDir = path.resolve(backupDir);
    const ancestorCheck = checkAncestorSymlinks(resolvedBackupDir, hostScope.ancestorSymlinkDepth, fsImpl);
    if (!ancestorCheck.ok) {
      return {
        ok: false,
        reason:
          ancestorCheck.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
            ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
            : ancestorCheck.reason,
      };
    }
    let st;
    try {
      st = fsImpl.lstatSync(resolvedBackupDir);
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { ok: true, exists: false, realBackupDir: null, baseName };
      }
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_STAT_FAILED' };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN' };
    }
    if (!st.isDirectory()) {
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY' };
    }
    let realBackupDir;
    try {
      realBackupDir = fsImpl.realpathSync(resolvedBackupDir);
    } catch (_rpErr) {
      return { ok: false, reason: 'ERR_CONFIG_REALPATH_FAILED' };
    }
    return { ok: true, exists: true, realBackupDir, baseName };
  }

  function isSafeBackupFileName(fileName) {
    if (typeof fileName !== 'string' || !fileName || fileName === '.' || fileName === '..') return false;
    if (fileName.includes('/') || fileName.includes('\\') || /[\x00-\x1f\x7f]/.test(fileName)) return false;
    return !isUnsafePlatformPath(fileName) && fileName.endsWith('.bak');
  }

  function listBackupsForPlugin(pluginId, binding, scopeId) {
    const resolved = resolveRwFileScope(binding, scopeId);
    if (!resolved.ok) {
      return { ok: false, scopeId: typeof scopeId === 'string' ? scopeId : '', backups: [], reason: resolved.reason, diagnostic: normalizeHostDiagnostic(resolved.reason) };
    }
    const dirCtx = resolveBackupDirContext(resolved.hostScope);
    if (!dirCtx.ok) {
      return { ok: false, scopeId, backups: [], reason: dirCtx.reason, diagnostic: normalizeHostDiagnostic(dirCtx.reason) };
    }
    if (!dirCtx.exists || !dirCtx.realBackupDir) {
      return { ok: true, scopeId, backups: [], reason: null };
    }
    let names;
    try {
      names = fsImpl
        .readdirSync(dirCtx.realBackupDir)
        .filter((n) => isSafeBackupFileName(n) && isBackupFileForBase(n, dirCtx.baseName))
        .sort((a, b) => (a < b ? -1 : Number(a > b)))
        .reverse();
    } catch (_err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BACKUP_LIST_ERR', `${pluginId}@${scopeId}: ERR_CONFIG_BACKUP_LIST_FAILED`);
      return { ok: false, scopeId, backups: [], reason: 'ERR_CONFIG_BACKUP_LIST_FAILED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_BACKUP_LIST_FAILED') };
    }
    const backups = [];
    for (let i = 0; i < names.length && backups.length < 100; i += 1) {
      const name = names[i];
      const full = path.join(dirCtx.realBackupDir, name);
      try {
        const st = fsImpl.lstatSync(full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        backups.push({
          fileName: name,
          sizeBytes: st.size,
          modifiedAt: st.mtime ? st.mtime.toISOString() : new Date(st.mtimeMs || 0).toISOString(),
        });
      } catch (stErr) {
        if (!stErr || stErr.code !== 'ENOENT') {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'CONFIG_BACKUP_STAT_ERR',
            `${pluginId}@${scopeId}: ${toClosedConfigErrCode(stErr, 'ERR_CONFIG_BACKUP_STAT_FAILED')}`
          );
        }
      }
    }
    return { ok: true, scopeId, backups, reason: null };
  }

  async function resolveBackupDirContextAsync(hostScope) {
    const fsp = resolveAsyncFsPromises(fsImpl);
    if (!fsp) return resolveBackupDirContext(hostScope);
    const backupDir = hostScope && typeof hostScope.backupDir === 'string' ? hostScope.backupDir.trim() : '';
    const targetPath = hostScope && typeof hostScope.path === 'string' ? hostScope.path.trim() : '';
    if (!backupDir || !targetPath) return { ok: false, reason: 'ERR_CONFIG_BACKUPS_UNSUPPORTED' };
    if (isUnsafePlatformPath(backupDir) || isUnsafePlatformPath(targetPath)) {
      return { ok: false, reason: 'ERR_CONFIG_UNSAFE_PATH' };
    }
    const baseName = path.basename(path.resolve(targetPath));
    const resolvedBackupDir = path.resolve(backupDir);
    const ancestorCheck = await checkAncestorSymlinksAsync(resolvedBackupDir, hostScope.ancestorSymlinkDepth, fsImpl);
    if (!ancestorCheck.ok) {
      return {
        ok: false,
        reason: ancestorCheck.reason === 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN' ? 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN' : ancestorCheck.reason,
      };
    }
    let st;
    try {
      st = await fsp.lstat(resolvedBackupDir);
    } catch (err) {
      if (err && err.code === 'ENOENT') return { ok: true, exists: false, realBackupDir: null, baseName };
      return { ok: false, reason: 'ERR_CONFIG_BACKUP_STAT_FAILED' };
    }
    if (st.isSymbolicLink()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN' };
    if (!st.isDirectory()) return { ok: false, reason: 'ERR_CONFIG_BACKUP_NOT_DIRECTORY' };
    let realBackupDir;
    try {
      realBackupDir = await fsp.realpath(resolvedBackupDir);
    } catch (_rpErr) {
      return { ok: false, reason: 'ERR_CONFIG_REALPATH_FAILED' };
    }
    return { ok: true, exists: true, realBackupDir, baseName };
  }

  async function listBackupsForPluginAsync(pluginId, binding, scopeId) {
    const fsp = resolveAsyncFsPromises(fsImpl);
    if (!fsp) return listBackupsForPlugin(pluginId, binding, scopeId);
    const resolved = resolveRwFileScope(binding, scopeId);
    if (!resolved.ok) {
      return { ok: false, scopeId: typeof scopeId === 'string' ? scopeId : '', backups: [], reason: resolved.reason, diagnostic: normalizeHostDiagnostic(resolved.reason) };
    }
    const dirCtx = await resolveBackupDirContextAsync(resolved.hostScope);
    if (!dirCtx.ok) {
      return { ok: false, scopeId, backups: [], reason: dirCtx.reason, diagnostic: normalizeHostDiagnostic(dirCtx.reason) };
    }
    if (!dirCtx.exists || !dirCtx.realBackupDir) return { ok: true, scopeId, backups: [], reason: null };
    let names;
    try {
      names = (await fsp.readdir(dirCtx.realBackupDir))
        .filter((n) => isSafeBackupFileName(n) && isBackupFileForBase(n, dirCtx.baseName))
        .sort((a, b) => (a < b ? -1 : Number(a > b)))
        .reverse();
    } catch (_err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CONFIG_BACKUP_LIST_ERR', `${pluginId}@${scopeId}: ERR_CONFIG_BACKUP_LIST_FAILED`);
      return { ok: false, scopeId, backups: [], reason: 'ERR_CONFIG_BACKUP_LIST_FAILED', diagnostic: normalizeHostDiagnostic('ERR_CONFIG_BACKUP_LIST_FAILED') };
    }
    const backups = [];
    for (let i = 0; i < names.length && backups.length < 100; i += 1) {
      const name = names[i];
      const full = path.join(dirCtx.realBackupDir, name);
      try {
        const st = await fsp.lstat(full);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        backups.push({
          fileName: name,
          sizeBytes: st.size,
          modifiedAt: st.mtime ? st.mtime.toISOString() : new Date(st.mtimeMs || 0).toISOString(),
        });
      } catch (stErr) {
        if (!stErr || stErr.code !== 'ENOENT') {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'CONFIG_BACKUP_STAT_ERR',
            `${pluginId}@${scopeId}: ${toClosedConfigErrCode(stErr, 'ERR_CONFIG_BACKUP_STAT_FAILED')}`
          );
        }
      }
    }
    return { ok: true, scopeId, backups, reason: null };
  }

  async function restoreBackupForPlugin(pluginId, binding, scopeId, opts = {}) {
    const resolved = resolveRwFileScope(binding, scopeId);
    if (!resolved.ok) {
      return makeWriteFailureResult(resolved.reason);
    }
    const { pluginScope, hostScope } = resolved;
    const dirCtx = await resolveBackupDirContextAsync(hostScope);
    if (!dirCtx.ok) {
      return makeWriteFailureResult(dirCtx.reason);
    }
    if (!dirCtx.exists || !dirCtx.realBackupDir) {
      return makeWriteFailureResult('ERR_CONFIG_NO_BACKUPS_AVAILABLE');
    }

    const rawBackupFileName = ownProp(opts, 'backupFileName');
    let backupFileName =
      typeof rawBackupFileName === 'string' && rawBackupFileName.trim()
        ? rawBackupFileName.trim()
        : null;
    if (!backupFileName) {
      const listed = await listBackupsForPluginAsync(pluginId, binding, scopeId);
      if (!listed.ok) {
        return makeWriteFailureResult(listed.reason || 'ERR_CONFIG_BACKUP_LIST_FAILED');
      }
      if (!listed.backups || listed.backups.length === 0) {
        return makeWriteFailureResult('ERR_CONFIG_NO_BACKUPS_AVAILABLE');
      }
      backupFileName = listed.backups[0].fileName;
    }

    if (!isSafeBackupFileName(backupFileName) || !isBackupFileForBase(backupFileName, dirCtx.baseName)) {
      return makeWriteFailureResult('ERR_CONFIG_INVALID_BACKUP_NAME');
    }

    const fsp = resolveAsyncFsPromises(fsImpl);
    const candidate = path.join(dirCtx.realBackupDir, backupFileName);
    let realBackupFile;
    try {
      const st = fsp ? await fsp.lstat(candidate) : fsImpl.lstatSync(candidate);
      if (st.isSymbolicLink()) return makeWriteFailureResult('ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN');
      if (!st.isFile()) return makeWriteFailureResult('ERR_CONFIG_BACKUP_NOT_FOUND');
      realBackupFile = fsp ? await fsp.realpath(candidate) : fsImpl.realpathSync(candidate);
    } catch (err) {
      if (err && err.code === 'ENOENT') return makeWriteFailureResult('ERR_CONFIG_BACKUP_NOT_FOUND');
      return makeWriteFailureResult('ERR_CONFIG_BACKUP_READ_FAILED');
    }
    if (path.dirname(realBackupFile) !== dirCtx.realBackupDir) {
      return makeWriteFailureResult('ERR_CONFIG_REALPATH_ESCAPE');
    }

    const effectiveMaxBytes = clampMaxBytes(ownProp(pluginScope, 'maxBytes'), hostScope.maxBytes);
    const readRes = await readRegularFileBoundedAsync(realBackupFile, effectiveMaxBytes, fsImpl, recordDiag);
    if (!readRes.ok || readRes.status !== CONFIG_SNAPSHOT_STATUSES.OK || !readRes.buf) {
      return makeWriteFailureResult(readRes.reason || 'ERR_CONFIG_BACKUP_READ_FAILED');
    }
    const parsedCheck = parseJsonObjectWithRecovery(readRes.buf, { allowRawRecovery: false });
    if (!parsedCheck.ok) {
      return makeWriteFailureResult(parsedCheck.reason || 'ERR_CONFIG_INVALID_JSON');
    }

    const writeOpts = {};
    if (opts && typeof opts === 'object' && Object.hasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
      writeOpts.expectedSha256 = opts.expectedSha256;
    }
    const writeRes = await writeScopeForPluginWithRefresh(
      pluginId,
      binding,
      scopeId,
      readRes.buf.toString('utf8'),
      writeOpts
    );
    if (!writeRes || !writeRes.ok) {
      return writeRes;
    }
    return {
      ...writeRes,
      restoredFrom: backupFileName,
    };
  }

  function getStatus() {
    return {
      scopeCount: scopeMap.size,
      scopes: Array.from(scopeMap.entries()).map(([scopeId, spec]) => ({
        scopeId,
        kind: spec.kind,
        access: spec.access,
        maxBytes: clampMaxBytes(spec.maxBytes),
        displayPath: deriveScopeDisplayPath(spec, fsImpl),
        supportsRefresh: Boolean(spec.postWriteRpc),
        supportsBackups: Boolean(spec.backupDir && spec.access === ACCESS_MODES.READ_WRITE),
        actions: spec.scopeActions && typeof spec.scopeActions === 'object' ? Object.keys(spec.scopeActions) : [],
      })),
    };
  }

  return Object.freeze({
    readScopeForPlugin,
    readScopeForPluginAsync,
    writeScopeForPlugin,
    writeScopeForPluginAsync,
    writeScopeForPluginWithRefresh,
    refreshScopeForPlugin,
    invokeActionForPlugin,
    listBackupsForPlugin,
    listBackupsForPluginAsync,
    restoreBackupForPlugin,
    getStatus,
  });
}

module.exports = {
  DEFAULT_MAX_BYTES,
  MIN_MAX_BYTES,
  MAX_MAX_BYTES,
  DEFAULT_MAX_PLUGINS,
  DEFAULT_MAX_BACKUPS,
  deriveScopeDisplayPath,
  deriveScopeDisplayPathAsync,
  checkAncestorSymlinks,
  readFileScopeSnapshot,
  readPluginFilesScopeSnapshot,
  readPluginFilesScopeSnapshotAsync,
  writeFileScopeSnapshot,
  writeFileScopeSnapshotAsync,
  createConfigBridge,
};
