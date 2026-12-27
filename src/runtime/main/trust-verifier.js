'use strict';

/**
 * Zero-TOCTOU TrustVerifier & Verified Temp-Materialized CJS Loader.
 *
 * - Single-Snapshot Read-Then-Execute for `rendererBundle`: reads disk ONCE, computes SHA-256,
 *   evaluates Default-Deny `trust-policy.json`, and returns that EXACT buffer string.
 * - Verified CJS Loader for `mainHookScript`:
 *   1) Resolves `pluginRoot` via `fs.realpathSync` and reads all `.js`/`.cjs`/`.json` files
 *      inside `realRoot` ONCE into a normalized POSIX-keyed `Map` (rejecting any symlink escape).
 *   2) Computes deterministic `bundleSha256` from sorted `(relPosixPath + "\0" + sha256(buf))`.
 *   3) Enforces Default-Deny `evaluateTrustDecision` against host `trust-policy.json`.
 *   4) Materializes ONLY the verified snapshot buffers into a fresh private temporary directory
 *      (`O_WRONLY | O_CREAT | O_EXCL`, regular non-symlink files, post-write byte/SHA-256 check,
 *      read-only mode where supported) and loads the entry via Node's native
 *      `module.createRequire(entryRealPath)` without dynamic code evaluation APIs.
 *   - Trust boundary: `mainHook` is explicitly SHA-256-pinned trusted Node code running in Main,
 *     NOT an untrusted VM sandbox. Full OS process isolation is deferred to an out-of-process worker.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const moduleBuiltin = require('node:module');
const { evaluateTrustDecision, SHA256_HEX_RE } = require('../../core/trust-policy-port');
const { TRUST_LEVELS, CAPABILITIES, BOUNDED_READ_FAILURE_KINDS, CORE_ERROR_CODES } = require('../../core/domain-enums');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { parseSafeJson } = require('../shared/safe-json');
const {
  computeRendererBundleSha256,
  extractSnapshotErrorReason: extractRawSnapshotErrorCode,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
} = require('../shared/renderer-bundle-snapshot');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('./fs-safety');

const ALLOWED_BUNDLE_EXTS = new Set(['.js', '.cjs', '.json']);
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_DIRS = 256;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_TRUST_POLICY_BYTES = 512 * 1024;
const UNSUPPORTED_CHMOD_CODES = new Set(['ENOSYS', 'EOPNOTSUPP', 'EINVAL']);
const activeMaterializedCleanups = new Set();
let exitCleanupRegistered = false;

function ensureExitCleanupRegistered() {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once('exit', () => {
    for (const cleanupFn of Array.from(activeMaterializedCleanups)) {
      cleanupFn();
    }
  });
}

function toSafeErrorCode(err, fallbackCode) {
  const raw = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return raw || fallbackCode;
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

function toPosixPath(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function parseTrustPolicyReadRes(readRes) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return { ok: true, policy: { schemaVersion: 2, approved: {} }, missing: true };
    }
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_TOO_LARGE', policy: { schemaVersion: 2, approved: {} } };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
    ) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE', policy: { schemaVersion: 2, approved: {} } };
    }
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_READ_FAILED',
      error: 'ERR_TRUST_POLICY_READ_FAILED',
      policy: { schemaVersion: 2, approved: {} },
    };
  }
  const parsed = parseSafeJson(readRes.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'ERR_TRUST_POLICY_CORRUPTED', policy: { schemaVersion: 2, approved: {} } };
  }
  if (!Object.hasOwn(parsed, 'schemaVersion') || parsed.schemaVersion !== 2) {
    return { ok: false, reason: 'ERR_TRUST_POLICY_CORRUPTED', policy: { schemaVersion: 2, approved: {} } };
  }
  const approved = Object.create(null);
  if (Object.hasOwn(parsed, 'approved') && parsed.approved && typeof parsed.approved === 'object' && !Array.isArray(parsed.approved)) {
    for (const [k, v] of Object.entries(parsed.approved)) {
      approved[k] = v;
    }
  }
  return { ok: true, policy: { schemaVersion: 2, approved }, missing: false };
}

const TRUST_POLICY_SCHEMA_VERSION = 2;

function createEmptyTrustPolicy() {
  return { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
}

function precheckTrustPolicyPath(trustPolicyPath) {
  if (!trustPolicyPath || typeof trustPolicyPath !== 'string') {
    return { ok: true, policy: createEmptyTrustPolicy(), missing: true };
  }
  if (isUnsafePlatformPath(trustPolicyPath)) {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_READ_FAILED',
      error: 'ERR_UNSAFE_PLATFORM_PATH',
      policy: createEmptyTrustPolicy(),
    };
  }
  return null;
}

function buildTrustPolicyReadFailure(err) {
  const errCode = toSafeErrorCode(err, 'ERR_TRUST_POLICY_READ_FAILED');
  return {
    ok: false,
    reason: 'ERR_TRUST_POLICY_READ_FAILED',
    error: errCode,
    policy: createEmptyTrustPolicy(),
  };
}

/**
 * Loads and validates the host's SHA-256 trust policy JSON file with no-follow and size checks.
 *
 * @param {string | null} trustPolicyPath
 * @returns {{ ok: boolean, policy?: Record<string, unknown>, missing?: boolean, reason?: string, error?: string }}
 */
function loadTrustPolicyFile(trustPolicyPath) {
  const pre = precheckTrustPolicyPath(trustPolicyPath);
  if (pre) return pre;
  try {
    const readRes = readFileBoundedNoFollowSync(trustPolicyPath, {
      maxBytes: MAX_TRUST_POLICY_BYTES,
      encoding: 'utf8',
    });
    return parseTrustPolicyReadRes(readRes);
  } catch (err) {
    return buildTrustPolicyReadFailure(err);
  }
}

/**
 * Asynchronously loads and validates the host's SHA-256 trust policy JSON file with no-follow and size checks.
 *
 * @param {string | null} trustPolicyPath
 * @returns {Promise<{ ok: boolean, policy?: Record<string, unknown>, missing?: boolean, reason?: string, error?: string }>}
 */
async function loadTrustPolicyFileAsync(trustPolicyPath) {
  const pre = precheckTrustPolicyPath(trustPolicyPath);
  if (pre) return pre;
  try {
    const readRes = await readFileBoundedNoFollowAsync(trustPolicyPath, {
      maxBytes: MAX_TRUST_POLICY_BYTES,
      encoding: 'utf8',
    });
    return parseTrustPolicyReadRes(readRes);
  } catch (err) {
    return buildTrustPolicyReadFailure(err);
  }
}

function computePluginBundleSha256(files) {
  const sortedKeys = Array.from(files.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const hasher = crypto.createHash('sha256');
  for (const k of sortedKeys) {
    hasher.update(k, 'utf8');
    hasher.update('\0', 'utf8');
    hasher.update(files.get(k).sha256, 'utf8');
    hasher.update('\n', 'utf8');
  }
  return hasher.digest('hex');
}

function assertBundleEntryConfined(realRoot, entName, entryStat, realFull, st) {
  const relFromRoot = path.relative(realRoot, realFull);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return relFromRoot;
}

function recordBundleReadResult(files, entName, relFromRoot, realFull, readRes, totalBytes) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
      throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
    }
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const buf = readRes.buffer;
  const nextTotal = totalBytes + buf.length;
  if (nextTotal > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  files.set(toPosixPath(relFromRoot), { buf, sha256: sha256Hex(buf), realPath: realFull });
  return nextTotal;
}

function assertPluginBundleRootPath(pluginRootDir) {
  if (typeof pluginRootDir !== 'string' || !pluginRootDir.trim() || isUnsafePlatformPath(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
}

function assertPluginBundleRootStat(rootStat) {
  if (!rootStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:root');
  }
}

function preparePluginBundleEntry(dirPath, ent) {
  if (ent.name === 'node_modules' || ent.name === '.git') return null;
  const full = path.join(dirPath, ent.name);
  if (isUnsafePlatformPath(full)) throw new Error(`ERR_BUNDLE_UNSAFE_PATH:${ent.name}`);
  if (typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink()) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
  }
  return full;
}

function registerPluginBundleDir(visitedDirs, realFull, entName) {
  if (visitedDirs.has(realFull)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${entName}`);
  if (visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
  visitedDirs.add(realFull);
}

function computeBundleFileReadBudget(st, realFull, entName, files, totalBytes) {
  if (statNlinkExceedsOne(st)) throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  if (!ALLOWED_BUNDLE_EXTS.has(path.extname(realFull).toLowerCase())) return null;
  if (files.size >= MAX_BUNDLE_FILES) throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
  const remainingBudget = MAX_BUNDLE_TOTAL_BYTES - totalBytes;
  if (statSizeExceedsLimit(st, MAX_BUNDLE_TOTAL_BYTES) || statSizeExceedsLimit(st, remainingBudget)) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  return remainingBudget;
}

/**
 * Single-pass realpath-confined snapshot of plugin JS/CJS/JSON tree for mainHook bundle hashing.
 * Tracks `visitedDirs` to prevent symlink/junction directory cycle DoS.
 *
 * @param {string} pluginRootDir
 * @returns {Record<string, unknown>}
 */
function snapshotPluginBundleInMemory(pluginRootDir) {
  assertPluginBundleRootPath(pluginRootDir);
  if (hasUnsafeAncestorDirectory(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:ancestor');
  }
  assertPluginBundleRootStat(lstatSafeNoFollow(pluginRootDir));
  const realRoot = fs.realpathSync(pluginRootDir);
  const files = new Map(); // posixRel -> { buf, sha256, realPath }
  const visitedDirs = new Set([realRoot]);
  let totalBytes = 0;

  function walk(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    for (const ent of entries) {
      const full = preparePluginBundleEntry(dirPath, ent);
      if (!full) continue;
      const entryStat = lstatSafeNoFollow(full, fs, { bigint: true });
      if (!entryStat || entryStat.isSymbolicLink()) throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      const realFull = fs.realpathSync(full);
      const st = lstatSafeNoFollow(realFull, fs, { bigint: true });
      const relFromRoot = assertBundleEntryConfined(realRoot, ent.name, entryStat, realFull, st);
      if (st.isDirectory()) {
        registerPluginBundleDir(visitedDirs, realFull, ent.name);
        walk(realFull);
      } else if (st.isFile()) {
        const remainingBudget = computeBundleFileReadBudget(st, realFull, ent.name, files, totalBytes);
        if (remainingBudget === null) continue;
        const readRes = readFileBoundedNoFollowSync(realFull, { maxBytes: remainingBudget });
        totalBytes = recordBundleReadResult(files, ent.name, relFromRoot, realFull, readRes, totalBytes);
      }
    }
  }

  walk(realRoot);
  return { realRoot, files, bundleSha256: computePluginBundleSha256(files) };
}

/**
 * Asynchronously snapshots a plugin JS/CJS/JSON tree in memory for deterministic SHA-256 bundle hashing.
 *
 * @param {string} pluginRootDir
 * @returns {Promise<{ realRoot: string, files: Map<string, unknown>, bundleSha256: string }>}
 */
async function snapshotPluginBundleInMemoryAsync(pluginRootDir) {
  assertPluginBundleRootPath(pluginRootDir);
  if (await hasUnsafeAncestorDirectoryAsync(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:ancestor');
  }
  assertPluginBundleRootStat(await lstatSafeNoFollowAsync(pluginRootDir));
  const realRoot = await fs.promises.realpath(pluginRootDir);
  const files = new Map();
  const visitedDirs = new Set([realRoot]);
  let totalBytes = 0;

  async function walk(dirPath) {
    const entries = (await fs.promises.readdir(dirPath, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    for (const ent of entries) {
      const full = preparePluginBundleEntry(dirPath, ent);
      if (!full) continue;
      const entryStat = await lstatSafeNoFollowAsync(full, fs.promises, { bigint: true });
      if (!entryStat || entryStat.isSymbolicLink()) throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      const realFull = await fs.promises.realpath(full);
      const st = await lstatSafeNoFollowAsync(realFull, fs.promises, { bigint: true });
      const relFromRoot = assertBundleEntryConfined(realRoot, ent.name, entryStat, realFull, st);
      if (st.isDirectory()) {
        registerPluginBundleDir(visitedDirs, realFull, ent.name);
        await walk(realFull);
      } else if (st.isFile()) {
        const remainingBudget = computeBundleFileReadBudget(st, realFull, ent.name, files, totalBytes);
        if (remainingBudget === null) continue;
        const readRes = await readFileBoundedNoFollowAsync(realFull, { maxBytes: remainingBudget });
        totalBytes = recordBundleReadResult(files, ent.name, relFromRoot, realFull, readRes, totalBytes);
      }
    }
  }

  await walk(realRoot);
  return { realRoot, files, bundleSha256: computePluginBundleSha256(files) };
}

function chmodBestEffort(targetPath, mode) {
  try {
    fs.chmodSync(targetPath, mode);
  } catch (err) {
    const code = err && err.code;
    if (!UNSUPPORTED_CHMOD_CODES.has(code) && code !== 'ENOENT') {
      throw err;
    }
  }
}

const WINDOWS_RESERVED_SNAPSHOT_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)\s*(?:\.|$)/i;

function validateSnapshotRelativePosixKey(posixKey) {
  if (typeof posixKey !== 'string' || !posixKey) {
    throw new Error('ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY');
  }
  if (posixKey.includes('\0') || posixKey.includes('\\') || posixKey.startsWith('/') || /^[A-Za-z]:/.test(posixKey)) {
    throw new Error('ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY');
  }
  const segments = posixKey.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..' || seg.endsWith('.') || seg.endsWith(' ') || WINDOWS_RESERVED_SNAPSHOT_NAME_RE.test(seg) || isUnsafePlatformPath(seg)) {
      throw new Error('ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY');
    }
  }
  if (!ALLOWED_BUNDLE_EXTS.has(path.posix.extname(posixKey).toLowerCase())) {
    throw new Error('ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY');
  }
  return segments;
}

function writeFullBufferExclusive(filePath, buf, onCreated = null) {
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  const fd = fs.openSync(filePath, flags, 0o600);
  if (typeof onCreated === 'function') {
    onCreated(filePath);
  }
  try {
    let offset = 0;
    while (offset < buf.length) {
      const written = fs.writeSync(fd, buf, offset, buf.length - offset);
      if (!Number.isInteger(written) || written <= 0) {
        throw new Error('ERR_MAIN_HOOK_MATERIALIZE_SHORT_WRITE');
      }
      offset += written;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function ensureMaterializedSubdirChain(tempDirReal, segments, createdDirs) {
  let cur = tempDirReal;
  for (let i = 0; i < segments.length - 1; i += 1) {
    cur = path.join(cur, segments[i]);
    const rel = path.relative(tempDirReal, path.resolve(cur));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('ERR_MAIN_HOOK_MATERIALIZE_ESCAPE');
    }
    const existing = lstatSafeNoFollow(cur, fs, { bigint: true });
    if (!existing) {
      fs.mkdirSync(cur, { mode: 0o700 });
      createdDirs.push(cur);
      const createdStat = lstatSafeNoFollow(cur, fs, { bigint: true });
      if (!createdStat || createdStat.isSymbolicLink() || !createdStat.isDirectory()) {
        throw new Error('ERR_MAIN_HOOK_MATERIALIZE_NON_DIR');
      }
    } else if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error('ERR_MAIN_HOOK_MATERIALIZE_NON_DIR');
    }
  }
  return cur;
}

function createMaterializedCleanupFn(tempDirReal, writtenFiles, createdDirs, onCleanupError) {
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    activeMaterializedCleanups.delete(cleanup);
    const prefix = tempDirReal.endsWith(path.sep) ? tempDirReal : `${tempDirReal}${path.sep}`;
    if (require.cache && typeof require.cache === 'object') {
      for (const cacheKey of Object.keys(require.cache)) {
        if (cacheKey === tempDirReal || cacheKey.startsWith(prefix)) {
          delete require.cache[cacheKey];
        }
      }
    }
    for (let i = writtenFiles.length - 1; i >= 0; i -= 1) {
      const fp = writtenFiles[i];
      try {
        const st = lstatSafeNoFollow(fp, fs, { bigint: true });
        if (!st) continue;
        if (st.isSymbolicLink() || !st.isFile()) continue;
        chmodBestEffort(fp, 0o600);
        fs.unlinkSync(fp);
      } catch (err) {
        if (err && err.code !== 'ENOENT' && typeof onCleanupError === 'function') {
          onCleanupError(toSafeErrorCode(err, 'ERR_MAIN_HOOK_CLEANUP_FILE'));
        }
      }
    }
    for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
      const dp = createdDirs[i];
      try {
        const st = lstatSafeNoFollow(dp, fs, { bigint: true });
        if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
        fs.rmdirSync(dp);
      } catch (err) {
        if (err && err.code !== 'ENOENT' && err.code !== 'ENOTEMPTY' && typeof onCleanupError === 'function') {
          onCleanupError(toSafeErrorCode(err, 'ERR_MAIN_HOOK_CLEANUP_DIR'));
        }
      }
    }
    try {
      const rootStat = lstatSafeNoFollow(tempDirReal, fs, { bigint: true });
      if (rootStat && !rootStat.isSymbolicLink() && rootStat.isDirectory()) {
        try {
          fs.rmdirSync(tempDirReal);
        } catch (rmDirErr) {
          if (rmDirErr && rmDirErr.code === 'ENOTEMPTY' && typeof fs.rmSync === 'function') {
            fs.rmSync(tempDirReal, { recursive: true, force: true });
          } else if (rmDirErr && rmDirErr.code !== 'ENOENT' && typeof onCleanupError === 'function') {
            onCleanupError(toSafeErrorCode(rmDirErr, 'ERR_MAIN_HOOK_CLEANUP_ROOT'));
          }
        }
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT' && typeof onCleanupError === 'function') {
        onCleanupError(toSafeErrorCode(err, 'ERR_MAIN_HOOK_CLEANUP_ROOT'));
      }
    }
  };
  return cleanup;
}

function materializeVerifiedSnapshotFiles(tempDirReal, filesMap, writtenFiles, createdDirs) {
  const sortedKeys = Array.from(filesMap.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const materializedByKey = new Map();
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const posixKey = sortedKeys[i];
    const segments = validateSnapshotRelativePosixKey(posixKey);
    const rec = filesMap.get(posixKey);
    if (!rec || (!Buffer.isBuffer(rec.buf) && !ArrayBuffer.isView(rec.buf))) {
      throw new Error('ERR_MAIN_HOOK_INVALID_SNAPSHOT_BUFFER');
    }
    const buf = Buffer.isBuffer(rec.buf)
      ? rec.buf
      : Buffer.from(rec.buf.buffer, rec.buf.byteOffset, rec.buf.byteLength);
    const expectedSha = sha256Hex(buf);
    if (typeof rec.sha256 === 'string' && rec.sha256 !== expectedSha) {
      throw new Error('ERR_MAIN_HOOK_SNAPSHOT_HASH_MISMATCH');
    }
    const parentDir = ensureMaterializedSubdirChain(tempDirReal, segments, createdDirs);
    const targetPath = path.join(parentDir, segments[segments.length - 1]);
    const relCheck = path.relative(tempDirReal, path.resolve(targetPath));
    if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
      throw new Error('ERR_MAIN_HOOK_MATERIALIZE_ESCAPE');
    }
    writeFullBufferExclusive(targetPath, buf, (createdPath) => writtenFiles.push(createdPath));
    const writtenStat = lstatSafeNoFollow(targetPath, fs, { bigint: true });
    if (
      !writtenStat ||
      writtenStat.isSymbolicLink() ||
      !writtenStat.isFile() ||
      statNlinkExceedsOne(writtenStat) ||
      Number(writtenStat.size) !== buf.length
    ) {
      throw new Error('ERR_MAIN_HOOK_MATERIALIZE_VERIFY_FAILED');
    }
    const verifyRead = readFileBoundedNoFollowSync(targetPath, { maxBytes: Math.max(1, buf.length) });
    if (!verifyRead.ok || !verifyRead.buffer || verifyRead.buffer.length !== buf.length || sha256Hex(verifyRead.buffer) !== expectedSha) {
      throw new Error('ERR_MAIN_HOOK_MATERIALIZE_VERIFY_FAILED');
    }
    chmodBestEffort(targetPath, 0o400);
    materializedByKey.set(posixKey, fs.realpathSync(targetPath));
  }
  return materializedByKey;
}

/**
 * Materializes a SHA-256-verified plugin snapshot into a private temporary directory and loads
 * the entry via Node's native `module.createRequire(entryRealPath)` without dynamic code evaluation APIs.
 *
 * @param {Record<string, unknown>} snapshot
 * @param {unknown} entryRelPosix
 * @param {{ onCleanupError?: (code: string) => void }} [options]
 * @returns {{ exports: unknown, cleanup: () => void, tempDir: string }}
 */
function executeVerifiedMainHookBundle(snapshot, entryRelPosix, { onCleanupError = null } = {}) {
  if (!snapshot || !(snapshot.files instanceof Map) || typeof entryRelPosix !== 'string' || !snapshot.files.has(entryRelPosix)) {
    throw new Error(`ERR_MAIN_HOOK_ENTRY_MISSING_IN_SNAPSHOT:${entryRelPosix}`);
  }
  validateSnapshotRelativePosixKey(entryRelPosix);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-mh-'));
  const writtenFiles = [];
  const createdDirs = [];
  let cleanup = createMaterializedCleanupFn(tempDir, writtenFiles, createdDirs, onCleanupError);
  activeMaterializedCleanups.add(cleanup);
  ensureExitCleanupRegistered();
  const assertValidRootTempDir = (st) => {
    if (!st || st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error('ERR_MAIN_HOOK_TEMP_DIR_INVALID');
    }
  };
  const requireEntryRealPath = (map, key) => {
    const val = map.get(key);
    if (!val) throw new Error(`ERR_MAIN_HOOK_ENTRY_MISSING_IN_SNAPSHOT:${key}`);
    return val;
  };

  try {
    chmodBestEffort(tempDir, 0o700);
    assertValidRootTempDir(lstatSafeNoFollow(tempDir, fs, { bigint: true }));
    const tempDirReal = fs.realpathSync(tempDir);
    if (tempDirReal !== tempDir) {
      activeMaterializedCleanups.delete(cleanup);
      cleanup = createMaterializedCleanupFn(tempDirReal, writtenFiles, createdDirs, onCleanupError);
      activeMaterializedCleanups.add(cleanup);
    }
    const materializedByKey = materializeVerifiedSnapshotFiles(tempDirReal, snapshot.files, writtenFiles, createdDirs);
    const entryRealPath = requireEntryRealPath(materializedByKey, entryRelPosix);
    if (entryRelPosix.toLowerCase().endsWith('.json')) {
      const rec = snapshot.files.get(entryRelPosix);
      return { exports: parseSafeJson(rec.buf.toString('utf8')), cleanup, tempDir: tempDirReal };
    }
    // Trust boundary: `mainHook` is explicitly SHA-256-pinned trusted Node code loaded via
    // native CJS `createRequire` from the verified private temp dir (NOT an untrusted VM sandbox).
    const modReq = moduleBuiltin.createRequire(entryRealPath);
    const exportsObj = modReq(entryRealPath);
    return { exports: exportsObj, cleanup, tempDir: tempDirReal };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Compatibility wrapper returning the loaded module exports directly and cleaning up the
 * private materialized temp directory in `finally` before returning.
 *
 * @param {Record<string, unknown>} snapshot
 * @param {unknown} entryRelPosix
 * @param {{ onCleanupError?: (err: unknown) => void }} [opts]
 * @returns {unknown}
 */
function executeInMemoryMainHookBundle(snapshot, entryRelPosix, opts = {}) {
  const loaded = executeVerifiedMainHookBundle(snapshot, entryRelPosix, opts);
  try {
    return loaded.exports;
  } finally {
    if (typeof loaded.cleanup === 'function') {
      try {
        loaded.cleanup();
      } catch (cleanupErr) {
        if (opts && typeof opts.onCleanupError === 'function') {
          opts.onCleanupError(cleanupErr);
        }
      }
    }
  }
}

function extractSnapshotErrorReason(err) {
  const codeCand = extractRawSnapshotErrorCode(err, 'ERR_BUNDLE_SNAPSHOT_FAILED');
  return isStrictDiagnosticCode(codeCand) ? codeCand : 'ERR_BUNDLE_SNAPSHOT_FAILED';
}

function finalizeVerifiedRendererBundle(snapshot, manifest, policy, strictTrustPolicy) {
  const expectedManifestSha =
    manifest && manifest.integrity && typeof manifest.integrity.rendererBundleSha256 === 'string'
      ? manifest.integrity.rendererBundleSha256
      : null;
  if (expectedManifestSha && expectedManifestSha !== snapshot.bundleSha256) {
    return {
      ok: false,
      reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
      expectedSha256: expectedManifestSha,
      actualSha256: snapshot.bundleSha256,
    };
  }

  const decision = evaluateTrustDecision(
    manifest,
    { rendererBundleSha256: snapshot.bundleSha256 },
    policy,
    { strictTrustPolicy, checkTarget: CAPABILITIES.RENDERER }
  );
  if (!decision.ok) {
    return {
      ok: false,
      reason: decision.reason,
      bundleSha256: snapshot.bundleSha256,
      decision,
    };
  }

  return {
    ok: true,
    snapshot,
    bundleSha256: snapshot.bundleSha256,
    entryKey: snapshot.entryKey,
    fileCount: snapshot.fileCount,
    totalBytes: snapshot.totalBytes,
    effectiveTrustLevel: decision.effectiveTrustLevel,
    pinned: decision.pinned,
  };
}

function readOwnStrictTrustPolicy(options) {
  if (!options || typeof options !== 'object') return true;
  return Object.hasOwn(options, 'strictTrustPolicy') ? options.strictTrustPolicy !== false : true;
}

function readOwnOnCleanupError(options) {
  if (!options || typeof options !== 'object') return null;
  if (Object.hasOwn(options, 'onCleanupError') && typeof options.onCleanupError === 'function') {
    return options.onCleanupError;
  }
  if (Object.hasOwn(options, 'recordDiag') && typeof options.recordDiag === 'function') {
    return (code) => options.recordDiag('warn', 'MAIN_HOOK_TEMP_CLEANUP_ERR', code);
  }
  return null;
}

/**
 * Reads a modular CJS renderer bundle ONCE into memory, verifies manifest integrity and host
 * trust-policy SHA-256 pinning, and returns the verified snapshot for zero-TOCTOU execution.
 *
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
function readVerifiedRendererBundle(pluginRootDir, manifest, policy, options = {}) {
  const strictTrustPolicy = readOwnStrictTrustPolicy(options);
  const entry = manifest && Object.hasOwn(manifest, 'entry') && manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  const bundleSpec =
    entry && Object.hasOwn(entry, 'rendererBundle') && entry.rendererBundle && typeof entry.rendererBundle === 'object'
      ? entry.rendererBundle
      : null;
  if (!bundleSpec) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }

  let snapshot;
  try {
    snapshot = snapshotRendererBundleInMemory(pluginRootDir, bundleSpec, {
      mainHookScript: Object.hasOwn(entry, 'mainHookScript') && entry.mainHookScript ? entry.mainHookScript : null,
    });
  } catch (err) {
    const reason = extractSnapshotErrorReason(err);
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }

  return finalizeVerifiedRendererBundle(snapshot, manifest, policy, strictTrustPolicy);
}

/**
 * Asynchronously reads a modular CJS renderer bundle ONCE into memory via `node:fs/promises`,
 * verifies manifest integrity and host trust-policy SHA-256 pinning, and returns the verified snapshot.
 *
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function readVerifiedRendererBundleAsync(pluginRootDir, manifest, policy, options = {}) {
  const strictTrustPolicy = readOwnStrictTrustPolicy(options);
  const entry = manifest && Object.hasOwn(manifest, 'entry') && manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  const bundleSpec =
    entry && Object.hasOwn(entry, 'rendererBundle') && entry.rendererBundle && typeof entry.rendererBundle === 'object'
      ? entry.rendererBundle
      : null;
  if (!bundleSpec) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }

  let snapshot;
  try {
    snapshot = await snapshotRendererBundleInMemoryAsync(pluginRootDir, bundleSpec, {
      mainHookScript: Object.hasOwn(entry, 'mainHookScript') && entry.mainHookScript ? entry.mainHookScript : null,
    });
  } catch (err) {
    const reason = extractSnapshotErrorReason(err);
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }

  return finalizeVerifiedRendererBundle(snapshot, manifest, policy, strictTrustPolicy);
}

function precheckMainHookStrictPolicy(manifest, policy, strictTrustPolicy) {
  if (!strictTrustPolicy) return null;
  const approvedMap =
    policy && Object.hasOwn(policy, 'approved') && policy.approved && typeof policy.approved === 'object' && !Array.isArray(policy.approved)
      ? policy.approved
      : null;
  const pluginId = manifest && Object.hasOwn(manifest, 'pluginId') ? manifest.pluginId : null;
  const record =
    approvedMap && typeof pluginId === 'string' && Object.hasOwn(approvedMap, pluginId) ? approvedMap[pluginId] : null;
  if (!record || typeof record !== 'object') {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_NOT_APPROVED',
      decision: { ok: false, reason: 'ERR_TRUST_POLICY_NOT_APPROVED', effectiveTrustLevel: TRUST_LEVELS.RESTRICTED },
    };
  }
  const ownMainHookSha = Object.hasOwn(record, 'mainHookBundleSha256') ? record.mainHookBundleSha256 : null;
  if (typeof ownMainHookSha !== 'string' || !SHA256_HEX_RE.test(ownMainHookSha)) {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN',
      decision: {
        ok: false,
        reason: 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN',
        effectiveTrustLevel: TRUST_LEVELS.RESTRICTED,
      },
    };
  }
  return null;
}

function validateMainHookEntryStat(entryStat) {
  if (!entryStat) return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_MISSING' };
  if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
  }
  return null;
}

function toClosedMainHookErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && isStrictDiagnosticCode(err.code) ? err.code : fallback;
  return normalizeHostDiagnostic({ code }).code;
}

function finalizeAndExecuteMainHook(snapshot, realEntry, manifest, policy, strictTrustPolicy, onCleanupError = null) {
  const relEntry = path.relative(snapshot.realRoot, realEntry);
  if (!relEntry || relEntry.startsWith('..') || path.isAbsolute(relEntry)) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ESCAPES_PLUGIN_ROOT' };
  }
  const entryPosix = toPosixPath(relEntry);

  const manifestIntegrity = manifest && Object.hasOwn(manifest, 'integrity') ? manifest.integrity : null;
  const expectedMainSha =
    manifestIntegrity && Object.hasOwn(manifestIntegrity, 'mainHookBundleSha256') ? manifestIntegrity.mainHookBundleSha256 : null;
  if (expectedMainSha && expectedMainSha !== snapshot.bundleSha256) {
    return {
      ok: false,
      reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
      expectedSha256: expectedMainSha,
      actualSha256: snapshot.bundleSha256,
    };
  }

  const decision = evaluateTrustDecision(
    manifest,
    { mainHookBundleSha256: snapshot.bundleSha256 },
    policy,
    { strictTrustPolicy, checkTarget: CAPABILITIES.MAIN_HOOK }
  );
  if (!decision.ok) {
    return {
      ok: false,
      reason: decision.reason,
      bundleSha256: snapshot.bundleSha256,
      decision,
    };
  }

  try {
    const loaded = executeVerifiedMainHookBundle(snapshot, entryPosix, {
      onCleanupError: typeof onCleanupError === 'function' ? onCleanupError : undefined,
    });
    return {
      ok: true,
      exports: loaded.exports,
      cleanup: loaded.cleanup,
      bundleSha256: snapshot.bundleSha256,
      effectiveTrustLevel: decision.effectiveTrustLevel,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_COMPILE_OR_EXEC_FAILED',
      error: toClosedMainHookErrCode(err, 'ERR_MAIN_HOOK_COMPILE_OR_EXEC_FAILED'),
      bundleSha256: snapshot.bundleSha256,
    };
  }
}

/**
 * Loads a SHA-256-verified trusted `mainHook` bundle via private temp-dir materialization and native CJS `createRequire`.
 *
 * @param {string} entryPath
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean, onCleanupError?: Function, recordDiag?: Function }} [options]
 * @returns {{ ok: boolean, exports?: unknown, bundleSha256?: string, effectiveTrustLevel?: string, reason?: string, error?: string, expectedSha256?: string, actualSha256?: string, decision?: Record<string, unknown>, diagnostic?: Record<string, unknown> }}
 */
function loadVerifiedMainHookModule(entryPath, pluginRootDir, manifest, policy, options = {}) {
  const strictTrustPolicy = readOwnStrictTrustPolicy(options);
  const onCleanupError = readOwnOnCleanupError(options);
  const preErr = precheckMainHookStrictPolicy(manifest, policy, strictTrustPolicy);
  if (preErr) return preErr;

  let snapshot;
  try {
    snapshot = snapshotPluginBundleInMemory(pluginRootDir);
  } catch (err) {
    const reason = extractSnapshotErrorReason(err);
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }

  if (typeof entryPath !== 'string' || !entryPath.trim() || isUnsafePlatformPath(entryPath)) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_UNSAFE_PATH' };
  }
  try {
    if (hasUnsafeAncestorDirectory(entryPath)) return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    const statErr = validateMainHookEntryStat(lstatSafeNoFollow(entryPath));
    if (statErr) return statErr;
  } catch (err) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED', error: toClosedMainHookErrCode(err, 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED') };
  }

  let realEntry;
  try {
    realEntry = fs.realpathSync(entryPath);
  } catch (err) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_MISSING', error: toClosedMainHookErrCode(err, 'ERR_MAIN_HOOK_ENTRY_MISSING') };
  }
  return finalizeAndExecuteMainHook(snapshot, realEntry, manifest, policy, strictTrustPolicy, onCleanupError);
}

/**
 * Asynchronously snapshots and verifies a trusted `mainHookScript` bundle via `fs.promises`,
 * then loads it via private temp-dir materialization and native CJS `createRequire`.
 *
 * @param {string} entryPath
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean, onCleanupError?: Function, recordDiag?: Function }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function loadVerifiedMainHookModuleAsync(entryPath, pluginRootDir, manifest, policy, options = {}) {
  const strictTrustPolicy = readOwnStrictTrustPolicy(options);
  const onCleanupError = readOwnOnCleanupError(options);
  const preErr = precheckMainHookStrictPolicy(manifest, policy, strictTrustPolicy);
  if (preErr) return preErr;

  let snapshot;
  try {
    snapshot = await snapshotPluginBundleInMemoryAsync(pluginRootDir);
  } catch (err) {
    const reason = extractSnapshotErrorReason(err);
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }

  if (typeof entryPath !== 'string' || !entryPath.trim() || isUnsafePlatformPath(entryPath)) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_UNSAFE_PATH' };
  }
  try {
    if (await hasUnsafeAncestorDirectoryAsync(entryPath)) return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    const statErr = validateMainHookEntryStat(await lstatSafeNoFollowAsync(entryPath));
    if (statErr) return statErr;
  } catch (err) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED', error: toClosedMainHookErrCode(err, 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED') };
  }

  let realEntry;
  try {
    realEntry = await fs.promises.realpath(entryPath);
  } catch (err) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_MISSING', error: toClosedMainHookErrCode(err, 'ERR_MAIN_HOOK_ENTRY_MISSING') };
  }
  return finalizeAndExecuteMainHook(snapshot, realEntry, manifest, policy, strictTrustPolicy, onCleanupError);
}

module.exports = {
  TRUST_POLICY_SCHEMA_VERSION,
  sha256Hex,
  loadTrustPolicyFile,
  loadTrustPolicyFileAsync,
  snapshotPluginBundleInMemory,
  snapshotPluginBundleInMemoryAsync,
  computeRendererBundleSha256,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
  executeVerifiedMainHookBundle,
  executeInMemoryMainHookBundle,
  readVerifiedRendererBundle,
  readVerifiedRendererBundleAsync,
  loadVerifiedMainHookModule,
  loadVerifiedMainHookModuleAsync,
};
