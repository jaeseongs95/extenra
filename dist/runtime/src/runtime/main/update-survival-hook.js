'use strict';
const { DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');

/**
 * Main-Process Layer-1 Fail-Open Update Survival Hook (Axis 3B — Option 3B-1).
 *
 * - Strictly vendor-neutral (SOLID #0): driven by `profile.updateSurvival`
 *   (`{ updaterModule, method, platforms, ackTimeoutMs, waitTimeoutMs }`).
 * - Zero external dependencies (Node built-ins only; passes dist/runtime AST check).
 * - Non-destructively wraps `Module._load` in memory (zero edits to upstream files).
 * - Mandatory Spawn-ACK Gate: ONLY suppresses `isForceRunAfter` (`false`) after
 *   verifying an external Node runtime strictly outside `$INSTDIR`, spawning the
 *   detached `--reconcile --handoff` CLI, and observing `READY:` within `ackTimeoutMs`.
 *   Any missing runtime, path violation, spawn error, or ACK timeout FAILS OPEN
 *   verbatim to the original updater method.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const { spawn } = require('node:child_process');
const { assertValidUpdateSurvivalConfig } = require('../../core/update-survival-port');
const { parseSafeJson } = require('../shared/safe-json');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  readFileBoundedNoFollowSync,
  writeAtomicUtf8FileSafe,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
} = require('./fs-safety');

const WRAPPED_FN_SYMBOL = Symbol.for('addonHost.updateSurvival.wrappedFn.v1');
const HOST_CLI_META_FILENAME = 'host-cli.json';
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

function toClosedErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

function safeRealpath(p, recordDiag = null) {
  try {
    const fn = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native : fs.realpathSync;
    return fn(p);
  } catch (err) {
    if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_REALPATH_ERR', toClosedErrCode(err, 'ERR_REALPATH_FAILED'));
    }
    return path.resolve(p);
  }
}

function normalizePathForCompare(p, caseInsensitive = false) {
  const res = path.resolve(p);
  return caseInsensitive ? res.toLowerCase() : res;
}

function isRelInside(rel) {
  return (
    rel === '' ||
    (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel))
  );
}

function isInsideDir(candidate, baseDir) {
  if (!candidate || !baseDir) return false;
  const caseInsensitive = isFilesystemCaseInsensitiveAtPath(baseDir);
  const c1 = normalizePathForCompare(candidate, caseInsensitive);
  const b1 = normalizePathForCompare(baseDir, caseInsensitive);
  if (isRelInside(path.relative(b1, c1))) return true;
  const c2 = normalizePathForCompare(safeRealpath(candidate), caseInsensitive);
  const b2 = normalizePathForCompare(safeRealpath(baseDir), caseInsensitive);
  return isRelInside(path.relative(b2, c2));
}

function resolveCandidateNodeBinaryNames() {
  const hasExePathext =
    typeof process.env.PATHEXT === 'string' && process.env.PATHEXT.toLowerCase().includes('.exe');
  return hasExePathext ? ['node.exe', 'node'] : ['node', 'node.exe'];
}

/**
 * Checks whether valid external node binary.
 *
 * @param {string} nodePath
 * @param {{ appExecutablePath?: unknown, asarPath?: unknown, electronExecPath?: unknown | null, recordDiag?: unknown }} options
 * @returns {boolean}
 */
function isValidExternalNodeBinary(nodePath, { appExecutablePath, asarPath, electronExecPath = null, recordDiag = null } = {}) {
  if (typeof nodePath !== 'string' || !nodePath.trim() || isUnsafePlatformPath(nodePath) || !path.isAbsolute(nodePath)) {
    return false;
  }
  const base = path.basename(nodePath);
  if (base !== 'node' && base.toLowerCase() !== 'node.exe') {
    return false;
  }
  try {
    if (hasUnsafeAncestorDirectory(nodePath)) return false;
    const st = lstatSafeNoFollow(nodePath);
    if (!st || st.isSymbolicLink() || !st.isFile()) return false;
  } catch (err) {
    if (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_NODE_STAT_ERR', toClosedErrCode(err, 'ERR_STAT_FAILED'));
    }
    return false;
  }
  const forbidden = [];
  if (typeof appExecutablePath === 'string' && appExecutablePath.trim()) {
    forbidden.push(path.dirname(path.resolve(appExecutablePath)));
  }
  if (typeof asarPath === 'string' && asarPath.trim()) {
    const resDir = path.dirname(path.resolve(asarPath));
    forbidden.push(resDir);
    const parent = path.dirname(resDir);
    if (parent && parent !== resDir) forbidden.push(parent);
  }
  let runtimeExec = null;
  if (typeof electronExecPath === 'string' && electronExecPath.trim()) {
    runtimeExec = electronExecPath.trim();
  } else if (
    typeof process !== 'undefined' &&
    process.versions &&
    process.versions.electron &&
    typeof process.execPath === 'string' &&
    process.execPath.trim()
  ) {
    runtimeExec = process.execPath.trim();
  }
  if (runtimeExec) {
    forbidden.push(path.dirname(path.resolve(runtimeExec)));
  }
  for (let i = 0; i < forbidden.length; i += 1) {
    if (isInsideDir(nodePath, forbidden[i])) return false;
  }
  return true;
}

function readHostCliMeta(hostDataDir, recordDiag = null) {
  if (typeof hostDataDir !== 'string' || !hostDataDir.trim() || isUnsafePlatformPath(hostDataDir)) return null;
  try {
    if (hasUnsafeAncestorDirectory(hostDataDir)) return null;
    const dirStat = lstatSafeNoFollow(hostDataDir);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
    const metaPath = path.join(hostDataDir, HOST_CLI_META_FILENAME);
    const readRes = readFileBoundedNoFollowSync(metaPath, { maxBytes: 256 * 1024, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') return null;
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_META_ERR', toClosedErrCode(err, 'ERR_HOST_CLI_META_READ_FAILED'));
    }
    return null;
  }
}

function sleepSyncBounded(ms) {
  const duration = Math.max(1, Math.min(50, Math.floor(ms)));
  try {
    const sab = new SharedArrayBuffer(4);
    const view = new Int32Array(sab);
    Atomics.wait(view, 0, 0, duration);
  } catch (_err) {
    const end = Date.now() + duration;
    while (Date.now() < end) {
      // Bounded fallback if SharedArrayBuffer is unavailable.
    }
  }
}

function isSafeRegularFile(filePath) {
  if (!filePath || isUnsafePlatformPath(filePath) || hasUnsafeAncestorDirectory(filePath)) {
    return false;
  }
  const st = lstatSafeNoFollow(filePath);
  return Boolean(st && !st.isSymbolicLink() && st.isFile());
}

function writeCancelFileSafe(cancelFilePath) {
  return writeAtomicUtf8FileSafe(cancelFilePath, 'CANCEL\n', {
    mode: 0o600,
    dirMode: null,
    tmpPrefix: 'reconcile-cancel',
    errPrefix: 'ERR_RECONCILE_CANCEL',
    throwOnError: false,
  });
}

function unlinkRegularFileSafe(filePath, recordDiag = null) {
  try {
    if (isSafeRegularFile(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (rmErr) {
    if ((!rmErr || rmErr.code !== 'ENOENT') && typeof recordDiag === 'function') {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'UPDATE_SURVIVAL_CLEANUP_ERR',
        rmErr && rmErr.code ? String(rmErr.code) : 'ERR_UNLINK_FAILED'
      );
    }
  }
}

/**
 * Waits until for ack file sync.
 *
 * @param {string} ackFilePath
 * @param {number} timeoutMs
 * @param {Function} [sleepFn]
 * @param {(() => boolean) | null} [isAbortedFn]
 * @returns {boolean}
 */
function waitForAckFileSync(ackFilePath, timeoutMs, sleepFn = sleepSyncBounded, isAbortedFn = null) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (typeof isAbortedFn === 'function' && isAbortedFn()) {
      return false;
    }
    try {
      const ackRead = readFileBoundedNoFollowSync(ackFilePath, { maxBytes: 16 * 1024, encoding: 'utf8' });
      if (ackRead.ok && typeof ackRead.text === 'string' && ackRead.text.startsWith('READY:')) {
        return true;
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') {
        return false;
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    sleepFn(Math.min(10, remaining));
  }
  return false;
}

function matchesUpdaterCacheKey(cacheKey, updaterModule) {
  if (typeof cacheKey !== 'string' || !cacheKey || typeof updaterModule !== 'string' || !updaterModule) {
    return false;
  }
  const caseInsensitive = isFilesystemCaseInsensitiveAtPath(cacheKey);
  const normKey = (caseInsensitive ? cacheKey.toLowerCase() : cacheKey).replace(/\\/g, '/');
  const normMod = (caseInsensitive ? updaterModule.toLowerCase() : updaterModule).replace(/\\/g, '/');
  if (normKey === normMod) return true;
  const marker = `/node_modules/${normMod}`;
  return normKey.includes(`${marker}/`) || normKey.endsWith(marker) || normKey.endsWith(`${marker}.js`);
}

/**
 * Creates and returns a configured update survival hook instance.
 *
 * @param {{ updateSurvival?: unknown | null, hostDataDir?: unknown | null, platform?: unknown, moduleApi?: unknown, spawnFn?: unknown, sleepSyncFn?: unknown, recordDiag?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function createUpdateSurvivalHook({
  updateSurvival = null,
  hostDataDir = null,
  platform = undefined,
  moduleApi = Module,
  spawnFn = spawn,
  sleepSyncFn = sleepSyncBounded,
  recordDiag = () => {},
} = {}) {
  let config = null;
  try {
    config = assertValidUpdateSurvivalConfig(updateSurvival);
  } catch (err) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_CONFIG_REJECTED', toClosedErrCode(err, 'ERR_UPDATE_SURVIVAL_CONFIG_INVALID'));
    config = null;
  }

  let installed = false;
  let origLoad = null;
  let hookLoad = null;
  let hookActive = false;
  let wrappedTargets = [];
  let lastHandoff = null;

  function resolveHandoffMeta() {
    if (typeof hostDataDir !== 'string' || !hostDataDir.trim() || isUnsafePlatformPath(hostDataDir)) {
      return { ok: false, reason: 'ERR_HOST_CLI_META_MISSING' };
    }
    const meta = readHostCliMeta(hostDataDir, recordDiag);
    if (!meta || typeof meta !== 'object') return { ok: false, reason: 'ERR_HOST_CLI_META_MISSING' };
    const ownCliEntry = Object.hasOwn(meta, 'cliEntryPath') ? meta.cliEntryPath : '';
    const cliEntryPath = typeof ownCliEntry === 'string' ? ownCliEntry.trim() : '';
    if (!cliEntryPath || isUnsafePlatformPath(cliEntryPath) || !path.isAbsolute(cliEntryPath)) {
      return { ok: false, reason: 'ERR_CLI_ENTRY_MISSING' };
    }
    try {
      if (hasUnsafeAncestorDirectory(cliEntryPath)) {
        return { ok: false, reason: 'ERR_CLI_ENTRY_NOT_FOUND' };
      }
      const cliStat = lstatSafeNoFollow(cliEntryPath);
      if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile()) {
        return { ok: false, reason: 'ERR_CLI_ENTRY_NOT_FOUND' };
      }
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_CLI_STAT_ERR', toClosedErrCode(err, 'ERR_CLI_ENTRY_NOT_FOUND'));
      return { ok: false, reason: 'ERR_CLI_ENTRY_NOT_FOUND' };
    }

    const ownAppExec = Object.hasOwn(meta, 'appExecutablePath') ? meta.appExecutablePath : null;
    const ownAsar = Object.hasOwn(meta, 'asarPath') ? meta.asarPath : null;
    const appExecutablePath = typeof ownAppExec === 'string' ? ownAppExec : null;
    const asarPath = typeof ownAsar === 'string' ? ownAsar : null;
    const candidates = [];
    if (hostDataDir) {
      for (const binName of resolveCandidateNodeBinaryNames()) {
        candidates.push(path.join(hostDataDir, 'bin', binName));
      }
    }
    const ownNodeExec = Object.hasOwn(meta, 'nodeExecPath') ? meta.nodeExecPath : null;
    if (typeof ownNodeExec === 'string' && ownNodeExec.trim()) {
      candidates.push(ownNodeExec.trim());
    }

    let externalNode = null;
    for (let i = 0; i < candidates.length; i += 1) {
      if (isValidExternalNodeBinary(candidates[i], { appExecutablePath, asarPath, recordDiag })) {
        const resolved = safeRealpath(candidates[i], recordDiag);
        if (!isUnsafePlatformPath(resolved)) {
          externalNode = resolved;
          break;
        }
      }
    }
    if (!externalNode) {
      return { ok: false, reason: 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR' };
    }

    const ownSha = Object.hasOwn(meta, 'lastPatchedAsarSha256') ? meta.lastPatchedAsarSha256 : '';
    const rawSha = typeof ownSha === 'string' ? ownSha.trim().toLowerCase() : '';
    const prevAsarSha = rawSha && SHA256_HEX_RE.test(rawSha) ? rawSha : null;
    return {
      ok: true,
      nodeExecPath: externalNode,
      cliEntryPath,
      prevAsarSha,
    };
  }

  function trySpawnHandoffHelper() {
    const resolved = resolveHandoffMeta();
    if (!resolved.ok) {
      lastHandoff = { ok: false, failOpen: true, reason: resolved.reason };
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_FAIL_OPEN', resolved.reason);
      return false;
    }

    const ackFilePath = path.join(
      os.tmpdir(),
      `addon-host-reconcile-ack-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`
    );

    const args = [
      resolved.cliEntryPath,
      '--reconcile',
      '--handoff',
      '--parent-pid',
      String(process.pid),
      '--relaunch',
      '--ack-file',
      ackFilePath,
      '--wait-timeout',
      String(config.waitTimeoutMs),
    ];
    if (resolved.prevAsarSha && SHA256_HEX_RE.test(resolved.prevAsarSha)) {
      args.push('--prev-bundle-sha', resolved.prevAsarSha);
    }

    const cancelFilePath = `${ackFilePath}.cancel`;

    try {
      const child = spawnFn(resolved.nodeExecPath, args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
        env: sanitizeChildSpawnEnv(process.env),
      });
      let spawnErr = null;
      if (child && typeof child.on === 'function') {
        child.on('error', (err) => {
          spawnErr = err || new Error('SPAWN_ERROR');
        });
      }
      if (child && typeof child.unref === 'function') {
        child.unref();
      }
      const acked = waitForAckFileSync(ackFilePath, config.ackTimeoutMs, sleepSyncFn, () => Boolean(spawnErr));

      if (spawnErr) {
        unlinkRegularFileSafe(cancelFilePath, recordDiag);
        unlinkRegularFileSafe(ackFilePath, recordDiag);
        const closedCode = toClosedErrCode(spawnErr, 'ERR_RECONCILE_SPAWN_FAILED');
        lastHandoff = {
          ok: false,
          failOpen: true,
          reason: closedCode === 'ERR_RECONCILE_SPAWN_FAILED' ? closedCode : `ERR_RECONCILE_SPAWN_FAILED:${closedCode}`,
        };
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_SPAWN_FAIL_OPEN', closedCode);
        return false;
      }

      if (!acked) {
        // Explicit cancel handshake before fail-open so a slow helper NEVER races NSIS or double-relaunches.
        writeCancelFileSafe(cancelFilePath);
        if (child && typeof child.once === 'function') {
          child.once('exit', () => {
            unlinkRegularFileSafe(cancelFilePath, recordDiag);
          });
        }
        let childExitedImmediately = false;
        try {
          if (child && typeof child.kill === 'function') {
            child.kill();
            if (child.exitCode !== null && child.exitCode !== undefined) {
              childExitedImmediately = true;
            }
          }
        } catch (killErr) {
          if (killErr && killErr.code === 'ESRCH') {
            childExitedImmediately = true;
          } else {
            recordDiag(
              DIAGNOSTIC_LOG_LEVELS.WARN,
              'UPDATE_SURVIVAL_KILL_ERR',
              killErr && killErr.code ? String(killErr.code) : 'ERR_KILL_FAILED'
            );
          }
        }
        if (
          childExitedImmediately ||
          (child &&
            ((child.exitCode !== null && child.exitCode !== undefined) ||
              (child.signalCode !== null && child.signalCode !== undefined)))
        ) {
          unlinkRegularFileSafe(cancelFilePath, recordDiag);
        }
        unlinkRegularFileSafe(ackFilePath, recordDiag);
        lastHandoff = { ok: false, failOpen: true, reason: 'ERR_RECONCILE_ACK_TIMEOUT' };
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_ACK_TIMEOUT_FAIL_OPEN', `timeoutMs=${config.ackTimeoutMs}`);
        return false;
      }

      unlinkRegularFileSafe(ackFilePath, recordDiag);

      lastHandoff = {
        ok: true,
        failOpen: false,
        reason: 'ACK_RECEIVED',
        helperPid: child && child.pid ? child.pid : null,
      };
      recordDiag(DIAGNOSTIC_LOG_LEVELS.INFO, 'UPDATE_SURVIVAL_HANDOFF_ARMED', `helperPid=${lastHandoff.helperPid || 'unknown'}`);
      return true;
    } catch (err) {
      unlinkRegularFileSafe(cancelFilePath, recordDiag);
      unlinkRegularFileSafe(ackFilePath, recordDiag);
      const closedCode = toClosedErrCode(err, 'ERR_RECONCILE_SPAWN_FAILED');
      lastHandoff = {
        ok: false,
        failOpen: true,
        reason: closedCode === 'ERR_RECONCILE_SPAWN_FAILED' ? closedCode : `ERR_RECONCILE_SPAWN_FAILED:${closedCode}`,
      };
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_SPAWN_FAIL_OPEN', closedCode);
      return false;
    }
  }

  function wrapUpdaterExport(exported) {
    if (!exported || typeof exported !== 'object') return;
    const targetObj =
      exported.autoUpdater && typeof exported.autoUpdater === 'object' ? exported.autoUpdater : exported;
    const methodName = config.method;
    const origFn = targetObj[methodName];
    if (typeof origFn !== 'function' || origFn[WRAPPED_FN_SYMBOL]) {
      return;
    }

    const wrapped = function updateSurvivalWrappedMethod(...args) {
      const isForceRunAfter = args[1];
      // Only intercept when upstream intends immediate force-run-after relaunch.
      if (isForceRunAfter === true) {
        const armed = trySpawnHandoffHelper();
        if (armed) {
          args[1] = false;
          return origFn.apply(this, args);
        }
      }
      // Fail-open verbatim: preserve exact upstream arguments.
      return origFn.apply(this, args);
    };
    wrapped[WRAPPED_FN_SYMBOL] = true;

    try {
      targetObj[methodName] = wrapped;
      wrappedTargets.push({ targetObj, methodName, origFn, wrapped });
    } catch (assignErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SURVIVAL_WRAP_SKIPPED', toClosedErrCode(assignErr, 'ERR_UPDATER_TARGET_READONLY'));
    }
  }

  function isEnabledForCurrentPlatform() {
    if (!config) return false;
    if (typeof config.isEnabledForPlatform === 'function') {
      return Boolean(platform === undefined ? config.isEnabledForPlatform() : config.isEnabledForPlatform(platform));
    }
    return typeof platform === 'string' && config.platforms.includes(platform);
  }

  function install() {
    if (installed) return true;
    if (!isEnabledForCurrentPlatform()) {
      return false;
    }
    if (!moduleApi || typeof moduleApi._load !== 'function') {
      return false;
    }

    origLoad = moduleApi._load;
    hookActive = true;
    hookLoad = function updateSurvivalModuleLoad(...args) {
      const res = origLoad.apply(this, args);
      if (hookActive && args[0] === config.updaterModule) {
        try {
          wrapUpdaterExport(res);
        } catch (wrapErr) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'UPDATE_SURVIVAL_WRAP_FAILED',
            wrapErr && wrapErr.code ? String(wrapErr.code) : 'ERR_WRAP_FAILED'
          );
        }
      }
      return res;
    };
    moduleApi._load = hookLoad;

    // Also wrap already-cached updater modules loaded before initMain() ran.
    if (moduleApi._cache && typeof moduleApi._cache === 'object') {
      const cacheKeys = Object.keys(moduleApi._cache);
      for (let i = 0; i < cacheKeys.length; i += 1) {
        const key = cacheKeys[i];
        if (!matchesUpdaterCacheKey(key, config.updaterModule)) continue;
        try {
          const cachedMod = moduleApi._cache[key];
          if (cachedMod && cachedMod.exports) {
            wrapUpdaterExport(cachedMod.exports);
          }
        } catch (cacheWrapErr) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'UPDATE_SURVIVAL_WRAP_FAILED',
            cacheWrapErr && cacheWrapErr.code ? String(cacheWrapErr.code) : 'ERR_CACHE_WRAP_FAILED'
          );
        }
      }
    }

    installed = true;
    recordDiag(DIAGNOSTIC_LOG_LEVELS.INFO, 'UPDATE_SURVIVAL_HOOK_INSTALLED', `module=${config.updaterModule} method=${config.method}`);
    return true;
  }

  function dispose() {
    hookActive = false;
    if (installed && moduleApi && origLoad && moduleApi._load === hookLoad) {
      moduleApi._load = origLoad;
    }
    for (let i = 0; i < wrappedTargets.length; i += 1) {
      const entry = wrappedTargets[i];
      try {
        if (entry.targetObj[entry.methodName] === entry.wrapped) {
          entry.targetObj[entry.methodName] = entry.origFn;
        }
      } catch (err) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'UPDATE_SURVIVAL_DISPOSE_ERR',
          err && err.code ? String(err.code) : 'ERR_RESTORE_FAILED'
        );
      }
    }
    wrappedTargets = [];
    origLoad = null;
    hookLoad = null;
    installed = false;
  }

  function getStatus() {
    return {
      configured: Boolean(config),
      installed,
      platform: typeof platform === 'string' ? platform : null,
      enabledForPlatform: isEnabledForCurrentPlatform(),
      updaterModule: config ? config.updaterModule : null,
      method: config ? config.method : null,
      ackTimeoutMs: config ? config.ackTimeoutMs : null,
      lastHandoff,
    };
  }

  return Object.freeze({
    install,
    dispose,
    getStatus,
    trySpawnHandoffHelper,
  });
}

module.exports = {
  HOST_CLI_META_FILENAME,
  isValidExternalNodeBinary,
  waitForAckFileSync,
  createUpdateSurvivalHook,
};
