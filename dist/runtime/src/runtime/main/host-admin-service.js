'use strict';

/**
 * Vendor-neutral Host Admin State & Remote Preferences Service (v2.5.0 — SOLID SRP/DIP).
 *
 * - Aggregates live desktop addon inventory, trust-policy approval state, Remote Web
 *   compatibility/eligibility, per-plugin Remote Web visibility preferences, and built
 *   Remote Web bundle status (`build-manifest.json`).
 * - Persists user Remote Web visibility toggles strictly in host-owned
 *   `remote-preferences.json` (NEVER writes under `~/.gemini/config/plugins/`).
 * - Enforces symlink rejection, `parseSafeJson` prototype guard, `pluginId` validation,
 *   size cap, and atomic temp+rename writes.
 */

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');
const { parseSafeJson } = require('../shared/safe-json');
const { validatePluginId } = require('../../core/manifest-validator');
const { planAddonExecution, planAddonExecutionAsync } = require('../../core/lifecycle-coordinator');
const { loadRawManifestsFromDir, loadRawManifestsFromDirAsync } = require('../../adapters/manifest-loader');
const {
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLockAsync,
  withExclusiveFileLockSync,
  withExclusiveFileLockAsync,
} = require('../../adapters/fs-lock-atomic');
const { getPrivilegedRequirements } = require('../../core/trust-policy-port');
const { normalizeHostName, isPublicFqdnHost } = require('../../core/net-policy');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  CAPABILITIES,
  RENDERER_ENTRY_MODES,
  ADDON_DISABLE_REASONS,
  BOUNDED_READ_FAILURE_KINDS,
  CORE_ERROR_CODES,
  LIFECYCLE_STATES,
  DESKTOP_ADDON_STATUSES,
  UPDATE_BIND_SOURCES,
  CLI_COMMAND_SOURCES,
  DIAGNOSTIC_LOG_LEVELS,
  LOCK_ERROR_CODES,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const {
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  validateMainHookScriptRelPath,
  extractSnapshotErrorReason,
} = require('../shared/renderer-bundle-snapshot');
const {
  TRUST_POLICY_SCHEMA_VERSION,
  readVerifiedRendererBundle,
  readVerifiedRendererBundleAsync,
  loadTrustPolicyFile,
  loadTrustPolicyFileAsync,
  snapshotPluginBundleInMemory,
  snapshotPluginBundleInMemoryAsync,
} = require('./trust-verifier');
const { installAddonFromGitHub: defaultInstallAddonFromGitHub } = require('./github-addon-installer');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  sanitizeChildSpawnEnv,
} = require('./fs-safety');
const { DEFAULT_TRUSTED_SOURCES_FILENAME } = require('./trusted-asset-verifier');
const { createUpdateManager, reconcilePluginUpdateRecord } = require('./update-manager');

const CLI_FLAG_BUILD_REMOTE = '--build-remote';
const CLI_FLAG_SERVE_REMOTE = '--serve-remote';
const MAX_REMOTE_PREFS_BYTES = 65536;

function isValidHostPluginId(pluginId) {
  return typeof pluginId === 'string' && validatePluginId(pluginId).ok;
}
const MAX_HOST_PREFS_BYTES = 16384;
const MAX_HOST_CLI_META_BYTES = 16384;
const MAX_EXTENSION_MANIFEST_BYTES = 65536;
const DEFAULT_REMOTE_PREFS_FILENAME = 'remote-preferences.json';
const DEFAULT_HOST_PREFS_FILENAME = 'host-preferences.json';
const DEFAULT_HOST_CLI_META_FILENAME = 'host-cli.json';
const DEFAULT_CLI_COMMAND_NAME = 'addon-host';
const DEFAULT_CLI_COMMAND_ALIASES = Object.freeze(['addon-host', 'extenra']);
const UNSAFE_SHELL_PATH_RE = /[\r\n\0"'`$;&|<>]/;
const SAFE_HOST_LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
const WINDOWS_DIRECT_EXEC_EXTS = new Set(['.exe', '.com']);
const WINDOWS_CMD_WRAPPER_EXTS = new Set(['.cmd', '.bat']);
const MAX_CMD_SHIM_BYTES = 8192;
const NPM_CMD_JS_TARGET_RE = /"(?:%~?dp0%?|!dp0!)[\\/]([^"\r\n]+\.(?:js|cjs))"/i;
const NODE_EXEC_BASENAME_RE = /^node(?:\.exe)?$/i;

function hasOwnKey(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.hasOwn(obj, key));
}

function toSafeClosedCode(raw, fallbackCode) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed) {
      const colonIdx = trimmed.indexOf(':');
      const codeCand = colonIdx > 0 ? trimmed.slice(0, colonIdx) : trimmed;
      if (isStrictDiagnosticCode(codeCand)) {
        return codeCand;
      }
    }
  }
  return fallbackCode;
}

function makeAdminFailure(reason, extra = {}, fallbackCode = 'ERR_HOST_ADMIN_FAILED') {
  const safeReason = toSafeClosedCode(reason, fallbackCode);
  return {
    ok: false,
    reason: safeReason,
    diagnostic: normalizeHostDiagnostic({ code: safeReason, fallbackCode }),
    ...extra,
  };
}

function getOwnPlainObject(obj, key) {
  if (!hasOwnKey(obj, key)) return null;
  const val = obj[key];
  return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
}

function getOwnString(obj, key) {
  if (!hasOwnKey(obj, key)) return null;
  return typeof obj[key] === 'string' ? obj[key] : null;
}

/**
 * Normalizes host locale value.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeHostLocaleValue(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === 'ko' || lower.startsWith('ko-')) return 'ko';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  if (SAFE_HOST_LOCALE_RE.test(trimmed)) return trimmed;
  return null;
}

function isSafeShellQuotedPath(filePath) {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  if (!trimmed || UNSAFE_SHELL_PATH_RE.test(trimmed)) return false;
  return path.isAbsolute(trimmed);
}

function getEnvCaseInsensitive(envObj, targetKey) {
  if (!envObj || typeof envObj !== 'object' || typeof targetKey !== 'string') return '';
  const lowerTarget = targetKey.toLowerCase();
  for (const k of Object.keys(envObj)) {
    if (k.toLowerCase() === lowerTarget && typeof envObj[k] === 'string') {
      return envObj[k];
    }
  }
  return '';
}

function resolveEffectivePathExt(pathExtEnv) {
  return typeof pathExtEnv === 'string' ? pathExtEnv : getEnvCaseInsensitive(process.env, 'PATHEXT');
}

function resolveJsEntryFromWindowsCmdShim(cmdFilePath) {
  if (typeof cmdFilePath !== 'string' || !cmdFilePath.trim() || isUnsafePlatformPath(cmdFilePath)) {
    return null;
  }
  const readRes = readFileBoundedNoFollowSync(cmdFilePath, {
    maxBytes: MAX_CMD_SHIM_BYTES,
    encoding: 'utf8',
  });
  if (!readRes.ok || typeof readRes.text !== 'string') {
    return null;
  }
  const m = NPM_CMD_JS_TARGET_RE.exec(readRes.text);
  if (!m || !m[1]) return null;
  const relTarget = m[1].trim();
  if (!relTarget || relTarget.includes('\0') || UNSAFE_SHELL_PATH_RE.test(relTarget)) {
    return null;
  }
  if (path.isAbsolute(relTarget)) return null;
  const shimDir = path.dirname(path.resolve(cmdFilePath));
  const candidate = path.resolve(shimDir, relTarget);
  const relFromShim = path.relative(shimDir, candidate);
  if (!relFromShim || relFromShim === '..' || relFromShim.startsWith(`..${path.sep}`) || path.isAbsolute(relFromShim)) {
    return null;
  }
  const candStat = lstatSafeNoFollow(candidate);
  if (
    isUnsafePlatformPath(candidate) ||
    !isSafeShellQuotedPath(candidate) ||
    hasUnsafeAncestorDirectory(candidate) ||
    !candStat ||
    candStat.isSymbolicLink() ||
    !candStat.isFile() ||
    statNlinkExceedsOne(candStat)
  ) {
    return null;
  }
  return candidate;
}

function parsePathExtensionCandidates(commandName, pathExtEnv) {
  const rawExt = resolveEffectivePathExt(pathExtEnv);
  if (!rawExt) return [''];
  const parsedExts = [];
  const seenExts = new Set();
  for (const part of rawExt.split(/[;:]/)) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('.')) continue;
    for (const variant of [trimmed, trimmed.toLowerCase()]) {
      if (!seenExts.has(variant)) {
        seenExts.add(variant);
        parsedExts.push(variant);
      }
    }
  }
  const hasExt = path.extname(commandName) !== '';
  const defaultExts = parsedExts.length > 0 ? parsedExts : ['.EXE', '.exe', '.CMD', '.cmd', '.BAT', '.bat'];
  return hasExt ? ['', ...parsedExts] : [...defaultExts];
}

function classifyFoundCommandCandidate(commandName, candidate, pathExtEnv) {
  if (isUnsafePlatformPath(candidate)) return null;
  const resolvedCand = path.resolve(candidate);
  if (isUnsafePlatformPath(resolvedCand) || hasUnsafeAncestorDirectory(resolvedCand)) return null;
  const st = lstatSafeNoFollow(resolvedCand);
  if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return null;
  const lowerExt = path.extname(resolvedCand).toLowerCase();
  if (WINDOWS_DIRECT_EXEC_EXTS.has(lowerExt)) {
    return {
      found: true,
      command: commandName,
      resolvedPath: resolvedCand,
      directlyExecutable: true,
      jsEntryPath: null,
    };
  }
  if (WINDOWS_CMD_WRAPPER_EXTS.has(lowerExt)) {
    return {
      found: true,
      command: commandName,
      resolvedPath: resolvedCand,
      directlyExecutable: false,
      jsEntryPath: resolveJsEntryFromWindowsCmdShim(resolvedCand),
    };
  }
  if (resolveEffectivePathExt(pathExtEnv).trim() !== '') {
    return null;
  }
  fs.accessSync(candidate, fs.constants.X_OK);
  return {
    found: true,
    command: commandName,
    resolvedPath: resolvedCand,
    directlyExecutable: true,
    jsEntryPath: null,
  };
}

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function resolveCommandOnPath(commandName = DEFAULT_CLI_COMMAND_NAME, options = null) {
  const pathEnv = ownProp(options, 'pathEnv');
  const pathExtEnv = ownProp(options, 'pathExtEnv');
  const rawRecordDiag = ownProp(options, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : null;
  const miss = { found: false, command: null, resolvedPath: null, directlyExecutable: false, jsEntryPath: null };
  if (typeof commandName !== 'string' || !commandName.trim() || UNSAFE_SHELL_PATH_RE.test(commandName)) {
    return miss;
  }
  const rawPath = typeof pathEnv === 'string' ? pathEnv : getEnvCaseInsensitive(process.env, 'PATH');
  if (!rawPath) return miss;

  const dirs = rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (dirs.length === 0) return miss;

  const exts = parsePathExtensionCandidates(commandName, pathExtEnv);
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir) || isUnsafePlatformPath(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, ext ? `${commandName}${ext}` : commandName);
      if (isUnsafePlatformPath(candidate)) continue;
      try {
        const matched = classifyFoundCommandCandidate(commandName, candidate, pathExtEnv);
        if (matched) return matched;
      } catch (err) {
        if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
          if (recordDiag) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PATH_LOOKUP_ERR', toSafeClosedCode(err && err.code, 'ERR_PATH_LOOKUP'));
          }
        }
      }
    }
  }
  return miss;
}

/**
 * Checks whether command on path.
 *
 * @param {string} [commandName]
 * @param {{ pathEnv?: unknown, pathExtEnv?: unknown, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {boolean}
 */
function isCommandOnPath(commandName = DEFAULT_CLI_COMMAND_NAME, options = null) {
  const pathEnv = ownProp(options, 'pathEnv');
  const pathExtEnv = ownProp(options, 'pathExtEnv');
  const recordDiag = ownProp(options, 'recordDiag');
  return resolveCommandOnPath(commandName, { pathEnv, pathExtEnv, recordDiag }).found;
}

async function resolveJsEntryFromWindowsCmdShimAsync(cmdFilePath) {
  if (typeof cmdFilePath !== 'string' || !cmdFilePath.trim() || isUnsafePlatformPath(cmdFilePath)) {
    return null;
  }
  const readRes = await readFileBoundedNoFollowAsync(cmdFilePath, {
    maxBytes: MAX_CMD_SHIM_BYTES,
    encoding: 'utf8',
  });
  if (!readRes.ok || typeof readRes.text !== 'string') return null;
  const m = NPM_CMD_JS_TARGET_RE.exec(readRes.text);
  if (!m || !m[1]) return null;
  const relTarget = m[1].trim();
  if (!relTarget || relTarget.includes('\0') || UNSAFE_SHELL_PATH_RE.test(relTarget)) return null;
  if (path.isAbsolute(relTarget)) return null;
  const shimDir = path.dirname(path.resolve(cmdFilePath));
  const candidate = path.resolve(shimDir, relTarget);
  const relFromShim = path.relative(shimDir, candidate);
  if (!relFromShim || relFromShim === '..' || relFromShim.startsWith(`..${path.sep}`) || path.isAbsolute(relFromShim)) {
    return null;
  }
  const candStat = await lstatSafeNoFollowAsync(candidate);
  if (
    isUnsafePlatformPath(candidate) ||
    !isSafeShellQuotedPath(candidate) ||
    (await hasUnsafeAncestorDirectoryAsync(candidate)) ||
    !candStat ||
    candStat.isSymbolicLink() ||
    !candStat.isFile() ||
    statNlinkExceedsOne(candStat)
  ) {
    return null;
  }
  return candidate;
}

async function classifyFoundCommandCandidateAsync(commandName, candidate, pathExtEnv) {
  if (isUnsafePlatformPath(candidate)) return null;
  const resolvedCand = path.resolve(candidate);
  if (isUnsafePlatformPath(resolvedCand) || (await hasUnsafeAncestorDirectoryAsync(resolvedCand))) return null;
  const st = await lstatSafeNoFollowAsync(resolvedCand);
  if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return null;
  const lowerExt = path.extname(resolvedCand).toLowerCase();
  if (WINDOWS_DIRECT_EXEC_EXTS.has(lowerExt)) {
    return { found: true, command: commandName, resolvedPath: resolvedCand, directlyExecutable: true, jsEntryPath: null };
  }
  if (WINDOWS_CMD_WRAPPER_EXTS.has(lowerExt)) {
    return {
      found: true,
      command: commandName,
      resolvedPath: resolvedCand,
      directlyExecutable: false,
      jsEntryPath: await resolveJsEntryFromWindowsCmdShimAsync(resolvedCand),
    };
  }
  if (resolveEffectivePathExt(pathExtEnv).trim() !== '') {
    return null;
  }
  await fs.promises.access(candidate, fs.constants.X_OK);
  return { found: true, command: commandName, resolvedPath: resolvedCand, directlyExecutable: true, jsEntryPath: null };
}

async function resolveCommandOnPathAsync(commandName = DEFAULT_CLI_COMMAND_NAME, options = null) {
  const pathEnv = ownProp(options, 'pathEnv');
  const pathExtEnv = ownProp(options, 'pathExtEnv');
  const rawRecordDiag = ownProp(options, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : null;
  const miss = { found: false, command: null, resolvedPath: null, directlyExecutable: false, jsEntryPath: null };
  if (typeof commandName !== 'string' || !commandName.trim() || UNSAFE_SHELL_PATH_RE.test(commandName)) {
    return miss;
  }
  const rawPath = typeof pathEnv === 'string' ? pathEnv : getEnvCaseInsensitive(process.env, 'PATH');
  if (!rawPath) return miss;
  const dirs = rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (dirs.length === 0) return miss;

  const exts = parsePathExtensionCandidates(commandName, pathExtEnv);
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir) || isUnsafePlatformPath(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, ext ? `${commandName}${ext}` : commandName);
      if (isUnsafePlatformPath(candidate)) continue;
      try {
        const matched = await classifyFoundCommandCandidateAsync(commandName, candidate, pathExtEnv);
        if (matched) return matched;
      } catch (err) {
        if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
          if (recordDiag) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PATH_LOOKUP_ERR', toSafeClosedCode(err && err.code, 'ERR_PATH_LOOKUP'));
          }
        }
      }
    }
  }
  return miss;
}

async function findCliCommandResolutionOnPathAsync(safeCmd, envOpts) {
  const candidates = safeCmd === DEFAULT_CLI_COMMAND_NAME ? DEFAULT_CLI_COMMAND_ALIASES : [safeCmd];
  let unrunnableFallback = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const res = await resolveCommandOnPathAsync(candidates[i], envOpts);
    if (!res.found) continue;
    if (res.directlyExecutable || res.jsEntryPath) return res;
    if (!unrunnableFallback) unrunnableFallback = res;
  }
  return unrunnableFallback;
}

function parseHostCliMetaReadResult(readRes, empty) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) return { done: true, result: empty };
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: 'ERR_HOST_CLI_META_TOO_LARGE' } };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
    ) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: 'ERR_HOST_CLI_META_NON_REGULAR_OR_SYMLINK' } };
    }
    return { done: true, result: { ...empty, ok: false, exists: true, error: 'ERR_HOST_CLI_META_READ_FAILED' } };
  }
  try {
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: 'ERR_HOST_CLI_META_INVALID_ROOT' } };
    }
    const rawCli = typeof parsed.cliEntryPath === 'string' ? parsed.cliEntryPath.trim() : '';
    const rawNode = typeof parsed.nodeExecPath === 'string' ? parsed.nodeExecPath.trim() : '';
    const updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null;
    if (!isSafeShellQuotedPath(rawCli) || isUnsafePlatformPath(rawCli)) {
      return { done: true, result: { ...empty, ok: false, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_INVALID' } };
    }
    return { done: false, resolvedCli: path.resolve(rawCli), rawNode, updatedAt };
  } catch (err) {
    const code = toSafeClosedCode(err && err.message, 'ERR_HOST_CLI_META_READ_FAILED');
    return {
      done: true,
      result: { ...empty, ok: false, exists: true, error: code, diagnostic: normalizeHostDiagnostic({ code }) },
    };
  }
}

async function readHostCliMetaFileAsync(metaPath) {
  const empty = { ok: true, exists: false, path: metaPath || null, cliEntryPath: null, nodeExecPath: null, updatedAt: null, error: null };
  if (!metaPath || typeof metaPath !== 'string') return empty;
  const readRes = await readFileBoundedNoFollowAsync(metaPath, { maxBytes: MAX_HOST_CLI_META_BYTES, encoding: 'utf8' });
  const parsedRes = parseHostCliMetaReadResult(readRes, empty);
  if (parsedRes.done) return parsedRes.result;
  const { resolvedCli, rawNode, updatedAt } = parsedRes;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(resolvedCli)) {
      return { ...empty, ok: false, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_INVALID' };
    }
    const cliStat = await lstatSafeNoFollowAsync(resolvedCli);
    if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile() || statNlinkExceedsOne(cliStat)) {
      return { ...empty, ok: true, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_MISSING' };
    }
  } catch (_statErr) {
    return { ...empty, ok: true, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_MISSING' };
  }
  let resolvedNode = null;
  if (isSafeShellQuotedPath(rawNode) && !isUnsafePlatformPath(rawNode)) {
    const candidateNode = path.resolve(rawNode);
    try {
      if (!(await hasUnsafeAncestorDirectoryAsync(candidateNode))) {
        const nodeStat = await lstatSafeNoFollowAsync(candidateNode);
        if (nodeStat && !nodeStat.isSymbolicLink() && nodeStat.isFile() && !statNlinkExceedsOne(nodeStat)) {
          resolvedNode = candidateNode;
        }
      }
    } catch (_nodeStatErr) {
      resolvedNode = null;
    }
  }
  return { ok: true, exists: true, path: metaPath, cliEntryPath: resolvedCli, nodeExecPath: resolvedNode, updatedAt, error: null };
}

/**
 * Reads host cli meta file.
 *
 * @param {string} metaPath
 * @returns {Record<string, unknown>}
 */
function readHostCliMetaFile(metaPath) {
  const empty = {
    ok: true,
    exists: false,
    path: metaPath || null,
    cliEntryPath: null,
    nodeExecPath: null,
    updatedAt: null,
    error: null,
  };
  if (!metaPath || typeof metaPath !== 'string') {
    return empty;
  }
  const readRes = readFileBoundedNoFollowSync(metaPath, {
    maxBytes: MAX_HOST_CLI_META_BYTES,
    encoding: 'utf8',
  });
  const parsedRes = parseHostCliMetaReadResult(readRes, empty);
  if (parsedRes.done) return parsedRes.result;
  const { resolvedCli, rawNode, updatedAt } = parsedRes;
  try {
    if (hasUnsafeAncestorDirectory(resolvedCli)) {
      return { ...empty, ok: false, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_INVALID' };
    }
    const cliStat = lstatSafeNoFollow(resolvedCli);
    if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile() || statNlinkExceedsOne(cliStat)) {
      return { ...empty, ok: true, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_MISSING' };
    }
  } catch (_statErr) {
    return { ...empty, ok: true, exists: true, updatedAt, error: 'ERR_HOST_CLI_ENTRY_MISSING' };
  }
  let resolvedNode = null;
  if (isSafeShellQuotedPath(rawNode) && !isUnsafePlatformPath(rawNode)) {
    const candidateNode = path.resolve(rawNode);
    try {
      if (!hasUnsafeAncestorDirectory(candidateNode)) {
        const nodeStat = lstatSafeNoFollow(candidateNode);
        if (nodeStat && !nodeStat.isSymbolicLink() && nodeStat.isFile() && !statNlinkExceedsOne(nodeStat)) {
          resolvedNode = candidateNode;
        }
      }
    } catch (_nodeStatErr) {
      resolvedNode = null;
    }
  }
  return {
    ok: true,
    exists: true,
    path: metaPath,
    cliEntryPath: resolvedCli,
    nodeExecPath: resolvedNode,
    updatedAt,
    error: null,
  };
}

function findCliCommandResolutionOnPath(safeCmd, envOpts) {
  const candidates = safeCmd === DEFAULT_CLI_COMMAND_NAME ? DEFAULT_CLI_COMMAND_ALIASES : [safeCmd];
  let unrunnableFallback = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const res = resolveCommandOnPath(candidates[i], envOpts);
    if (!res.found) continue;
    if (res.directlyExecutable || res.jsEntryPath) {
      return res;
    }
    if (!unrunnableFallback) {
      unrunnableFallback = res;
    }
  }
  return unrunnableFallback;
}

function parseCliSubcommandInputs(subcommandFlag, remoteDistDir, cliCommandName) {
  const safeCmd =
    typeof cliCommandName === 'string' && cliCommandName.trim() && !UNSAFE_SHELL_PATH_RE.test(cliCommandName.trim())
      ? cliCommandName.trim()
      : DEFAULT_CLI_COMMAND_NAME;
  const distTrimmed = typeof remoteDistDir === 'string' ? remoteDistDir.trim() : '';
  const safeDistDir = distTrimmed && !UNSAFE_SHELL_PATH_RE.test(distTrimmed) ? distTrimmed : null;
  const argsSuffix = safeDistDir ? `${subcommandFlag} --out-dir "${safeDistDir}"` : subcommandFlag;
  return { safeCmd, argsSuffix };
}

function finalizeCliSubcommandResult(safeCmd, argsSuffix, pathRes, candidateCli, cliMetaError) {
  if (candidateCli) {
    return {
      command: `node "${candidateCli}" ${argsSuffix}`,
      source: CLI_COMMAND_SOURCES.CLI_ENTRY,
      runnable: true,
      cliEntryPath: candidateCli,
      cliMetaError: null,
    };
  }
  if (pathRes && pathRes.found) {
    return {
      command: `${pathRes.command} ${argsSuffix}`,
      source: CLI_COMMAND_SOURCES.PATH,
      runnable: false,
      cliEntryPath: null,
      cliMetaError: cliMetaError || 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE',
    };
  }
  return {
    command: `${safeCmd} ${argsSuffix}`,
    source: CLI_COMMAND_SOURCES.FALLBACK,
    runnable: false,
    cliEntryPath: null,
    cliMetaError,
  };
}

function extractCliMetaResolution(meta) {
  if (meta.ok && meta.cliEntryPath) return { candidateCli: meta.cliEntryPath, cliMetaError: null };
  if (meta.error) return { candidateCli: null, cliMetaError: meta.error };
  if (!meta.exists) return { candidateCli: null, cliMetaError: 'ERR_HOST_CLI_META_MISSING' };
  return { candidateCli: null, cliMetaError: null };
}

const DEFAULT_BUNDLED_BUILD_REMOTE_CLI = path.resolve(__dirname, '../../../tools/build-remote-cli.cjs');

function resolveSafeCliFileSync(rawPath) {
  if (!isSafeShellQuotedPath(rawPath) || isUnsafePlatformPath(rawPath.trim())) return null;
  const resolved = path.resolve(rawPath.trim());
  try {
    if (!hasUnsafeAncestorDirectory(resolved)) {
      const cliStat = lstatSafeNoFollow(resolved);
      if (cliStat && !cliStat.isSymbolicLink() && cliStat.isFile() && !statNlinkExceedsOne(cliStat)) return resolved;
    }
  } catch (_err) {
    return null;
  }
  return null;
}

async function resolveSafeCliFileAsync(rawPath) {
  if (!isSafeShellQuotedPath(rawPath) || isUnsafePlatformPath(rawPath.trim())) return null;
  const resolved = path.resolve(rawPath.trim());
  try {
    if (!(await hasUnsafeAncestorDirectoryAsync(resolved))) {
      const cliStat = await lstatSafeNoFollowAsync(resolved);
      if (cliStat && !cliStat.isSymbolicLink() && cliStat.isFile() && !statNlinkExceedsOne(cliStat)) return resolved;
    }
  } catch (_err) {
    return null;
  }
  return null;
}

function selectCliSubcommandResolution(safeCmd, argsSuffix, { explicitCli, bundledCli, cliMeta, pathRes }) {
  if (explicitCli) {
    return finalizeCliSubcommandResult(safeCmd, argsSuffix, null, explicitCli, null);
  }
  if (bundledCli) {
    return finalizeCliSubcommandResult(safeCmd, argsSuffix, null, bundledCli, null);
  }
  const metaRes = cliMeta ? extractCliMetaResolution(cliMeta) : { candidateCli: null, cliMetaError: null };
  if (metaRes.candidateCli) {
    return finalizeCliSubcommandResult(safeCmd, argsSuffix, null, metaRes.candidateCli, null);
  }
  if (pathRes && (pathRes.directlyExecutable || pathRes.jsEntryPath)) {
    return {
      command: `${pathRes.command} ${argsSuffix}`,
      source: CLI_COMMAND_SOURCES.PATH,
      runnable: true,
      cliEntryPath: pathRes.jsEntryPath || null,
      cliMetaError: null,
    };
  }
  return finalizeCliSubcommandResult(safeCmd, argsSuffix, pathRes, null, metaRes.cliMetaError);
}

function resolveCliSubcommandTargetSync(options = null) {
  const rawSub = ownProp(options, 'subcommandFlag');
  const subcommandFlag = rawSub !== undefined ? rawSub : CLI_FLAG_BUILD_REMOTE;
  const rawDist = ownProp(options, 'remoteDistDir');
  const remoteDistDir = rawDist !== undefined ? rawDist : null;
  const rawCmd = ownProp(options, 'cliCommandName');
  const cliCommandName = rawCmd !== undefined ? rawCmd : DEFAULT_CLI_COMMAND_NAME;
  const rawCliEntry = ownProp(options, 'cliEntryPath');
  const cliEntryPath = rawCliEntry !== undefined ? rawCliEntry : null;
  const rawMeta = ownProp(options, 'hostCliMetaPath');
  const hostCliMetaPath = rawMeta !== undefined ? rawMeta : null;
  const rawBundled = ownProp(options, 'bundledBuildRemoteCliPath');
  const bundledBuildRemoteCliPath = rawBundled !== undefined ? rawBundled : DEFAULT_BUNDLED_BUILD_REMOTE_CLI;
  const pathEnv = ownProp(options, 'pathEnv');
  const pathExtEnv = ownProp(options, 'pathExtEnv');
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const { safeCmd, argsSuffix } = parseCliSubcommandInputs(subcommandFlag, remoteDistDir, cliCommandName);
  const explicitCli = resolveSafeCliFileSync(cliEntryPath);
  const bundledCli =
    !explicitCli && subcommandFlag === CLI_FLAG_BUILD_REMOTE
      ? resolveSafeCliFileSync(bundledBuildRemoteCliPath)
      : null;
  const cliMeta = !explicitCli && !bundledCli && hostCliMetaPath ? readHostCliMetaFile(hostCliMetaPath) : null;
  const hasMetaCli = Boolean(cliMeta && cliMeta.ok && cliMeta.cliEntryPath);
  const pathRes =
    !explicitCli && !bundledCli && !hasMetaCli
      ? findCliCommandResolutionOnPath(safeCmd, { pathEnv, pathExtEnv, recordDiag })
      : null;
  return {
    result: selectCliSubcommandResolution(safeCmd, argsSuffix, { explicitCli, bundledCli, cliMeta, pathRes }),
    cliMeta,
    pathRes,
  };
}

async function resolveCliSubcommandTargetAsync(options = null) {
  const rawSub = ownProp(options, 'subcommandFlag');
  const subcommandFlag = rawSub !== undefined ? rawSub : CLI_FLAG_BUILD_REMOTE;
  const rawDist = ownProp(options, 'remoteDistDir');
  const remoteDistDir = rawDist !== undefined ? rawDist : null;
  const rawCmd = ownProp(options, 'cliCommandName');
  const cliCommandName = rawCmd !== undefined ? rawCmd : DEFAULT_CLI_COMMAND_NAME;
  const rawCliEntry = ownProp(options, 'cliEntryPath');
  const cliEntryPath = rawCliEntry !== undefined ? rawCliEntry : null;
  const rawMeta = ownProp(options, 'hostCliMetaPath');
  const hostCliMetaPath = rawMeta !== undefined ? rawMeta : null;
  const rawBundled = ownProp(options, 'bundledBuildRemoteCliPath');
  const bundledBuildRemoteCliPath = rawBundled !== undefined ? rawBundled : DEFAULT_BUNDLED_BUILD_REMOTE_CLI;
  const pathEnv = ownProp(options, 'pathEnv');
  const pathExtEnv = ownProp(options, 'pathExtEnv');
  const recordDiag = ownProp(options, 'recordDiag') || null;
  const { safeCmd, argsSuffix } = parseCliSubcommandInputs(subcommandFlag, remoteDistDir, cliCommandName);
  const explicitCli = await resolveSafeCliFileAsync(cliEntryPath);
  const bundledCli =
    !explicitCli && subcommandFlag === CLI_FLAG_BUILD_REMOTE
      ? await resolveSafeCliFileAsync(bundledBuildRemoteCliPath)
      : null;
  const shouldReadMeta = Boolean(hostCliMetaPath && !explicitCli && !bundledCli);
  const cliMeta = shouldReadMeta ? await readHostCliMetaFileAsync(hostCliMetaPath) : null;
  const hasMetaCli = Boolean(cliMeta && cliMeta.ok && cliMeta.cliEntryPath);
  const pathRes =
    !explicitCli && !bundledCli && !hasMetaCli
      ? await findCliCommandResolutionOnPathAsync(safeCmd, { pathEnv, pathExtEnv, recordDiag })
      : null;
  return {
    result: selectCliSubcommandResolution(safeCmd, argsSuffix, { explicitCli, bundledCli, cliMeta, pathRes }),
    cliMeta,
    pathRes,
  };
}

function resolveCliSubcommand(opts = {}) {
  return resolveCliSubcommandTargetSync(opts).result;
}

async function resolveCliSubcommandAsync(opts = {}) {
  return (await resolveCliSubcommandTargetAsync(opts)).result;
}

/**
 * Resolves build remote command.
 *
 * @param {Record<string, unknown>} [opts]
 * @returns {Record<string, unknown>}
 */
function resolveBuildRemoteCommand(opts = {}) {
  return resolveCliSubcommand({ ...opts, subcommandFlag: CLI_FLAG_BUILD_REMOTE });
}

/**
 * Resolves serve remote command.
 *
 * @param {Record<string, unknown>} [opts]
 * @returns {Record<string, unknown>}
 */
function resolveServeRemoteCommand(opts = {}) {
  return resolveCliSubcommand({ ...opts, subcommandFlag: CLI_FLAG_SERVE_REMOTE });
}

function readSafePreferencesJsonObject(prefsPath, empty, opts) {
  if (!prefsPath || typeof prefsPath !== 'string') {
    return { done: true, result: empty };
  }
  if (isUnsafePlatformPath(prefsPath)) {
    return { done: true, result: { ...empty, ok: false, exists: true, error: opts.nonRegularCode } };
  }
  const readRes = readFileBoundedNoFollowSync(prefsPath, {
    maxBytes: opts.maxBytes,
    encoding: 'utf8',
  });
  return parseSafePreferencesReadResult(readRes, empty, opts);
}

const REMOTE_PREFS_READ_OPTS = Object.freeze({
  maxBytes: MAX_REMOTE_PREFS_BYTES,
  nonRegularCode: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
  tooLargeCode: 'ERR_REMOTE_PREFS_TOO_LARGE',
  invalidRootCode: 'ERR_REMOTE_PREFS_INVALID_ROOT',
  readFailedCode: 'ERR_REMOTE_PREFS_READ_FAILED',
});

const HOST_PREFS_READ_OPTS = Object.freeze({
  maxBytes: MAX_HOST_PREFS_BYTES,
  nonRegularCode: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
  tooLargeCode: 'ERR_HOST_PREFS_TOO_LARGE',
  invalidRootCode: 'ERR_HOST_PREFS_INVALID_ROOT',
  readFailedCode: 'ERR_HOST_PREFS_READ_FAILED',
});

function buildRemotePreferencesResult(parsed, prefsPath) {
  const addons = {};
  if (parsed.addons && typeof parsed.addons === 'object' && !Array.isArray(parsed.addons)) {
    for (const [id, rec] of Object.entries(parsed.addons)) {
      if (!isValidHostPluginId(id)) continue;
      if (rec && typeof rec === 'object' && typeof rec.enabled === 'boolean') {
        addons[id] = { enabled: rec.enabled, updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null };
      } else if (typeof rec === 'boolean') {
        addons[id] = { enabled: rec, updatedAt: null };
      }
    }
  }
  return { ok: true, exists: true, path: prefsPath, addons, updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null, error: null };
}

function buildHostPreferencesResult(parsed, prefsPath, forbiddenHosts) {
  return {
    ok: true,
    exists: true,
    path: prefsPath,
    hostLocale: normalizeHostLocaleValue(parsed.hostLocale),
    netApprovals: normalizeNetApprovalsMap(parsed.netApprovals, forbiddenHosts),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    error: null,
  };
}

/**
 * Reads remote preferences file.
 *
 * @param {string} prefsPath
 * @returns {Record<string, unknown>}
 */
function readRemotePreferencesFile(prefsPath) {
  const empty = { ok: true, exists: false, path: prefsPath || null, addons: {}, updatedAt: null, error: null };
  const loaded = readSafePreferencesJsonObject(prefsPath, empty, REMOTE_PREFS_READ_OPTS);
  if (loaded.done) return loaded.result;
  return buildRemotePreferencesResult(loaded.parsed, prefsPath);
}

/**
 * Checks whether addon enabled in remote preferences.
 *
 * @param {Record<string, unknown>} prefs
 * @param {string} pluginId
 * @returns {boolean}
 */
function isAddonEnabledInRemotePreferences(prefs, pluginId) {
  const addons = ownProp(prefs, 'addons');
  if (!addons || typeof addons !== 'object' || typeof pluginId !== 'string') return true;
  const rec = getOwnPlainObject(addons, pluginId);
  if (!rec) return true;
  return ownProp(rec, 'enabled') !== false;
}

function writeJsonFileAtomic(filePath, nextData, { maxBytes, tmpPrefix, errPrefix }) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, reason: `${errPrefix}_PATH_MISSING` };
  }
  const serialized = JSON.stringify(nextData, null, 2) + '\n';
  return writeAtomicUtf8FileSafe(filePath, serialized, {
    maxBytes,
    tmpPrefix,
    errPrefix,
    errCodeWriteFailed: `${errPrefix}_WRITE_FAILED`,
  });
}

async function writeJsonFileAtomicAsync(filePath, nextData, { maxBytes, tmpPrefix, errPrefix }) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, reason: `${errPrefix}_PATH_MISSING` };
  }
  const serialized = JSON.stringify(nextData, null, 2) + '\n';
  return writeAtomicUtf8FileSafeAsync(filePath, serialized, {
    maxBytes,
    tmpPrefix,
    errPrefix,
    errCodeWriteFailed: `${errPrefix}_WRITE_FAILED`,
  });
}

function parseSafePreferencesReadResult(readRes, empty, {
  nonRegularCode,
  tooLargeCode,
  invalidRootCode,
  readFailedCode,
}) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) return { done: true, result: empty };
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: tooLargeCode } };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
    ) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: nonRegularCode } };
    }
    return { done: true, result: { ...empty, ok: false, exists: true, error: readFailedCode } };
  }
  try {
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { done: true, result: { ...empty, ok: false, exists: true, error: invalidRootCode } };
    }
    return { done: false, parsed };
  } catch (err) {
    const code = toSafeClosedCode(err && err.message, readFailedCode);
    return { done: true, result: { ...empty, ok: false, exists: true, error: code, diagnostic: normalizeHostDiagnostic({ code }) } };
  }
}

async function readSafePreferencesJsonObjectAsync(prefsPath, empty, opts) {
  if (!prefsPath || typeof prefsPath !== 'string') return { done: true, result: empty };
  if (isUnsafePlatformPath(prefsPath)) return { done: true, result: { ...empty, ok: false, exists: true, error: opts.nonRegularCode } };
  const readRes = await readFileBoundedNoFollowAsync(prefsPath, { maxBytes: opts.maxBytes, encoding: 'utf8' });
  return parseSafePreferencesReadResult(readRes, empty, opts);
}

async function readRemotePreferencesFileAsync(prefsPath) {
  const empty = { ok: true, exists: false, path: prefsPath || null, addons: {}, updatedAt: null, error: null };
  const loaded = await readSafePreferencesJsonObjectAsync(prefsPath, empty, REMOTE_PREFS_READ_OPTS);
  if (loaded.done) return loaded.result;
  return buildRemotePreferencesResult(loaded.parsed, prefsPath);
}

async function readHostPreferencesFileAsync(prefsPath, { forbiddenHosts = [] } = {}) {
  const empty = { ok: true, exists: false, path: prefsPath || null, hostLocale: null, netApprovals: {}, updatedAt: null, error: null };
  const loaded = await readSafePreferencesJsonObjectAsync(prefsPath, empty, HOST_PREFS_READ_OPTS);
  if (loaded.done) return loaded.result;
  return buildHostPreferencesResult(loaded.parsed, prefsPath, forbiddenHosts);
}

/**
 * Writes remote preferences file atomic.
 *
 * @param {string} prefsPath
 * @param {Record<string, unknown>} nextData
 * @returns {Record<string, unknown>}
 */
function writeRemotePreferencesFileAtomic(prefsPath, nextData) {
  return writeJsonFileAtomic(prefsPath, nextData, {
    maxBytes: MAX_REMOTE_PREFS_BYTES,
    tmpPrefix: 'remote-prefs',
    errPrefix: 'ERR_REMOTE_PREFS',
  });
}

async function writeRemotePreferencesFileAtomicAsync(prefsPath, nextData) {
  return writeJsonFileAtomicAsync(prefsPath, nextData, {
    maxBytes: MAX_REMOTE_PREFS_BYTES,
    tmpPrefix: 'remote-prefs',
    errPrefix: 'ERR_REMOTE_PREFS',
  });
}

function normalizePluginNetApprovalEntry(entry, forbiddenHosts = []) {
  const hosts = [];
  const seenHosts = new Set();
  const rawHostsProp = ownProp(entry, 'approvedHttpsHosts');
  const rawHosts = Array.isArray(rawHostsProp) ? rawHostsProp : [];
  for (let i = 0; i < rawHosts.length && hosts.length < 16; i += 1) {
    const raw = String(rawHosts[i] || '').trim();
    if (!raw) continue;
    let candidate = '';
    if (raw.includes('://')) {
      const u = URL.parse(raw);
      if (!u || u.protocol !== 'https:' || u.username || u.password) continue;
      const p = u.port ? Number(u.port) : 443;
      if (p !== 443) continue;
      candidate = normalizeHostName(u.hostname);
    } else {
      candidate = normalizeHostName(raw);
    }
    if (candidate && !seenHosts.has(candidate) && isPublicFqdnHost(candidate, { forbiddenHosts })) {
      seenHosts.add(candidate);
      hosts.push(candidate);
    }
  }
  const ports = [];
  const seenPorts = new Set();
  const rawPortsProp = ownProp(entry, 'loopbackPorts');
  const rawPorts = Array.isArray(rawPortsProp) ? rawPortsProp : [];
  for (let i = 0; i < rawPorts.length && ports.length < 16; i += 1) {
    const n = Number(rawPorts[i]);
    if (Number.isInteger(n) && n >= 1024 && n <= 65535 && !seenPorts.has(n)) {
      seenPorts.add(n);
      ports.push(n);
    }
  }
  return { approvedHttpsHosts: hosts, loopbackPorts: ports };
}

function normalizeNetApprovalsMap(rawMap, forbiddenHosts = []) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  for (const [id, entry] of Object.entries(rawMap)) {
    if (!isValidHostPluginId(id) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const norm = normalizePluginNetApprovalEntry(entry, forbiddenHosts);
    if (norm.approvedHttpsHosts.length > 0 || norm.loopbackPorts.length > 0) {
      out[id] = norm;
    }
  }
  return out;
}

/**
 * Reads host preferences file.
 *
 * @param {string} prefsPath
 * @param {{ forbiddenHosts?: unknown[] }} [options]
 * @returns {Record<string, unknown>}
 */
function readHostPreferencesFile(prefsPath, { forbiddenHosts = [] } = {}) {
  const empty = { ok: true, exists: false, path: prefsPath || null, hostLocale: null, netApprovals: {}, updatedAt: null, error: null };
  const loaded = readSafePreferencesJsonObject(prefsPath, empty, HOST_PREFS_READ_OPTS);
  if (loaded.done) return loaded.result;
  return buildHostPreferencesResult(loaded.parsed, prefsPath, forbiddenHosts);
}

/**
 * Writes host preferences file atomic.
 *
 * @param {string} prefsPath
 * @param {Record<string, unknown>} nextData
 * @returns {Record<string, unknown>}
 */
function writeHostPreferencesFileAtomic(prefsPath, nextData) {
  return writeJsonFileAtomic(prefsPath, nextData, {
    maxBytes: MAX_HOST_PREFS_BYTES,
    tmpPrefix: 'host-prefs',
    errPrefix: 'ERR_HOST_PREFS',
  });
}

async function writeHostPreferencesFileAtomicAsync(prefsPath, nextData) {
  return writeJsonFileAtomicAsync(prefsPath, nextData, {
    maxBytes: MAX_HOST_PREFS_BYTES,
    tmpPrefix: 'host-prefs',
    errPrefix: 'ERR_HOST_PREFS',
  });
}

function resolveSafeChildPath(rootDir, relPosix) {
  if (!rootDir || typeof rootDir !== 'string' || isUnsafePlatformPath(rootDir)) return null;
  if (typeof relPosix !== 'string' || !relPosix.trim()) return null;
  if (relPosix.includes('\\') || relPosix.includes('\0') || path.isAbsolute(relPosix)) return null;
  const segments = relPosix.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...segments);
  if (resolvedTarget === resolvedRoot || !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function isRegularNonSymlinkEntry(targetPath, kind) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || isUnsafePlatformPath(targetPath)) {
    return false;
  }
  try {
    const resolved = path.resolve(targetPath.trim());
    if (hasUnsafeAncestorDirectory(resolved)) {
      return false;
    }
    const st = lstatSafeNoFollow(resolved);
    if (!st || st.isSymbolicLink()) return false;
    return kind === 'dir' ? st.isDirectory() : st.isFile();
  } catch (_err) {
    return false;
  }
}

function inspectContainedPluginDir(pluginsRootDir, pluginId) {
  if (!isValidHostPluginId(pluginId) || isUnsafePlatformPath(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, dir: null };
  }
  if (!pluginsRootDir || !isRegularNonSymlinkDir(pluginsRootDir)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  const pluginRoot = path.join(pluginsRootDir, pluginId);
  if (!isRegularNonSymlinkDir(pluginRoot)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  let realPluginsRoot;
  let realPluginRoot;
  try {
    realPluginsRoot = fs.realpathSync(pluginsRootDir);
    realPluginRoot = fs.realpathSync(pluginRoot);
  } catch (_err) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  const relPlugin = path.relative(realPluginsRoot, realPluginRoot);
  if (!relPlugin || relPlugin.startsWith('..') || path.isAbsolute(relPlugin) || relPlugin.includes(path.sep)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPE', dir: null };
  }
  return { ok: true, reason: null, dir: realPluginRoot };
}

function isRegularNonSymlinkFile(filePath) {
  return isRegularNonSymlinkEntry(filePath, 'file');
}

function isRegularNonSymlinkDir(dirPath) {
  return isRegularNonSymlinkEntry(dirPath, 'dir');
}

async function isRegularNonSymlinkEntryAsync(targetPath, kind) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || isUnsafePlatformPath(targetPath)) return false;
  try {
    const resolved = path.resolve(targetPath.trim());
    if (await hasUnsafeAncestorDirectoryAsync(resolved)) return false;
    const st = await lstatSafeNoFollowAsync(resolved);
    if (!st || st.isSymbolicLink()) return false;
    return kind === 'dir' ? st.isDirectory() : st.isFile();
  } catch (_err) {
    return false;
  }
}

async function isRegularNonSymlinkFileAsync(filePath) {
  return isRegularNonSymlinkEntryAsync(filePath, 'file');
}

async function isRegularNonSymlinkDirAsync(dirPath) {
  return isRegularNonSymlinkEntryAsync(dirPath, 'dir');
}

async function inspectContainedPluginDirAsync(pluginsRootDir, pluginId) {
  if (!isValidHostPluginId(pluginId) || isUnsafePlatformPath(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, dir: null };
  }
  if (!pluginsRootDir || !(await isRegularNonSymlinkDirAsync(pluginsRootDir))) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  const pluginRoot = path.join(pluginsRootDir, pluginId);
  if (!(await isRegularNonSymlinkDirAsync(pluginRoot))) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  let realPluginsRoot;
  let realPluginRoot;
  try {
    realPluginsRoot = await fs.promises.realpath(pluginsRootDir);
    realPluginRoot = await fs.promises.realpath(pluginRoot);
  } catch (_err) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NOT_FOUND', dir: null };
  }
  const relPlugin = path.relative(realPluginsRoot, realPluginRoot);
  if (!relPlugin || relPlugin.startsWith('..') || path.isAbsolute(relPlugin) || relPlugin.includes(path.sep)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPE', dir: null };
  }
  return { ok: true, reason: null, dir: realPluginRoot };
}

function createEmptyRemoteBundleStatus(remoteDistDir) {
  return {
    built: false,
    distDir: remoteDistDir || null,
    buildSha8: null,
    mode: null,
    addonCount: 0,
    packedPluginIds: [],
    packedAddonsById: Object.create(null),
    hasExtension: false,
    extensionDir: null,
    hasUserscript: false,
    userscriptPath: null,
    hasHostLib: false,
    hostLibPath: null,
    hasUserscriptMeta: false,
    userscriptMetaPath: null,
  };
}

function parseRemoteBundleManifestPlan(remoteDistDir, manifestRead) {
  if (!manifestRead.ok || typeof manifestRead.text !== 'string') return null;
  const parsed = parseSafeJson(manifestRead.text);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.buildSha8 !== 'string' || !parsed.buildSha8) return null;
  const packedAddonsById = Object.create(null);
  const rawPackedAddons = Array.isArray(parsed.addons) ? parsed.addons : [];
  const packedPluginIds = rawPackedAddons
    .map((a) => {
      if (!a || typeof a !== 'object' || !isValidHostPluginId(a.pluginId)) return null;
      packedAddonsById[a.pluginId] = {
        version: typeof a.version === 'string' && a.version ? a.version : null,
        rendererBundleSha256:
          typeof a.rendererBundleSha256 === 'string' && a.rendererBundleSha256 ? a.rendererBundleSha256 : null,
      };
      return a.pluginId;
    })
    .filter(Boolean)
    .sort();
  const manifestFiles = parsed.files && typeof parsed.files === 'object' ? Object.keys(parsed.files) : [];
  const findChild = (suffix) => {
    const name = manifestFiles.find((n) => typeof n === 'string' && n.endsWith(suffix)) || null;
    return name ? resolveSafeChildPath(remoteDistDir, name) : null;
  };
  const extDirRel =
    parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.dir === 'string'
      ? parsed.extension.dir
      : 'extension';
  const extManifestRel =
    parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.manifestFile === 'string'
      ? parsed.extension.manifestFile
      : `${extDirRel}/manifest.json`;
  const extScriptRel =
    parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.contentScriptFile === 'string'
      ? parsed.extension.contentScriptFile
      : `${extDirRel}/content-script.js`;
  return {
    parsed,
    packedAddonsById,
    packedPluginIds,
    candidateUserscriptPath: findChild('.user.js'),
    candidateHostLibPath: findChild('.lib.js'),
    candidateMetaPath: findChild('.meta.js'),
    candidateExtDir: resolveSafeChildPath(remoteDistDir, extDirRel),
    candidateExtManifest: resolveSafeChildPath(remoteDistDir, extManifestRel),
    candidateExtScript: resolveSafeChildPath(remoteDistDir, extScriptRel),
  };
}

function isValidExtensionMv3Read(extRead) {
  if (!extRead.ok || typeof extRead.text !== 'string' || extRead.text.length === 0) return false;
  try {
    const extManifest = parseSafeJson(extRead.text);
    return Boolean(extManifest && typeof extManifest === 'object' && extManifest.manifest_version === 3);
  } catch (_extErr) {
    return false;
  }
}

function buildRemoteBundleStatusPayload(remoteDistDir, plan, checks) {
  return {
    built: true,
    distDir: remoteDistDir,
    buildSha8: plan.parsed.buildSha8,
    mode: typeof plan.parsed.mode === 'string' ? plan.parsed.mode : null,
    addonCount: plan.packedPluginIds.length,
    packedPluginIds: plan.packedPluginIds,
    packedAddonsById: plan.packedAddonsById,
    hasExtension: checks.hasExtension,
    extensionDir: checks.hasExtension ? plan.candidateExtDir : null,
    hasUserscript: checks.hasUserscript,
    userscriptPath: checks.hasUserscript ? plan.candidateUserscriptPath : null,
    hasHostLib: checks.hasHostLib,
    hostLibPath: checks.hasHostLib ? plan.candidateHostLibPath : null,
    hasUserscriptMeta: checks.hasUserscriptMeta,
    userscriptMetaPath: checks.hasUserscriptMeta ? plan.candidateMetaPath : null,
  };
}

async function readRemoteBundleStatusAsync(remoteDistDir) {
  const empty = createEmptyRemoteBundleStatus(remoteDistDir);
  if (!(await isRegularNonSymlinkDirAsync(remoteDistDir))) return empty;
  const manifestRead = await readFileBoundedNoFollowAsync(path.join(remoteDistDir, 'build-manifest.json'), {
    maxBytes: 1024 * 1024,
    encoding: 'utf8',
  });
  try {
    const plan = parseRemoteBundleManifestPlan(remoteDistDir, manifestRead);
    if (!plan) return empty;
    const hasUserscript = Boolean(plan.candidateUserscriptPath && (await isRegularNonSymlinkFileAsync(plan.candidateUserscriptPath)));
    const hasHostLib = Boolean(plan.candidateHostLibPath && (await isRegularNonSymlinkFileAsync(plan.candidateHostLibPath)));
    const hasUserscriptMeta = Boolean(plan.candidateMetaPath && (await isRegularNonSymlinkFileAsync(plan.candidateMetaPath)));
    let hasExtension = false;
    if (
      plan.candidateExtDir &&
      plan.candidateExtManifest &&
      plan.candidateExtScript &&
      (await isRegularNonSymlinkDirAsync(plan.candidateExtDir)) &&
      (await isRegularNonSymlinkFileAsync(plan.candidateExtManifest)) &&
      (await isRegularNonSymlinkFileAsync(plan.candidateExtScript))
    ) {
      const extRead = await readFileBoundedNoFollowAsync(plan.candidateExtManifest, {
        maxBytes: MAX_EXTENSION_MANIFEST_BYTES,
        encoding: 'utf8',
      });
      hasExtension = isValidExtensionMv3Read(extRead);
    }
    return buildRemoteBundleStatusPayload(remoteDistDir, plan, { hasUserscript, hasHostLib, hasUserscriptMeta, hasExtension });
  } catch (_err) {
    return empty;
  }
}

/**
 * Reads remote bundle status.
 *
 * @param {string} remoteDistDir
 * @returns {Record<string, unknown>}
 */
function readRemoteBundleStatus(remoteDistDir) {
  const empty = createEmptyRemoteBundleStatus(remoteDistDir);
  if (!isRegularNonSymlinkDir(remoteDistDir)) return empty;
  const manifestRead = readFileBoundedNoFollowSync(path.join(remoteDistDir, 'build-manifest.json'), {
    maxBytes: 1024 * 1024,
    encoding: 'utf8',
  });
  try {
    const plan = parseRemoteBundleManifestPlan(remoteDistDir, manifestRead);
    if (!plan) return empty;
    const hasUserscript = Boolean(plan.candidateUserscriptPath && isRegularNonSymlinkFile(plan.candidateUserscriptPath));
    const hasHostLib = Boolean(plan.candidateHostLibPath && isRegularNonSymlinkFile(plan.candidateHostLibPath));
    const hasUserscriptMeta = Boolean(plan.candidateMetaPath && isRegularNonSymlinkFile(plan.candidateMetaPath));
    let hasExtension = false;
    if (
      plan.candidateExtDir &&
      plan.candidateExtManifest &&
      plan.candidateExtScript &&
      isRegularNonSymlinkDir(plan.candidateExtDir) &&
      isRegularNonSymlinkFile(plan.candidateExtManifest) &&
      isRegularNonSymlinkFile(plan.candidateExtScript)
    ) {
      const extRead = readFileBoundedNoFollowSync(plan.candidateExtManifest, {
        maxBytes: MAX_EXTENSION_MANIFEST_BYTES,
        encoding: 'utf8',
      });
      hasExtension = isValidExtensionMv3Read(extRead);
    }
    return buildRemoteBundleStatusPayload(remoteDistDir, plan, { hasUserscript, hasHostLib, hasUserscriptMeta, hasExtension });
  } catch (_err) {
    return empty;
  }
}

function sameStringArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isOfflineConfigBridgeManifest(manifest, remoteProfileId) {
  if (!manifest || typeof manifest !== 'object') return false;
  if (!getPrivilegedRequirements(manifest).hasConfigBridge) return false;
  const compat = manifest.compatibility && typeof manifest.compatibility === 'object' ? manifest.compatibility : null;
  const explicitRemoteOptIn = Boolean(
    compat &&
      ((typeof compat.hostProfile === 'string' && compat.hostProfile === remoteProfileId) ||
        (Array.isArray(compat.hostProfiles) && compat.hostProfiles.includes(remoteProfileId)))
  );
  return !explicitRemoteOptIn;
}

/**
 * Creates the main-process Host Administration Service powering Desktop & Remote Settings UI state,
 * addon trust approval/revocation, GitHub install/update orchestration, and Remote Web rebuilds.
 *
 * @param {Record<string, unknown>} [rawOpts]
 * @returns {Record<string, Function>}
 */
function createHostAdminService(rawOpts = {}) {
  const opts = rawOpts && typeof rawOpts === 'object' ? Object.assign(Object.create(null), rawOpts) : Object.create(null);
  const {
    hostVersion = HOST_VERSION,
    buildSha8 = 'dev',
    profile = {},
    addonsDir = null,
    pluginsRootDir = null,
    trustPolicyPath = null,
    addonsLockPath = null,
    remotePrefsPath = null,
    hostPrefsPath = null,
    remoteDistDir = null,
    hostCliMetaPath = null,
    cliEntryPath = null,
    bundledBuildRemoteCliPath = DEFAULT_BUNDLED_BUILD_REMOTE_CLI,
    cliCommandName = DEFAULT_CLI_COMMAND_NAME,
    pathEnv = undefined,
    pathExtEnv = undefined,
    strictTrustPolicy = true,
    fsPort = null,
    isEnabledInDesktopConfig = () => true,
    isEnabledInDesktopConfigAsync = null,
    loadRawManifests = null,
    loadRawManifestsAsync = null,
    planDesktopAddons = null,
    planDesktopAddonsAsync = null,
    readCurrentPolicy = null,
    readCurrentPolicyAsync = null,
    getLifecycleStates = () => ({}),
    onPolicyOrAddonsChanged = null,
    githubInstaller = null,
    httpsModule = null,
    lookupFn = null,
    trustedSourcesPath = null,
    updateManager = null,
    remoteBridgeServer = null,
    runBuildRemote = null,
    writeClipboardText = null,
    recordDiag = () => {},
  } = opts;
  const effectiveHostDataDir = addonsDir ? path.dirname(path.resolve(addonsDir)) : null;
  const effectiveTrustPolicyPath =
    trustPolicyPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'trust-policy.json') : null);
  const effectiveAddonsLockPath =
    addonsLockPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'addon-host-addons.lock') : null);
  const effectiveLoadRawManifestsSync =
    typeof loadRawManifests === 'function'
      ? loadRawManifests
      : (targetDir = addonsDir) => (targetDir ? loadRawManifestsFromDir(targetDir) : []);
  const effectivePlanDesktopAddonsSync =
    typeof planDesktopAddons === 'function' ? planDesktopAddons : () => ({ active: [], disabled: [], rejected: [] });
  const effectiveReadCurrentPolicySync =
    typeof readCurrentPolicy === 'function'
      ? readCurrentPolicy
      : () => {
          if (effectiveTrustPolicyPath) {
            const loaded = loadTrustPolicyFile(effectiveTrustPolicyPath);
            if (loaded && loaded.ok && loaded.policy) return loaded.policy;
          }
          return { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
        };
  const effectiveLoadRawManifestsAsync = async (targetDir = addonsDir) => {
    if (typeof loadRawManifestsAsync === 'function') return await loadRawManifestsAsync(targetDir);
    if (typeof loadRawManifests === 'function') return await loadRawManifests(targetDir);
    if (targetDir) return await loadRawManifestsFromDirAsync(targetDir);
    return [];
  };
  const effectiveReadCurrentPolicyAsync = async () => {
    if (typeof readCurrentPolicyAsync === 'function') return await readCurrentPolicyAsync();
    if (typeof readCurrentPolicy === 'function') return await readCurrentPolicy();
    if (effectiveTrustPolicyPath) {
      const loaded = await loadTrustPolicyFileAsync(effectiveTrustPolicyPath);
      if (loaded.ok && loaded.policy) return loaded.policy;
    }
    return { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
  };
  const effectivePlanDesktopAddonsAsync = async (rawEntries) => {
    if (typeof planDesktopAddonsAsync === 'function') return await planDesktopAddonsAsync(rawEntries);
    if (typeof planDesktopAddons === 'function') return await planDesktopAddons(rawEntries);
    if (Array.isArray(rawEntries) && rawEntries.length > 0) {
      return await planAddonExecutionAsync(rawEntries, {
        pluginsRootDir,
        checkFilesExist: true,
        hostProfileId: profile.id || null,
        hostSurface: HOST_SURFACES.DESKTOP,
        supportedCapabilities: Array.isArray(profile.supportedCapabilities) ? profile.supportedCapabilities : null,
        forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : null,
        hostVersion,
        fsPort,
        isEnabled:
          typeof isEnabledInDesktopConfigAsync === 'function'
            ? isEnabledInDesktopConfigAsync
            : isEnabledInDesktopConfig,
      });
    }
    return { active: [], disabled: [], rejected: [] };
  };
  const effectiveTrustedSourcesPath =
    trustedSourcesPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_TRUSTED_SOURCES_FILENAME) : null);
  const effectiveRemotePrefsPath =
    remotePrefsPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_REMOTE_PREFS_FILENAME) : null);
  const effectiveHostPrefsPath =
    hostPrefsPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_HOST_PREFS_FILENAME) : null);
  const effectiveRemoteDistDir =
    remoteDistDir ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'remote-dist') : null);
  const effectiveHostCliMetaPath =
    hostCliMetaPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_HOST_CLI_META_FILENAME) : null);
  const effectiveBundledBuildRemoteCliPath = bundledBuildRemoteCliPath;
  const activeUpdateManager =
    updateManager ||
    createUpdateManager({
      hostVersion,
      buildSha8,
      hostDataDir: effectiveHostDataDir,
      trustedSourcesPath: effectiveTrustedSourcesPath,
      addonsDir,
      pluginsRootDir,
      profile,
      fsPort,
      loadRawManifests: effectiveLoadRawManifestsSync,
      loadRawManifestsAsync: effectiveLoadRawManifestsAsync,
      onPolicyOrAddonsChanged,
      httpsModule,
      lookupFn,
      recordDiag,
      disableScheduler: true,
    });
  const rawProfileRemoteId = ownProp(profile, 'remoteProfileId');
  const effectiveRemoteProfileId =
    typeof rawProfileRemoteId === 'string' && rawProfileRemoteId.trim()
      ? rawProfileRemoteId.trim()
      : null;
  const rawProfileRemoteCaps = ownProp(profile, 'remoteSupportedCapabilities');
  const effectiveRemoteCapabilities = Array.isArray(rawProfileRemoteCaps)
    ? rawProfileRemoteCaps
    : [CAPABILITIES.RENDERER];

  function finalizeTrustedAddonPinningResult({
    verified,
    hasRendererBundle,
    approvedEntry,
    hasMainHookEntry,
    liveMainHookBundleSha256,
  }) {
    let trustApproved;
    let trustRejectReason = null;
    let liveRendererBundleSha256 = null;
    let rendererBundleFileCount = null;
    if (hasRendererBundle) {
      if (!verified) {
        trustApproved = false;
        trustRejectReason = CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND;
      } else {
        trustApproved = Boolean(verified.ok);
        liveRendererBundleSha256 = typeof verified.bundleSha256 === 'string' ? verified.bundleSha256 : null;
        rendererBundleFileCount = verified.snapshot ? verified.snapshot.fileCount : null;
        if (!verified.ok) trustRejectReason = verified.reason || 'ERR_TRUST_POLICY_NOT_APPROVED';
      }
    } else if (!approvedEntry) {
      trustApproved = false;
      trustRejectReason = 'ERR_TRUST_POLICY_NOT_APPROVED';
    } else if (approvedEntry.rendererBundleSha256 != null) {
      trustApproved = false;
      trustRejectReason = 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH';
    } else {
      trustApproved = true;
    }
    if (trustApproved && hasMainHookEntry) {
      if (!liveMainHookBundleSha256) {
        trustApproved = false;
        trustRejectReason = 'ERR_MAIN_HOOK_SNAPSHOT_FAILED';
      } else if (!approvedEntry || approvedEntry.mainHookBundleSha256 !== liveMainHookBundleSha256) {
        trustApproved = false;
        trustRejectReason = 'ERR_TRUST_MAIN_HOOK_SHA_MISMATCH';
      }
    }
    return { trustApproved, trustRejectReason, liveRendererBundleSha256, rendererBundleFileCount };
  }

  function verifyTrustedAddonPinning({
    safePluginRoot,
    activeManifest,
    policy,
    approvedEntry,
    hasMainHookEntry,
    liveMainHookBundleSha256,
  }) {
    const hasRendererBundle = Boolean(activeManifest.entry?.rendererBundle);
    const verified =
      hasRendererBundle && safePluginRoot
        ? readVerifiedRendererBundle(safePluginRoot, activeManifest, policy, {
            strictTrustPolicy,
            mainHookScript: activeManifest.entry?.mainHookScript || null,
          })
        : null;
    return finalizeTrustedAddonPinningResult({
      verified,
      hasRendererBundle,
      approvedEntry,
      hasMainHookEntry,
      liveMainHookBundleSha256,
    });
  }

  async function verifyTrustedAddonPinningAsync({
    safePluginRoot,
    activeManifest,
    policy,
    approvedEntry,
    hasMainHookEntry,
    liveMainHookBundleSha256,
  }) {
    const hasRendererBundle = Boolean(activeManifest.entry?.rendererBundle);
    const verified =
      hasRendererBundle && safePluginRoot
        ? await readVerifiedRendererBundleAsync(safePluginRoot, activeManifest, policy, {
            strictTrustPolicy,
            mainHookScript: activeManifest.entry?.mainHookScript || null,
          })
        : null;
    return finalizeTrustedAddonPinningResult({
      verified,
      hasRendererBundle,
      approvedEntry,
      hasMainHookEntry,
      liveMainHookBundleSha256,
    });
  }

  function snapshotLiveMainHookSha(hasMainHookEntry, safePluginRoot) {
    if (!hasMainHookEntry || !safePluginRoot) return null;
    try {
      return snapshotPluginBundleInMemory(safePluginRoot).bundleSha256;
    } catch (_mhErr) {
      return null;
    }
  }

  function snapshotLiveRendererBundleMeta(safePluginRoot, activeManifest) {
    const bundleSpec = activeManifest.entry?.rendererBundle;
    if (!safePluginRoot || !bundleSpec) {
      return { liveRendererBundleSha256: null, rendererBundleFileCount: null };
    }
    try {
      const snap = snapshotRendererBundleInMemory(safePluginRoot, bundleSpec, {
        mainHookScript: activeManifest.entry?.mainHookScript || null,
      });
      return { liveRendererBundleSha256: snap.bundleSha256, rendererBundleFileCount: snap.fileCount };
    } catch (_snapErr) {
      return { liveRendererBundleSha256: null, rendererBundleFileCount: null };
    }
  }

  async function snapshotLiveRendererBundleMetaAsync(safePluginRoot, activeManifest) {
    const bundleSpec = activeManifest.entry?.rendererBundle;
    if (!safePluginRoot || !bundleSpec) {
      return { liveRendererBundleSha256: null, rendererBundleFileCount: null };
    }
    try {
      const snap = await snapshotRendererBundleInMemoryAsync(safePluginRoot, bundleSpec, {
        mainHookScript: activeManifest.entry?.mainHookScript || null,
      });
      return { liveRendererBundleSha256: snap.bundleSha256, rendererBundleFileCount: snap.fileCount };
    } catch (_snapErr) {
      return { liveRendererBundleSha256: null, rendererBundleFileCount: null };
    }
  }

  function evaluateAddonTrustAndHashes(pluginId, activeManifest, trustLevel, policy) {
    const approvedEntry = getOwnPlainObject(policy?.approved, pluginId);
    const hasMainHookEntry = Boolean(activeManifest.entry?.mainHookScript);
    const rendererMode = activeManifest.entry?.rendererBundle ? RENDERER_ENTRY_MODES.BUNDLE : RENDERER_ENTRY_MODES.NONE;
    const pluginDirInfo = inspectContainedPluginDir(pluginsRootDir, pluginId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    const liveMainHookBundleSha256 = snapshotLiveMainHookSha(hasMainHookEntry, safePluginRoot);

    if (trustLevel === TRUST_LEVELS.TRUSTED) {
      const trusted = verifyTrustedAddonPinning({
        safePluginRoot,
        activeManifest,
        policy,
        approvedEntry,
        hasMainHookEntry,
        liveMainHookBundleSha256,
      });
      return { approvedEntry, hasMainHookEntry, rendererMode, liveMainHookBundleSha256, ...trusted };
    }
    const { liveRendererBundleSha256, rendererBundleFileCount } = snapshotLiveRendererBundleMeta(
      safePluginRoot,
      activeManifest
    );
    return {
      approvedEntry,
      hasMainHookEntry,
      rendererMode,
      trustApproved: null,
      trustRejectReason: null,
      liveRendererBundleSha256,
      rendererBundleFileCount,
      liveMainHookBundleSha256,
    };
  }

  function deriveDesktopAddonStatus(desktopDisabled, desktopRejected, trustLevel, trustApproved, trustRejectReason, liveState, desktopActive) {
    if (desktopDisabled) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.DISABLED, desktopReason: desktopDisabled.reason || ADDON_DISABLE_REASONS.DISABLED_IN_CONFIG };
    }
    if (desktopRejected) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.REJECTED, desktopReason: desktopRejected.reason || 'ERR_REJECTED' };
    }
    if (trustLevel === TRUST_LEVELS.TRUSTED && trustApproved === false) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.REJECTED, desktopReason: trustRejectReason || 'ERR_TRUST_POLICY_NOT_APPROVED' };
    }
    if (liveState === LIFECYCLE_STATES.FAILED) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.FAILED, desktopReason: null };
    }
    if (liveState === LIFECYCLE_STATES.ACTIVE || desktopActive) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.ACTIVE, desktopReason: null };
    }
    return { desktopStatus: DESKTOP_ADDON_STATUSES.PENDING, desktopReason: null };
  }

  function deriveRemoteAddonEligibility(pluginId, activeManifest, trustLevel, trustApproved, trustRejectReason, remoteMaps) {
    if (!effectiveRemoteProfileId) return { remoteEligible: false, remoteBlockedReason: 'ERR_REMOTE_PROFILE_UNCONFIGURED' };
    if (remoteMaps.disabledById.has(pluginId)) {
      return { remoteEligible: false, remoteBlockedReason: remoteMaps.disabledById.get(pluginId).reason || ADDON_DISABLE_REASONS.DISABLED_IN_CONFIG };
    }
    if (remoteMaps.rejectedById.has(pluginId)) {
      return { remoteEligible: false, remoteBlockedReason: remoteMaps.rejectedById.get(pluginId).reason || CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE };
    }
    if (!remoteMaps.activeById.has(pluginId)) {
      return { remoteEligible: false, remoteBlockedReason: 'ERR_UNSUPPORTED_HOST_CAPABILITY' };
    }
    if (isOfflineConfigBridgeManifest(activeManifest, effectiveRemoteProfileId)) {
      return { remoteEligible: false, remoteBlockedReason: 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE' };
    }
    if (trustLevel === TRUST_LEVELS.TRUSTED && trustApproved === false) {
      return { remoteEligible: false, remoteBlockedReason: trustRejectReason || 'ERR_TRUST_POLICY_NOT_APPROVED' };
    }
    return { remoteEligible: true, remoteBlockedReason: null };
  }

  function resolveAddonUpdateView(pluginId, activeManifest, version, cachedPluginsMap, pluginSourcesMap) {
    const boundSource = getOwnPlainObject(pluginSourcesMap, pluginId);
    const manifestGithub = typeof activeManifest.update?.github === 'string' ? activeManifest.update.github : null;
    const hasBoundSlug = typeof boundSource?.owner === 'string' && typeof boundSource?.repo === 'string';
    const updateSource = hasBoundSlug ? `${boundSource.owner}/${boundSource.repo}` : manifestGithub;
    const rawCached = getOwnPlainObject(cachedPluginsMap, pluginId);
    const cached = rawCached ? reconcilePluginUpdateRecord(rawCached, version).record : null;
    let updateBoundBy = null;
    if (boundSource) updateBoundBy = boundSource.boundBy || UPDATE_BIND_SOURCES.INSTALLED;
    else if (manifestGithub) updateBoundBy = UPDATE_BIND_SOURCES.MANIFEST;
    return {
      updateSource,
      updateBoundBy,
      updateAvailable: Boolean(cached?.updateAvailable),
      latestVersion: cached?.latestVersion || version,
      latestReleaseTag: cached?.releaseTag || null,
      latestReleaseUrl: cached?.releaseUrl || null,
      updateTrustedSource: cached ? Boolean(cached.trustedSource) : Boolean(updateSource),
      updateReason: cached?.reason || null,
    };
  }

  function extractBasicAddonFields(entry, desktopActive) {
    const manifest = entry?.manifest && typeof entry.manifest === 'object' ? entry.manifest : null;
    const pluginId =
      typeof manifest?.pluginId === 'string' && manifest.pluginId.trim()
        ? manifest.pluginId.trim()
        : path.basename(String(entry?.source || 'unknown'), '.json');
    const activeManifest = desktopActive?.manifest || manifest || {};
    const displayName =
      typeof activeManifest.displayName === 'string' && activeManifest.displayName.trim()
        ? activeManifest.displayName.trim()
        : pluginId;
    const version = typeof activeManifest.version === 'string' ? activeManifest.version : '0.0.0';
    const loadOrder = Number.isFinite(Number(activeManifest.loadOrder)) ? Number(activeManifest.loadOrder) : 100;
    const trustLevel = activeManifest.trustLevel === TRUST_LEVELS.TRUSTED ? TRUST_LEVELS.TRUSTED : TRUST_LEVELS.RESTRICTED;
    const capabilities = Array.isArray(activeManifest.capabilities) ? activeManifest.capabilities.slice() : [CAPABILITIES.RENDERER];
    return { pluginId, activeManifest, displayName, version, loadOrder, trustLevel, capabilities };
  }

  function prepareAddonStatePrefix(entry, stateCtx) {
    const rawId =
      typeof entry?.manifest?.pluginId === 'string' && entry.manifest.pluginId.trim()
        ? entry.manifest.pluginId.trim()
        : path.basename(String(entry?.source || 'unknown'), '.json');
    if (stateCtx.seenIds.has(rawId)) return null;
    stateCtx.seenIds.add(rawId);
    const desktopActive = stateCtx.desktopMaps.activeById.get(rawId) || null;
    const base = extractBasicAddonFields(entry, desktopActive);
    const privReqs = getPrivilegedRequirements(base.activeManifest);
    return { desktopActive, base, privReqs };
  }

  function assembleAddonStateItem(prefix, trustInfo, stateCtx) {
    const { desktopActive, base, privReqs } = prefix;
    const liveState = getOwnString(stateCtx.lifecycleMap, base.pluginId);
    const { desktopStatus, desktopReason } = deriveDesktopAddonStatus(
      stateCtx.desktopMaps.disabledById.get(base.pluginId) || null,
      stateCtx.desktopMaps.rejectedById.get(base.pluginId) || null,
      base.trustLevel,
      trustInfo.trustApproved,
      trustInfo.trustRejectReason,
      liveState,
      desktopActive
    );
    const { remoteEligible, remoteBlockedReason } = deriveRemoteAddonEligibility(
      base.pluginId,
      base.activeManifest,
      base.trustLevel,
      trustInfo.trustApproved,
      trustInfo.trustRejectReason,
      stateCtx.remoteMaps
    );
    const remoteEnabled = remoteEligible && isAddonEnabledInRemotePreferences(stateCtx.remotePrefs, base.pluginId);
    if (remoteEnabled) {
      stateCtx.liveRemoteSnapshotById.set(base.pluginId, {
        version: base.version,
        rendererBundleSha256: trustInfo.liveRendererBundleSha256,
      });
    }
    const updateView = resolveAddonUpdateView(
      base.pluginId,
      base.activeManifest,
      base.version,
      stateCtx.cachedPluginsMap,
      stateCtx.pluginSourcesMap
    );
    return {
      pluginId: base.pluginId,
      displayName: base.displayName,
      version: base.version,
      loadOrder: base.loadOrder,
      rendererMode: trustInfo.rendererMode,
      trustLevel: base.trustLevel,
      trustApproved: trustInfo.trustApproved,
      trustRejectReason: trustInfo.trustRejectReason,
      liveRendererBundleSha256: trustInfo.liveRendererBundleSha256,
      approvedRendererBundleSha256: trustInfo.approvedEntry?.rendererBundleSha256 || null,
      rendererBundleFileCount: trustInfo.rendererBundleFileCount,
      liveMainHookBundleSha256: trustInfo.liveMainHookBundleSha256,
      approvedMainHookBundleSha256: trustInfo.approvedEntry?.mainHookBundleSha256 || null,
      approvedVersion: trustInfo.approvedEntry?.version || null,
      hasMainHook: trustInfo.hasMainHookEntry,
      capabilities: base.capabilities,
      hasSettingsBridge: privReqs.hasSettingsBridge,
      hasConfigBridge: privReqs.hasConfigBridge,
      desktopStatus,
      desktopLifecycleState: liveState,
      desktopReason,
      remoteEligible,
      remoteEnabled,
      remoteToggleable: remoteEligible,
      remoteBlockedReason,
      ...updateView,
    };
  }

  function buildAddonStateItem(entry, stateCtx) {
    const prefix = prepareAddonStatePrefix(entry, stateCtx);
    if (!prefix) return null;
    const trustInfo = evaluateAddonTrustAndHashes(
      prefix.base.pluginId,
      prefix.base.activeManifest,
      prefix.base.trustLevel,
      stateCtx.policy
    );
    return assembleAddonStateItem(prefix, trustInfo, stateCtx);
  }

  function computeStaleRemotePluginIds(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById) {
    const stalePluginIds = [];
    if (!remoteBundle.built) return stalePluginIds;
    const packedMap = remoteBundle.packedAddonsById || {};
    for (const id of remoteEnabledIds) {
      const packed = getOwnPlainObject(packedMap, id);
      const live = liveRemoteSnapshotById.get(id);
      if (!packed || !live) continue;
      const shaChanged = Boolean(
        packed.rendererBundleSha256 &&
          live.rendererBundleSha256 &&
          packed.rendererBundleSha256 !== live.rendererBundleSha256
      );
      const versionChanged = Boolean(packed.version && live.version && packed.version !== live.version);
      if (shaChanged || versionChanged) stalePluginIds.push(id);
    }
    return stalePluginIds;
  }

  function indexPlanByPluginId(plan) {
    return {
      activeById: new Map((plan.active || []).map((a) => [a.pluginId, a])),
      disabledById: new Map((plan.disabled || []).map((d) => [d.pluginId, d])),
      rejectedById: new Map((plan.rejected || []).map((r) => [r.pluginId, r])),
    };
  }

  function getRemoteCliCmdOpts() {
    return {
      remoteDistDir: effectiveRemoteDistDir,
      cliCommandName,
      cliEntryPath,
      hostCliMetaPath: effectiveHostCliMetaPath,
      bundledBuildRemoteCliPath: effectiveBundledBuildRemoteCliPath,
      pathEnv,
      pathExtEnv,
      recordDiag,
    };
  }

  function assembleRemoteBundleStatusView(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById, resolvedBuildCmd, resolvedServeCmd) {
    const stalePluginIds = computeStaleRemotePluginIds(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById);
    const needsRebuild =
      !remoteBundle.built ||
      !remoteBundle.hasUserscript ||
      !sameStringArray(remoteBundle.packedPluginIds, remoteEnabledIds) ||
      stalePluginIds.length > 0;
    const canRebuildInApp = Boolean(
      typeof runBuildRemote === 'function' ||
        resolvedBuildCmd.cliEntryPath ||
        (resolvedBuildCmd.source === CLI_COMMAND_SOURCES.PATH && resolvedBuildCmd.runnable)
    );
    return {
      ...remoteBundle,
      needsRebuild,
      expectedPluginIds: remoteEnabledIds,
      stalePluginIds,
      canRebuildInApp,
      cliMetaError: resolvedBuildCmd.cliMetaError || null,
      buildCommand: resolvedBuildCmd.command,
      buildCommandSource: resolvedBuildCmd.source,
      buildCommandRunnable: resolvedBuildCmd.runnable,
      serveCommand: resolvedServeCmd.command,
      serveCommandSource: resolvedServeCmd.source,
      serveCommandRunnable: resolvedServeCmd.runnable,
    };
  }

  function buildRemoteBundleStatusView(remoteEnabledIds, liveRemoteSnapshotById) {
    const remoteBundle = readRemoteBundleStatus(effectiveRemoteDistDir);
    const cmdOpts = getRemoteCliCmdOpts();
    return assembleRemoteBundleStatusView(
      remoteBundle,
      remoteEnabledIds,
      liveRemoteSnapshotById,
      resolveBuildRemoteCommand(cmdOpts),
      resolveServeRemoteCommand(cmdOpts)
    );
  }

  async function evaluateAddonTrustAndHashesAsync(pluginId, activeManifest, trustLevel, policy) {
    const approvedEntry = getOwnPlainObject(policy?.approved, pluginId);
    const hasMainHookEntry = Boolean(activeManifest.entry?.mainHookScript);
    const rendererMode = activeManifest.entry?.rendererBundle ? RENDERER_ENTRY_MODES.BUNDLE : RENDERER_ENTRY_MODES.NONE;
    const pluginDirInfo = await inspectContainedPluginDirAsync(pluginsRootDir, pluginId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    let liveMainHookBundleSha256 = null;
    if (hasMainHookEntry && safePluginRoot) {
      try {
        liveMainHookBundleSha256 = (await snapshotPluginBundleInMemoryAsync(safePluginRoot)).bundleSha256;
      } catch (_mhErr) {
        liveMainHookBundleSha256 = null;
      }
    }

    if (trustLevel === TRUST_LEVELS.TRUSTED) {
      const trusted = await verifyTrustedAddonPinningAsync({
        safePluginRoot,
        activeManifest,
        policy,
        approvedEntry,
        hasMainHookEntry,
        liveMainHookBundleSha256,
      });
      return { approvedEntry, hasMainHookEntry, rendererMode, liveMainHookBundleSha256, ...trusted };
    }
    const { liveRendererBundleSha256, rendererBundleFileCount } = await snapshotLiveRendererBundleMetaAsync(
      safePluginRoot,
      activeManifest
    );
    return {
      approvedEntry,
      hasMainHookEntry,
      rendererMode,
      trustApproved: null,
      trustRejectReason: null,
      liveRendererBundleSha256,
      rendererBundleFileCount,
      liveMainHookBundleSha256,
    };
  }

  async function buildAddonStateItemAsync(entry, stateCtx) {
    const prefix = prepareAddonStatePrefix(entry, stateCtx);
    if (!prefix) return null;
    const trustInfo = await evaluateAddonTrustAndHashesAsync(
      prefix.base.pluginId,
      prefix.base.activeManifest,
      prefix.base.trustLevel,
      stateCtx.policy
    );
    return assembleAddonStateItem(prefix, trustInfo, stateCtx);
  }

  async function buildRemoteBundleStatusViewAsync(remoteEnabledIds, liveRemoteSnapshotById) {
    const remoteBundle = await readRemoteBundleStatusAsync(effectiveRemoteDistDir);
    const cmdOpts = getRemoteCliCmdOpts();
    const [resolvedBuildCmd, resolvedServeCmd] = await Promise.all([
      resolveCliSubcommandAsync({ ...cmdOpts, subcommandFlag: CLI_FLAG_BUILD_REMOTE }),
      resolveCliSubcommandAsync({ ...cmdOpts, subcommandFlag: CLI_FLAG_SERVE_REMOTE }),
    ]);
    return assembleRemoteBundleStatusView(
      remoteBundle,
      remoteEnabledIds,
      liveRemoteSnapshotById,
      resolvedBuildCmd,
      resolvedServeCmd
    );
  }

  async function getHostLocaleAsync() {
    const res = await readHostPreferencesFileAsync(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return res.ok ? res.hostLocale : null;
  }

  function createAdminStateContext(desktopPlan, remotePlan, policy, lifecycleMap, remotePrefs, updatesState) {
    return {
      seenIds: new Set(),
      desktopMaps: indexPlanByPluginId(desktopPlan),
      remoteMaps: indexPlanByPluginId(remotePlan),
      policy,
      lifecycleMap,
      remotePrefs,
      liveRemoteSnapshotById: new Map(),
      cachedPluginsMap: updatesState?.plugins || {},
      pluginSourcesMap: updatesState?.pluginSources || {},
    };
  }

  function sortAndExtractRemoteEnabledIds(addons) {
    addons.sort((a, b) => (a.loadOrder !== b.loadOrder ? a.loadOrder - b.loadOrder : a.pluginId.localeCompare(b.pluginId)));
    return addons
      .filter((a) => a.remoteEnabled)
      .map((a) => a.pluginId)
      .sort((a, b) => (a < b ? -1 : Number(a > b)));
  }

  function reconcileUpdatesSnapshotForAddons(updatesState, addons) {
    if (!updatesState || typeof updatesState !== 'object' || !updatesState.plugins || typeof updatesState.plugins !== 'object') {
      return updatesState;
    }
    let nextPlugins = null;
    for (const addon of addons) {
      if (!addon || typeof addon.pluginId !== 'string' || typeof addon.version !== 'string') continue;
      const rawCached = getOwnPlainObject(updatesState.plugins, addon.pluginId);
      if (!rawCached) continue;
      const res = reconcilePluginUpdateRecord(rawCached, addon.version);
      if (res.changed && res.record) {
        if (!nextPlugins) nextPlugins = { ...updatesState.plugins };
        nextPlugins[addon.pluginId] = res.record;
      }
    }
    return nextPlugins ? { ...updatesState, plugins: nextPlugins } : updatesState;
  }

  function assembleAdminStateSnapshot(
    addons,
    remoteEnabledIds,
    hostLocale,
    remoteBundle,
    remotePrefs,
    updatesState,
    remoteBridgeStatus
  ) {
    return {
      ok: true,
      host: {
        version: hostVersion,
        buildSha8,
        profileId: profile.id || null,
        remoteProfileId: effectiveRemoteProfileId,
        strictTrustPolicy,
        hostLocale,
      },
      summary: {
        totalCount: addons.length,
        desktopActiveCount: addons.filter((a) => a.desktopStatus === DESKTOP_ADDON_STATUSES.ACTIVE).length,
        remoteEligibleCount: addons.filter((a) => a.remoteEligible).length,
        remoteEnabledCount: remoteEnabledIds.length,
      },
      addons,
      remoteBridge: remoteBridgeStatus,
      remoteBundle,
      remotePreferences: { ok: remotePrefs.ok, updatedAt: remotePrefs.updatedAt, error: remotePrefs.error },
      updates: reconcileUpdatesSnapshotForAddons(updatesState, addons),
    };
  }

  async function planRemoteAddonsIfConfiguredAsync(rawEntries) {
    if (!effectiveRemoteProfileId) return { active: [], disabled: [], rejected: [] };
    return await planAddonExecutionAsync(rawEntries, {
      pluginsRootDir,
      checkFilesExist: true,
      hostProfileId: effectiveRemoteProfileId,
      hostSurface: HOST_SURFACES.REMOTE_WEB,
      compatibleHostProfiles: profile.id ? [profile.id] : null,
      supportedCapabilities: effectiveRemoteCapabilities,
      forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : null,
      hostVersion,
      fsPort,
      isEnabled:
        typeof isEnabledInDesktopConfigAsync === 'function'
          ? isEnabledInDesktopConfigAsync
          : isEnabledInDesktopConfig,
    });
  }

  async function getStateAsync() {
    const rawEntries = await effectiveLoadRawManifestsAsync();
    const [desktopPlan, policy, remotePrefs, remotePlan, updatesState] = await Promise.all([
      effectivePlanDesktopAddonsAsync(rawEntries),
      effectiveReadCurrentPolicyAsync(),
      readRemotePreferencesFileAsync(effectiveRemotePrefsPath),
      planRemoteAddonsIfConfiguredAsync(rawEntries),
      typeof activeUpdateManager.getCachedStateAsync === 'function'
        ? activeUpdateManager.getCachedStateAsync()
        : activeUpdateManager.getCachedState(),
    ]);
    const lifecycleMap = getLifecycleStates() || {};
    const stateCtx = createAdminStateContext(desktopPlan, remotePlan, policy, lifecycleMap, remotePrefs, updatesState);
    const addons = [];
    for (const entry of rawEntries) {
      const item = await buildAddonStateItemAsync(entry, stateCtx);
      if (item) addons.push(item);
    }
    const remoteEnabledIds = sortAndExtractRemoteEnabledIds(addons);
    const [hostLocale, remoteBundle, remoteBridgeStatus] = await Promise.all([
      getHostLocaleAsync(),
      buildRemoteBundleStatusViewAsync(remoteEnabledIds, stateCtx.liveRemoteSnapshotById),
      getSanitizedRemoteBridgeStatusAsync(),
    ]);
    return assembleAdminStateSnapshot(
      addons,
      remoteEnabledIds,
      hostLocale,
      remoteBundle,
      remotePrefs,
      updatesState,
      remoteBridgeStatus
    );
  }

  function planRemoteAddonsIfConfigured(rawEntries) {
    if (!effectiveRemoteProfileId) return { active: [], disabled: [], rejected: [] };
    return planAddonExecution(rawEntries, {
      pluginsRootDir,
      checkFilesExist: true,
      hostProfileId: effectiveRemoteProfileId,
      hostSurface: HOST_SURFACES.REMOTE_WEB,
      compatibleHostProfiles: profile.id ? [profile.id] : null,
      supportedCapabilities: effectiveRemoteCapabilities,
      forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : null,
      hostVersion,
      fsPort,
      isEnabled: isEnabledInDesktopConfig,
    });
  }

  function getState() {
    const rawEntries = effectiveLoadRawManifestsSync(addonsDir);
    const desktopPlan = effectivePlanDesktopAddonsSync(rawEntries);
    const policy = effectiveReadCurrentPolicySync();
    const lifecycleMap = getLifecycleStates() || {};
    const remotePrefs = readRemotePreferencesFile(effectiveRemotePrefsPath);
    const remotePlan = planRemoteAddonsIfConfigured(rawEntries);
    const updatesState = activeUpdateManager.getCachedState();
    const stateCtx = createAdminStateContext(desktopPlan, remotePlan, policy, lifecycleMap, remotePrefs, updatesState);
    const addons = [];
    for (const entry of rawEntries) {
      const item = buildAddonStateItem(entry, stateCtx);
      if (item) addons.push(item);
    }
    const remoteEnabledIds = sortAndExtractRemoteEnabledIds(addons);
    return assembleAdminStateSnapshot(
      addons,
      remoteEnabledIds,
      getHostLocale(),
      buildRemoteBundleStatusView(remoteEnabledIds, stateCtx.liveRemoteSnapshotById),
      remotePrefs,
      updatesState,
      getSanitizedRemoteBridgeStatus()
    );
  }

  function getSanitizedRemoteBridgeStatus() {
    return remoteBridgeServer && typeof remoteBridgeServer.getStatus === 'function'
      ? remoteBridgeServer.getStatus({ includeSecrets: false })
      : null;
  }

  async function getSanitizedRemoteBridgeStatusAsync() {
    if (!remoteBridgeServer) return null;
    if (typeof remoteBridgeServer.getStatusAsync === 'function') {
      return remoteBridgeServer.getStatusAsync({ includeSecrets: false });
    }
    return typeof remoteBridgeServer.getStatus === 'function'
      ? remoteBridgeServer.getStatus({ includeSecrets: false })
      : null;
  }

  async function configureRemoteBridge(patch = {}) {
    if (!remoteBridgeServer || typeof remoteBridgeServer.configure !== 'function') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE', state: await getStateAsync() };
    }
    const res = await remoteBridgeServer.configure(patch);
    const [remoteBridge, state] = await Promise.all([getSanitizedRemoteBridgeStatusAsync(), getStateAsync()]);
    return {
      ok: Boolean(res && res.ok),
      reason: res && res.reason ? res.reason : null,
      remoteBridge,
      state,
    };
  }

  function rotateRemoteBridgeToken() {
    if (!remoteBridgeServer || typeof remoteBridgeServer.rotateToken !== 'function') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE', state: getState() };
    }
    const res = remoteBridgeServer.rotateToken();
    return {
      ok: Boolean(res && res.ok),
      reason: res && res.reason ? res.reason : null,
      remoteBridge: getSanitizedRemoteBridgeStatus(),
      state: getState(),
    };
  }

  async function rotateRemoteBridgeTokenAsync() {
    if (
      !remoteBridgeServer ||
      (typeof remoteBridgeServer.rotateTokenAsync !== 'function' && typeof remoteBridgeServer.rotateToken !== 'function')
    ) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE', state: await getStateAsync() };
    }
    const res =
      typeof remoteBridgeServer.rotateTokenAsync === 'function'
        ? await remoteBridgeServer.rotateTokenAsync()
        : remoteBridgeServer.rotateToken();
    const [remoteBridge, state] = await Promise.all([getSanitizedRemoteBridgeStatusAsync(), getStateAsync()]);
    return {
      ok: Boolean(res && res.ok),
      reason: res && res.reason ? res.reason : null,
      remoteBridge,
      state,
    };
  }

  function copyRemoteStatusSecretToClipboard(fieldName, missingReason, diagEvent) {
    if (!remoteBridgeServer || typeof remoteBridgeServer.getStatus !== 'function') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE' };
    }
    if (typeof writeClipboardText !== 'function') {
      return { ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' };
    }
    const fullStatus = remoteBridgeServer.getStatus({ includeSecrets: true });
    const rawValue = ownProp(fullStatus, fieldName);
    const value = typeof rawValue === 'string' ? rawValue : '';
    if (!value) {
      return { ok: false, reason: missingReason };
    }
    try {
      writeClipboardText(value);
      return { ok: true, reason: null };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagEvent, toSafeClosedCode(err && err.code, 'ERR_CLIPBOARD_WRITE_FAILED'));
      return { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' };
    }
  }

  async function copyRemoteStatusSecretToClipboardAsync(fieldName, missingReason, diagEvent) {
    if (
      !remoteBridgeServer ||
      (typeof remoteBridgeServer.getStatusAsync !== 'function' && typeof remoteBridgeServer.getStatus !== 'function')
    ) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE' };
    }
    if (typeof writeClipboardText !== 'function') {
      return { ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' };
    }
    const fullStatus =
      typeof remoteBridgeServer.getStatusAsync === 'function'
        ? await remoteBridgeServer.getStatusAsync({ includeSecrets: true })
        : remoteBridgeServer.getStatus({ includeSecrets: true });
    const rawValue = ownProp(fullStatus, fieldName);
    const value = typeof rawValue === 'string' ? rawValue : '';
    if (!value) {
      return { ok: false, reason: missingReason };
    }
    try {
      writeClipboardText(value);
      return { ok: true, reason: null };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagEvent, toSafeClosedCode(err && err.code, 'ERR_CLIPBOARD_WRITE_FAILED'));
      return { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' };
    }
  }

  function copyRemotePairingCode() {
    return copyRemoteStatusSecretToClipboard(
      'pairingCode',
      'ERR_REMOTE_PAIRING_CODE_UNAVAILABLE',
      'REMOTE_PAIRING_COPY_ERR'
    );
  }

  function copyRemotePairingCodeAsync() {
    return copyRemoteStatusSecretToClipboardAsync(
      'pairingCode',
      'ERR_REMOTE_PAIRING_CODE_UNAVAILABLE',
      'REMOTE_PAIRING_COPY_ERR'
    );
  }

  function copyRemoteBundleUpdateUrl() {
    return copyRemoteStatusSecretToClipboard(
      'bundleUpdateUrl',
      'ERR_REMOTE_BUNDLE_URL_UNAVAILABLE',
      'REMOTE_BUNDLE_URL_COPY_ERR'
    );
  }

  function copyRemoteBundleUpdateUrlAsync() {
    return copyRemoteStatusSecretToClipboardAsync(
      'bundleUpdateUrl',
      'ERR_REMOTE_BUNDLE_URL_UNAVAILABLE',
      'REMOTE_BUNDLE_URL_COPY_ERR'
    );
  }

  async function resolveNodeExecForCliAsync(cliMeta, allowCliMetaNodeExec = false) {
    if (
      allowCliMetaNodeExec &&
      cliMeta &&
      cliMeta.ok &&
      cliMeta.nodeExecPath &&
      path.isAbsolute(cliMeta.nodeExecPath) &&
      NODE_EXEC_BASENAME_RE.test(path.basename(cliMeta.nodeExecPath)) &&
      !isUnsafePlatformPath(cliMeta.nodeExecPath) &&
      !(await hasUnsafeAncestorDirectoryAsync(path.resolve(cliMeta.nodeExecPath)))
    ) {
      const nodeStat = await lstatSafeNoFollowAsync(path.resolve(cliMeta.nodeExecPath));
      if (nodeStat && !nodeStat.isSymbolicLink() && nodeStat.isFile() && !statNlinkExceedsOne(nodeStat)) {
        return path.resolve(cliMeta.nodeExecPath);
      }
    }
    if (
      (!process.versions || !process.versions.electron) &&
      !isUnsafePlatformPath(process.execPath) &&
      !(await hasUnsafeAncestorDirectoryAsync(path.resolve(process.execPath))) &&
      (await isRegularNonSymlinkFileAsync(process.execPath))
    ) {
      return process.execPath;
    }
    return 'node';
  }

  async function execBuildRemoteCli() {
    const { result, cliMeta, pathRes } = await resolveCliSubcommandTargetAsync({
      ...getRemoteCliCmdOpts(),
      subcommandFlag: CLI_FLAG_BUILD_REMOTE,
    });
    const resolvedCli = result.cliEntryPath || null;
    if (effectiveRemoteDistDir && isUnsafePlatformPath(effectiveRemoteDistDir)) {
      return makeAdminFailure('ERR_REMOTE_DIST_DIR_UNSAFE', {}, 'ERR_BUILD_REMOTE_FAILED');
    }
    const args = effectiveRemoteDistDir ? [CLI_FLAG_BUILD_REMOTE, '--out-dir', effectiveRemoteDistDir] : [CLI_FLAG_BUILD_REMOTE];

    const execBuildRemote = (command, execArgs) =>
      new Promise((resolve) => {
        const handleExecError = (err) => {
          const errCode =
            err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
              ? `ERR_BUILD_REMOTE_EXEC_FAILED:${err.code}`
              : err && typeof err.code === 'number' && Number.isInteger(err.code)
                ? `ERR_BUILD_REMOTE_EXEC_FAILED:EXIT_${err.code}`
                : 'ERR_BUILD_REMOTE_EXEC_FAILED';
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'BUILD_REMOTE_CLI_ERR', errCode);
          resolve(makeAdminFailure('ERR_BUILD_REMOTE_EXEC_FAILED', {}, 'ERR_BUILD_REMOTE_EXEC_FAILED'));
        };
        try {
          childProcess.execFile(
            command,
            execArgs,
            { shell: false, timeout: 180000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env: sanitizeChildSpawnEnv(process.env) },
            (err, stdout) => {
              if (err) {
                handleExecError(err);
                return;
              }
              resolve({ ok: true, stdout: String(stdout || '') });
            }
          );
        } catch (syncErr) {
          handleExecError(syncErr);
        }
    });

    if (resolvedCli && !isUnsafePlatformPath(resolvedCli)) {
      const cliStat = await lstatSafeNoFollowAsync(resolvedCli);
      if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile() || statNlinkExceedsOne(cliStat)) {
        return makeAdminFailure('ERR_HOST_CLI_ENTRY_MISSING', {}, 'ERR_HOST_CLI_ENTRY_MISSING');
      }
      const allowCliMetaNodeExec = Boolean(
        cliMeta &&
        cliMeta.ok &&
        cliMeta.cliEntryPath &&
        path.resolve(resolvedCli) === path.resolve(cliMeta.cliEntryPath)
      );
      return execBuildRemote(await resolveNodeExecForCliAsync(cliMeta, allowCliMetaNodeExec), [resolvedCli, ...args]);
    }

    if (pathRes && pathRes.found && pathRes.directlyExecutable) {
      const safeExecPath = typeof pathRes.resolvedPath === 'string' ? pathRes.resolvedPath : '';
      if (
        !safeExecPath ||
        !path.isAbsolute(safeExecPath) ||
        isUnsafePlatformPath(safeExecPath) ||
        (await hasUnsafeAncestorDirectoryAsync(safeExecPath)) ||
        !(await isRegularNonSymlinkFileAsync(safeExecPath))
      ) {
        return makeAdminFailure('ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE', {}, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');
      }
      return execBuildRemote(safeExecPath, args);
    }

    if (pathRes && pathRes.found) {
      return makeAdminFailure('ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE', {}, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');
    }

    return makeAdminFailure('ERR_HOST_CLI_NOT_FOUND', {}, 'ERR_HOST_CLI_NOT_FOUND');
  }

  let rebuildInFlight = null;
  async function rebuildRemoteBundle() {
    if (rebuildInFlight) {
      return rebuildInFlight;
    }
    rebuildInFlight = (async () => {
      try {
        const res =
          typeof runBuildRemote === 'function'
            ? await Promise.resolve(runBuildRemote({ outDir: effectiveRemoteDistDir }))
            : await execBuildRemoteCli();
        if (!res || res.ok !== true) {
          const reason = toSafeClosedCode(res && res.reason, 'ERR_BUILD_REMOTE_FAILED');
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BUNDLE_REBUILD_ERR', reason);
          return makeAdminFailure(reason, { state: await getStateAsync() }, 'ERR_BUILD_REMOTE_FAILED');
        }
        const nextState = await getStateAsync();
        return {
          ok: true,
          reason: null,
          buildSha8: nextState.remoteBundle ? nextState.remoteBundle.buildSha8 : null,
          state: nextState,
        };
      } catch (err) {
        const reason = toSafeClosedCode(err && err.message, 'ERR_BUILD_REMOTE_FAILED');
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BUNDLE_REBUILD_ERR', reason);
        return makeAdminFailure(reason, { state: await getStateAsync() }, 'ERR_BUILD_REMOTE_FAILED');
      } finally {
        rebuildInFlight = null;
      }
    })();
    return rebuildInFlight;
  }

  function mapPrefsLockError(errPrefix, lockRes) {
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.SYMLINK_REJECTED) {
      return `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
    }
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.LOCK_BUSY) {
      return `${errPrefix}_LOCK_BUSY`;
    }
    return `${errPrefix}_WRITE_FAILED`;
  }

  function validatePrefsPathForLock(prefsPath, errPrefix) {
    if (!prefsPath || typeof prefsPath !== 'string') {
      return `${errPrefix}_PATH_MISSING`;
    }
    if (isUnsafePlatformPath(prefsPath)) {
      return `${errPrefix}_NON_REGULAR_OR_SYMLINK`;
    }
    return null;
  }

  function buildNextRemotePrefsPayload(current, cleanId, nextEnabled) {
    if (!current.ok) {
      const readReason = current.error || 'ERR_REMOTE_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_PREFS_READ_ERR', `${cleanId}: ${readReason}`);
      return { ok: false, reason: readReason };
    }
    const nextAddons = current.addons ? { ...current.addons } : {};
    const nowIso = new Date().toISOString();
    nextAddons[cleanId] = {
      enabled: nextEnabled,
      updatedAt: nowIso,
    };
    return {
      ok: true,
      payload: {
        schemaVersion: 1,
        updatedAt: nowIso,
        addons: nextAddons,
      },
    };
  }

  function finishPrefsWrite(writeRes, diagCode, subject, failExtras) {
    if (!writeRes.ok) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, `${subject}: ${writeRes.reason}`);
      return { ok: false, reason: writeRes.reason, ...failExtras };
    }
    return { ok: true };
  }

  function runPrefsLockedSync({ filePath, lockErrPrefix, diagCode, subject, failExtras, mutate }) {
    const pathErr = validatePrefsPathForLock(filePath, lockErrPrefix);
    if (pathErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, `${subject}: ${pathErr}`);
      return { ok: false, reason: pathErr, ...failExtras };
    }
    return withExclusiveFileLockSync(`${path.resolve(filePath)}.lock`, mutate, {
      onLockError: (lockRes) => {
        const reason = mapPrefsLockError(lockErrPrefix, lockRes);
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, `${subject}: ${reason}`);
        return { ok: false, reason, ...failExtras };
      },
    });
  }

  async function runPrefsLockedAsync({ filePath, lockErrPrefix, diagCode, subject, failExtras, mutate }) {
    const pathErr = validatePrefsPathForLock(filePath, lockErrPrefix);
    if (pathErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, `${subject}: ${pathErr}`);
      return { ok: false, reason: pathErr, ...failExtras };
    }
    return withExclusiveFileLockAsync(`${path.resolve(filePath)}.lock`, mutate, {
      onLockError: (lockRes) => {
        const reason = mapPrefsLockError(lockErrPrefix, lockRes);
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, `${subject}: ${reason}`);
        return { ok: false, reason, ...failExtras };
      },
    });
  }

  function setRemoteAddonPreference(pluginId, enabled) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: null };
    }
    const cleanId = pluginId.trim();
    const nextEnabled = Boolean(enabled);
    const mutateRes = runPrefsLockedSync({
      filePath: effectiveRemotePrefsPath,
      lockErrPrefix: 'ERR_REMOTE_PREFS',
      diagCode: 'REMOTE_PREFS_WRITE_ERR',
      subject: cleanId,
      failExtras: { state: null },
      mutate: () => {
        const built = buildNextRemotePrefsPayload(readRemotePreferencesFile(effectiveRemotePrefsPath), cleanId, nextEnabled);
        if (!built.ok) return { ok: false, reason: built.reason, state: null };
        return finishPrefsWrite(
          writeRemotePreferencesFileAtomic(effectiveRemotePrefsPath, built.payload),
          'REMOTE_PREFS_WRITE_ERR',
          cleanId,
          { state: null }
        );
      },
    });
    if (!mutateRes.ok) {
      return mutateRes;
    }
    return {
      ok: true,
      reason: null,
      pluginId: cleanId,
      enabled: nextEnabled,
      state: getState(),
    };
  }

  async function setRemoteAddonPreferenceAsync(pluginId, enabled) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: null };
    }
    const cleanId = pluginId.trim();
    const nextEnabled = Boolean(enabled);
    const mutateRes = await runPrefsLockedAsync({
      filePath: effectiveRemotePrefsPath,
      lockErrPrefix: 'ERR_REMOTE_PREFS',
      diagCode: 'REMOTE_PREFS_WRITE_ERR',
      subject: cleanId,
      failExtras: { state: null },
      mutate: async () => {
        const built = buildNextRemotePrefsPayload(
          await readRemotePreferencesFileAsync(effectiveRemotePrefsPath),
          cleanId,
          nextEnabled
        );
        if (!built.ok) return { ok: false, reason: built.reason, state: null };
        return finishPrefsWrite(
          await writeRemotePreferencesFileAtomicAsync(effectiveRemotePrefsPath, built.payload),
          'REMOTE_PREFS_WRITE_ERR',
          cleanId,
          { state: null }
        );
      },
    });
    if (!mutateRes.ok) {
      return mutateRes;
    }
    return {
      ok: true,
      reason: null,
      pluginId: cleanId,
      enabled: nextEnabled,
      state: await getStateAsync(),
    };
  }

  const forbiddenNetHostsList = Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [];

  function getHostLocale() {
    const res = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return res.ok ? res.hostLocale : null;
  }

  function buildNextHostLocalePayload(existing, normalized) {
    if (!existing.ok) {
      const readReason = existing.error || 'ERR_HOST_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_READ_ERR', `${normalized}: ${readReason}`);
      return { ok: false, reason: readReason };
    }
    return {
      ok: true,
      payload: {
        schemaVersion: 1,
        hostLocale: normalized,
        ...(existing.netApprovals && Object.keys(existing.netApprovals).length > 0
          ? { netApprovals: existing.netApprovals }
          : {}),
        updatedAt: new Date().toISOString(),
      },
    };
  }

  function setHostLocale(locale) {
    const normalized = normalizeHostLocaleValue(locale);
    if (!normalized) {
      return { ok: false, reason: 'ERR_INVALID_HOST_LOCALE', hostLocale: null };
    }
    return runPrefsLockedSync({
      filePath: effectiveHostPrefsPath,
      lockErrPrefix: 'ERR_HOST_PREFS',
      diagCode: 'HOST_PREFS_WRITE_ERR',
      subject: normalized,
      failExtras: { hostLocale: null },
      mutate: () => {
        const built = buildNextHostLocalePayload(
          readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList }),
          normalized
        );
        if (!built.ok) return { ok: false, reason: built.reason, hostLocale: null };
        const res = finishPrefsWrite(
          writeHostPreferencesFileAtomic(effectiveHostPrefsPath, built.payload),
          'HOST_PREFS_WRITE_ERR',
          normalized,
          { hostLocale: null }
        );
        return res.ok ? { ok: true, reason: null, hostLocale: normalized } : res;
      },
    });
  }

  async function setHostLocaleAsync(locale) {
    const normalized = normalizeHostLocaleValue(locale);
    if (!normalized) {
      return { ok: false, reason: 'ERR_INVALID_HOST_LOCALE', hostLocale: null };
    }
    return runPrefsLockedAsync({
      filePath: effectiveHostPrefsPath,
      lockErrPrefix: 'ERR_HOST_PREFS',
      diagCode: 'HOST_PREFS_WRITE_ERR',
      subject: normalized,
      failExtras: { hostLocale: null },
      mutate: async () => {
        const built = buildNextHostLocalePayload(
          await readHostPreferencesFileAsync(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList }),
          normalized
        );
        if (!built.ok) return { ok: false, reason: built.reason, hostLocale: null };
        const res = finishPrefsWrite(
          await writeHostPreferencesFileAtomicAsync(effectiveHostPrefsPath, built.payload),
          'HOST_PREFS_WRITE_ERR',
          normalized,
          { hostLocale: null }
        );
        return res.ok ? { ok: true, reason: null, hostLocale: normalized } : res;
      },
    });
  }

  function extractPluginNetApprovalsFromRead(res, cleanId) {
    if (!res.ok || !res.netApprovals) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    const rec = getOwnPlainObject(res.netApprovals, cleanId);
    if (!rec || !Array.isArray(rec.approvedHttpsHosts) || !Array.isArray(rec.loopbackPorts)) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    return {
      approvedHttpsHosts: rec.approvedHttpsHosts.slice(),
      loopbackPorts: rec.loopbackPorts.slice(),
    };
  }

  function getPluginNetApprovals(pluginId) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    const cleanId = pluginId.trim();
    const res = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return extractPluginNetApprovalsFromRead(res, cleanId);
  }

  async function getPluginNetApprovalsAsync(pluginId) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    const cleanId = pluginId.trim();
    const res = await readHostPreferencesFileAsync(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return extractPluginNetApprovalsFromRead(res, cleanId);
  }

  function buildNextPluginNetApprovalsPayload(existing, cleanId, approval) {
    if (!existing.ok) {
      const readReason = existing.error || 'ERR_HOST_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_READ_ERR', `${cleanId}: ${readReason}`);
      return { ok: false, reason: readReason };
    }
    const nextMap = existing.netApprovals ? { ...existing.netApprovals } : {};
    const norm = normalizePluginNetApprovalEntry(approval, forbiddenNetHostsList);
    if (norm.approvedHttpsHosts.length > 0 || norm.loopbackPorts.length > 0) {
      nextMap[cleanId] = norm;
    } else {
      delete nextMap[cleanId];
    }
    return {
      ok: true,
      norm,
      payload: {
        schemaVersion: 1,
        ...(existing.hostLocale ? { hostLocale: existing.hostLocale } : {}),
        netApprovals: nextMap,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  function setPluginNetApprovals(pluginId, approval = {}) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, approvals: null };
    }
    const cleanId = pluginId.trim();
    return runPrefsLockedSync({
      filePath: effectiveHostPrefsPath,
      lockErrPrefix: 'ERR_HOST_PREFS',
      diagCode: 'HOST_PREFS_WRITE_ERR',
      subject: cleanId,
      failExtras: { approvals: null },
      mutate: () => {
        const built = buildNextPluginNetApprovalsPayload(
          readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList }),
          cleanId,
          approval
        );
        if (!built.ok) return { ok: false, reason: built.reason, approvals: null };
        const res = finishPrefsWrite(
          writeHostPreferencesFileAtomic(effectiveHostPrefsPath, built.payload),
          'HOST_PREFS_WRITE_ERR',
          cleanId,
          { approvals: null }
        );
        return res.ok ? { ok: true, reason: null, pluginId: cleanId, approvals: built.norm } : res;
      },
    });
  }

  async function setPluginNetApprovalsAsync(pluginId, approval = {}) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, approvals: null };
    }
    const cleanId = pluginId.trim();
    return runPrefsLockedAsync({
      filePath: effectiveHostPrefsPath,
      lockErrPrefix: 'ERR_HOST_PREFS',
      diagCode: 'HOST_PREFS_WRITE_ERR',
      subject: cleanId,
      failExtras: { approvals: null },
      mutate: async () => {
        const built = buildNextPluginNetApprovalsPayload(
          await readHostPreferencesFileAsync(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList }),
          cleanId,
          approval
        );
        if (!built.ok) return { ok: false, reason: built.reason, approvals: null };
        const res = finishPrefsWrite(
          await writeHostPreferencesFileAtomicAsync(effectiveHostPrefsPath, built.payload),
          'HOST_PREFS_WRITE_ERR',
          cleanId,
          { approvals: null }
        );
        return res.ok ? { ok: true, reason: null, pluginId: cleanId, approvals: built.norm } : res;
      },
    });
  }

  function findRegisteredManifestForPlugin(cleanId) {
    if (addonsDir) {
      const candidatePath = path.join(addonsDir, `${cleanId}.json`);
      const candRead = readFileBoundedNoFollowSync(candidatePath, { maxBytes: 512 * 1024, encoding: 'utf8' });
      if (candRead.ok && typeof candRead.text === 'string') {
        try {
          const parsed = parseSafeJson(candRead.text);
          if (parsed && parsed.pluginId === cleanId) return parsed;
        } catch (_err) {
          return { __invalidJson: true };
        }
      } else if (candRead.kind !== BOUNDED_READ_FAILURE_KINDS.ENOENT) {
        // Fail closed on hardlinks, symlinks, non-regular files, or oversized/unsafe manifest files.
        return null;
      }
    }
    const rawEntries = effectiveLoadRawManifestsSync(addonsDir) || [];
    for (let i = 0; i < rawEntries.length; i += 1) {
      const m = rawEntries[i] && rawEntries[i].manifest;
      if (m && m.pluginId === cleanId) return m;
    }
    return null;
  }

  async function findRegisteredManifestForPluginAsync(cleanId) {
    if (addonsDir) {
      const candidatePath = path.join(addonsDir, `${cleanId}.json`);
      const candRead = await readFileBoundedNoFollowAsync(candidatePath, { maxBytes: 512 * 1024, encoding: 'utf8' });
      if (candRead.ok && typeof candRead.text === 'string') {
        try {
          const parsed = parseSafeJson(candRead.text);
          if (parsed && parsed.pluginId === cleanId) return parsed;
        } catch (_err) {
          return { __invalidJson: true };
        }
      } else if (candRead.kind !== BOUNDED_READ_FAILURE_KINDS.ENOENT) {
        return null;
      }
    }
    const rawEntries = (await effectiveLoadRawManifestsAsync()) || [];
    for (let i = 0; i < rawEntries.length; i += 1) {
      const m = rawEntries[i] && rawEntries[i].manifest;
      if (m && m.pluginId === cleanId) return m;
    }
    return null;
  }

  async function isPluginPendingTrustApprovalAsync(pluginId) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return false;
    }
    const cleanId = pluginId.trim();
    const manifest = await findRegisteredManifestForPluginAsync(cleanId);
    if (!manifest || manifest.__invalidJson || manifest.trustLevel !== TRUST_LEVELS.TRUSTED) {
      return false;
    }
    const [policy, pluginDirInfo] = await Promise.all([
      effectiveReadCurrentPolicyAsync(),
      inspectContainedPluginDirAsync(pluginsRootDir, cleanId),
    ]);
    const approvedEntry = getOwnPlainObject(policy && policy.approved, cleanId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : {};
    let liveMainHookBundleSha256 = null;
    if (entry.mainHookScript && safePluginRoot) {
      try {
        liveMainHookBundleSha256 = (await snapshotPluginBundleInMemoryAsync(safePluginRoot)).bundleSha256;
      } catch (_mhErr) {
        liveMainHookBundleSha256 = null;
      }
    }
    const pinned = await verifyTrustedAddonPinningAsync({
      safePluginRoot,
      activeManifest: manifest,
      policy,
      approvedEntry,
      hasMainHookEntry: Boolean(entry.mainHookScript),
      liveMainHookBundleSha256,
    });
    return !pinned.trustApproved;
  }

  function isPluginPendingTrustApproval(pluginId) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return false;
    }
    const cleanId = pluginId.trim();
    const manifest = findRegisteredManifestForPlugin(cleanId);
    if (!manifest || manifest.__invalidJson || manifest.trustLevel !== TRUST_LEVELS.TRUSTED) {
      return false;
    }
    const policy = effectiveReadCurrentPolicySync();
    const approvedEntry = getOwnPlainObject(policy && policy.approved, cleanId);
    const pluginDirInfo = inspectContainedPluginDir(pluginsRootDir, cleanId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : {};
    const liveMainHookBundleSha256 = snapshotLiveMainHookSha(Boolean(entry.mainHookScript), safePluginRoot);
    const pinned = verifyTrustedAddonPinning({
      safePluginRoot,
      activeManifest: manifest,
      policy,
      approvedEntry,
      hasMainHookEntry: Boolean(entry.mainHookScript),
      liveMainHookBundleSha256,
    });
    return !pinned.trustApproved;
  }

  let policyNotifyQueue = Promise.resolve();

  function notifyPolicyOrAddonsChanged(info = null) {
    if (typeof onPolicyOrAddonsChanged !== 'function') return Promise.resolve(false);
    const run = async () => {
      try {
        await (info !== null ? onPolicyOrAddonsChanged(info) : onPolicyOrAddonsChanged());
        return true;
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_CHANGE_NOTIFY_ERR', toSafeClosedCode(err && err.code, 'ERR_POLICY_CHANGE_NOTIFY_FAILED'));
        return false;
      }
    };
    const next = policyNotifyQueue.then(run, run);
    policyNotifyQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  let trustPolicyWriteQueue = Promise.resolve();

  function enqueueTrustPolicyWrite(task) {
    const next = trustPolicyWriteQueue.then(task, task);
    trustPolicyWriteQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async function withCrossProcessTrustLockAsync(task) {
    if (!effectiveAddonsLockPath) {
      return await task();
    }
    const lockRes = await acquireExclusiveLockDetailedAsync(effectiveAddonsLockPath, 30000);
    if (!lockRes.ok) {
      return { ok: false, reason: lockRes.code || LOCK_ERROR_CODES.LOCK_FAILED };
    }
    try {
      return await task();
    } finally {
      await releaseExclusiveLockAsync(effectiveAddonsLockPath, lockRes.token);
    }
  }

  async function approveAddonTrust(pluginId, opts = {}) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: await getStateAsync() };
    }
    const cleanId = pluginId.trim();
    if (!effectiveTrustPolicyPath) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_PATH_UNCONFIGURED', state: await getStateAsync() };
    }

    const mutateRes = await enqueueTrustPolicyWrite(() =>
      withCrossProcessTrustLockAsync(async () => {
        const activeManifest = await findRegisteredManifestForPluginAsync(cleanId);
        if (!activeManifest) {
          return { ok: false, reason: 'ERR_MANIFEST_NOT_REGISTERED', extra: { pluginId: cleanId } };
        }
        if (activeManifest.__invalidJson) {
          return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON', extra: { pluginId: cleanId } };
        }
        const pluginDirInfo = await inspectContainedPluginDirAsync(pluginsRootDir, cleanId);
        if (!pluginDirInfo.ok) {
          return { ok: false, reason: pluginDirInfo.reason, extra: { pluginId: cleanId } };
        }
        const realPluginRoot = pluginDirInfo.dir;

        const entry = activeManifest.entry && typeof activeManifest.entry === 'object' ? activeManifest.entry : {};
        if (entry.mainHookScript !== undefined && entry.mainHookScript !== null) {
          try {
            validateMainHookScriptRelPath(realPluginRoot, entry.mainHookScript);
          } catch (mhErr) {
            const reason = toSafeClosedCode(mhErr && mhErr.message, 'ERR_BUNDLE_UNSAFE_PATH');
            return { ok: false, reason, extra: { pluginId: cleanId } };
          }
        }
        const rendererMode = entry.rendererBundle ? RENDERER_ENTRY_MODES.BUNDLE : RENDERER_ENTRY_MODES.NONE;
        const requireExpectedHashes = Boolean(
          opts && typeof opts === 'object' && Object.hasOwn(opts, 'requireExpectedHashes') && opts.requireExpectedHashes
        );
        const expectedBundleSha =
          opts &&
          typeof opts === 'object' &&
          Object.hasOwn(opts, 'expectedRendererBundleSha256') &&
          typeof opts.expectedRendererBundleSha256 === 'string'
            ? opts.expectedRendererBundleSha256.trim()
            : '';
        const expectedMainHookSha =
          opts &&
          typeof opts === 'object' &&
          Object.hasOwn(opts, 'expectedMainHookBundleSha256') &&
          typeof opts.expectedMainHookBundleSha256 === 'string'
            ? opts.expectedMainHookBundleSha256.trim()
            : '';

        if (rendererMode === RENDERER_ENTRY_MODES.NONE && expectedBundleSha) {
          return {
            ok: false,
            reason: 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
            extra: { pluginId: cleanId },
          };
        }
        if (!entry.mainHookScript && expectedMainHookSha) {
          return {
            ok: false,
            reason: 'ERR_TRUST_POLICY_MAIN_HOOK_MODE_MISMATCH',
            extra: { pluginId: cleanId },
          };
        }

        let rendererBundleSha256 = null;
        if (rendererMode === RENDERER_ENTRY_MODES.BUNDLE) {
          try {
            const snap = await snapshotRendererBundleInMemoryAsync(realPluginRoot, entry.rendererBundle, {
              mainHookScript: entry.mainHookScript || null,
            });
            rendererBundleSha256 = snap.bundleSha256;
          } catch (snapErr) {
            const extracted = extractSnapshotErrorReason(snapErr, CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
            const reason = toSafeClosedCode(extracted, CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
            return { ok: false, reason, extra: { pluginId: cleanId } };
          }
          if (requireExpectedHashes && !expectedBundleSha) {
            return {
              ok: false,
              reason: 'ERR_TRUST_RENDERER_SHA_REQUIRED',
              extra: { pluginId: cleanId, liveRendererBundleSha256: rendererBundleSha256 },
            };
          }
          if (expectedBundleSha && expectedBundleSha !== rendererBundleSha256) {
            return {
              ok: false,
              reason: 'ERR_TRUST_SHA_CHANGED',
              extra: { pluginId: cleanId, liveRendererBundleSha256: rendererBundleSha256 },
            };
          }
        }

        let mainHookBundleSha256 = null;
        if (entry.mainHookScript) {
          try {
            mainHookBundleSha256 = (await snapshotPluginBundleInMemoryAsync(realPluginRoot)).bundleSha256;
          } catch (err) {
            recordDiag(
              DIAGNOSTIC_LOG_LEVELS.WARN,
              'APPROVE_MAIN_HOOK_SNAPSHOT_ERR',
              toSafeClosedCode(err && err.message, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED')
            );
            return {
              ok: false,
              reason: 'ERR_MAIN_HOOK_SNAPSHOT_FAILED',
              fallbackCode: 'ERR_MAIN_HOOK_SNAPSHOT_FAILED',
            };
          }
          if (requireExpectedHashes && !expectedMainHookSha) {
            return {
              ok: false,
              reason: 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED',
              extra: { pluginId: cleanId, liveMainHookBundleSha256: mainHookBundleSha256 },
            };
          }
          if (expectedMainHookSha && expectedMainHookSha !== mainHookBundleSha256) {
            return {
              ok: false,
              reason: 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED',
              extra: { pluginId: cleanId, liveMainHookBundleSha256: mainHookBundleSha256 },
            };
          }
        }

        const loaded = await loadTrustPolicyFileAsync(effectiveTrustPolicyPath);
        if (!loaded.ok) {
          return { ok: false, reason: loaded.reason, fallbackCode: 'ERR_TRUST_POLICY_READ_FAILED' };
        }
        const policy = loaded.policy || { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
        const record = {
          pluginId: cleanId,
          version: activeManifest.version || '0.0.0',
          rendererMode,
          rendererBundleSha256,
          mainHookBundleSha256,
          approvedAt: new Date().toISOString(),
        };
        const nextPolicy = {
          schemaVersion: TRUST_POLICY_SCHEMA_VERSION,
          approved: {
            ...(policy.approved || {}),
            [cleanId]: record,
          },
        };
        const writeRes = await writeJsonFileAtomicAsync(effectiveTrustPolicyPath, nextPolicy, {
          maxBytes: 512 * 1024,
          tmpPrefix: 'trust-policy',
          errPrefix: 'ERR_TRUST_POLICY',
        });
        if (!writeRes.ok) {
          return { ok: false, reason: writeRes.reason };
        }
        return { ok: true, record };
      })
    );
    if (!mutateRes.ok) {
      if (mutateRes.fallbackCode) {
        return makeAdminFailure(mutateRes.reason, { state: await getStateAsync() }, mutateRes.fallbackCode);
      }
      return { ok: false, reason: mutateRes.reason, ...(mutateRes.extra || {}), state: await getStateAsync() };
    }

    const activatedLive = await notifyPolicyOrAddonsChanged();
    return {
      ok: true,
      reason: null,
      pluginId: cleanId,
      record: mutateRes.record,
      activatedLive,
      state: await getStateAsync(),
    };
  }

  async function revokeAddonTrust(pluginId) {
    if (typeof pluginId !== 'string' || !isValidHostPluginId(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: await getStateAsync() };
    }
    const cleanId = pluginId.trim();
    if (!effectiveTrustPolicyPath) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_PATH_UNCONFIGURED', state: await getStateAsync() };
    }
    const mutateRes = await enqueueTrustPolicyWrite(() =>
      withCrossProcessTrustLockAsync(async () => {
        const loaded = await loadTrustPolicyFileAsync(effectiveTrustPolicyPath);
        if (!loaded.ok) {
          return { ok: false, reason: loaded.reason, fallbackCode: 'ERR_TRUST_POLICY_READ_FAILED' };
        }
        const policy = loaded.policy || { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: {} };
        const existed = Object.hasOwn(policy.approved || {}, cleanId);
        if (existed) {
          const nextApproved = { ...(policy.approved || {}) };
          delete nextApproved[cleanId];
          const writeRes = await writeJsonFileAtomicAsync(
            effectiveTrustPolicyPath,
            { schemaVersion: TRUST_POLICY_SCHEMA_VERSION, approved: nextApproved },
            { maxBytes: 512 * 1024, tmpPrefix: 'trust-policy', errPrefix: 'ERR_TRUST_POLICY' }
          );
          if (!writeRes.ok) {
            return { ok: false, reason: writeRes.reason };
          }
        }
        return { ok: true, existed };
      })
    );
    if (!mutateRes.ok) {
      if (mutateRes.fallbackCode) {
        return makeAdminFailure(mutateRes.reason, { state: await getStateAsync() }, mutateRes.fallbackCode);
      }
      return { ok: false, reason: mutateRes.reason, state: await getStateAsync() };
    }
    await notifyPolicyOrAddonsChanged({ revokedPluginId: cleanId });
    return { ok: true, reason: null, pluginId: cleanId, revoked: mutateRes.existed, state: await getStateAsync() };
  }

  let githubInstallInFlight = null;
  async function installAddonFromGitHub(repoUrl, opts = {}) {
    if (githubInstallInFlight) {
      return { ok: false, reason: 'ERR_GITHUB_INSTALL_BUSY', state: await getStateAsync() };
    }
    const installerFn = typeof githubInstaller === 'function' ? githubInstaller : defaultInstallAddonFromGitHub;
    githubInstallInFlight = (async () => {
      try {
        const existingSourcesRes =
          typeof activeUpdateManager.getPluginSourcesAsync === 'function'
            ? await activeUpdateManager.getPluginSourcesAsync()
            : activeUpdateManager.getPluginSources();
        const rawRef = ownProp(opts, 'ref');
        const res = await installerFn({
          repoUrl,
          ref: typeof rawRef === 'string' ? rawRef : null,
          addonsDir,
          pluginsRootDir,
          profile,
          hostVersion,
          trustedSourcesPath: effectiveTrustedSourcesPath,
          existingPluginSources: existingSourcesRes ? existingSourcesRes.plugins : {},
          fsPort,
          httpsModule,
          lookupFn,
          loadRawManifests: typeof loadRawManifestsAsync === 'function' ? undefined : loadRawManifests,
          loadRawManifestsAsync,
          recordDiag,
        });
        let sourceRecordExtra = null;
        if (res && res.ok) {
          const recRes = typeof activeUpdateManager.recordPluginSourceAsync === 'function'
            ? await activeUpdateManager.recordPluginSourceAsync(res.pluginId, { ...res, boundBy: UPDATE_BIND_SOURCES.INSTALLED })
            : activeUpdateManager.recordPluginSource(res.pluginId, { ...res, boundBy: UPDATE_BIND_SOURCES.INSTALLED });
          if (!recRes || recRes.ok === false) {
            const recReason = (recRes && recRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED';
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_SOURCE_RECORD_ERR', `${res.pluginId}: ${recReason}`);
            sourceRecordExtra = { sourceRecorded: false, sourceRecordReason: recReason };
          }
          if (res.trustLevel !== TRUST_LEVELS.TRUSTED) {
            await notifyPolicyOrAddonsChanged();
          }
        }
        return {
          ...(res || { ok: false, reason: 'ERR_GITHUB_INSTALL_FAILED' }),
          ...(sourceRecordExtra || {}),
          state: await getStateAsync(),
        };
      } catch (err) {
        const extractedCode = extractSnapshotErrorReason(err, '');
        const reason = extractedCode && isStrictDiagnosticCode(extractedCode) ? extractedCode : 'ERR_GITHUB_INSTALL_FAILED';
        return {
          ok: false,
          reason,
          diagnostic: normalizeHostDiagnostic({ code: reason }),
          state: await getStateAsync(),
        };
      } finally {
        githubInstallInFlight = null;
      }
    })();
    return githubInstallInFlight;
  }

  async function checkUpdates(opts = {}) {
    const res = await activeUpdateManager.checkAllUpdates(opts || {});
    return { ...res, state: await getStateAsync() };
  }

  async function applyHostSelfUpdate(opts = {}) {
    const res = await activeUpdateManager.applyHostUpdate(opts || {});
    return { ...res, state: await getStateAsync() };
  }

  async function applyPluginSelfUpdate(pluginId, opts = {}) {
    const res = await activeUpdateManager.applyPluginUpdate(pluginId, opts || {});
    return { ...res, state: await getStateAsync() };
  }

  function bindPluginUpdateSource(pluginId, repoUrl) {
    const res = activeUpdateManager.bindPluginSource(pluginId, repoUrl);
    return { ...res, state: getState() };
  }

  async function bindPluginUpdateSourceAsync(pluginId, repoUrl) {
    const res =
      typeof activeUpdateManager.bindPluginSourceAsync === 'function'
        ? await activeUpdateManager.bindPluginSourceAsync(pluginId, repoUrl)
        : activeUpdateManager.bindPluginSource(pluginId, repoUrl);
    return { ...res, state: await getStateAsync() };
  }

  function updateTrustedSources(patch = {}) {
    const res = activeUpdateManager.updateTrustedSources(patch || {});
    return { ...res, state: getState() };
  }

  async function updateTrustedSourcesAsync(patch = {}) {
    const res =
      typeof activeUpdateManager.updateTrustedSourcesAsync === 'function'
        ? await activeUpdateManager.updateTrustedSourcesAsync(patch || {})
        : activeUpdateManager.updateTrustedSources(patch || {});
    return { ...res, state: await getStateAsync() };
  }

  return Object.freeze({
    getState,
    getStateAsync,
    isPluginPendingTrustApproval,
    isPluginPendingTrustApprovalAsync,
    getHostLocale,
    getHostLocaleAsync,
    setHostLocale,
    setHostLocaleAsync,
    getPluginNetApprovals,
    getPluginNetApprovalsAsync,
    setPluginNetApprovals,
    setPluginNetApprovalsAsync,
    setRemoteAddonPreference,
    setRemoteAddonPreferenceAsync,
    configureRemoteBridge,
    rotateRemoteBridgeToken,
    rotateRemoteBridgeTokenAsync,
    copyRemotePairingCode,
    copyRemotePairingCodeAsync,
    copyRemoteBundleUpdateUrl,
    copyRemoteBundleUpdateUrlAsync,
    rebuildRemoteBundle,
    approveAddonTrust,
    revokeAddonTrust,
    installAddonFromGitHub,
    checkUpdates,
    applyHostUpdate: applyHostSelfUpdate,
    applyPluginUpdate: applyPluginSelfUpdate,
    bindPluginUpdateSource,
    bindPluginUpdateSourceAsync,
    updateTrustedSources,
    updateTrustedSourcesAsync,
    getRemotePrefsPath: () => effectiveRemotePrefsPath,
    getHostPrefsPath: () => effectiveHostPrefsPath,
  });
}

module.exports = {
  DEFAULT_REMOTE_PREFS_FILENAME,
  DEFAULT_HOST_PREFS_FILENAME,
  DEFAULT_HOST_CLI_META_FILENAME,
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
};
