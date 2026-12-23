'use strict';

/**
 * Electron Native App Auto-Update Reconciler & External Runtime Resolver (Axis 3B — Option 3B-1).
 *
 * Invariants:
 * 1. NEVER executes any binary inside the target app install directory ($INSTDIR)
 *    (specifically forbids running the app executable with ELECTRON_RUN_AS_NODE=1).
 * 2. NEVER calls taskkill / SIGKILL on a running host application.
 * 3. Auto-repatches ONLY when `status === 'UPDATED_UNPATCHED'` and `rolledBackAt == null`,
 *    enforcing a per-asarSha256 circuit breaker and macOS detect-only guardrail.
 * 4. In detached `--handoff` mode, emits an immediate startup ACK and UNCONDITIONALLY
 *    relaunches the target app inside `finally {}` regardless of patch success or error.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  DEFAULT_WAIT_TIMEOUT_MS,
  normalizeReconcileState,
  evaluateReconcileEligibility,
  recordReconcileOutcome,
} = require('../../core/update-survival-port');
const { readAsarArchive, readAsarArchiveAsync, verifyAllAsarIntegrity, sha256Hex } = require('./asar-patcher');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  readFileBoundedNoFollowSync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  unlinkTempNoFollowSafeAsync,
} = require('../fs-safety');
const { BOUNDED_READ_FAILURE_KINDS } = require('../../core/domain-enums');
const { parseSafeJson } = require('../../runtime/shared/safe-json');
const { ASAR_STATUSES, RECONCILE_ACTIONS } = require('./asar-enums');

const MAX_RECONCILE_STATE_BYTES = 256 * 1024;
const SHA256_HEX_64_RE = /^[a-f0-9]{64}$/i;

function isValidNullableStringField(obj, key) {
  if (!Object.hasOwn(obj, key) || obj[key] === null || obj[key] === undefined) return true;
  return typeof obj[key] === 'string';
}

function isValidReconcileStateSchema(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (Object.hasOwn(parsed, 'schemaVersion') && parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
    return false;
  }
  if (Object.hasOwn(parsed, 'failedBySha256') && parsed.failedBySha256 !== undefined) {
    const failed = parsed.failedBySha256;
    if (!failed || typeof failed !== 'object' || Array.isArray(failed)) {
      return false;
    }
    for (const [sha, entry] of Object.entries(failed)) {
      if (!SHA256_HEX_64_RE.test(sha)) return false;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      if (!Number.isInteger(entry.count) || entry.count <= 0) return false;
      if (
        !isValidNullableStringField(entry, 'reason') ||
        !isValidNullableStringField(entry, 'appVersion') ||
        !isValidNullableStringField(entry, 'lastAttemptAt')
      ) {
        return false;
      }
    }
  }
  if (Object.hasOwn(parsed, 'lastSuccess') && parsed.lastSuccess !== null && parsed.lastSuccess !== undefined) {
    const ls = parsed.lastSuccess;
    if (!ls || typeof ls !== 'object' || Array.isArray(ls)) return false;
    if (
      !isValidNullableStringField(ls, 'asarSha256') ||
      !isValidNullableStringField(ls, 'appVersion') ||
      !isValidNullableStringField(ls, 'at')
    ) {
      return false;
    }
  }
  if (!isValidNullableStringField(parsed, 'lastRunAt')) return false;
  return true;
}
const ASAR_WAIT_REASONS = Object.freeze({
  WAITING_FOR_ASAR_CHANGE: 'WAITING_FOR_ASAR_CHANGE',
  WAITING_FOR_ASAR_INTEGRITY: 'WAITING_FOR_ASAR_INTEGRITY',
  WAITING_FOR_UNPATCHED_ASAR: 'WAITING_FOR_UNPATCHED_ASAR',
  WAITING_FOR_ASAR_DIAG: 'WAITING_FOR_ASAR_DIAG',
  WAITING_FOR_ASAR_READABLE: 'WAITING_FOR_ASAR_READABLE',
});

function safeRealpath(targetPath) {
  if (isUnsafePlatformPath(targetPath)) {
    return path.resolve(String(targetPath || ''));
  }
  try {
    const fn = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
    return fn(targetPath);
  } catch (_err) {
    return path.resolve(targetPath);
  }
}

function normalizeComparePath(p, caseInsensitive = false) {
  const resolved = path.resolve(p);
  return caseInsensitive ? resolved.toLowerCase() : resolved;
}

function isRelInside(rel) {
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel))
  );
}

/**
 * Checks whether path inside dir.
 *
 * @param {string} candidatePath
 * @param {string} baseDir
 * @returns {boolean}
 */
function isPathInsideDir(candidatePath, baseDir) {
  if (!candidatePath || !baseDir) return false;
  const caseInsensitive = isFilesystemCaseInsensitiveAtPath(baseDir);
  const candNorm = normalizeComparePath(candidatePath, caseInsensitive);
  const baseNorm = normalizeComparePath(baseDir, caseInsensitive);
  if (isRelInside(path.relative(baseNorm, candNorm))) {
    return true;
  }
  const candReal = normalizeComparePath(safeRealpath(candidatePath), caseInsensitive);
  const baseReal = normalizeComparePath(safeRealpath(baseDir), caseInsensitive);
  return isRelInside(path.relative(baseReal, candReal));
}

function collectForbiddenInstallDirs({ appExecutablePath = null, asarPath = null } = {}) {
  const dirs = [];
  if (typeof appExecutablePath === 'string' && appExecutablePath.trim()) {
    dirs.push(path.dirname(path.resolve(appExecutablePath)));
  }
  if (typeof asarPath === 'string' && asarPath.trim()) {
    const resDir = path.dirname(path.resolve(asarPath));
    dirs.push(resDir);
    const parent = path.dirname(resDir);
    if (parent && parent !== resDir) {
      dirs.push(parent);
    }
  }
  return Array.from(new Set(dirs));
}

/**
 * Checks whether candidate basename is a standard Node.js runtime executable name (`node` or `node.exe`).
 *
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isNodeBinaryBasename(candidatePath) {
  const base = path.basename(String(candidatePath || ''));
  return base === 'node' || base.toLowerCase() === 'node.exe';
}

function resolveCandidateNodeBinaryNames() {
  const hasExePathext =
    typeof process.env.PATHEXT === 'string' && process.env.PATHEXT.toLowerCase().includes('.exe');
  return hasExePathext ? ['node.exe', 'node'] : ['node', 'node.exe'];
}

/**
 * Checks whether allowed external node path.
 *
 * @param {string} candidatePath
 * @param {{ appExecutablePath?: unknown | null, asarPath?: unknown | null, checkExists?: boolean }} [options]
 * @returns {boolean}
 */
function isAllowedExternalNodePath(
  candidatePath,
  { appExecutablePath = null, asarPath = null, checkExists = true } = {}
) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  if (isUnsafePlatformPath(candidatePath)) return false;
  if (!path.isAbsolute(candidatePath)) return false;
  if (!isNodeBinaryBasename(candidatePath)) return false;
  try {
    if (hasUnsafeAncestorDirectory(candidatePath)) return false;
  } catch (_ancErr) {
    return false;
  }
  if (checkExists) {
    try {
      const st = lstatSafeNoFollow(candidatePath, fs, { bigint: true });
      if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return false;
    } catch (_err) {
      return false;
    }
  }
  const forbiddenDirs = collectForbiddenInstallDirs({ appExecutablePath, asarPath });
  for (let i = 0; i < forbiddenDirs.length; i += 1) {
    if (isPathInsideDir(candidatePath, forbiddenDirs[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Resolves external node executable.
 *
 * @param {{ hostDataDir?: unknown | null, appExecutablePath?: unknown | null, asarPath?: unknown | null, preferredNodePath?: unknown | null, currentExecPath?: unknown, envPath?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function resolveExternalNodeExecutable({
  hostDataDir = null,
  appExecutablePath = null,
  asarPath = null,
  preferredNodePath = null,
  currentExecPath = process.execPath,
  envPath = process.env.PATH || '',
} = {}) {
  const binNames = resolveCandidateNodeBinaryNames();
  const candidates = [];

  if (typeof hostDataDir === 'string' && hostDataDir.trim()) {
    for (let i = 0; i < binNames.length; i += 1) {
      candidates.push({ source: 'staged-host-bin', p: path.join(hostDataDir, 'bin', binNames[i]) });
    }
  }
  if (typeof preferredNodePath === 'string' && preferredNodePath.trim()) {
    candidates.push({ source: 'preferred', p: preferredNodePath.trim() });
  }
  if (typeof currentExecPath === 'string' && currentExecPath.trim()) {
    candidates.push({ source: 'current-exec', p: currentExecPath.trim() });
  }
  if (typeof envPath === 'string' && envPath.trim()) {
    const dirs = envPath.split(path.delimiter).map((d) => d.trim()).filter(Boolean);
    for (let i = 0; i < dirs.length; i += 1) {
      for (let j = 0; j < binNames.length; j += 1) {
        candidates.push({ source: 'system-path', p: path.join(dirs[i], binNames[j]) });
      }
    }
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (isAllowedExternalNodePath(c.p, { appExecutablePath, asarPath, checkExists: true })) {
      return { ok: true, nodePath: safeRealpath(c.p), source: c.source };
    }
  }
  return { ok: false, nodePath: null, reason: 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR' };
}

/**
 * Resolves reconcile state path.
 *
 * @param {Record<string, unknown>} paths
 * @returns {string | null}
 */
function resolveReconcileStatePath(paths) {
  if (paths && typeof paths.RECONCILE_STATE_PATH === 'string' && paths.RECONCILE_STATE_PATH.trim()) {
    return paths.RECONCILE_STATE_PATH;
  }
  const base =
    (paths && paths.HOST_DATA_DIR) ||
    (paths && paths.LOADER_SCRIPT_PATH && path.dirname(paths.LOADER_SCRIPT_PATH)) ||
    (paths && paths.ADDONS_DIR && path.dirname(paths.ADDONS_DIR));
  return base ? path.join(base, 'reconcile-state.json') : null;
}

function createCorruptReconcileState(error) {
  return {
    ...normalizeReconcileState(null),
    corrupted: true,
    error: String(error || 'ERR_RECONCILE_STATE_CORRUPTED'),
  };
}

/**
 * Reads reconcile state.
 *
 * @param {string} statePath
 * @returns {Record<string, unknown>}
 */
function readReconcileState(statePath) {
  if (!statePath || typeof statePath !== 'string') {
    return normalizeReconcileState(null);
  }
  if (isUnsafePlatformPath(statePath)) {
    return createCorruptReconcileState('ERR_RECONCILE_STATE_UNSAFE_PATH');
  }
  try {
    const readRes = readFileBoundedNoFollowSync(statePath, {
      maxBytes: MAX_RECONCILE_STATE_BYTES,
      encoding: 'utf8',
    });
    if (!readRes.ok) {
      if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
        return normalizeReconcileState(null);
      }
      return createCorruptReconcileState(`ERR_RECONCILE_STATE_${readRes.kind || 'READ_FAILED'}`);
    }
    if (typeof readRes.text !== 'string') {
      return createCorruptReconcileState('ERR_RECONCILE_STATE_READ_FAILED');
    }
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createCorruptReconcileState('ERR_RECONCILE_STATE_INVALID_JSON');
    }
    if (!isValidReconcileStateSchema(parsed)) {
      return createCorruptReconcileState('ERR_RECONCILE_STATE_SCHEMA_INVALID');
    }
    return normalizeReconcileState(parsed);
  } catch (err) {
    return createCorruptReconcileState(err && err.message ? err.message : 'ERR_RECONCILE_STATE_CORRUPTED');
  }
}

/**
 * Atomically persists normalized auto-update reconciliation state to disk.
 *
 * @param {string} statePath
 * @param {Record<string, unknown> | null} state
 * @returns {void}
 */
function writeReconcileState(statePath, state) {
  if (!statePath || typeof statePath !== 'string') return;
  writeAtomicUtf8FileSafe(statePath, JSON.stringify(normalizeReconcileState(state), null, 2) + '\n', {
    maxBytes: MAX_RECONCILE_STATE_BYTES,
    mode: 0o600,
    dirMode: 0o700,
    tmpPrefix: 'reconcile-state',
    errPrefix: 'ERR_RECONCILE_STATE',
    throwOnError: true,
  });
}

function extractFailureReason(installResult) {
  if (!installResult || typeof installResult !== 'object') return 'ERR_RECONCILE_INSTALL_FAILED';
  if (installResult.asar && typeof installResult.asar.status === 'string' && installResult.asar.status) {
    return installResult.asar.status;
  }
  if (typeof installResult.reason === 'string' && installResult.reason) return installResult.reason;
  if (typeof installResult.phase === 'string' && installResult.phase) return installResult.phase;
  if (typeof installResult.error === 'string' && installResult.error) return installResult.error;
  return 'ERR_RECONCILE_INSTALL_FAILED';
}

/**
 * Reconciles electron host.
 *
 * @param {unknown} ctx
 * @param {Record<string, Function>} lifecyclePort
 * @param {{ hostVersion?: unknown, platform?: unknown, detectOnly?: boolean | null, forceMacAutoRepatch?: boolean, maxFailuresPerSha?: number, nowIso?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function reconcileElectronHost(
  ctx,
  lifecyclePort,
  {
    hostVersion,
    platform,
    detectOnly,
    forceMacAutoRepatch = false,
    maxFailuresPerSha = 1,
    nowIso = () => new Date().toISOString(),
  } = {}
) {
  const statePath = resolveReconcileStatePath(ctx && ctx.paths);
  const state = readReconcileState(statePath);
  const diag = lifecyclePort.diagnoseHost(ctx);
  if (state && state.corrupted) {
    return {
      ok: false,
      action: RECONCILE_ACTIONS.FAILED,
      reason: 'ERR_RECONCILE_STATE_CORRUPTED',
      error: state.error,
      asarSha256: (diag && diag.asarSha256) || null,
      appVersion: (diag && diag.appVersion) || null,
      statePath,
      diag,
    };
  }
  const resolveDetectOnlyFn =
    ctx?.activeProfile?.updateSurvival?.resolveDetectOnly ||
    ctx?.profile?.updateSurvival?.resolveDetectOnly ||
    null;
  let effectiveDetectOnly = false;
  if (typeof detectOnly === 'boolean') {
    effectiveDetectOnly = detectOnly;
  } else if (typeof resolveDetectOnlyFn === 'function') {
    effectiveDetectOnly = Boolean(platform === undefined ? resolveDetectOnlyFn() : resolveDetectOnlyFn(platform));
  }
  const elig = evaluateReconcileEligibility({
    diag,
    state,
    detectOnly: effectiveDetectOnly,
    forceMacAutoRepatch,
    maxFailuresPerSha,
  });

  if (!elig.eligible) {
    return {
      ok: true,
      action: RECONCILE_ACTIONS.SKIPPED,
      reason: elig.reason,
      asarSha256: elig.asarSha256 || null,
      appVersion: (diag && diag.appVersion) || null,
      statePath,
      diag,
    };
  }

  let installRes;
  try {
    installRes = lifecyclePort.installHost(ctx, {
      refreshOrig: true,
      hostVersion,
    });
  } catch (err) {
    installRes = {
      ok: false,
      reason: err && err.message ? err.message : String(err),
    };
  }

  const failureReason = installRes && installRes.ok ? null : extractFailureReason(installRes);
  const nextState = recordReconcileOutcome(state, {
    asarSha256: elig.asarSha256,
    ok: Boolean(installRes && installRes.ok),
    reason: failureReason,
    appVersion: elig.appVersion,
    nowIso: nowIso(),
  });
  writeReconcileState(statePath, nextState);

  return {
    ok: Boolean(installRes && installRes.ok),
    action: installRes && installRes.ok ? RECONCILE_ACTIONS.REPATCHED : RECONCILE_ACTIONS.FAILED,
    reason: failureReason || (installRes && installRes.status) || ASAR_STATUSES.INSTALLED,
    asarSha256: elig.asarSha256,
    appVersion: elig.appVersion,
    statePath,
    installResult: installRes,
  };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function evaluateAsarProbeStat(st, prevAsarSha) {
  if (!st) return { ready: false, reason: 'ASAR_MISSING' };
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0) return { ready: false, reason: 'ASAR_EMPTY' };
  return { ready: true, size: st.size, mtimeMs: st.mtimeMs, prevAsarSha };
}

function evaluateAsarArchiveReady(archive, prevBundleSha, ctx, lifecyclePort) {
  const sha = sha256Hex(archive.buf);
  if (prevBundleSha && sha.toLowerCase() === String(prevBundleSha).toLowerCase()) {
    return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_ASAR_CHANGE, sha };
  }
  if (!verifyAllAsarIntegrity(archive)) {
    return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_ASAR_INTEGRITY, sha };
  }
  // Never treat an already-patched archive as ready when prevBundleSha is absent/stale.
  if (lifecyclePort && typeof lifecyclePort.diagnoseHost === 'function' && ctx) {
    try {
      const diag = lifecyclePort.diagnoseHost(ctx);
      if (diag && diag.hostInstalled === true) {
        return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_UNPATCHED_ASAR, sha };
      }
    } catch (_diagErr) {
      return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_ASAR_DIAG };
    }
  }
  return { ok: true, sha, appVersion: archive.appVersion };
}

/**
 * Verifies asar ready for patch.
 *
 * @param {string} asarPath
 * @param {string | null} [prevBundleSha]
 * @param {{ ctx?: unknown | null, lifecyclePort?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function verifyAsarReadyForPatch(asarPath, prevBundleSha = null, { ctx = null, lifecyclePort = null } = {}) {
  try {
    return evaluateAsarArchiveReady(readAsarArchive(asarPath), prevBundleSha, ctx, lifecyclePort);
  } catch (_err) {
    return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_ASAR_READABLE };
  }
}

async function probeAsarReadyAsync(asarPath, prevAsarSha = null) {
  if (!asarPath || typeof asarPath !== 'string' || isUnsafePlatformPath(asarPath)) {
    return { ready: false, reason: 'ASAR_MISSING' };
  }
  let st = null;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(asarPath)) return { ready: false, reason: 'ASAR_STAT_FAILED' };
    st = await lstatSafeNoFollowAsync(asarPath);
  } catch (_err) {
    return { ready: false, reason: 'ASAR_STAT_FAILED' };
  }
  return evaluateAsarProbeStat(st, prevAsarSha);
}

async function verifyAsarReadyForPatchAsync(asarPath, prevBundleSha = null, { ctx = null, lifecyclePort = null } = {}) {
  try {
    return evaluateAsarArchiveReady(await readAsarArchiveAsync(asarPath), prevBundleSha, ctx, lifecyclePort);
  } catch (_err) {
    return { ok: false, reason: ASAR_WAIT_REASONS.WAITING_FOR_ASAR_READABLE };
  }
}

function resolveHandoffCancelPath(ackFilePath) {
  if (typeof ackFilePath !== 'string' || !ackFilePath.trim()) return null;
  const cancelPath = `${ackFilePath}.cancel`;
  return isUnsafePlatformPath(cancelPath) ? null : cancelPath;
}

function isRegularNonSymlinkStat(st) {
  return Boolean(st && !st.isSymbolicLink() && st.isFile());
}

function buildExecNotFoundError(err) {
  const message = err && err.message ? err.message : String(err);
  return { ok: false, reason: 'ERR_APP_EXECUTABLE_NOT_FOUND', error: message };
}

async function isHandoffCancelledAsync(ackFilePath) {
  const cancelPath = resolveHandoffCancelPath(ackFilePath);
  if (!cancelPath) return false;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(cancelPath)) return false;
    return isRegularNonSymlinkStat(await lstatSafeNoFollowAsync(cancelPath));
  } catch (_err) {
    return false;
  }
}

async function cleanupHandoffSignalsAsync(ackFilePath) {
  const warnings = [];
  if (typeof ackFilePath !== 'string' || !ackFilePath.trim()) return warnings;
  for (const p of [ackFilePath, `${ackFilePath}.cancel`]) {
    if (isUnsafePlatformPath(p)) continue;
    try {
      if (await hasUnsafeAncestorDirectoryAsync(p)) continue;
      if (isRegularNonSymlinkStat(await lstatSafeNoFollowAsync(p))) await unlinkTempNoFollowSafeAsync(p);
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        warnings.push(err && err.code ? err.code : 'ERR_SIGNAL_CLEANUP_FAILED');
      }
    }
  }
  return warnings;
}

async function validateExecutableForRealSpawnAsync(appExecutablePath) {
  if (isUnsafePlatformPath(appExecutablePath)) {
    return { ok: false, reason: 'ERR_APP_EXECUTABLE_UNSAFE_PATH', error: 'ERR_APP_EXECUTABLE_UNSAFE_PATH' };
  }
  try {
    if (await hasUnsafeAncestorDirectoryAsync(appExecutablePath)) {
      return { ok: false, reason: 'ERR_APP_EXECUTABLE_UNSAFE_PATH', error: 'ERR_APP_EXECUTABLE_UNSAFE_PATH' };
    }
    const st = await lstatSafeNoFollowAsync(appExecutablePath, fs.promises, { bigint: true });
    if (!st) return { ok: false, reason: 'ERR_APP_EXECUTABLE_NOT_FOUND', error: 'ERR_APP_EXECUTABLE_NOT_FOUND' };
    if (st.isSymbolicLink()) return { ok: false, reason: 'ERR_APP_EXECUTABLE_SYMLINK_FORBIDDEN', error: 'ERR_APP_EXECUTABLE_SYMLINK_FORBIDDEN' };
    if (!st.isFile()) return { ok: false, reason: 'ERR_APP_EXECUTABLE_NOT_FILE', error: 'ERR_APP_EXECUTABLE_NOT_FILE' };
    if (statNlinkExceedsOne(st)) return { ok: false, reason: 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN', error: 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN' };
    await fs.promises.access(appExecutablePath, fs.constants.X_OK);
    return { ok: true };
  } catch (err) {
    return buildExecNotFoundError(err);
  }
}

function validateExecutableForRealSpawn(appExecutablePath) {
  if (isUnsafePlatformPath(appExecutablePath)) {
    return { ok: false, reason: 'ERR_APP_EXECUTABLE_UNSAFE_PATH', error: 'ERR_APP_EXECUTABLE_UNSAFE_PATH' };
  }
  try {
    if (hasUnsafeAncestorDirectory(appExecutablePath)) {
      return { ok: false, reason: 'ERR_APP_EXECUTABLE_UNSAFE_PATH', error: 'ERR_APP_EXECUTABLE_UNSAFE_PATH' };
    }
    const st = lstatSafeNoFollow(appExecutablePath, fs, { bigint: true });
    if (!st) return { ok: false, reason: 'ERR_APP_EXECUTABLE_NOT_FOUND', error: 'ERR_APP_EXECUTABLE_NOT_FOUND' };
    if (st.isSymbolicLink()) return { ok: false, reason: 'ERR_APP_EXECUTABLE_SYMLINK_FORBIDDEN', error: 'ERR_APP_EXECUTABLE_SYMLINK_FORBIDDEN' };
    if (!st.isFile()) return { ok: false, reason: 'ERR_APP_EXECUTABLE_NOT_FILE', error: 'ERR_APP_EXECUTABLE_NOT_FILE' };
    if (statNlinkExceedsOne(st)) return { ok: false, reason: 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN', error: 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN' };
    fs.accessSync(appExecutablePath, fs.constants.X_OK);
    return { ok: true };
  } catch (err) {
    return buildExecNotFoundError(err);
  }
}

function buildDetachedSpawnOptions() {
  return {
    detached: true,
    stdio: 'ignore',
    shell: false,
    windowsHide: false,
    env: sanitizeChildSpawnEnv(process.env),
  };
}

/**
 * Handles spawn app detached within update reconciler.
 *
 * @param {string} appExecutablePath
 * @param {Function} [spawnFn]
 * @returns {Record<string, unknown>}
 */
function spawnAppDetached(appExecutablePath, spawnFn = spawn) {
  if (!appExecutablePath || typeof appExecutablePath !== 'string') {
    return { launched: false, pid: null, reason: 'ERR_APP_EXECUTABLE_MISSING', error: null };
  }
  if (spawnFn === spawn) {
    const check = validateExecutableForRealSpawn(appExecutablePath);
    if (!check.ok) {
      return { launched: false, pid: null, reason: check.reason, error: check.error };
    }
  }
  let child;
  try {
    child = spawnFn(appExecutablePath, [], buildDetachedSpawnOptions());
  } catch (spawnErr) {
    const message = spawnErr && spawnErr.message ? spawnErr.message : String(spawnErr);
    return { launched: false, pid: null, reason: 'ERR_APP_SPAWN_FAILED', error: message };
  }
  let asyncError = null;
  if (child && typeof child.on === 'function') {
    child.on('error', (err) => {
      asyncError = err && err.message ? err.message : String(err);
    });
  }
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
  const pid = child && Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
  const launched = !asyncError && pid !== null;
  return {
    launched,
    pid,
    error: asyncError,
    ...(launched ? {} : { reason: asyncError ? 'ERR_APP_SPAWN_FAILED' : 'ERR_APP_SPAWN_NO_PID' }),
  };
}

/**
 * Asynchronously spawns the target app detached and settles on `'spawn'` or `'error'`
 * for both real `spawn` and injected `spawnFn` implementations without leaking exceptions.
 *
 * @param {string} appExecutablePath
 * @param {Function} [spawnFn]
 * @returns {Promise<Record<string, unknown>>}
 */
async function spawnAppDetachedAsync(appExecutablePath, spawnFn = spawn) {
  if (!appExecutablePath || typeof appExecutablePath !== 'string') {
    return { launched: false, pid: null, reason: 'ERR_APP_EXECUTABLE_MISSING', error: null };
  }
  if (spawnFn === spawn) {
    const check = await validateExecutableForRealSpawnAsync(appExecutablePath);
    if (!check.ok) {
      return { launched: false, pid: null, reason: check.reason, error: check.error };
    }
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn(appExecutablePath, [], buildDetachedSpawnOptions());
    } catch (spawnErr) {
      const message = spawnErr && spawnErr.message ? spawnErr.message : String(spawnErr);
      resolve({ launched: false, pid: null, reason: 'ERR_APP_SPAWN_FAILED', error: message });
      return;
    }
    let settled = false;
    let fallbackTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (child && typeof child.unref === 'function') {
        child.unref();
      }
      resolve(result);
    };
    const readPidResult = () => {
      const pid = child && Number.isInteger(child.pid) && child.pid > 0 ? child.pid : null;
      return pid !== null
        ? { launched: true, pid, error: null }
        : { launched: false, pid: null, error: null, reason: 'ERR_APP_SPAWN_NO_PID' };
    };
    const attach =
      child && typeof child.once === 'function'
        ? child.once.bind(child)
        : child && typeof child.on === 'function'
          ? child.on.bind(child)
          : null;
    if (attach) {
      attach('error', (err) => {
        const message = err && err.message ? err.message : String(err);
        finish({ launched: false, pid: null, reason: 'ERR_APP_SPAWN_FAILED', error: message });
      });
      attach('spawn', () => {
        finish(readPidResult());
      });
      if (spawnFn !== spawn) {
        fallbackTimer = setTimeout(() => finish(readPidResult()), 20);
        if (fallbackTimer && typeof fallbackTimer.unref === 'function') {
          fallbackTimer.unref();
        }
      }
      return;
    }
    finish(readPidResult());
  });
}

/**
 * Executes detached handoff reconcile.
 *
 * @param {unknown} ctx
 * @param {Record<string, Function>} lifecyclePort
 * @param {{ hostVersion?: unknown, parentPid?: unknown | null, prevBundleSha?: unknown | null, prevAsarSha?: unknown | null, ackFilePath?: unknown | null, relaunch?: boolean, waitTimeoutMs?: unknown, pollIntervalMs?: number, platform?: unknown, forceMacAutoRepatch?: boolean, isPidAliveFn?: unknown, sleepFn?: unknown, nowFn?: unknown, spawnFn?: unknown, reconcileFn?: unknown | null, verifyAsarFn?: unknown | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function runDetachedHandoffReconcile(
  ctx,
  lifecyclePort,
  {
    hostVersion,
    parentPid = null,
    prevBundleSha = null,
    prevAsarSha = null,
    ackFilePath = null,
    relaunch = false,
    waitTimeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    pollIntervalMs = 200,
    platform = undefined,
    forceMacAutoRepatch = false,
    isPidAliveFn = isPidAlive,
    sleepFn = sleepMs,
    nowFn = () => Date.now(),
    spawnFn = spawn,
    reconcileFn = null,
    verifyAsarFn = null,
  } = {}
) {
  const effectivePrevSha = prevBundleSha || prevAsarSha || null;
  const deadline = nowFn() + (Number.isInteger(waitTimeoutMs) && waitTimeoutMs > 0 ? waitTimeoutMs : DEFAULT_WAIT_TIMEOUT_MS);
  const pollMs = Number.isInteger(pollIntervalMs) && pollIntervalMs >= 5 ? pollIntervalMs : 200;
  const appExecutablePath = ctx && ctx.paths ? ctx.paths.APP_EXECUTABLE_PATH : null;
  const asarPath = ctx && ctx.paths ? ctx.paths.ASAR_PATH : null;

  const cleanupWarnings = [];
  const appendCleanupWarnings = (list) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i]) cleanupWarnings.push(list[i]);
    }
  };

  // If parent already timed out and wrote the cancel sentinel, exit cleanly without reconciling or relaunching.
  if (await isHandoffCancelledAsync(ackFilePath)) {
    appendCleanupWarnings(await cleanupHandoffSignalsAsync(ackFilePath));
    return {
      ok: false,
      handoff: true,
      cancelled: true,
      reconcile: null,
      relaunch: null,
      ...(cleanupWarnings.length > 0 ? { cleanupWarnings } : {}),
      error: null,
    };
  }

  // 1. Emit startup ACK immediately so Layer-1 parent knows this detached helper is alive.
  let ackError = null;
  if (typeof ackFilePath === 'string' && ackFilePath.trim()) {
    try {
      await writeAtomicUtf8FileSafeAsync(ackFilePath, `READY:${process.pid}\n`, {
        maxBytes: 4096,
        mode: 0o600,
        dirMode: 0o700,
        tmpPrefix: 'handoff-ack',
        errPrefix: 'ERR_HANDOFF_ACK',
        throwOnError: true,
      });
    } catch (err) {
      ackError = err && err.message ? err.message : String(err);
    }
  }

  // Re-check cancel right after emitting ACK in case parent timed out concurrently.
  if (await isHandoffCancelledAsync(ackFilePath)) {
    appendCleanupWarnings(await cleanupHandoffSignalsAsync(ackFilePath));
    return {
      ok: false,
      handoff: true,
      cancelled: true,
      reconcile: null,
      relaunch: null,
      ...(cleanupWarnings.length > 0 ? { cleanupWarnings } : {}),
      error: null,
    };
  }

  let result = null;
  let relaunchResult = null;
  let thrownErr = null;
  let cancelled = false;

  try {
    // 2. Wait cleanly for old parent process to exit (NEVER taskkill).
    if (Number.isInteger(parentPid) && parentPid > 0) {
      while (nowFn() < deadline && isPidAliveFn(parentPid)) {
        if (await isHandoffCancelledAsync(ackFilePath)) {
          cancelled = true;
          break;
        }
        await sleepFn(pollMs);
      }
    }

    if (!cancelled && (await isHandoffCancelledAsync(ackFilePath))) {
      cancelled = true;
    }

    // 3. Wait for target ASAR to stabilize across 2 consecutive polls and pass integrity check.
    // Memoize lastCheckedSig so we NEVER synchronously re-read/hash unchanged app.asar every poll tick.
    if (!cancelled && asarPath) {
      let lastSig = null;
      let stableTicks = 0;
      let lastCheckedSig = null;
      const runVerify =
        typeof verifyAsarFn === 'function'
          ? verifyAsarFn
          : (p, prev) => verifyAsarReadyForPatchAsync(p, prev, { ctx, lifecyclePort });
      while (nowFn() < deadline) {
        if (await isHandoffCancelledAsync(ackFilePath)) {
          cancelled = true;
          break;
        }
        const probe = await probeAsarReadyAsync(asarPath, effectivePrevSha);
        if (probe.ready) {
          const sig = `${probe.size}:${probe.mtimeMs}`;
          if (sig === lastSig) {
            stableTicks += 1;
          } else {
            lastSig = sig;
            stableTicks = 1;
          }
          if (stableTicks >= 2 && sig !== lastCheckedSig) {
            const check = await runVerify(asarPath, effectivePrevSha);
            if (check && check.ok) {
              lastCheckedSig = sig;
              break;
            }
            if (
              check &&
              (check.reason === ASAR_WAIT_REASONS.WAITING_FOR_ASAR_CHANGE ||
                check.reason === ASAR_WAIT_REASONS.WAITING_FOR_UNPATCHED_ASAR)
            ) {
              lastCheckedSig = sig;
            }
          }
        } else {
          lastSig = null;
          stableTicks = 0;
        }
        await sleepFn(pollMs);
      }
    }

    if (!cancelled && (await isHandoffCancelledAsync(ackFilePath))) {
      cancelled = true;
    }

    // 4. Execute reconcile with bounded retry on transient Windows file lock.
    if (!cancelled) {
      const execReconcile =
        typeof reconcileFn === 'function'
          ? reconcileFn
          : () =>
              reconcileElectronHost(ctx, lifecyclePort, {
                hostVersion,
                platform,
                forceMacAutoRepatch,
              });

      do {
        if (await isHandoffCancelledAsync(ackFilePath)) {
          cancelled = true;
          break;
        }
        result = execReconcile();
        if (!result || result.ok || result.reason !== ASAR_STATUSES.ERR_TARGET_LOCKED_APP_RUNNING) {
          break;
        }
        if (nowFn() >= deadline) break;
        await sleepFn(pollMs);
      } while (nowFn() < deadline);
    }
  } catch (err) {
    thrownErr = err;
    result = {
      ok: false,
      action: RECONCILE_ACTIONS.FAILED,
      reason: err && err.message ? err.message : String(err),
    };
  } finally {
    if (cancelled || (await isHandoffCancelledAsync(ackFilePath))) {
      cancelled = true;
      appendCleanupWarnings(await cleanupHandoffSignalsAsync(ackFilePath));
    } else if (relaunch && appExecutablePath) {
      // 5. UNCONDITIONAL FAIL-OPEN RELAUNCH: never leave target app unlaunched after an active handoff.
      try {
        relaunchResult = await spawnAppDetachedAsync(appExecutablePath, spawnFn);
      } catch (spawnErr) {
        relaunchResult = {
          launched: false,
          reason: spawnErr && spawnErr.message ? spawnErr.message : String(spawnErr),
        };
      }
    }
  }

  return {
    ok: !cancelled && Boolean(result && result.ok),
    handoff: true,
    cancelled,
    reconcile: result,
    relaunch: relaunchResult,
    ackError,
    ...(cleanupWarnings.length > 0 ? { cleanupWarnings } : {}),
    error: thrownErr ? (thrownErr.message || String(thrownErr)) : null,
  };
}

/**
 * Launches host with reconcile.
 *
 * @param {unknown} ctx
 * @param {Record<string, Function>} lifecyclePort
 * @param {{ hostVersion?: unknown, platform?: unknown, forceMacAutoRepatch?: boolean, spawnFn?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function launchHostWithReconcile(
  ctx,
  lifecyclePort,
  {
    hostVersion,
    platform = undefined,
    forceMacAutoRepatch = false,
    spawnFn = spawn,
  } = {}
) {
  let reconcile;
  try {
    reconcile = reconcileElectronHost(ctx, lifecyclePort, {
      hostVersion,
      platform,
      forceMacAutoRepatch,
    });
  } catch (err) {
    reconcile = {
      ok: false,
      action: RECONCILE_ACTIONS.FAILED,
      reason: err && err.message ? err.message : String(err),
    };
  }
  const appExecutablePath = ctx && ctx.paths ? ctx.paths.APP_EXECUTABLE_PATH : null;
  const launch = spawnAppDetached(appExecutablePath, spawnFn);
  return {
    ok: Boolean(launch && launch.launched),
    reconcile,
    launch,
  };
}

module.exports = {
  isPathInsideDir,
  isNodeBinaryBasename,
  isAllowedExternalNodePath,
  resolveExternalNodeExecutable,
  resolveReconcileStatePath,
  readReconcileState,
  writeReconcileState,
  reconcileElectronHost,
  runDetachedHandoffReconcile,
  launchHostWithReconcile,
  spawnAppDetached,
  spawnAppDetachedAsync,
  verifyAsarReadyForPatch,
};
