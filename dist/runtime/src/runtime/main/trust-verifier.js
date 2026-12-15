'use strict';

/**
 * Zero-TOCTOU TrustVerifier & Memory-Backed Isolated CJS Loader.
 *
 * - Single-Snapshot Read-Then-Execute for `rendererBundle`: reads disk ONCE, computes SHA-256,
 *   evaluates Default-Deny `trust-policy.json`, and returns that EXACT buffer string.
 * - Memory-Backed CJS Loader for `mainHookScript`:
 *   1) Resolves `pluginRoot` via `fs.realpathSync` and reads all `.js`/`.cjs`/`.json` files
 *      inside `realRoot` ONCE into a normalized POSIX-keyed `Map` (rejecting any symlink escape).
 *   2) Computes deterministic `bundleSha256` from sorted `(relPosixPath + "\0" + sha256(buf))`.
 *   3) Enforces Default-Deny `evaluateTrustDecision` against host `trust-policy.json`.
 *   4) Compiles and runs modules via `vm.runInThisContext` with a restricted `require`:
 *      - Relative specs (`./`, `../`, `.js`/`.cjs`/`.json`/`/index.js`/`/index.cjs`) resolved
 *        EXCLUSIVELY from the verified memory `Map` (ZERO post-hash disk reads).
 *      - Pre-registers `moduleCache` BEFORE executing module body (supports circular CJS requires).
 *      - Minimal safe built-in allowlist (`path`, `crypto`, `events`, `util`, `url`).
 *      - Blocks `require()` of absolute paths, `file://`, `node_modules`, `.mjs`, `electron`, `fs`,
 *        `child_process`, and `module` (TOCTOU & casual-`require()` guard on SHA-256-pinned trusted
 *        Node code — NOT an OS sandbox; full OS process isolation is deferred to SidecarBridge v2.1.0).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { evaluateTrustDecision, SHA256_HEX_RE } = require('../../core/trust-policy-port');
const { TRUST_LEVELS, CAPABILITIES, BOUNDED_READ_FAILURE_KINDS, CORE_ERROR_CODES, freezeEnum } = require('../../core/domain-enums');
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

const SAFE_MAIN_HOOK_BUILTINS = freezeEnum({
  path: require('node:path'),
  'node:path': require('node:path'),
  crypto: require('node:crypto'),
  'node:crypto': require('node:crypto'),
  events: require('node:events'),
  'node:events': require('node:events'),
  util: require('node:util'),
  'node:util': require('node:util'),
  url: require('node:url'),
  'node:url': require('node:url'),
});

const ALLOWED_BUNDLE_EXTS = new Set(['.js', '.cjs', '.json']);
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_DIRS = 256;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_TRUST_POLICY_BYTES = 512 * 1024;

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
  const approved = parsed.approved && typeof parsed.approved === 'object' && !Array.isArray(parsed.approved) ? parsed.approved : {};
  return { ok: true, policy: { schemaVersion: 2, approved }, missing: false };
}

const TRUST_POLICY_SCHEMA_VERSION = 2;

function createEmptyTrustPolicy() {
  return { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
}

/**
 * Loads and validates the host's SHA-256 trust policy JSON file with no-follow and size checks.
 *
 * @param {string | null} trustPolicyPath
 * @returns {{ ok: boolean, policy?: Record<string, unknown>, missing?: boolean, reason?: string, error?: string }}
 */
function loadTrustPolicyFile(trustPolicyPath) {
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
  try {
    const readRes = readFileBoundedNoFollowSync(trustPolicyPath, {
      maxBytes: MAX_TRUST_POLICY_BYTES,
      encoding: 'utf8',
    });
    return parseTrustPolicyReadRes(readRes);
  } catch (_err) {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_READ_FAILED',
      error: 'ERR_TRUST_POLICY_READ_FAILED',
      policy: createEmptyTrustPolicy(),
    };
  }
}

/**
 * Asynchronously loads and validates the host's SHA-256 trust policy JSON file with no-follow and size checks.
 *
 * @param {string | null} trustPolicyPath
 * @returns {Promise<{ ok: boolean, policy?: Record<string, unknown>, missing?: boolean, reason?: string, error?: string }>}
 */
async function loadTrustPolicyFileAsync(trustPolicyPath) {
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
  try {
    const readRes = await readFileBoundedNoFollowAsync(trustPolicyPath, {
      maxBytes: MAX_TRUST_POLICY_BYTES,
      encoding: 'utf8',
    });
    return parseTrustPolicyReadRes(readRes);
  } catch (_err) {
    return {
      ok: false,
      reason: 'ERR_TRUST_POLICY_READ_FAILED',
      error: 'ERR_TRUST_POLICY_READ_FAILED',
      policy: createEmptyTrustPolicy(),
    };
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

/**
 * Single-pass realpath-confined snapshot of plugin JS/CJS/JSON tree for mainHook bundle hashing.
 * Tracks `visitedDirs` to prevent symlink/junction directory cycle DoS.
 *
 * @param {string} pluginRootDir
 * @returns {Record<string, unknown>}
 */
function snapshotPluginBundleInMemory(pluginRootDir) {
  if (typeof pluginRootDir !== 'string' || !pluginRootDir.trim() || isUnsafePlatformPath(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (hasUnsafeAncestorDirectory(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:ancestor');
  }
  const rootStat = lstatSafeNoFollow(pluginRootDir);
  if (!rootStat) {
    throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:root');
  }
  const realRoot = fs.realpathSync(pluginRootDir);
  const files = new Map(); // posixRel -> { buf, sha256, realPath }
  const visitedDirs = new Set([realRoot]);
  let totalBytes = 0;

  function walk(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full)) throw new Error(`ERR_BUNDLE_UNSAFE_PATH:${ent.name}`);
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : lstatSafeNoFollow(full, fs, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
      const realFull = fs.realpathSync(full);
      const st = lstatSafeNoFollow(realFull, fs, { bigint: true });
      const relFromRoot = assertBundleEntryConfined(realRoot, ent.name, entryStat, realFull, st);
      if (st.isDirectory()) {
        if (visitedDirs.has(realFull)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${ent.name}`);
        if (visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
        visitedDirs.add(realFull);
        walk(realFull);
      } else if (st.isFile()) {
        if (statNlinkExceedsOne(st)) throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
        if (!ALLOWED_BUNDLE_EXTS.has(path.extname(realFull).toLowerCase())) continue;
        if (files.size >= MAX_BUNDLE_FILES) throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
        const remainingBudget = MAX_BUNDLE_TOTAL_BYTES - totalBytes;
        if (statSizeExceedsLimit(st, MAX_BUNDLE_TOTAL_BYTES) || statSizeExceedsLimit(st, remainingBudget)) {
          throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
        }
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
  if (typeof pluginRootDir !== 'string' || !pluginRootDir.trim() || isUnsafePlatformPath(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (await hasUnsafeAncestorDirectoryAsync(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:ancestor');
  }
  const rootStat = await lstatSafeNoFollowAsync(pluginRootDir);
  if (!rootStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:root');
  }
  const realRoot = await fs.promises.realpath(pluginRootDir);
  const files = new Map();
  const visitedDirs = new Set([realRoot]);
  let totalBytes = 0;

  async function walk(dirPath) {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full)) throw new Error(`ERR_BUNDLE_UNSAFE_PATH:${ent.name}`);
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : await lstatSafeNoFollowAsync(full, fs.promises, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
      const realFull = await fs.promises.realpath(full);
      const st = await lstatSafeNoFollowAsync(realFull, fs.promises, { bigint: true });
      const relFromRoot = assertBundleEntryConfined(realRoot, ent.name, entryStat, realFull, st);
      if (st.isDirectory()) {
        if (visitedDirs.has(realFull)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${ent.name}`);
        if (visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
        visitedDirs.add(realFull);
        await walk(realFull);
      } else if (st.isFile()) {
        if (statNlinkExceedsOne(st)) throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
        if (!ALLOWED_BUNDLE_EXTS.has(path.extname(realFull).toLowerCase())) continue;
        if (files.size >= MAX_BUNDLE_FILES) throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
        const remainingBudget = MAX_BUNDLE_TOTAL_BYTES - totalBytes;
        if (statSizeExceedsLimit(st, MAX_BUNDLE_TOTAL_BYTES) || statSizeExceedsLimit(st, remainingBudget)) {
          throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
        }
        const readRes = await readFileBoundedNoFollowAsync(realFull, { maxBytes: remainingBudget });
        totalBytes = recordBundleReadResult(files, ent.name, relFromRoot, realFull, readRes, totalBytes);
      }
    }
  }

  await walk(realRoot);
  return { realRoot, files, bundleSha256: computePluginBundleSha256(files) };
}

function resolveInMemorySpec(fromPosixKey, spec, filesMap) {
  if (typeof spec !== 'string' || !spec) {
    throw new Error('ERR_INVALID_REQUIRE_SPEC');
  }
  if (spec.includes('\0') || /^file:/i.test(spec) || path.isAbsolute(spec) || /^[A-Za-z]:/.test(spec)) {
    throw new Error(`ERR_FORBIDDEN_REQUIRE_PATH:${spec}`);
  }
  if (spec.endsWith('.mjs')) {
    throw new Error(`ERR_FORBIDDEN_ESM_REQUIRE:${spec}`);
  }
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    throw new Error(`ERR_FORBIDDEN_EXTERNAL_REQUIRE:${spec}`);
  }

  const fromDir = path.posix.dirname(fromPosixKey);
  const joined = path.posix.normalize(path.posix.join(fromDir === '.' ? '' : fromDir, spec));
  if (!joined || joined === '..' || joined.startsWith('../') || joined.startsWith('/')) {
    throw new Error(`ERR_REQUIRE_ESCAPES_PLUGIN_ROOT:${spec}`);
  }

  const candidates = [joined, `${joined}.js`, `${joined}.cjs`, `${joined}.json`, `${joined}/index.js`, `${joined}/index.cjs`];
  for (const cand of candidates) {
    if (filesMap.has(cand)) return cand;
  }
  throw new Error(`${CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND}:${spec}`);
}

/**
 * Executes a verified in-memory plugin bundle strictly from `snapshot.files`.
 *
 * @param {Record<string, unknown>} snapshot
 * @param {unknown} entryRelPosix
 * @returns {Record<string, unknown>}
 */
function executeInMemoryMainHookBundle(snapshot, entryRelPosix) {
  if (!snapshot.files.has(entryRelPosix)) {
    throw new Error(`ERR_MAIN_HOOK_ENTRY_MISSING_IN_SNAPSHOT:${entryRelPosix}`);
  }
  const moduleCache = new Map();

  function loadKey(posixKey) {
    if (moduleCache.has(posixKey)) {
      return moduleCache.get(posixKey).exports;
    }
    const rec = snapshot.files.get(posixKey);
    if (!rec) {
      throw new Error(`${CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND}:${posixKey}`);
    }
    const mod = { exports: {}, id: posixKey, filename: rec.realPath, loaded: false };
    // Pre-register before execution for circular CJS require compatibility
    moduleCache.set(posixKey, mod);

    if (posixKey.endsWith('.json')) {
      mod.exports = parseSafeJson(rec.buf.toString('utf8'));
      mod.loaded = true;
      return mod.exports;
    }

    const localRequire = (spec) => {
      if (Object.hasOwn(SAFE_MAIN_HOOK_BUILTINS, spec)) {
        return SAFE_MAIN_HOOK_BUILTINS[spec];
      }
      const targetKey = resolveInMemorySpec(posixKey, spec, snapshot.files);
      return loadKey(targetKey);
    };

    const source = rec.buf.toString('utf8').replace(/^#![^\r\n]*/, '');
    // Trust boundary: executes explicitly SHA-256-approved trusted Node code in Main
    // strictly from the verified in-memory bundle (eliminating post-hash TOCTOU & casual external requires,
    // shadowing `process` as defense-in-depth).
    const fn = vm.compileFunction(
      source,
      ['exports', 'require', 'module', '__filename', '__dirname', 'process'],
      {
        filename: `addon-main-hook://${posixKey}`,
      }
    );
    const dirname = path.dirname(rec.realPath);
    fn.call(mod.exports, mod.exports, localRequire, mod, rec.realPath, dirname, undefined);
    mod.loaded = true;
    return mod.exports;
  }

  return loadKey(entryRelPosix);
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
function readVerifiedRendererBundle(pluginRootDir, manifest, policy, { strictTrustPolicy = true } = {}) {
  const entry = manifest && manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  const bundleSpec = entry && entry.rendererBundle && typeof entry.rendererBundle === 'object' ? entry.rendererBundle : null;
  if (!bundleSpec) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }

  let snapshot;
  try {
    snapshot = snapshotRendererBundleInMemory(pluginRootDir, bundleSpec, {
      mainHookScript: entry.mainHookScript || null,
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
async function readVerifiedRendererBundleAsync(pluginRootDir, manifest, policy, { strictTrustPolicy = true } = {}) {
  const entry = manifest && manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  const bundleSpec = entry && entry.rendererBundle && typeof entry.rendererBundle === 'object' ? entry.rendererBundle : null;
  if (!bundleSpec) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }

  let snapshot;
  try {
    snapshot = await snapshotRendererBundleInMemoryAsync(pluginRootDir, bundleSpec, {
      mainHookScript: entry.mainHookScript || null,
    });
  } catch (err) {
    const reason = extractSnapshotErrorReason(err);
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }

  return finalizeVerifiedRendererBundle(snapshot, manifest, policy, strictTrustPolicy);
}

/**
 * Loads a trusted `mainHook` bundle purely from SHA-256-verified in-memory snapshots using a restricted built-in allowlist.
 *
 * @param {string} entryPath
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean }} [options]
 * @returns {{ ok: boolean, exports?: unknown, bundleSha256?: string, effectiveTrustLevel?: string, reason?: string, error?: string, expectedSha256?: string, actualSha256?: string, decision?: Record<string, unknown>, diagnostic?: Record<string, unknown> }}
 */
function loadVerifiedMainHookModule(entryPath, pluginRootDir, manifest, policy, { strictTrustPolicy = true } = {}) {
  // Fail-fast default-deny BEFORE walking/reading disk for unapproved mainHook plugins
  if (strictTrustPolicy) {
    const approvedMap =
      policy && policy.approved && typeof policy.approved === 'object' && !Array.isArray(policy.approved)
        ? policy.approved
        : null;
    const pluginId = manifest && manifest.pluginId;
    const record =
      approvedMap && pluginId && Object.hasOwn(approvedMap, pluginId)
        ? approvedMap[pluginId]
        : null;
    if (!record || typeof record !== 'object') {
      return {
        ok: false,
        reason: 'ERR_TRUST_POLICY_NOT_APPROVED',
        decision: { ok: false, reason: 'ERR_TRUST_POLICY_NOT_APPROVED', effectiveTrustLevel: TRUST_LEVELS.RESTRICTED },
      };
    }
    if (!record.mainHookBundleSha256 || !SHA256_HEX_RE.test(record.mainHookBundleSha256)) {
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
  }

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
    if (hasUnsafeAncestorDirectory(entryPath)) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    }
    const entryStat = lstatSafeNoFollow(entryPath);
    if (!entryStat) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_MISSING' };
    }
    if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED',
      error: err && err.message ? err.message : String(err),
    };
  }

  let realEntry;
  try {
    realEntry = fs.realpathSync(entryPath);
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_ENTRY_MISSING',
      error: err && err.message ? err.message : String(err),
    };
  }
  const relEntry = path.relative(snapshot.realRoot, realEntry);
  if (!relEntry || relEntry.startsWith('..') || path.isAbsolute(relEntry)) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ESCAPES_PLUGIN_ROOT' };
  }
  const entryPosix = toPosixPath(relEntry);

  if (manifest.integrity && manifest.integrity.mainHookBundleSha256 && manifest.integrity.mainHookBundleSha256 !== snapshot.bundleSha256) {
    return {
      ok: false,
      reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
      expectedSha256: manifest.integrity.mainHookBundleSha256,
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
    const exportsObj = executeInMemoryMainHookBundle(snapshot, entryPosix);
    return {
      ok: true,
      exports: exportsObj,
      bundleSha256: snapshot.bundleSha256,
      effectiveTrustLevel: decision.effectiveTrustLevel,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_COMPILE_OR_EXEC_FAILED',
      error: err && err.message ? err.message : String(err),
      bundleSha256: snapshot.bundleSha256,
    };
  }
}

/**
 * Asynchronously snapshots, verifies, and loads a trusted `mainHookScript` module in memory
 * using non-blocking `fs.promises` I/O (zero sync FS calls on the event loop).
 *
 * @param {string} entryPath
 * @param {string} pluginRootDir
 * @param {Record<string, unknown>} manifest
 * @param {Record<string, unknown> | null} policy
 * @param {{ strictTrustPolicy?: boolean }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function loadVerifiedMainHookModuleAsync(entryPath, pluginRootDir, manifest, policy, { strictTrustPolicy = true } = {}) {
  if (strictTrustPolicy) {
    const approvedMap =
      policy && typeof policy === 'object' && policy.approved && typeof policy.approved === 'object'
        ? policy.approved
        : null;
    const approvedEntry =
      approvedMap && manifest && typeof manifest.pluginId === 'string' && Object.hasOwn(approvedMap, manifest.pluginId)
        ? approvedMap[manifest.pluginId]
        : null;
    if (!approvedEntry) {
      return {
        ok: false,
        reason: 'ERR_TRUST_POLICY_NOT_APPROVED',
        decision: { ok: false, reason: 'ERR_TRUST_POLICY_NOT_APPROVED', effectiveTrustLevel: TRUST_LEVELS.RESTRICTED },
      };
    }
    if (typeof approvedEntry.mainHookBundleSha256 !== 'string' || !SHA256_HEX_RE.test(approvedEntry.mainHookBundleSha256)) {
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
  }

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
    if (await hasUnsafeAncestorDirectoryAsync(entryPath)) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    }
    const entryStat = await lstatSafeNoFollowAsync(entryPath);
    if (!entryStat) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_ENTRY_MISSING' };
    }
    if (entryStat.isSymbolicLink() || !entryStat.isFile()) {
      return { ok: false, reason: 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN' };
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED',
      error: err && err.message ? err.message : String(err),
    };
  }

  let realEntry;
  try {
    realEntry = await fs.promises.realpath(entryPath);
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_ENTRY_MISSING',
      error: err && err.message ? err.message : String(err),
    };
  }
  const relEntry = path.relative(snapshot.realRoot, realEntry);
  if (!relEntry || relEntry.startsWith('..') || path.isAbsolute(relEntry)) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_ESCAPES_PLUGIN_ROOT' };
  }
  const entryPosix = toPosixPath(relEntry);

  if (manifest.integrity && manifest.integrity.mainHookBundleSha256 && manifest.integrity.mainHookBundleSha256 !== snapshot.bundleSha256) {
    return {
      ok: false,
      reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
      expectedSha256: manifest.integrity.mainHookBundleSha256,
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
    const exportsObj = executeInMemoryMainHookBundle(snapshot, entryPosix);
    return {
      ok: true,
      exports: exportsObj,
      bundleSha256: snapshot.bundleSha256,
      effectiveTrustLevel: decision.effectiveTrustLevel,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'ERR_MAIN_HOOK_COMPILE_OR_EXEC_FAILED',
      error: err && err.message ? err.message : String(err),
      bundleSha256: snapshot.bundleSha256,
    };
  }
}

module.exports = {
  TRUST_POLICY_SCHEMA_VERSION,
  SAFE_MAIN_HOOK_BUILTINS,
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
  executeInMemoryMainHookBundle,
  readVerifiedRendererBundle,
  readVerifiedRendererBundleAsync,
  loadVerifiedMainHookModule,
  loadVerifiedMainHookModuleAsync,
};
