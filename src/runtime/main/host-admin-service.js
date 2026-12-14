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
const { planAddonExecution } = require('../../core/lifecycle-coordinator');
const { getPrivilegedRequirements } = require('../../core/trust-policy-port');
const { normalizeHostName, isPublicFqdnHost } = require('../../core/net-policy');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  CAPABILITIES,
  BOUNDED_READ_FAILURE_KINDS,
  CORE_ERROR_CODES,
  LIFECYCLE_STATES,
  DESKTOP_ADDON_STATUSES,
  UPDATE_BIND_SOURCES,
  CLI_COMMAND_SOURCES,
  DIAGNOSTIC_LOG_LEVELS,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const {
  readVerifiedRendererScript,
  readVerifiedRendererScriptAsync,
  sha256Hex,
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
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  sanitizeChildSpawnEnv,
} = require('./fs-safety');
const { DEFAULT_TRUSTED_SOURCES_FILENAME } = require('./trusted-asset-verifier');
const { createUpdateManager } = require('./update-manager');

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const MAX_REMOTE_PREFS_BYTES = 65536;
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

function hasOwnKey(obj, key) {
  return Boolean(obj && typeof obj === 'object' && Object.hasOwn(obj, key));
}

function toSafeClosedCode(raw, fallbackCode) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed && isStrictDiagnosticCode(trimmed)) {
      return trimmed;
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
  const candidate = path.resolve(path.dirname(path.resolve(cmdFilePath)), relTarget);
  if (isUnsafePlatformPath(candidate) || !isSafeShellQuotedPath(candidate) || !isRegularNonSymlinkFile(candidate)) {
    return null;
  }
  return candidate;
}

function parsePathExtensionCandidates(commandName, pathExtEnv) {
  const rawExt = typeof pathExtEnv === 'string' ? pathExtEnv : process.env.PATHEXT || '';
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
  return hasExt ? ['', ...parsedExts] : [...defaultExts, ''];
}

function classifyFoundCommandCandidate(commandName, candidate) {
  const st = fs.statSync(candidate);
  if (!st.isFile()) return null;
  const resolvedCand = path.resolve(candidate);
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
  fs.accessSync(candidate, fs.constants.X_OK);
  return {
    found: true,
    command: commandName,
    resolvedPath: resolvedCand,
    directlyExecutable: true,
    jsEntryPath: null,
  };
}

function resolveCommandOnPath(
  commandName = DEFAULT_CLI_COMMAND_NAME,
  { pathEnv = undefined, pathExtEnv = undefined } = {}
) {
  const miss = { found: false, command: null, resolvedPath: null, directlyExecutable: false, jsEntryPath: null };
  if (typeof commandName !== 'string' || !commandName.trim() || UNSAFE_SHELL_PATH_RE.test(commandName)) {
    return miss;
  }
  const rawPath = typeof pathEnv === 'string' ? pathEnv : process.env.PATH || process.env.Path || '';
  if (!rawPath) return miss;

  const dirs = rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (dirs.length === 0) return miss;

  const exts = parsePathExtensionCandidates(commandName, pathExtEnv);
  for (const dir of dirs) {
    if (!dir || isUnsafePlatformPath(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, ext ? `${commandName}${ext}` : commandName);
      if (isUnsafePlatformPath(candidate)) continue;
      try {
        const matched = classifyFoundCommandCandidate(commandName, candidate);
        if (matched) return matched;
      } catch (_err) {
        // continue searching PATH
      }
    }
  }
  return miss;
}

/**
 * Checks whether command on path.
 *
 * @param {string} [commandName]
 * @param {{ pathEnv?: unknown, pathExtEnv?: unknown }} [options]
 * @returns {boolean}
 */
function isCommandOnPath(
  commandName = DEFAULT_CLI_COMMAND_NAME,
  { pathEnv = undefined, pathExtEnv = undefined } = {}
) {
  return resolveCommandOnPath(commandName, { pathEnv, pathExtEnv }).found;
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
  const candidate = path.resolve(path.dirname(path.resolve(cmdFilePath)), relTarget);
  if (isUnsafePlatformPath(candidate) || !isSafeShellQuotedPath(candidate) || !(await isRegularNonSymlinkFileAsync(candidate))) {
    return null;
  }
  return candidate;
}

async function classifyFoundCommandCandidateAsync(commandName, candidate) {
  const st = await fs.promises.stat(candidate);
  if (!st.isFile()) return null;
  const resolvedCand = path.resolve(candidate);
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
  await fs.promises.access(candidate, fs.constants.X_OK);
  return { found: true, command: commandName, resolvedPath: resolvedCand, directlyExecutable: true, jsEntryPath: null };
}

async function resolveCommandOnPathAsync(
  commandName = DEFAULT_CLI_COMMAND_NAME,
  { pathEnv = undefined, pathExtEnv = undefined } = {}
) {
  const miss = { found: false, command: null, resolvedPath: null, directlyExecutable: false, jsEntryPath: null };
  if (typeof commandName !== 'string' || !commandName.trim() || UNSAFE_SHELL_PATH_RE.test(commandName)) {
    return miss;
  }
  const rawPath = typeof pathEnv === 'string' ? pathEnv : process.env.PATH || process.env.Path || '';
  if (!rawPath) return miss;
  const dirs = rawPath
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
  if (dirs.length === 0) return miss;

  const exts = parsePathExtensionCandidates(commandName, pathExtEnv);
  for (const dir of dirs) {
    if (!dir || isUnsafePlatformPath(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, ext ? `${commandName}${ext}` : commandName);
      if (isUnsafePlatformPath(candidate)) continue;
      try {
        const matched = await classifyFoundCommandCandidateAsync(commandName, candidate);
        if (matched) return matched;
      } catch (_err) {
        // continue searching PATH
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
    if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile()) {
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
        if (nodeStat && !nodeStat.isSymbolicLink() && nodeStat.isFile()) resolvedNode = candidateNode;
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
    if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile()) {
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
        if (nodeStat && !nodeStat.isSymbolicLink() && nodeStat.isFile()) {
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

function resolveCliSubcommand({
  subcommandFlag = '--build-remote',
  remoteDistDir = null,
  cliCommandName = DEFAULT_CLI_COMMAND_NAME,
  cliEntryPath = null,
  hostCliMetaPath = null,
  pathEnv = undefined,
  pathExtEnv = undefined,
} = {}) {
  const safeCmd =
    typeof cliCommandName === 'string' && cliCommandName.trim() && !UNSAFE_SHELL_PATH_RE.test(cliCommandName.trim())
      ? cliCommandName.trim()
      : DEFAULT_CLI_COMMAND_NAME;
  const distTrimmed = typeof remoteDistDir === 'string' ? remoteDistDir.trim() : '';
  const safeDistDir = distTrimmed && !UNSAFE_SHELL_PATH_RE.test(distTrimmed) ? distTrimmed : null;
  const argsSuffix = safeDistDir ? `${subcommandFlag} --out-dir "${safeDistDir}"` : subcommandFlag;

  const pathRes = findCliCommandResolutionOnPath(safeCmd, { pathEnv, pathExtEnv });
  if (pathRes && (pathRes.directlyExecutable || pathRes.jsEntryPath)) {
    return {
      command: `${pathRes.command} ${argsSuffix}`,
      source: CLI_COMMAND_SOURCES.PATH,
      runnable: true,
      cliEntryPath: pathRes.jsEntryPath || null,
      cliMetaError: null,
    };
  }

  let candidateCli = null;
  let cliMetaError = null;
  if (isSafeShellQuotedPath(cliEntryPath) && !isUnsafePlatformPath(cliEntryPath.trim())) {
    const resolvedExplicit = path.resolve(cliEntryPath.trim());
    try {
      if (!hasUnsafeAncestorDirectory(resolvedExplicit)) {
        const cliStat = lstatSafeNoFollow(resolvedExplicit);
        if (cliStat && !cliStat.isSymbolicLink() && cliStat.isFile()) {
          candidateCli = resolvedExplicit;
        }
      }
    } catch (_err) {
      candidateCli = null;
    }
  }
  if (!candidateCli && hostCliMetaPath) {
    const meta = readHostCliMetaFile(hostCliMetaPath);
    if (meta.ok && meta.cliEntryPath) {
      candidateCli = meta.cliEntryPath;
    } else if (meta.error) {
      cliMetaError = meta.error;
    } else if (!meta.exists) {
      cliMetaError = 'ERR_HOST_CLI_META_MISSING';
    }
  }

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

async function resolveCliSubcommandAsync({
  subcommandFlag = '--build-remote',
  remoteDistDir = null,
  cliCommandName = DEFAULT_CLI_COMMAND_NAME,
  cliEntryPath = null,
  hostCliMetaPath = null,
  pathEnv = undefined,
  pathExtEnv = undefined,
} = {}) {
  const safeCmd =
    typeof cliCommandName === 'string' && cliCommandName.trim() && !UNSAFE_SHELL_PATH_RE.test(cliCommandName.trim())
      ? cliCommandName.trim()
      : DEFAULT_CLI_COMMAND_NAME;
  const distTrimmed = typeof remoteDistDir === 'string' ? remoteDistDir.trim() : '';
  const safeDistDir = distTrimmed && !UNSAFE_SHELL_PATH_RE.test(distTrimmed) ? distTrimmed : null;
  const argsSuffix = safeDistDir ? `${subcommandFlag} --out-dir "${safeDistDir}"` : subcommandFlag;

  const pathRes = await findCliCommandResolutionOnPathAsync(safeCmd, { pathEnv, pathExtEnv });
  if (pathRes && (pathRes.directlyExecutable || pathRes.jsEntryPath)) {
    return {
      command: `${pathRes.command} ${argsSuffix}`,
      source: CLI_COMMAND_SOURCES.PATH,
      runnable: true,
      cliEntryPath: pathRes.jsEntryPath || null,
      cliMetaError: null,
    };
  }

  let candidateCli = null;
  let cliMetaError = null;
  if (isSafeShellQuotedPath(cliEntryPath) && !isUnsafePlatformPath(cliEntryPath.trim())) {
    const resolvedExplicit = path.resolve(cliEntryPath.trim());
    try {
      if (!(await hasUnsafeAncestorDirectoryAsync(resolvedExplicit))) {
        const cliStat = await lstatSafeNoFollowAsync(resolvedExplicit);
        if (cliStat && !cliStat.isSymbolicLink() && cliStat.isFile()) {
          candidateCli = resolvedExplicit;
        }
      }
    } catch (_err) {
      candidateCli = null;
    }
  }
  if (!candidateCli && hostCliMetaPath) {
    const meta = await readHostCliMetaFileAsync(hostCliMetaPath);
    if (meta.ok && meta.cliEntryPath) candidateCli = meta.cliEntryPath;
    else if (meta.error) cliMetaError = meta.error;
    else if (!meta.exists) cliMetaError = 'ERR_HOST_CLI_META_MISSING';
  }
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

/**
 * Resolves build remote command.
 *
 * @param {Record<string, unknown>} [opts]
 * @returns {Record<string, unknown>}
 */
function resolveBuildRemoteCommand(opts = {}) {
  return resolveCliSubcommand({ ...opts, subcommandFlag: '--build-remote' });
}

/**
 * Resolves serve remote command.
 *
 * @param {Record<string, unknown>} [opts]
 * @returns {Record<string, unknown>}
 */
function resolveServeRemoteCommand(opts = {}) {
  return resolveCliSubcommand({ ...opts, subcommandFlag: '--serve-remote' });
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

/**
 * Reads remote preferences file.
 *
 * @param {string} prefsPath
 * @returns {Record<string, unknown>}
 */
function readRemotePreferencesFile(prefsPath) {
  const empty = {
    ok: true,
    exists: false,
    path: prefsPath || null,
    addons: {},
    updatedAt: null,
    error: null,
  };
  const loaded = readSafePreferencesJsonObject(prefsPath, empty, {
    maxBytes: MAX_REMOTE_PREFS_BYTES,
    nonRegularCode: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
    tooLargeCode: 'ERR_REMOTE_PREFS_TOO_LARGE',
    invalidRootCode: 'ERR_REMOTE_PREFS_INVALID_ROOT',
    readFailedCode: 'ERR_REMOTE_PREFS_READ_FAILED',
  });
  if (loaded.done) return loaded.result;
  const { parsed } = loaded;
  const addons = {};
  if (parsed.addons && typeof parsed.addons === 'object' && !Array.isArray(parsed.addons)) {
    for (const [id, rec] of Object.entries(parsed.addons)) {
      if (!PLUGIN_ID_RE.test(id)) continue;
      if (rec && typeof rec === 'object' && typeof rec.enabled === 'boolean') {
        addons[id] = {
          enabled: rec.enabled,
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null,
        };
      } else if (typeof rec === 'boolean') {
        addons[id] = { enabled: rec, updatedAt: null };
      }
    }
  }
  return {
    ok: true,
    exists: true,
    path: prefsPath,
    addons,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    error: null,
  };
}

/**
 * Checks whether addon enabled in remote preferences.
 *
 * @param {Record<string, unknown>} prefs
 * @param {string} pluginId
 * @returns {boolean}
 */
function isAddonEnabledInRemotePreferences(prefs, pluginId) {
  if (!prefs || !prefs.addons || typeof pluginId !== 'string') return true;
  const rec = getOwnPlainObject(prefs.addons, pluginId);
  if (!rec) return true;
  return rec.enabled !== false;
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
  const loaded = await readSafePreferencesJsonObjectAsync(prefsPath, empty, {
    maxBytes: MAX_REMOTE_PREFS_BYTES,
    nonRegularCode: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
    tooLargeCode: 'ERR_REMOTE_PREFS_TOO_LARGE',
    invalidRootCode: 'ERR_REMOTE_PREFS_INVALID_ROOT',
    readFailedCode: 'ERR_REMOTE_PREFS_READ_FAILED',
  });
  if (loaded.done) return loaded.result;
  const { parsed } = loaded;
  const addons = {};
  if (parsed.addons && typeof parsed.addons === 'object' && !Array.isArray(parsed.addons)) {
    for (const [id, rec] of Object.entries(parsed.addons)) {
      if (!PLUGIN_ID_RE.test(id)) continue;
      if (rec && typeof rec === 'object' && typeof rec.enabled === 'boolean') {
        addons[id] = { enabled: rec.enabled, updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : null };
      } else if (typeof rec === 'boolean') {
        addons[id] = { enabled: rec, updatedAt: null };
      }
    }
  }
  return { ok: true, exists: true, path: prefsPath, addons, updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null, error: null };
}

async function readHostPreferencesFileAsync(prefsPath, { forbiddenHosts = [] } = {}) {
  const empty = { ok: true, exists: false, path: prefsPath || null, hostLocale: null, netApprovals: {}, updatedAt: null, error: null };
  const loaded = await readSafePreferencesJsonObjectAsync(prefsPath, empty, {
    maxBytes: MAX_HOST_PREFS_BYTES,
    nonRegularCode: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
    tooLargeCode: 'ERR_HOST_PREFS_TOO_LARGE',
    invalidRootCode: 'ERR_HOST_PREFS_INVALID_ROOT',
    readFailedCode: 'ERR_HOST_PREFS_READ_FAILED',
  });
  if (loaded.done) return loaded.result;
  const { parsed } = loaded;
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

function normalizePluginNetApprovalEntry(entry, forbiddenHosts = []) {
  const hosts = [];
  const seenHosts = new Set();
  const rawHosts = Array.isArray(entry && entry.approvedHttpsHosts) ? entry.approvedHttpsHosts : [];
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
  const rawPorts = Array.isArray(entry && entry.loopbackPorts) ? entry.loopbackPorts : [];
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
    if (!PLUGIN_ID_RE.test(id) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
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
  const empty = {
    ok: true,
    exists: false,
    path: prefsPath || null,
    hostLocale: null,
    netApprovals: {},
    updatedAt: null,
    error: null,
  };
  const loaded = readSafePreferencesJsonObject(prefsPath, empty, {
    maxBytes: MAX_HOST_PREFS_BYTES,
    nonRegularCode: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
    tooLargeCode: 'ERR_HOST_PREFS_TOO_LARGE',
    invalidRootCode: 'ERR_HOST_PREFS_INVALID_ROOT',
    readFailedCode: 'ERR_HOST_PREFS_READ_FAILED',
  });
  if (loaded.done) return loaded.result;
  const { parsed } = loaded;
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

function resolveContainedChildFile(rootRealDir, relPosix) {
  const candidate = resolveSafeChildPath(rootRealDir, relPosix);
  if (!candidate || !isRegularNonSymlinkFile(candidate)) return null;
  try {
    const realTarget = fs.realpathSync(candidate);
    const rel = path.relative(rootRealDir, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return realTarget;
  } catch (_err) {
    return null;
  }
}

function inspectContainedPluginDir(pluginsRootDir, pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId) || isUnsafePlatformPath(pluginId)) {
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

async function resolveContainedChildFileAsync(rootRealDir, relPosix) {
  const candidate = resolveSafeChildPath(rootRealDir, relPosix);
  if (!candidate || !(await isRegularNonSymlinkFileAsync(candidate))) return null;
  try {
    const realTarget = await fs.promises.realpath(candidate);
    const rel = path.relative(rootRealDir, realTarget);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return realTarget;
  } catch (_err) {
    return null;
  }
}

async function inspectContainedPluginDirAsync(pluginsRootDir, pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId) || isUnsafePlatformPath(pluginId)) {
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

async function readRemoteBundleStatusAsync(remoteDistDir) {
  const empty = {
    built: false,
    distDir: remoteDistDir || null,
    buildSha8: null,
    mode: null,
    addonCount: 0,
    packedPluginIds: [],
    packedAddonsById: {},
    hasExtension: false,
    extensionDir: null,
    hasUserscript: false,
    userscriptPath: null,
    hasHostLib: false,
    hostLibPath: null,
    hasUserscriptMeta: false,
    userscriptMetaPath: null,
  };
  if (!(await isRegularNonSymlinkDirAsync(remoteDistDir))) return empty;
  const manifestPath = path.join(remoteDistDir, 'build-manifest.json');
  const manifestRead = await readFileBoundedNoFollowAsync(manifestPath, { maxBytes: 1024 * 1024, encoding: 'utf8' });
  if (!manifestRead.ok || typeof manifestRead.text !== 'string') return empty;
  try {
    const parsed = parseSafeJson(manifestRead.text);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.buildSha8 !== 'string' || !parsed.buildSha8) return empty;
    const packedAddonsById = {};
    const rawPackedAddons = Array.isArray(parsed.addons) ? parsed.addons : [];
    const packedPluginIds = rawPackedAddons
      .map((a) => {
        if (!a || typeof a !== 'object' || typeof a.pluginId !== 'string' || !a.pluginId) return null;
        packedAddonsById[a.pluginId] = {
          version: typeof a.version === 'string' && a.version ? a.version : null,
          rendererSha256: typeof a.rendererSha256 === 'string' && a.rendererSha256 ? a.rendererSha256 : null,
        };
        return a.pluginId;
      })
      .filter(Boolean)
      .sort();
    const manifestFiles = parsed.files && typeof parsed.files === 'object' ? Object.keys(parsed.files) : [];
    const userscriptFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.user.js')) || null;
    const candidateUserscriptPath = userscriptFileName ? resolveSafeChildPath(remoteDistDir, userscriptFileName) : null;
    const hasUserscript = Boolean(candidateUserscriptPath && (await isRegularNonSymlinkFileAsync(candidateUserscriptPath)));
    const hostLibFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.lib.js')) || null;
    const candidateHostLibPath = hostLibFileName ? resolveSafeChildPath(remoteDistDir, hostLibFileName) : null;
    const hasHostLib = Boolean(candidateHostLibPath && (await isRegularNonSymlinkFileAsync(candidateHostLibPath)));
    const metaFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.meta.js')) || null;
    const candidateMetaPath = metaFileName ? resolveSafeChildPath(remoteDistDir, metaFileName) : null;
    const hasUserscriptMeta = Boolean(candidateMetaPath && (await isRegularNonSymlinkFileAsync(candidateMetaPath)));
    const extDirRel = parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.dir === 'string' ? parsed.extension.dir : 'extension';
    const extManifestRel = parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.manifestFile === 'string' ? parsed.extension.manifestFile : `${extDirRel}/manifest.json`;
    const extScriptRel = parsed.extension && typeof parsed.extension === 'object' && typeof parsed.extension.contentScriptFile === 'string' ? parsed.extension.contentScriptFile : `${extDirRel}/content-script.js`;
    const candidateExtDir = resolveSafeChildPath(remoteDistDir, extDirRel);
    const candidateExtManifest = resolveSafeChildPath(remoteDistDir, extManifestRel);
    const candidateExtScript = resolveSafeChildPath(remoteDistDir, extScriptRel);
    let hasExtension = false;
    let extensionDir = null;
    if (
      candidateExtDir &&
      candidateExtManifest &&
      candidateExtScript &&
      (await isRegularNonSymlinkDirAsync(candidateExtDir)) &&
      (await isRegularNonSymlinkFileAsync(candidateExtManifest)) &&
      (await isRegularNonSymlinkFileAsync(candidateExtScript))
    ) {
      try {
        const extRead = await readFileBoundedNoFollowAsync(candidateExtManifest, { maxBytes: MAX_EXTENSION_MANIFEST_BYTES, encoding: 'utf8' });
        if (extRead.ok && typeof extRead.text === 'string' && extRead.text.length > 0) {
          const extManifest = parseSafeJson(extRead.text);
          if (extManifest && typeof extManifest === 'object' && extManifest.manifest_version === 3) {
            hasExtension = true;
            extensionDir = candidateExtDir;
          }
        }
      } catch (_extErr) {
        hasExtension = false;
        extensionDir = null;
      }
    }
    return {
      built: true,
      distDir: remoteDistDir,
      buildSha8: parsed.buildSha8,
      mode: typeof parsed.mode === 'string' ? parsed.mode : null,
      addonCount: packedPluginIds.length,
      packedPluginIds,
      packedAddonsById,
      hasExtension,
      extensionDir,
      hasUserscript,
      userscriptPath: hasUserscript ? candidateUserscriptPath : null,
      hasHostLib,
      hostLibPath: hasHostLib ? candidateHostLibPath : null,
      hasUserscriptMeta,
      userscriptMetaPath: hasUserscriptMeta ? candidateMetaPath : null,
    };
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
  const empty = {
    built: false,
    distDir: remoteDistDir || null,
    buildSha8: null,
    mode: null,
    addonCount: 0,
    packedPluginIds: [],
    packedAddonsById: {},
    hasExtension: false,
    extensionDir: null,
    hasUserscript: false,
    userscriptPath: null,
    hasHostLib: false,
    hostLibPath: null,
    hasUserscriptMeta: false,
    userscriptMetaPath: null,
  };
  if (!isRegularNonSymlinkDir(remoteDistDir)) {
    return empty;
  }
  const manifestPath = path.join(remoteDistDir, 'build-manifest.json');
  const manifestRead = readFileBoundedNoFollowSync(manifestPath, {
    maxBytes: 1024 * 1024,
    encoding: 'utf8',
  });
  if (!manifestRead.ok || typeof manifestRead.text !== 'string') {
    return empty;
  }
  try {
    const parsed = parseSafeJson(manifestRead.text);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.buildSha8 !== 'string' || !parsed.buildSha8) {
      return empty;
    }
    const packedAddonsById = {};
    const rawPackedAddons = Array.isArray(parsed.addons) ? parsed.addons : [];
    const packedPluginIds = rawPackedAddons
      .map((a) => {
        if (!a || typeof a !== 'object' || typeof a.pluginId !== 'string' || !a.pluginId) return null;
        packedAddonsById[a.pluginId] = {
          version: typeof a.version === 'string' && a.version ? a.version : null,
          rendererSha256: typeof a.rendererSha256 === 'string' && a.rendererSha256 ? a.rendererSha256 : null,
        };
        return a.pluginId;
      })
      .filter(Boolean)
      .sort();
    const manifestFiles = parsed.files && typeof parsed.files === 'object' ? Object.keys(parsed.files) : [];
    const userscriptFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.user.js')) || null;
    const candidateUserscriptPath = userscriptFileName
      ? resolveSafeChildPath(remoteDistDir, userscriptFileName)
      : null;
    const hasUserscript = Boolean(candidateUserscriptPath && isRegularNonSymlinkFile(candidateUserscriptPath));
    const userscriptPath = hasUserscript ? candidateUserscriptPath : null;

    const hostLibFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.lib.js')) || null;
    const candidateHostLibPath = hostLibFileName ? resolveSafeChildPath(remoteDistDir, hostLibFileName) : null;
    const hasHostLib = Boolean(candidateHostLibPath && isRegularNonSymlinkFile(candidateHostLibPath));
    const hostLibPath = hasHostLib ? candidateHostLibPath : null;

    const metaFileName = manifestFiles.find((name) => typeof name === 'string' && name.endsWith('.meta.js')) || null;
    const candidateMetaPath = metaFileName ? resolveSafeChildPath(remoteDistDir, metaFileName) : null;
    const hasUserscriptMeta = Boolean(candidateMetaPath && isRegularNonSymlinkFile(candidateMetaPath));
    const userscriptMetaPath = hasUserscriptMeta ? candidateMetaPath : null;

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

    const candidateExtDir = resolveSafeChildPath(remoteDistDir, extDirRel);
    const candidateExtManifest = resolveSafeChildPath(remoteDistDir, extManifestRel);
    const candidateExtScript = resolveSafeChildPath(remoteDistDir, extScriptRel);
    let hasExtension = false;
    let extensionDir = null;
    if (
      candidateExtDir &&
      candidateExtManifest &&
      candidateExtScript &&
      isRegularNonSymlinkDir(candidateExtDir) &&
      isRegularNonSymlinkFile(candidateExtManifest) &&
      isRegularNonSymlinkFile(candidateExtScript)
    ) {
      try {
        const extRead = readFileBoundedNoFollowSync(candidateExtManifest, {
          maxBytes: MAX_EXTENSION_MANIFEST_BYTES,
          encoding: 'utf8',
        });
        if (extRead.ok && typeof extRead.text === 'string' && extRead.text.length > 0) {
          const extManifest = parseSafeJson(extRead.text);
          if (extManifest && typeof extManifest === 'object' && extManifest.manifest_version === 3) {
            hasExtension = true;
            extensionDir = candidateExtDir;
          }
        }
      } catch (_extErr) {
        hasExtension = false;
        extensionDir = null;
      }
    }

    return {
      built: true,
      distDir: remoteDistDir,
      buildSha8: parsed.buildSha8,
      mode: typeof parsed.mode === 'string' ? parsed.mode : null,
      addonCount: packedPluginIds.length,
      packedPluginIds,
      packedAddonsById,
      hasExtension,
      extensionDir,
      hasUserscript,
      userscriptPath,
      hasHostLib,
      hostLibPath,
      hasUserscriptMeta,
      userscriptMetaPath,
    };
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
 * @param {Record<string, unknown>} options
 * @returns {Record<string, Function>}
 */
function createHostAdminService({
  hostVersion = HOST_VERSION,
  buildSha8 = 'dev',
  profile = {},
  addonsDir = null,
  pluginsRootDir = null,
  trustPolicyPath = null,
  remotePrefsPath = null,
  hostPrefsPath = null,
  remoteDistDir = null,
  hostCliMetaPath = null,
  cliEntryPath = null,
  cliCommandName = DEFAULT_CLI_COMMAND_NAME,
  pathEnv = undefined,
  pathExtEnv = undefined,
  strictTrustPolicy = true,
  fsPort = null,
  isEnabledInDesktopConfig = () => true,
  loadRawManifests = () => [],
  planDesktopAddons = () => ({ active: [], disabled: [], rejected: [] }),
  readCurrentPolicy = () => ({ schemaVersion: 1, approved: {} }),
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
} = {}) {
  const effectiveHostDataDir = addonsDir ? path.dirname(path.resolve(addonsDir)) : null;
  const effectiveTrustPolicyPath =
    trustPolicyPath ||
    (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'trust-policy.json') : null);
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
      loadRawManifests,
      onPolicyOrAddonsChanged,
      httpsModule,
      lookupFn,
      recordDiag,
      disableScheduler: true,
    });
  const effectiveRemoteProfileId =
    typeof profile.remoteProfileId === 'string' && profile.remoteProfileId.trim()
      ? profile.remoteProfileId.trim()
      : null;
  const effectiveRemoteCapabilities = Array.isArray(profile.remoteSupportedCapabilities)
    ? profile.remoteSupportedCapabilities
    : [CAPABILITIES.RENDERER];

  function verifyTrustedAddonPinning(rendererScript, activeManifest, policy, approvedEntry, hasMainHookEntry, liveMainHookBundleSha256) {
    let trustApproved;
    let trustRejectReason = null;
    let liveRendererSha256 = null;
    if (rendererScript && isRegularNonSymlinkFile(rendererScript)) {
      const verified = readVerifiedRendererScript(rendererScript, activeManifest, policy, { strictTrustPolicy });
      trustApproved = verified.ok;
      liveRendererSha256 = typeof verified.sha256 === 'string' ? verified.sha256 : null;
      if (!verified.ok) trustRejectReason = verified.reason;
    } else {
      trustApproved = Boolean(approvedEntry);
      if (!trustApproved) trustRejectReason = 'ERR_TRUST_POLICY_NOT_APPROVED';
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
    return { trustApproved, trustRejectReason, liveRendererSha256 };
  }

  function snapshotLiveMainHookSha(hasMainHookEntry, safePluginRoot) {
    if (!hasMainHookEntry || !safePluginRoot) return null;
    try {
      return snapshotPluginBundleInMemory(safePluginRoot).bundleSha256;
    } catch (_mhErr) {
      return null;
    }
  }

  function evaluateAddonTrustAndHashes(pluginId, activeManifest, trustLevel, policy, candidateAddon) {
    const approvedEntry = getOwnPlainObject(policy?.approved, pluginId);
    const hasMainHookEntry = Boolean(activeManifest.entry?.mainHookScript);
    const pluginDirInfo = inspectContainedPluginDir(pluginsRootDir, pluginId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    const liveMainHookBundleSha256 = snapshotLiveMainHookSha(hasMainHookEntry, safePluginRoot);
    const fallbackRendererScript =
      safePluginRoot && activeManifest.entry?.rendererScript
        ? resolveContainedChildFile(safePluginRoot, String(activeManifest.entry.rendererScript).replace(/^\.\//, ''))
        : null;
    const rendererScript = candidateAddon?.resolvedEntries?.rendererScript || fallbackRendererScript;

    if (trustLevel === TRUST_LEVELS.TRUSTED) {
      const trusted = verifyTrustedAddonPinning(
        rendererScript,
        activeManifest,
        policy,
        approvedEntry,
        hasMainHookEntry,
        liveMainHookBundleSha256
      );
      return { approvedEntry, hasMainHookEntry, liveMainHookBundleSha256, ...trusted };
    }
    let liveRendererSha256 = null;
    if (rendererScript && isRegularNonSymlinkFile(rendererScript)) {
      const rendererRead = readFileBoundedNoFollowSync(rendererScript, { maxBytes: 8 * 1024 * 1024 });
      liveRendererSha256 = rendererRead.ok && rendererRead.buffer ? sha256Hex(rendererRead.buffer) : null;
    }
    return {
      approvedEntry,
      hasMainHookEntry,
      trustApproved: null,
      trustRejectReason: null,
      liveRendererSha256,
      liveMainHookBundleSha256,
    };
  }

  function deriveDesktopAddonStatus(desktopDisabled, desktopRejected, trustLevel, trustApproved, trustRejectReason, liveState, desktopActive) {
    if (desktopDisabled) {
      return { desktopStatus: DESKTOP_ADDON_STATUSES.DISABLED, desktopReason: desktopDisabled.reason || 'DISABLED_IN_CONFIG' };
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
      return { remoteEligible: false, remoteBlockedReason: remoteMaps.disabledById.get(pluginId).reason || 'DISABLED_IN_CONFIG' };
    }
    if (remoteMaps.rejectedById.has(pluginId)) {
      return { remoteEligible: false, remoteBlockedReason: remoteMaps.rejectedById.get(pluginId).reason || 'ERR_INCOMPATIBLE_HOST_PROFILE' };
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
    const cached = getOwnPlainObject(cachedPluginsMap, pluginId);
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

  function buildAddonStateItem(entry, stateCtx) {
    const rawId =
      typeof entry?.manifest?.pluginId === 'string' && entry.manifest.pluginId.trim()
        ? entry.manifest.pluginId.trim()
        : path.basename(String(entry?.source || 'unknown'), '.json');
    if (stateCtx.seenIds.has(rawId)) return null;
    stateCtx.seenIds.add(rawId);

    const desktopActive = stateCtx.desktopMaps.activeById.get(rawId) || null;
    const base = extractBasicAddonFields(entry, desktopActive);
    const privReqs = getPrivilegedRequirements(base.activeManifest);
    const candidateAddon = desktopActive || stateCtx.remoteMaps.activeById.get(base.pluginId) || null;
    const trustInfo = evaluateAddonTrustAndHashes(base.pluginId, base.activeManifest, base.trustLevel, stateCtx.policy, candidateAddon);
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
      stateCtx.liveRemoteSnapshotById.set(base.pluginId, { version: base.version, rendererSha256: trustInfo.liveRendererSha256 });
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
      trustLevel: base.trustLevel,
      trustApproved: trustInfo.trustApproved,
      trustRejectReason: trustInfo.trustRejectReason,
      liveRendererSha256: trustInfo.liveRendererSha256,
      approvedRendererSha256: trustInfo.approvedEntry?.rendererSha256 || null,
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

  function computeStaleRemotePluginIds(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById) {
    const stalePluginIds = [];
    if (!remoteBundle.built) return stalePluginIds;
    const packedMap = remoteBundle.packedAddonsById || {};
    for (const id of remoteEnabledIds) {
      const packed = getOwnPlainObject(packedMap, id);
      const live = liveRemoteSnapshotById.get(id);
      if (!packed || !live) continue;
      const shaChanged = Boolean(packed.rendererSha256 && live.rendererSha256 && packed.rendererSha256 !== live.rendererSha256);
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

  function buildRemoteBundleStatusView(remoteEnabledIds, liveRemoteSnapshotById) {
    const remoteBundle = readRemoteBundleStatus(effectiveRemoteDistDir);
    const stalePluginIds = computeStaleRemotePluginIds(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById);
    const needsRebuild =
      !remoteBundle.built ||
      !remoteBundle.hasUserscript ||
      !sameStringArray(remoteBundle.packedPluginIds, remoteEnabledIds) ||
      stalePluginIds.length > 0;
    const cmdOpts = {
      remoteDistDir: effectiveRemoteDistDir,
      cliCommandName,
      cliEntryPath,
      hostCliMetaPath: effectiveHostCliMetaPath,
      pathEnv,
      pathExtEnv,
    };
    const resolvedBuildCmd = resolveBuildRemoteCommand(cmdOpts);
    const resolvedServeCmd = resolveServeRemoteCommand(cmdOpts);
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

  async function evaluateAddonTrustAndHashesAsync(pluginId, activeManifest, trustLevel, policy, candidateAddon) {
    const approvedEntry = getOwnPlainObject(policy?.approved, pluginId);
    const hasMainHookEntry = Boolean(activeManifest.entry?.mainHookScript);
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
    const fallbackRendererScript =
      safePluginRoot && activeManifest.entry?.rendererScript
        ? await resolveContainedChildFileAsync(safePluginRoot, String(activeManifest.entry.rendererScript).replace(/^\.\//, ''))
        : null;
    const rendererScript = candidateAddon?.resolvedEntries?.rendererScript || fallbackRendererScript;

    if (trustLevel === TRUST_LEVELS.TRUSTED) {
      let trustApproved;
      let trustRejectReason = null;
      let liveRendererSha256 = null;
      if (rendererScript && (await isRegularNonSymlinkFileAsync(rendererScript))) {
        const verified = await readVerifiedRendererScriptAsync(rendererScript, activeManifest, policy, { strictTrustPolicy });
        trustApproved = verified.ok;
        liveRendererSha256 = typeof verified.sha256 === 'string' ? verified.sha256 : null;
        if (!verified.ok) trustRejectReason = verified.reason;
      } else {
        trustApproved = Boolean(approvedEntry);
        if (!trustApproved) trustRejectReason = 'ERR_TRUST_POLICY_NOT_APPROVED';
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
      return { approvedEntry, hasMainHookEntry, liveMainHookBundleSha256, trustApproved, trustRejectReason, liveRendererSha256 };
    }
    let liveRendererSha256 = null;
    if (rendererScript && (await isRegularNonSymlinkFileAsync(rendererScript))) {
      const rendererRead = await readFileBoundedNoFollowAsync(rendererScript, { maxBytes: 8 * 1024 * 1024 });
      liveRendererSha256 = rendererRead.ok && rendererRead.buffer ? sha256Hex(rendererRead.buffer) : null;
    }
    return {
      approvedEntry,
      hasMainHookEntry,
      trustApproved: null,
      trustRejectReason: null,
      liveRendererSha256,
      liveMainHookBundleSha256,
    };
  }

  async function buildAddonStateItemAsync(entry, stateCtx) {
    const rawId =
      typeof entry?.manifest?.pluginId === 'string' && entry.manifest.pluginId.trim()
        ? entry.manifest.pluginId.trim()
        : path.basename(String(entry?.source || 'unknown'), '.json');
    if (stateCtx.seenIds.has(rawId)) return null;
    stateCtx.seenIds.add(rawId);

    const desktopActive = stateCtx.desktopMaps.activeById.get(rawId) || null;
    const base = extractBasicAddonFields(entry, desktopActive);
    const privReqs = getPrivilegedRequirements(base.activeManifest);
    const candidateAddon = desktopActive || stateCtx.remoteMaps.activeById.get(base.pluginId) || null;
    const trustInfo = await evaluateAddonTrustAndHashesAsync(base.pluginId, base.activeManifest, base.trustLevel, stateCtx.policy, candidateAddon);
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
      stateCtx.liveRemoteSnapshotById.set(base.pluginId, { version: base.version, rendererSha256: trustInfo.liveRendererSha256 });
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
      trustLevel: base.trustLevel,
      trustApproved: trustInfo.trustApproved,
      trustRejectReason: trustInfo.trustRejectReason,
      liveRendererSha256: trustInfo.liveRendererSha256,
      approvedRendererSha256: trustInfo.approvedEntry?.rendererSha256 || null,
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

  async function buildRemoteBundleStatusViewAsync(remoteEnabledIds, liveRemoteSnapshotById) {
    const remoteBundle = await readRemoteBundleStatusAsync(effectiveRemoteDistDir);
    const stalePluginIds = computeStaleRemotePluginIds(remoteBundle, remoteEnabledIds, liveRemoteSnapshotById);
    const needsRebuild =
      !remoteBundle.built ||
      !remoteBundle.hasUserscript ||
      !sameStringArray(remoteBundle.packedPluginIds, remoteEnabledIds) ||
      stalePluginIds.length > 0;
    const cmdOpts = {
      remoteDistDir: effectiveRemoteDistDir,
      cliCommandName,
      cliEntryPath,
      hostCliMetaPath: effectiveHostCliMetaPath,
      pathEnv,
      pathExtEnv,
    };
    const [resolvedBuildCmd, resolvedServeCmd] = await Promise.all([
      resolveCliSubcommandAsync({ ...cmdOpts, subcommandFlag: '--build-remote' }),
      resolveCliSubcommandAsync({ ...cmdOpts, subcommandFlag: '--serve-remote' }),
    ]);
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

  async function getHostLocaleAsync() {
    const res = await readHostPreferencesFileAsync(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return res.ok ? res.hostLocale : null;
  }

  async function getStateAsync() {
    const rawEntries = loadRawManifests(addonsDir);
    const desktopPlan = planDesktopAddons();
    const policy = readCurrentPolicy();
    const lifecycleMap = getLifecycleStates() || {};
    const remotePrefs = await readRemotePreferencesFileAsync(effectiveRemotePrefsPath);
    const remotePlan = planRemoteAddonsIfConfigured(rawEntries);
    const updatesState =
      typeof activeUpdateManager.getCachedStateAsync === 'function'
        ? await activeUpdateManager.getCachedStateAsync()
        : activeUpdateManager.getCachedState();
    const stateCtx = {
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
    const addons = [];
    for (const entry of rawEntries) {
      const item = await buildAddonStateItemAsync(entry, stateCtx);
      if (item) addons.push(item);
    }
    addons.sort((a, b) => (a.loadOrder !== b.loadOrder ? a.loadOrder - b.loadOrder : a.pluginId.localeCompare(b.pluginId)));
    const remoteEnabledIds = addons
      .filter((a) => a.remoteEnabled)
      .map((a) => a.pluginId)
      .sort((a, b) => (a < b ? -1 : Number(a > b)));
    const [hostLocale, remoteBundle] = await Promise.all([
      getHostLocaleAsync(),
      buildRemoteBundleStatusViewAsync(remoteEnabledIds, stateCtx.liveRemoteSnapshotById),
    ]);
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
      remoteBridge: getSanitizedRemoteBridgeStatus(),
      remoteBundle,
      remotePreferences: { ok: remotePrefs.ok, updatedAt: remotePrefs.updatedAt, error: remotePrefs.error },
      updates: updatesState,
    };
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
    const rawEntries = loadRawManifests(addonsDir);
    const desktopPlan = planDesktopAddons();
    const policy = readCurrentPolicy();
    const lifecycleMap = getLifecycleStates() || {};
    const remotePrefs = readRemotePreferencesFile(effectiveRemotePrefsPath);
    const remotePlan = planRemoteAddonsIfConfigured(rawEntries);
    const updatesState = activeUpdateManager.getCachedState();
    const stateCtx = {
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

    const addons = [];
    for (const entry of rawEntries) {
      const item = buildAddonStateItem(entry, stateCtx);
      if (item) addons.push(item);
    }
    addons.sort((a, b) => (a.loadOrder !== b.loadOrder ? a.loadOrder - b.loadOrder : a.pluginId.localeCompare(b.pluginId)));
    const remoteEnabledIds = addons
      .filter((a) => a.remoteEnabled)
      .map((a) => a.pluginId)
      .sort((a, b) => (a < b ? -1 : Number(a > b)));

    return {
      ok: true,
      host: {
        version: hostVersion,
        buildSha8,
        profileId: profile.id || null,
        remoteProfileId: effectiveRemoteProfileId,
        strictTrustPolicy,
        hostLocale: getHostLocale(),
      },
      summary: {
        totalCount: addons.length,
        desktopActiveCount: addons.filter((a) => a.desktopStatus === DESKTOP_ADDON_STATUSES.ACTIVE).length,
        remoteEligibleCount: addons.filter((a) => a.remoteEligible).length,
        remoteEnabledCount: remoteEnabledIds.length,
      },
      addons,
      remoteBridge: getSanitizedRemoteBridgeStatus(),
      remoteBundle: buildRemoteBundleStatusView(remoteEnabledIds, stateCtx.liveRemoteSnapshotById),
      remotePreferences: { ok: remotePrefs.ok, updatedAt: remotePrefs.updatedAt, error: remotePrefs.error },
      updates: updatesState,
    };
  }

  function getSanitizedRemoteBridgeStatus() {
    return remoteBridgeServer && typeof remoteBridgeServer.getStatus === 'function'
      ? remoteBridgeServer.getStatus({ includeSecrets: false })
      : null;
  }

  async function configureRemoteBridge(patch = {}) {
    if (!remoteBridgeServer || typeof remoteBridgeServer.configure !== 'function') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE', state: await getStateAsync() };
    }
    const res = await remoteBridgeServer.configure(patch);
    return {
      ok: Boolean(res && res.ok),
      reason: res && res.reason ? res.reason : null,
      remoteBridge: getSanitizedRemoteBridgeStatus(),
      state: await getStateAsync(),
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

  function copyRemoteStatusSecretToClipboard(fieldName, missingReason, diagEvent) {
    if (!remoteBridgeServer || typeof remoteBridgeServer.getStatus !== 'function') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE' };
    }
    if (typeof writeClipboardText !== 'function') {
      return { ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' };
    }
    const fullStatus = remoteBridgeServer.getStatus({ includeSecrets: true });
    const value = fullStatus && typeof fullStatus[fieldName] === 'string' ? fullStatus[fieldName] : '';
    if (!value) {
      return { ok: false, reason: missingReason };
    }
    try {
      writeClipboardText(value);
      return { ok: true, reason: null };
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagEvent, err && err.message ? err.message : String(err));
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

  function copyRemoteBundleUpdateUrl() {
    return copyRemoteStatusSecretToClipboard(
      'bundleUpdateUrl',
      'ERR_REMOTE_BUNDLE_URL_UNAVAILABLE',
      'REMOTE_BUNDLE_URL_COPY_ERR'
    );
  }

  async function resolveNodeExecForCliAsync(cliMeta) {
    if (
      cliMeta &&
      cliMeta.ok &&
      cliMeta.nodeExecPath &&
      !isUnsafePlatformPath(cliMeta.nodeExecPath) &&
      (await isRegularNonSymlinkFileAsync(cliMeta.nodeExecPath))
    ) {
      return path.resolve(cliMeta.nodeExecPath);
    }
    if (
      (!process.versions || !process.versions.electron) &&
      !isUnsafePlatformPath(process.execPath) &&
      (await isRegularNonSymlinkFileAsync(process.execPath))
    ) {
      return process.execPath;
    }
    return 'node';
  }

  async function execBuildRemoteCli() {
    const cliMeta = effectiveHostCliMetaPath ? await readHostCliMetaFileAsync(effectiveHostCliMetaPath) : null;
    const rawExplicitCli = typeof cliEntryPath === 'string' ? cliEntryPath.trim() : '';
    const explicitCli =
      isSafeShellQuotedPath(rawExplicitCli) &&
      !isUnsafePlatformPath(rawExplicitCli) &&
      (await isRegularNonSymlinkFileAsync(rawExplicitCli))
        ? path.resolve(rawExplicitCli)
        : null;
    const pathRes = await findCliCommandResolutionOnPathAsync(cliCommandName, { pathEnv, pathExtEnv });
    const resolvedCli =
      explicitCli ||
      (cliMeta && cliMeta.ok && cliMeta.cliEntryPath ? cliMeta.cliEntryPath : null) ||
      (pathRes && pathRes.jsEntryPath ? pathRes.jsEntryPath : null);
    const args = effectiveRemoteDistDir ? ['--build-remote', '--out-dir', effectiveRemoteDistDir] : ['--build-remote'];

    const execBuildRemote = (command, execArgs) =>
      new Promise((resolve) => {
        childProcess.execFile(
          command,
          execArgs,
          { shell: false, timeout: 60000, windowsHide: true, maxBuffer: 2 * 1024 * 1024, env: sanitizeChildSpawnEnv(process.env) },
          (err, stdout, stderr) => {
            if (err) {
              const diagDetail = String(stderr || (err && err.message) || err).trim().slice(0, 200);
              recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'BUILD_REMOTE_CLI_ERR', diagDetail || 'ERR_BUILD_REMOTE_EXEC_FAILED');
              resolve(makeAdminFailure('ERR_BUILD_REMOTE_EXEC_FAILED', {}, 'ERR_BUILD_REMOTE_EXEC_FAILED'));
              return;
            }
            resolve({ ok: true, stdout: String(stdout || '') });
          }
        );
      });

    if (resolvedCli && !isUnsafePlatformPath(resolvedCli) && (await isRegularNonSymlinkFileAsync(resolvedCli))) {
      return execBuildRemote(await resolveNodeExecForCliAsync(cliMeta), [resolvedCli, ...args]);
    }

    if (pathRes && pathRes.found && pathRes.directlyExecutable) {
      return execBuildRemote(pathRes.command, args);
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

  function setRemoteAddonPreference(pluginId, enabled) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: null };
    }
    const cleanId = pluginId.trim();
    const nextEnabled = Boolean(enabled);

    const current = readRemotePreferencesFile(effectiveRemotePrefsPath);
    if (!current.ok) {
      const readReason = current.error || 'ERR_REMOTE_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_PREFS_READ_ERR', `${cleanId}: ${readReason}`);
      return { ok: false, reason: readReason, state: null };
    }
    const nextAddons = current.addons ? { ...current.addons } : {};
    const nowIso = new Date().toISOString();
    nextAddons[cleanId] = {
      enabled: nextEnabled,
      updatedAt: nowIso,
    };

    const writeRes = writeRemotePreferencesFileAtomic(effectiveRemotePrefsPath, {
      schemaVersion: 1,
      updatedAt: nowIso,
      addons: nextAddons,
    });
    if (!writeRes.ok) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_PREFS_WRITE_ERR', `${cleanId}: ${writeRes.reason}`);
      return { ok: false, reason: writeRes.reason, state: null };
    }

    return {
      ok: true,
      reason: null,
      pluginId: cleanId,
      enabled: nextEnabled,
      state: getState(),
    };
  }

  const forbiddenNetHostsList = Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [];

  function getHostLocale() {
    const res = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    return res.ok ? res.hostLocale : null;
  }

  function setHostLocale(locale) {
    const normalized = normalizeHostLocaleValue(locale);
    if (!normalized) {
      return { ok: false, reason: 'ERR_INVALID_HOST_LOCALE', hostLocale: null };
    }
    const existing = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    if (!existing.ok) {
      const readReason = existing.error || 'ERR_HOST_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_READ_ERR', `${normalized}: ${readReason}`);
      return { ok: false, reason: readReason, hostLocale: null };
    }
    const nowIso = new Date().toISOString();
    const writeRes = writeHostPreferencesFileAtomic(effectiveHostPrefsPath, {
      schemaVersion: 1,
      hostLocale: normalized,
      ...(existing.netApprovals && Object.keys(existing.netApprovals).length > 0
        ? { netApprovals: existing.netApprovals }
        : {}),
      updatedAt: nowIso,
    });
    if (!writeRes.ok) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_WRITE_ERR', `${normalized}: ${writeRes.reason}`);
      return { ok: false, reason: writeRes.reason, hostLocale: null };
    }
    return {
      ok: true,
      reason: null,
      hostLocale: normalized,
    };
  }

  function getPluginNetApprovals(pluginId) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    const res = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    if (!res.ok || !res.netApprovals) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    const rec = getOwnPlainObject(res.netApprovals, pluginId.trim());
    if (!rec || !Array.isArray(rec.approvedHttpsHosts) || !Array.isArray(rec.loopbackPorts)) {
      return { approvedHttpsHosts: [], loopbackPorts: [] };
    }
    return {
      approvedHttpsHosts: rec.approvedHttpsHosts.slice(),
      loopbackPorts: rec.loopbackPorts.slice(),
    };
  }

  function setPluginNetApprovals(pluginId, approval = {}) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, approvals: null };
    }
    const cleanId = pluginId.trim();
    const existing = readHostPreferencesFile(effectiveHostPrefsPath, { forbiddenHosts: forbiddenNetHostsList });
    if (!existing.ok) {
      const readReason = existing.error || 'ERR_HOST_PREFS_READ_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_READ_ERR', `${cleanId}: ${readReason}`);
      return { ok: false, reason: readReason, approvals: null };
    }
    const nextMap = existing.netApprovals ? { ...existing.netApprovals } : {};
    const norm = normalizePluginNetApprovalEntry(approval, forbiddenNetHostsList);
    if (norm.approvedHttpsHosts.length > 0 || norm.loopbackPorts.length > 0) {
      nextMap[cleanId] = norm;
    } else {
      delete nextMap[cleanId];
    }
    const nowIso = new Date().toISOString();
    const writeRes = writeHostPreferencesFileAtomic(effectiveHostPrefsPath, {
      schemaVersion: 1,
      ...(existing.hostLocale ? { hostLocale: existing.hostLocale } : {}),
      netApprovals: nextMap,
      updatedAt: nowIso,
    });
    if (!writeRes.ok) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_PREFS_WRITE_ERR', `${cleanId}: ${writeRes.reason}`);
      return { ok: false, reason: writeRes.reason, approvals: null };
    }
    return { ok: true, reason: null, pluginId: cleanId, approvals: norm };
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
    const rawEntries = loadRawManifests(addonsDir) || [];
    for (let i = 0; i < rawEntries.length; i += 1) {
      const m = rawEntries[i] && rawEntries[i].manifest;
      if (m && m.pluginId === cleanId) return m;
    }
    return null;
  }

  function isPluginPendingTrustApproval(pluginId) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return false;
    }
    const cleanId = pluginId.trim();
    const manifest = findRegisteredManifestForPlugin(cleanId);
    if (!manifest || manifest.__invalidJson || manifest.trustLevel !== TRUST_LEVELS.TRUSTED) {
      return false;
    }
    const policy = readCurrentPolicy();
    const approvedEntry = getOwnPlainObject(policy && policy.approved, cleanId);
    const pluginDirInfo = inspectContainedPluginDir(pluginsRootDir, cleanId);
    const safePluginRoot = pluginDirInfo.ok ? pluginDirInfo.dir : null;
    const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : {};

    let trustApproved = false;
    if (entry.rendererScript) {
      const rendererScript = safePluginRoot
        ? resolveContainedChildFile(safePluginRoot, String(entry.rendererScript).replace(/^\.\//, ''))
        : null;
      if (rendererScript && isRegularNonSymlinkFile(rendererScript)) {
        const verified = readVerifiedRendererScript(rendererScript, manifest, policy, {
          strictTrustPolicy,
        });
        trustApproved = Boolean(verified.ok);
      } else {
        trustApproved = Boolean(approvedEntry);
      }
    } else {
      trustApproved = Boolean(approvedEntry);
    }

    if (trustApproved && entry.mainHookScript) {
      if (!safePluginRoot || !approvedEntry) {
        return true;
      }
      try {
        const liveMainHookSha = snapshotPluginBundleInMemory(safePluginRoot).bundleSha256;
        if (approvedEntry.mainHookBundleSha256 !== liveMainHookSha) {
          return true;
        }
      } catch (_mhErr) {
        return true;
      }
    }
    return !trustApproved;
  }

  async function notifyPolicyOrAddonsChanged() {
    if (typeof onPolicyOrAddonsChanged !== 'function') return false;
    try {
      await onPolicyOrAddonsChanged();
      return true;
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_CHANGE_NOTIFY_ERR', err && err.message ? err.message : String(err));
      return false;
    }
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
    const rawEntries = loadRawManifests(addonsDir) || [];
    for (let i = 0; i < rawEntries.length; i += 1) {
      const m = rawEntries[i] && rawEntries[i].manifest;
      if (m && m.pluginId === cleanId) return m;
    }
    return null;
  }

  async function approveAddonTrust(pluginId, opts = {}) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: await getStateAsync() };
    }
    const cleanId = pluginId.trim();
    if (!effectiveTrustPolicyPath) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_PATH_UNCONFIGURED', state: await getStateAsync() };
    }

    const activeManifest = await findRegisteredManifestForPluginAsync(cleanId);
    if (!activeManifest) {
      return { ok: false, reason: 'ERR_MANIFEST_NOT_REGISTERED', pluginId: cleanId, state: await getStateAsync() };
    }
    if (activeManifest.__invalidJson) {
      return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON', pluginId: cleanId, state: await getStateAsync() };
    }
    const pluginDirInfo = await inspectContainedPluginDirAsync(pluginsRootDir, cleanId);
    if (!pluginDirInfo.ok) {
      return { ok: false, reason: pluginDirInfo.reason, pluginId: cleanId, state: await getStateAsync() };
    }
    const realPluginRoot = pluginDirInfo.dir;

    const entry = activeManifest.entry && typeof activeManifest.entry === 'object' ? activeManifest.entry : {};
    let rendererSha256 = null;
    if (entry.rendererScript) {
      const rendererPath = resolveSafeChildPath(realPluginRoot, String(entry.rendererScript).replace(/^\.\//, ''));
      const rendererStat = rendererPath ? await lstatSafeNoFollowAsync(rendererPath) : null;
      if (!rendererPath || !rendererStat || rendererStat.isSymbolicLink() || !rendererStat.isFile()) {
        return { ok: false, reason: 'ERR_RENDERER_SCRIPT_NOT_FOUND', pluginId: cleanId, state: await getStateAsync() };
      }
      let canonicalPluginRoot;
      let realRendererPath;
      try {
        canonicalPluginRoot = await fs.promises.realpath(realPluginRoot);
        realRendererPath = await fs.promises.realpath(rendererPath);
      } catch (_err) {
        return { ok: false, reason: 'ERR_RENDERER_SCRIPT_NOT_FOUND', pluginId: cleanId, state: await getStateAsync() };
      }
      const relRenderer = path.relative(canonicalPluginRoot, realRendererPath);
      if (!relRenderer || relRenderer.startsWith('..') || path.isAbsolute(relRenderer)) {
        return { ok: false, reason: 'ERR_RENDERER_SYMLINK_ESCAPE', pluginId: cleanId, state: await getStateAsync() };
      }
      const rendererRead = await readFileBoundedNoFollowAsync(realRendererPath, { maxBytes: 8 * 1024 * 1024 });
      if (!rendererRead.ok || !rendererRead.buffer) {
        const reason = rendererRead.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT ? 'ERR_RENDERER_SCRIPT_NOT_FOUND' : 'ERR_RENDERER_SYMLINK_ESCAPE';
        return { ok: false, reason, pluginId: cleanId, state: await getStateAsync() };
      }
      rendererSha256 = sha256Hex(rendererRead.buffer);
    }

    const requireExpectedHashes = Boolean(opts && opts.requireExpectedHashes);
    const expectedSha = opts && typeof opts.expectedRendererSha256 === 'string' ? opts.expectedRendererSha256.trim() : '';
    if (requireExpectedHashes && entry.rendererScript && !expectedSha) {
      return {
        ok: false,
        reason: 'ERR_TRUST_RENDERER_SHA_REQUIRED',
        pluginId: cleanId,
        liveRendererSha256: rendererSha256,
        state: await getStateAsync(),
      };
    }
    if (expectedSha && expectedSha !== rendererSha256) {
      return {
        ok: false,
        reason: 'ERR_TRUST_SHA_CHANGED',
        pluginId: cleanId,
        liveRendererSha256: rendererSha256,
        state: await getStateAsync(),
      };
    }

    let mainHookBundleSha256 = null;
    if (entry.mainHookScript) {
      try {
        mainHookBundleSha256 = (await snapshotPluginBundleInMemoryAsync(realPluginRoot)).bundleSha256;
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'APPROVE_MAIN_HOOK_SNAPSHOT_ERR', toSafeClosedCode(err && err.message, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED'));
        return makeAdminFailure(
          'ERR_MAIN_HOOK_SNAPSHOT_FAILED',
          { state: await getStateAsync() },
          'ERR_MAIN_HOOK_SNAPSHOT_FAILED'
        );
      }
      const expectedMainHookSha =
        opts && typeof opts.expectedMainHookBundleSha256 === 'string' ? opts.expectedMainHookBundleSha256.trim() : '';
      if (requireExpectedHashes && !expectedMainHookSha) {
        return {
          ok: false,
          reason: 'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED',
          pluginId: cleanId,
          liveMainHookBundleSha256: mainHookBundleSha256,
          state: await getStateAsync(),
        };
      }
      if (expectedMainHookSha && expectedMainHookSha !== mainHookBundleSha256) {
        return {
          ok: false,
          reason: 'ERR_TRUST_MAIN_HOOK_SHA_CHANGED',
          pluginId: cleanId,
          liveMainHookBundleSha256: mainHookBundleSha256,
          state: await getStateAsync(),
        };
      }
    }

    const loaded = await loadTrustPolicyFileAsync(effectiveTrustPolicyPath);
    if (!loaded.ok) {
      return makeAdminFailure(loaded.reason, { state: await getStateAsync() }, 'ERR_TRUST_POLICY_READ_FAILED');
    }
    const policy = loaded.policy || { schemaVersion: 1, approved: {} };
    const record = {
      pluginId: cleanId,
      version: activeManifest.version || '0.0.0',
      rendererSha256,
      mainHookBundleSha256,
      approvedAt: new Date().toISOString(),
    };
    const nextPolicy = {
      schemaVersion: 1,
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
      return { ok: false, reason: writeRes.reason, state: await getStateAsync() };
    }

    const activatedLive = await notifyPolicyOrAddonsChanged();
    return {
      ok: true,
      reason: null,
      pluginId: cleanId,
      record,
      activatedLive,
      state: await getStateAsync(),
    };
  }

  async function revokeAddonTrust(pluginId) {
    if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId.trim())) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, state: await getStateAsync() };
    }
    const cleanId = pluginId.trim();
    if (!effectiveTrustPolicyPath) {
      return { ok: false, reason: 'ERR_TRUST_POLICY_PATH_UNCONFIGURED', state: await getStateAsync() };
    }
    const loaded = await loadTrustPolicyFileAsync(effectiveTrustPolicyPath);
    if (!loaded.ok) {
      return makeAdminFailure(loaded.reason, { state: await getStateAsync() }, 'ERR_TRUST_POLICY_READ_FAILED');
    }
    const policy = loaded.policy || { schemaVersion: 1, approved: {} };
    const existed = Object.hasOwn(policy.approved || {}, cleanId);
    if (existed) {
      const nextApproved = { ...(policy.approved || {}) };
      delete nextApproved[cleanId];
      const writeRes = await writeJsonFileAtomicAsync(
        effectiveTrustPolicyPath,
        { schemaVersion: 1, approved: nextApproved },
        { maxBytes: 512 * 1024, tmpPrefix: 'trust-policy', errPrefix: 'ERR_TRUST_POLICY' }
      );
      if (!writeRes.ok) {
        return { ok: false, reason: writeRes.reason, state: await getStateAsync() };
      }
    }
    await notifyPolicyOrAddonsChanged();
    return { ok: true, reason: null, pluginId: cleanId, revoked: existed, state: await getStateAsync() };
  }

  let githubInstallInFlight = null;
  async function installAddonFromGitHub(repoUrl, opts = {}) {
    if (githubInstallInFlight) {
      return { ok: false, reason: 'ERR_GITHUB_INSTALL_BUSY', state: await getStateAsync() };
    }
    const installerFn = typeof githubInstaller === 'function' ? githubInstaller : defaultInstallAddonFromGitHub;
    githubInstallInFlight = (async () => {
      try {
        const res = await installerFn({
          repoUrl,
          ref: opts && typeof opts.ref === 'string' ? opts.ref : null,
          addonsDir,
          pluginsRootDir,
          profile,
          hostVersion,
          trustedSourcesPath: effectiveTrustedSourcesPath,
          existingPluginSources: activeUpdateManager.getPluginSources().plugins,
          fsPort,
          httpsModule,
          lookupFn,
          loadRawManifests,
          recordDiag,
        });
        if (res && res.ok) {
          activeUpdateManager.recordPluginSource(res.pluginId, { ...res, boundBy: UPDATE_BIND_SOURCES.INSTALLED });
          if (res.trustLevel !== TRUST_LEVELS.TRUSTED) {
            await notifyPolicyOrAddonsChanged();
          }
        }
        return { ...(res || { ok: false, reason: 'ERR_GITHUB_INSTALL_FAILED' }), state: await getStateAsync() };
      } catch (err) {
        const rawMsg = err && typeof err.message === 'string' ? err.message : '';
        const reason = isStrictDiagnosticCode(rawMsg) ? rawMsg : 'ERR_GITHUB_INSTALL_FAILED';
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

  function updateTrustedSources(patch = {}) {
    const res = activeUpdateManager.updateTrustedSources(patch || {});
    return { ...res, state: getState() };
  }

  return Object.freeze({
    getState,
    getStateAsync,
    isPluginPendingTrustApproval,
    getHostLocale,
    setHostLocale,
    getPluginNetApprovals,
    setPluginNetApprovals,
    setRemoteAddonPreference,
    configureRemoteBridge,
    rotateRemoteBridgeToken,
    copyRemotePairingCode,
    copyRemoteBundleUpdateUrl,
    rebuildRemoteBundle,
    approveAddonTrust,
    revokeAddonTrust,
    installAddonFromGitHub,
    checkUpdates,
    applyHostUpdate: applyHostSelfUpdate,
    applyPluginUpdate: applyPluginSelfUpdate,
    bindPluginUpdateSource,
    updateTrustedSources,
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
