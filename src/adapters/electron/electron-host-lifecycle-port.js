'use strict';

/**
 * Electron implementation of `HostLifecyclePort` (ISP / DIP / SRP).
 *
 * - Uses internal `AsarPatchTransport` (the ONLY production boot transport for packaged apps).
 * - Immutable content-addressed runtime staging (`${RUNTIME_DIR}/${buildSha8}/`) +
 *   single-file atomic swap of `addon-host-loader.js` shim (`writeAtomicSync`).
 * - Full compensation rollback on ASAR failure (restores prior shim + removes staged immutable dir).
 * - Default `strictTrustPolicy = true`.
 */

const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../../../package.json');
const {
  assertValidElectronHostProfile,
  assertValidResolvedElectronPaths,
  ELECTRON_REQUIRED_PATH_KEYS,
} = require('./electron-host-profile-port');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  writeAtomicSync,
} = require('../fs-lock-atomic');
const { createAsarPatchTransport } = require('./asar-patch-transport');
const { ASAR_PATCH_STATUSES } = require('./asar-patcher');
const { buildHostLoaderScriptSource } = require('./host-loader-builder');
const {
  resolveExternalNodeExecutable,
  reconcileElectronHost,
  runDetachedHandoffReconcile,
  launchHostWithReconcile,
} = require('./update-reconciler');
const { createUpdateManager } = require('../../runtime/main/update-manager');
const { verifyDistRuntimeTreeIntegrity } = require('../../runtime/main/host-self-updater');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  readFileBoundedNoFollowSync,
} = require('../fs-safety');
const { BOUNDED_READ_FAILURE_KINDS } = require('../../core/domain-enums');
const { parseSafeJson } = require('../../runtime/shared/safe-json');

const DIST_RUNTIME_DIR = path.resolve(__dirname, '..', '..', '..', 'dist', 'runtime');
const DEFAULT_CLI_ENTRY_PATH = path.resolve(__dirname, '..', '..', '..', 'bin', 'addon-host.js');
const HOST_CLI_META_FILENAME = 'host-cli.json';
const REQUIRED_RUNTIME_FILES = Object.freeze([
  'build-manifest.json',
  'main/init-main.js',
  'preload/preload-bridge.cjs',
  'renderer/kernel-bundle.cjs',
]);

function writeHostCliMetaIfAvailable(hostDataDir, cliEntryPath, paths = null, asarResult = null) {
  if (!hostDataDir || typeof hostDataDir !== 'string' || !cliEntryPath || typeof cliEntryPath !== 'string') {
    return { ok: false, path: null, warning: 'HOST_CLI_META_PATH_MISSING' };
  }
  try {
    const resolvedCli = path.resolve(cliEntryPath);
    if (isUnsafePlatformPath(resolvedCli) || hasUnsafeAncestorDirectory(resolvedCli)) {
      return { ok: false, path: null, warning: 'HOST_CLI_META_CLI_MISSING_OR_UNSAFE' };
    }
    const cliStat = lstatSafeNoFollow(resolvedCli, fs, { bigint: true });
    if (!cliStat || cliStat.isSymbolicLink() || !cliStat.isFile() || statNlinkExceedsOne(cliStat)) {
      return { ok: false, path: null, warning: 'HOST_CLI_META_CLI_MISSING_OR_UNSAFE' };
    }
    const metaPath = path.join(hostDataDir, HOST_CLI_META_FILENAME);
    if (isUnsafePlatformPath(metaPath) || hasUnsafeAncestorDirectory(metaPath)) {
      return { ok: false, path: null, warning: 'HOST_CLI_META_TARGET_UNSAFE' };
    }
    const metaStat = lstatSafeNoFollow(metaPath, fs, { bigint: true });
    if (metaStat && (metaStat.isSymbolicLink() || !metaStat.isFile() || statNlinkExceedsOne(metaStat))) {
      return { ok: false, path: null, warning: 'HOST_CLI_META_TARGET_UNSAFE' };
    }
    const appExecutablePath = paths && typeof paths.APP_EXECUTABLE_PATH === 'string' ? paths.APP_EXECUTABLE_PATH : null;
    const asarPath = paths && typeof paths.ASAR_PATH === 'string' ? paths.ASAR_PATH : null;
    const nodeResolved = resolveExternalNodeExecutable({
      hostDataDir,
      appExecutablePath,
      asarPath,
    });
    const lastPatchedAsarSha256 =
      asarResult && typeof asarResult.sha256 === 'string' && asarResult.sha256 ? asarResult.sha256 : null;
    const payload =
      JSON.stringify(
        {
          schemaVersion: 2,
          cliEntryPath: resolvedCli,
          nodeExecPath: nodeResolved.ok ? nodeResolved.nodePath : null,
          nodeExecSource: nodeResolved.ok ? nodeResolved.source : null,
          appExecutablePath,
          asarPath,
          reconcileStatePath: paths && paths.RECONCILE_STATE_PATH ? paths.RECONCILE_STATE_PATH : null,
          lastPatchedAsarSha256,
          updatedAt: new Date().toISOString(),
        },
        null,
        2
      ) + '\n';
    writeAtomicSync(metaPath, payload);
    return { ok: true, path: metaPath, warning: null };
  } catch (err) {
    const code = err && typeof err.code === 'string' && err.code ? err.code : 'ERR_WRITE_FAILED';
    return { ok: false, path: null, warning: `HOST_CLI_META_WRITE_FAILED:${code}` };
  }
}

const MAX_STAGE_FILE_BYTES = 16 * 1024 * 1024;

function assertSafeDirPathNoFollow(dirPath, { mustExist = false } = {}) {
  if (!dirPath || typeof dirPath !== 'string' || isUnsafePlatformPath(dirPath) || hasUnsafeAncestorDirectory(dirPath)) {
    throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
  }
  const st = lstatSafeNoFollow(dirPath);
  if (!st) {
    if (mustExist) throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
  }
}

function copySingleFileNoFollow(srcFile, dstFile) {
  const readRes = readFileBoundedNoFollowSync(srcFile, { maxBytes: MAX_STAGE_FILE_BYTES });
  if (!readRes.ok || !readRes.buffer) {
    throw new Error(`ERR_RUNTIME_STAGE_READ_${readRes.kind || 'FAILED'}`);
  }
  if (lstatSafeNoFollow(dstFile)) {
    throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
  }
  fs.writeFileSync(dstFile, readRes.buffer, { flag: 'wx' });
}

function copyDirRecursive(srcDir, dstDir) {
  assertSafeDirPathNoFollow(srcDir, { mustExist: true });
  assertSafeDirPathNoFollow(dstDir, { mustExist: false });
  fs.mkdirSync(dstDir, { recursive: true });
  assertSafeDirPathNoFollow(dstDir, { mustExist: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (isUnsafePlatformPath(s) || isUnsafePlatformPath(d)) {
      throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
    }
    const srcStat = lstatSafeNoFollow(s);
    if (!srcStat || srcStat.isSymbolicLink()) {
      throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
    }
    if (srcStat.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (srcStat.isFile()) {
      copySingleFileNoFollow(s, d);
    }
  }
}

/**
 * Reads and validates `build-manifest.json` from a staged or built runtime directory without following symlinks or hardlinks.
 *
 * @param {string} [distRuntimeDir=DIST_RUNTIME_DIR]
 * @returns {{ distRuntimeDir: string, buildSha8: string, manifest: Record<string, unknown> } | null}
 */
function readDistRuntimeBuildInfo(distRuntimeDir = DIST_RUNTIME_DIR) {
  const manifestPath = path.join(distRuntimeDir, 'build-manifest.json');
  try {
    const readRes = readFileBoundedNoFollowSync(manifestPath, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') {
      return null;
    }
    const data = parseSafeJson(readRes.text);
    if (data && typeof data.buildSha8 === 'string' && /^[a-f0-9]{8}$/.test(data.buildSha8)) {
      return { distRuntimeDir, buildSha8: data.buildSha8, manifest: data };
    }
  } catch (_err) {
    return null;
  }
  return null;
}

function verifyStagedRuntimeIntegrity(runtimeDir, expectedBuildSha8 = null) {
  if (!runtimeDir || typeof runtimeDir !== 'string' || isUnsafePlatformPath(runtimeDir)) {
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_MISSING' };
  }
  try {
    if (hasUnsafeAncestorDirectory(runtimeDir)) {
      return { ok: false, reason: 'ERR_STAGED_RUNTIME_MISSING' };
    }
  } catch (_err) {
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_MISSING' };
  }
  let dirStat = null;
  try {
    dirStat = lstatSafeNoFollow(runtimeDir);
  } catch (_err) {
    dirStat = null;
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_MISSING' };
  }
  const info = readDistRuntimeBuildInfo(runtimeDir);
  if (!info) {
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_MANIFEST_INVALID' };
  }
  if (expectedBuildSha8 && info.buildSha8 !== expectedBuildSha8) {
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_SHA_MISMATCH', buildSha8: info.buildSha8 };
  }
  const treeRes = verifyDistRuntimeTreeIntegrity(runtimeDir);
  if (!treeRes.ok) {
    if (treeRes.reason && treeRes.reason.startsWith('ERR_RUNTIME_FILE_MISSING:')) {
      return { ok: false, reason: `ERR_STAGED_RUNTIME_FILE_MISSING:${treeRes.reason.slice('ERR_RUNTIME_FILE_MISSING:'.length)}` };
    }
    if (treeRes.reason === 'ERR_RUNTIME_BUILD_MANIFEST_INVALID') {
      return { ok: false, reason: 'ERR_STAGED_RUNTIME_MANIFEST_INVALID' };
    }
    if (treeRes.reason === 'ERR_RUNTIME_DIR_MISSING' || treeRes.reason === 'ERR_RUNTIME_DIR_UNSAFE_PATH') {
      return { ok: false, reason: 'ERR_STAGED_RUNTIME_MISSING' };
    }
    return { ok: false, reason: 'ERR_STAGED_RUNTIME_INTEGRITY_MISMATCH', file: treeRes.file };
  }
  return { ok: true, buildSha8: treeRes.buildSha8, runtimeDir };
}

function inspectInstalledLoader(loaderScriptPath, runtimeBaseDir) {
  const loaderRead = loaderScriptPath
    ? readFileBoundedNoFollowSync(loaderScriptPath, { maxBytes: 512 * 1024, encoding: 'utf8' })
    : { ok: false, kind: BOUNDED_READ_FAILURE_KINDS.ENOENT, text: null };
  if (!loaderRead.ok || typeof loaderRead.text !== 'string') {
    return {
      loaderScriptPresent: false,
      installedBuildSha8: null,
      stagedRuntimeDir: null,
      stagedRuntimePresent: false,
      stagedRuntimeReason:
        loaderRead.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT
          ? 'ERR_LOADER_SCRIPT_MISSING'
          : 'ERR_LOADER_SCRIPT_UNREADABLE',
    };
  }
  const src = loaderRead.text;
  const shaMatch =
    src.match(/["']?buildSha8["']?\s*:\s*["']([a-f0-9]{8})["']/) || src.match(/,\s*build\s+([a-f0-9]{8})\)/);
  const installedBuildSha8 = shaMatch ? shaMatch[1] : null;
  const loaderDir = path.dirname(loaderScriptPath);
  let stagedRuntimeDir = null;
  const relMatch = src.match(
    /(?:const|,)\s+RUNTIME_DIR\s*=\s*(?:require\(\s*['"](?:node:)?path['"]\s*\)|path)\.resolve\(\s*__dirname\s*,\s*(?:"([^"]+)"|'([^']+)')\s*\)/
  );
  if (relMatch) {
    let rawRel = relMatch[1] !== undefined ? relMatch[1] : relMatch[2];
    if (relMatch[1] !== undefined) {
      try {
        const parsedRel = parseSafeJson(`"${relMatch[1]}"`);
        if (typeof parsedRel === 'string') rawRel = parsedRel;
      } catch (_relParseErr) {
        rawRel = relMatch[1];
      }
    }
    stagedRuntimeDir = path.resolve(loaderDir, rawRel);
  } else {
    const absMatch = src.match(/(?:const|,)\s+RUNTIME_DIR\s*=\s*(?:"([^"]+)"|'([^']+)')/);
    if (absMatch) {
      if (absMatch[1] !== undefined) {
        try {
          const parsedAbs = parseSafeJson(`"${absMatch[1]}"`);
          stagedRuntimeDir = typeof parsedAbs === 'string' ? parsedAbs : absMatch[1];
        } catch (_e) {
          stagedRuntimeDir = absMatch[1];
        }
      } else {
        stagedRuntimeDir = absMatch[2].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
      }
    } else if (installedBuildSha8 && runtimeBaseDir) {
      stagedRuntimeDir = path.join(runtimeBaseDir, installedBuildSha8);
    }
  }
  const integrity = verifyStagedRuntimeIntegrity(stagedRuntimeDir, installedBuildSha8);
  return {
    loaderScriptPresent: true,
    installedBuildSha8: installedBuildSha8 || integrity.buildSha8 || null,
    stagedRuntimeDir,
    stagedRuntimePresent: integrity.ok,
    stagedRuntimeReason: integrity.ok ? null : integrity.reason,
  };
}

/**
 * Resolves electron paths.
 *
 * @param {Record<string, unknown>} profile
 * @param {NodeJS.ProcessEnv} [env]
 * @param {unknown} [pathOverrides]
 * @returns {Record<string, unknown>}
 */
function resolveElectronPaths(profile, env = process.env, pathOverrides = null) {
  const activeProfile = assertValidElectronHostProfile(profile);
  const base = activeProfile.resolvePaths(env);
  const overrides = pathOverrides && typeof pathOverrides === 'object' ? pathOverrides : {};
  const resolved = { ...(base && typeof base === 'object' ? base : {}), ...overrides };

  const addonsDirOverridden =
    typeof overrides.ADDONS_DIR === 'string' &&
    overrides.ADDONS_DIR.trim() !== '' &&
    (!base || overrides.ADDONS_DIR !== base.ADDONS_DIR);
  const lockExplicitlyOverridden =
    typeof overrides.ADDONS_LOCK_PATH === 'string' && overrides.ADDONS_LOCK_PATH.trim() !== '';

  if ((!resolved.ADDONS_LOCK_PATH || (addonsDirOverridden && !lockExplicitlyOverridden)) && resolved.ADDONS_DIR) {
    resolved.ADDONS_LOCK_PATH = path.join(path.dirname(resolved.ADDONS_DIR), 'addon-host-addons.lock');
  }

  const hostDataDir =
    resolved.HOST_DATA_DIR ||
    (resolved.LOADER_SCRIPT_PATH && path.dirname(resolved.LOADER_SCRIPT_PATH)) ||
    (resolved.ADDONS_DIR && path.dirname(resolved.ADDONS_DIR));
  if (hostDataDir) {
    if (!resolved.HOST_DATA_DIR) resolved.HOST_DATA_DIR = hostDataDir;
    if (!resolved.BACKUPS_DIR) resolved.BACKUPS_DIR = path.join(hostDataDir, 'backups');
    if (!resolved.TRUST_POLICY_PATH) resolved.TRUST_POLICY_PATH = path.join(hostDataDir, 'trust-policy.json');
    if (!resolved.RECONCILE_STATE_PATH) resolved.RECONCILE_STATE_PATH = path.join(hostDataDir, 'reconcile-state.json');
    if (!resolved.RUNTIME_DIR) resolved.RUNTIME_DIR = path.join(hostDataDir, 'runtime');
  }

  assertValidResolvedElectronPaths(resolved, ELECTRON_REQUIRED_PATH_KEYS);
  return { hostProfileId: activeProfile.id, activeProfile, paths: resolved };
}

/**
 * Creates and returns a configured electron host lifecycle port instance.
 *
 * @param {{ transport?: unknown | null, distRuntimeDir?: unknown, cliEntryPath?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function createElectronHostLifecyclePort({
  transport = null,
  distRuntimeDir = DIST_RUNTIME_DIR,
  cliEntryPath = DEFAULT_CLI_ENTRY_PATH,
} = {}) {
  const activeTransport = transport || createAsarPatchTransport();

  function stageAndApply(
    ctx,
    mode,
    {
      refreshOrig = false,
      hostVersion = pkg.version,
      strictTrustPolicy = true,
      mainHookTimeoutMs = 5000,
      rendererExecTimeoutMs = 10000,
    } = {}
  ) {
    const { activeProfile, paths } = ctx;
    const lockRes = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
    if (!lockRes.ok) {
      return {
        ok: false,
        status: ASAR_PATCH_STATUSES.FAILED,
        phase: 'LOADER_LOCK_FAILED',
        reason: lockRes.code,
        error: lockRes.error,
        loaderScriptPath: paths.LOADER_SCRIPT_PATH,
      };
    }

    let prevLoaderStat;
    try {
      prevLoaderStat = lstatSafeNoFollow(paths.LOADER_SCRIPT_PATH);
    } catch (statErr) {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, lockRes.token);
      return {
        ok: false,
        status: ASAR_PATCH_STATUSES.FAILED,
        phase: 'LOADER_STAGE_FAILED',
        reason: (statErr && statErr.code) || 'ERR_LOADER_STAGE_FAILED',
        error: statErr ? statErr.message : String(statErr),
        loaderScriptPath: paths.LOADER_SCRIPT_PATH,
      };
    }
    if (prevLoaderStat && (prevLoaderStat.isSymbolicLink() || !prevLoaderStat.isFile())) {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, lockRes.token);
      return {
        ok: false,
        status: ASAR_PATCH_STATUSES.FAILED,
        phase: 'LOADER_UNSAFE_SYMLINK',
        reason: 'ERR_LOADER_SYMLINK_FORBIDDEN',
        loaderScriptPath: paths.LOADER_SCRIPT_PATH,
      };
    }
    const hadPrevLoader = Boolean(prevLoaderStat);
    let prevLoaderContent = null;
    let loaderStaged = false;
    let stagedRuntimeDir = null;
    let createdNewRuntimeDir = false;
    const stageCleanupWarnings = [];

    const compensateStaged = () => {
      let ok = true;
      if (loaderStaged) {
        try {
          if (hadPrevLoader && prevLoaderContent !== null) {
            writeAtomicSync(paths.LOADER_SCRIPT_PATH, prevLoaderContent);
          } else if (isUnsafePlatformPath(paths.LOADER_SCRIPT_PATH) || hasUnsafeAncestorDirectory(paths.LOADER_SCRIPT_PATH)) {
            ok = false;
          } else {
            const loaderSt = lstatSafeNoFollow(paths.LOADER_SCRIPT_PATH, fs, { bigint: true });
            if (loaderSt && !loaderSt.isSymbolicLink() && loaderSt.isFile() && !statNlinkExceedsOne(loaderSt)) {
              fs.unlinkSync(paths.LOADER_SCRIPT_PATH);
            } else if (loaderSt) {
              ok = false;
            }
          }
        } catch (_compErr) {
          ok = false;
        }
      }
      if (createdNewRuntimeDir && stagedRuntimeDir) {
        try {
          if (isUnsafePlatformPath(stagedRuntimeDir) || hasUnsafeAncestorDirectory(stagedRuntimeDir)) {
            ok = false;
          } else {
            const stagedSt = lstatSafeNoFollow(stagedRuntimeDir);
            if (stagedSt && !stagedSt.isSymbolicLink() && stagedSt.isDirectory()) {
              fs.rmSync(stagedRuntimeDir, { recursive: true, force: true });
            } else if (stagedSt) {
              ok = false;
            }
          }
        } catch (_rmErr) {
          ok = false;
        }
      }
      return ok;
    };

    try {
      if (hadPrevLoader) {
        const prevRead = readFileBoundedNoFollowSync(paths.LOADER_SCRIPT_PATH, { maxBytes: 512 * 1024, encoding: 'utf8' });
        if (!prevRead.ok || typeof prevRead.text !== 'string') {
          return {
            ok: false,
            status: ASAR_PATCH_STATUSES.FAILED,
            phase: 'LOADER_PRECHECK',
            reason: 'ERR_LOADER_SCRIPT_UNREADABLE',
            error: `Refusing to read unsafe or hardlinked loader script: ${paths.LOADER_SCRIPT_PATH}`,
            loaderScriptPath: paths.LOADER_SCRIPT_PATH,
          };
        }
        prevLoaderContent = prevRead.text;
      }

      // Fail closed when dist/runtime build-manifest.json or required files are missing (never embed 'dev' repo path)
      const buildInfo = readDistRuntimeBuildInfo(distRuntimeDir);
      const sourceIntegrity = buildInfo
        ? verifyStagedRuntimeIntegrity(buildInfo.distRuntimeDir, buildInfo.buildSha8)
        : { ok: false, reason: 'ERR_DIST_RUNTIME_MISSING' };
      if (!buildInfo || !sourceIntegrity.ok) {
        return {
          ok: false,
          status: ASAR_PATCH_STATUSES.FAILED,
          phase: 'DIST_RUNTIME_MISSING',
          reason: 'ERR_DIST_RUNTIME_MISSING',
          error: `Missing or invalid dist/runtime bundle in ${distRuntimeDir} (${sourceIntegrity.reason})`,
          loaderScriptPath: paths.LOADER_SCRIPT_PATH,
        };
      }

      const buildSha8 = buildInfo.buildSha8;
      let runtimeEntryDir = buildInfo.distRuntimeDir;

      if (paths.RUNTIME_DIR) {
        try {
          assertSafeDirPathNoFollow(paths.RUNTIME_DIR, { mustExist: false });
        } catch (stagePathErr) {
          return {
            ok: false,
            status: ASAR_PATCH_STATUSES.FAILED,
            phase: 'RUNTIME_STAGE_FAILED',
            reason: 'ERR_RUNTIME_STAGE_FAILED',
            error: stagePathErr && stagePathErr.message ? stagePathErr.message : String(stagePathErr),
            loaderScriptPath: paths.LOADER_SCRIPT_PATH,
          };
        }
        stagedRuntimeDir = path.join(paths.RUNTIME_DIR, buildSha8);
        const existingCheck = verifyStagedRuntimeIntegrity(stagedRuntimeDir, buildSha8);
        if (!existingCheck.ok) {
          const tmpStage = `${stagedRuntimeDir}.tmp-${process.pid}-${Date.now()}`;
          let displacedCorruptDir = null;
          try {
            copyDirRecursive(buildInfo.distRuntimeDir, tmpStage);
            assertSafeDirPathNoFollow(paths.RUNTIME_DIR, { mustExist: true });
            const existingStaged = lstatSafeNoFollow(stagedRuntimeDir);
            if (existingStaged) {
              if (existingStaged.isSymbolicLink()) {
                throw new Error('ERR_RUNTIME_STAGE_UNSAFE_PATH');
              }
              displacedCorruptDir = `${stagedRuntimeDir}.corrupt-${process.pid}-${Date.now()}`;
              fs.renameSync(stagedRuntimeDir, displacedCorruptDir);
            }
            fs.renameSync(tmpStage, stagedRuntimeDir);
            createdNewRuntimeDir = true;
            if (displacedCorruptDir) {
              try {
                fs.rmSync(displacedCorruptDir, { recursive: true, force: true });
              } catch (rmOld) {
                if (!rmOld || rmOld.code !== 'ENOENT') {
                  stageCleanupWarnings.push(rmOld && rmOld.code ? `REMOVE_CORRUPT:${rmOld.code}` : 'REMOVE_CORRUPT_FAILED');
                }
              }
            }
          } catch (stageErr) {
            try {
              fs.rmSync(tmpStage, { recursive: true, force: true });
            } catch (tmpRmErr) {
              if (!tmpRmErr || tmpRmErr.code !== 'ENOENT') {
                stageCleanupWarnings.push(tmpRmErr && tmpRmErr.code ? `REMOVE_TMP:${tmpRmErr.code}` : 'REMOVE_TMP_FAILED');
              }
            }
            let rollbackFailed = false;
            if (displacedCorruptDir && lstatSafeNoFollow(displacedCorruptDir) && !lstatSafeNoFollow(stagedRuntimeDir)) {
              try {
                fs.renameSync(displacedCorruptDir, stagedRuntimeDir);
              } catch (restoreErr) {
                rollbackFailed = true;
                stageCleanupWarnings.push(restoreErr && restoreErr.code ? `RESTORE_BACKUP:${restoreErr.code}` : 'RESTORE_BACKUP_FAILED');
              }
            }
            return {
              ok: false,
              status: ASAR_PATCH_STATUSES.FAILED,
              phase: 'RUNTIME_STAGE_FAILED',
              reason: 'ERR_RUNTIME_STAGE_FAILED',
              error: stageErr && stageErr.message ? stageErr.message : String(stageErr),
              loaderScriptPath: paths.LOADER_SCRIPT_PATH,
              ...(rollbackFailed ? { rollbackFailed: true } : {}),
              ...(stageCleanupWarnings.length > 0 ? { cleanupWarnings: stageCleanupWarnings } : {}),
            };
          }
        }
        runtimeEntryDir = stagedRuntimeDir;
      }

      try {
        writeAtomicSync(
          paths.LOADER_SCRIPT_PATH,
          buildHostLoaderScriptSource(paths, activeProfile, {
            hostVersion,
            strictTrustPolicy,
            mainHookTimeoutMs,
            rendererExecTimeoutMs,
            runtimeEntryDir,
            buildSha8,
          })
        );
        loaderStaged = true;
      } catch (err) {
        const compensated = compensateStaged();
        return {
          ok: false,
          status: ASAR_PATCH_STATUSES.FAILED,
          phase: 'LOADER_STAGE_FAILED',
          reason: 'ERR_LOADER_WRITE_FAILED',
          compensated,
          error: err && err.message ? err.message : String(err),
          loaderScriptPath: paths.LOADER_SCRIPT_PATH,
        };
      }

      let asar;
      try {
        asar =
          mode === 'upgrade'
            ? activeTransport.upgrade(paths, activeProfile, { refreshOrig })
            : activeTransport.install(paths, activeProfile, { refreshOrig });
      } catch (err) {
        const compensated = compensateStaged();
        return {
          ok: false,
          status: ASAR_PATCH_STATUSES.FAILED,
          phase: 'ASAR_PATCH_THREW',
          compensated,
          error: err && err.message ? err.message : String(err),
          loaderScriptPath: paths.LOADER_SCRIPT_PATH,
        };
      }

      const asarOk =
        asar.status === ASAR_PATCH_STATUSES.INSTALLED ||
        asar.status === ASAR_PATCH_STATUSES.UPGRADED ||
        asar.status === ASAR_PATCH_STATUSES.ALREADY_INSTALLED ||
        asar.status === ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR;

      if (!asarOk) {
        const compensated = compensateStaged();
        return {
          ok: false,
          status: ASAR_PATCH_STATUSES.FAILED,
          phase: 'ASAR_PATCH_FAILED',
          compensated,
          loaderScriptPath: paths.LOADER_SCRIPT_PATH,
          asar,
        };
      }

      const cliMetaRes = writeHostCliMetaIfAvailable(paths.HOST_DATA_DIR, cliEntryPath, paths, asar);
      if (cliMetaRes && !cliMetaRes.ok && cliMetaRes.warning) {
        stageCleanupWarnings.push(cliMetaRes.warning);
      }

      let status = ASAR_PATCH_STATUSES.INSTALLED;
      if (asar.status === ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR) {
        status = ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR;
      } else if (asar.status === ASAR_PATCH_STATUSES.UPGRADED) {
        status = ASAR_PATCH_STATUSES.UPGRADED;
      }
      return {
        ok: true,
        status,
        phase: 'COMMITTED',
        buildSha8,
        runtimeEntryDir,
        loaderScriptPath: paths.LOADER_SCRIPT_PATH,
        asar,
        ...(stageCleanupWarnings.length > 0 ? { cleanupWarnings: stageCleanupWarnings } : {}),
      };
    } finally {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, lockRes.token);
    }
  }

  return Object.freeze({
    validateProfile(profile) {
      return assertValidElectronHostProfile(profile);
    },

    resolveContext(profile, env = process.env, pathOverrides = null) {
      return resolveElectronPaths(profile, env, pathOverrides);
    },

    getHostStatus(ctx) {
      const { activeProfile, paths } = ctx;
      const installed = activeTransport.isInstalled(paths, activeProfile);
      const buildInfo = readDistRuntimeBuildInfo(distRuntimeDir);
      const loaderInfo = inspectInstalledLoader(paths.LOADER_SCRIPT_PATH, paths.RUNTIME_DIR);
      return {
        installed,
        transport: activeTransport.id,
        patchMarker: activeProfile.patchMarker,
        buildSha8: loaderInfo.installedBuildSha8 || (buildInfo ? buildInfo.buildSha8 : null),
        installedBuildSha8: loaderInfo.installedBuildSha8,
        packageBuildSha8: buildInfo ? buildInfo.buildSha8 : null,
        loaderScriptPresent: loaderInfo.loaderScriptPresent,
        stagedRuntimePresent: loaderInfo.stagedRuntimePresent,
        addonsDir: paths.ADDONS_DIR,
      };
    },

    diagnoseHost(ctx) {
      const { activeProfile, paths } = ctx;
      const asarDiag = activeTransport.diagnose(paths, activeProfile);
      const buildInfo = readDistRuntimeBuildInfo(distRuntimeDir);
      const loaderInfo = inspectInstalledLoader(paths.LOADER_SCRIPT_PATH, paths.RUNTIME_DIR);
      const backupHealthy =
        !asarDiag.asarExists || !asarDiag.hostInstalled || Boolean(asarDiag.origBackupValid);
      const integrityHealthy =
        !asarDiag.origBuildMismatch && !asarDiag.patchedShaMismatch && !asarDiag.updatedUnpatched;
      const runtimeHealthy =
        !asarDiag.hostInstalled || (loaderInfo.loaderScriptPresent && loaderInfo.stagedRuntimePresent);
      return {
        ...asarDiag,
        transport: activeTransport.id,
        buildSha8: loaderInfo.installedBuildSha8 || (buildInfo ? buildInfo.buildSha8 : null),
        installedBuildSha8: loaderInfo.installedBuildSha8,
        packageBuildSha8: buildInfo ? buildInfo.buildSha8 : null,
        loaderScriptPresent: loaderInfo.loaderScriptPresent,
        stagedRuntimePresent: loaderInfo.stagedRuntimePresent,
        stagedRuntimeReason: loaderInfo.stagedRuntimeReason,
        healthy:
          !asarDiag.hasLegacyConflict &&
          !asarDiag.needsUpgrade &&
          backupHealthy &&
          integrityHealthy &&
          runtimeHealthy,
      };
    },

    installHost(ctx, opts = {}) {
      return stageAndApply(ctx, 'install', opts);
    },

    upgradeHost(ctx, opts = {}) {
      return stageAndApply(ctx, 'upgrade', opts);
    },

    async updateHost(
      ctx,
      {
        ref = null,
        allowDowngrade = false,
        hostVersion = pkg.version,
        trustedSourcesPath = null,
        trustedSourcesPolicy = null,
        httpsModule = null,
        fetchJson = null,
        fetchBuffer = null,
      } = {}
    ) {
      const { activeProfile, paths } = ctx;
      const lockRes = await acquireExclusiveLockDetailedAsync(paths.ADDONS_LOCK_PATH, 30000);
      if (!lockRes.ok) {
        return { ok: false, reason: lockRes.code, error: lockRes.error };
      }
      try {
        const hostDataDir =
          paths.HOST_DATA_DIR ||
          (paths.LOADER_SCRIPT_PATH ? path.dirname(path.resolve(paths.LOADER_SCRIPT_PATH)) : null);
        const mgr = createUpdateManager({
          hostVersion,
          hostDataDir,
          trustedSourcesPath,
          loaderScriptPath: paths.LOADER_SCRIPT_PATH,
          runtimeBaseDir: paths.RUNTIME_DIR || (hostDataDir ? path.join(hostDataDir, 'runtime') : null),
          addonsDir: paths.ADDONS_DIR,
          pluginsRootDir: paths.PLUGINS_ROOT_DIR,
          profile: activeProfile || {},
          trustedSourcesPolicy,
          httpsModule,
          fetchJson,
          fetchBuffer,
          disableScheduler: true,
        });
        return await mgr.applyHostUpdate({
          ref,
          allowDowngrade: Boolean(allowDowngrade),
        });
      } finally {
        await releaseExclusiveLockAsync(paths.ADDONS_LOCK_PATH, lockRes.token);
      }
    },

    rollbackHost(ctx, { force = false } = {}) {
      const { activeProfile, paths } = ctx;
      const out = activeTransport.rollback(paths, activeProfile, { force: Boolean(force) });
      const ok =
        out.status === ASAR_PATCH_STATUSES.ROLLED_BACK ||
        out.status === ASAR_PATCH_STATUSES.ALREADY_UNPATCHED ||
        out.status === ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR;
      return { ok, ...out };
    },

    reconcileHost(ctx, opts = {}) {
      if (opts && opts.handoff) {
        return runDetachedHandoffReconcile(ctx, this, opts);
      }
      return reconcileElectronHost(ctx, this, opts);
    },

    launchHost(ctx, opts = {}) {
      return launchHostWithReconcile(ctx, this, opts);
    },
  });
}

module.exports = {
  DIST_RUNTIME_DIR,
  readDistRuntimeBuildInfo,
  resolveElectronPaths,
  createElectronHostLifecyclePort,
};
