'use strict';

/**
 * Unified Host & Plugin Update Manager (Extenra v3.7.0).
 *
 * - Zero external dependencies (Node built-ins + Extenra core/runtime modules).
 * - Strictly vendor-neutral (SOLID #0).
 * - Manages `plugin-sources.json` (source pinning) & `update-state.json` (cached state).
 * - Enforces `trusted-sources.json` verification on all host & plugin checks/applies.
 * - Exposes self-scoped `getPluginSelfUpdateStatus`, `checkPluginSelfUpdate` (rate-limited),
 *   and `requestPluginSelfUpdate` for `AddonContextV3.updates`.
 * - Runs a non-blocking, disposable background update scheduler.
 */

const fs = require('node:fs');
const path = require('node:path');
const { validatePluginId, compareSemver } = require('../../core/manifest-validator');
const { normalizeSafeReasonCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  UPDATE_CHANNELS,
  UPDATE_TARGETS,
  UPDATE_BIND_SOURCES,
  TRUST_LEVELS,
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  LOCK_ERROR_CODES,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const { parseSafeJson } = require('../shared/safe-json');
const {
  DEFAULT_TRUSTED_SOURCES_FILENAME,
  loadTrustedSourcesPolicy,
  loadTrustedSourcesPolicyAsync,
  updateTrustedSourcesPolicy,
  updateTrustedSourcesPolicyAsync,
  normalizeTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
} = require('./trusted-asset-verifier');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
} = require('./fs-safety');
const { withExclusiveFileLockSync, withExclusiveFileLockAsync } = require('../../adapters/fs-lock-atomic');
const {
  parseGitHubRepoUrl,
  createGitHubFetchers,
  installAddonFromGitHub,
} = require('./github-addon-installer');
const {
  normalizeTagToSemver,
  checkHostUpdate,
  applyHostUpdate,
} = require('./host-self-updater');

const DEFAULT_PLUGIN_SOURCES_FILENAME = 'plugin-sources.json';
const DEFAULT_UPDATE_STATE_FILENAME = 'update-state.json';

function getOwnPlainRecord(mapObj, key) {
  if (!mapObj || typeof mapObj !== 'object' || !Object.hasOwn(mapObj, key)) return null;
  const val = mapObj[key];
  return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
}

function makeUpdateFailure(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok !== false) return payload;
  if (payload.diagnostic && typeof payload.diagnostic === 'object') return payload;
  return {
    ...payload,
    diagnostic: normalizeHostDiagnostic({ code: payload.reason }),
  };
}
const DEFAULT_PLUGIN_CHECK_COOLDOWN_MS = 15000;
const DEFAULT_PLUGIN_REQUEST_COOLDOWN_MS = 30000;
const MAX_JSON_STORE_BYTES = 2 * 1024 * 1024;

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function ownObj(obj, key) {
  const val = ownProp(obj, key);
  return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
}

function parseSafeJsonStoreReadRes(readRes, emptyFactory) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return { ok: true, missing: true, data: emptyFactory() };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
    ) {
      return { ok: false, reason: 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE', data: emptyFactory() };
    }
    const readErr = readRes.err;
    const rawReadErrCode = readErr && typeof readErr.code === 'string'
      ? readErr.code
      : String(readRes.kind || BOUNDED_READ_FAILURE_KINDS.READ_FAILED);
    return {
      ok: false,
      reason: 'ERR_STORE_READ_FAILED',
      error: normalizeSafeReasonCode(rawReadErrCode, 'ERR_STORE_READ_FAILED'),
      data: emptyFactory(),
    };
  }
  try {
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'ERR_STORE_CORRUPTED', data: emptyFactory() };
    }
    return { ok: true, missing: false, data: parsed };
  } catch (err) {
    const code = normalizeSafeReasonCode(err && typeof err.code === 'string' ? err.code : '', 'ERR_STORE_CORRUPTED');
    return { ok: false, reason: 'ERR_STORE_CORRUPTED', error: code, data: emptyFactory() };
  }
}

function readSafeJsonStore(filePath, emptyFactory) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: true, missing: true, data: emptyFactory() };
  }
  if (isUnsafePlatformPath(filePath)) {
    return { ok: false, reason: 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE', data: emptyFactory() };
  }
  const readRes = readFileBoundedNoFollowSync(filePath, {
    maxBytes: MAX_JSON_STORE_BYTES,
    encoding: 'utf8',
  });
  return parseSafeJsonStoreReadRes(readRes, emptyFactory);
}

async function readSafeJsonStoreAsync(filePath, emptyFactory) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: true, missing: true, data: emptyFactory() };
  }
  if (isUnsafePlatformPath(filePath)) {
    return { ok: false, reason: 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE', data: emptyFactory() };
  }
  const readRes = await readFileBoundedNoFollowAsync(filePath, {
    maxBytes: MAX_JSON_STORE_BYTES,
    encoding: 'utf8',
  });
  return parseSafeJsonStoreReadRes(readRes, emptyFactory);
}

async function readRegisteredManifestsFallbackAsync(addonsDir, recordDiag = null) {
  if (!addonsDir || typeof addonsDir !== 'string' || isUnsafePlatformPath(addonsDir)) return [];
  let dirStat;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(addonsDir)) return [];
    dirStat = await lstatSafeNoFollowAsync(addonsDir, fs.promises, { bigint: true });
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_STAT_ERR', normalizeSafeReasonCode(String(err.code || ''), 'ERR_MANIFEST_STAT_FAILED'));
    }
    return [];
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];
  let files;
  try {
    files = (await fs.promises.readdir(addonsDir)).filter((f) => f.endsWith('.json')).sort((a, b) => (a < b ? -1 : 1));
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_READDIR_ERR', normalizeSafeReasonCode(String(err.code || ''), 'ERR_MANIFEST_READDIR_FAILED'));
    }
    return [];
  }
  const out = [];
  for (let i = 0; i < files.length; i += 1) {
    const full = path.join(addonsDir, files[i]);
    const readRes = await readFileBoundedNoFollowAsync(full, { maxBytes: MAX_JSON_STORE_BYTES, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') continue;
    try {
      const manifest = parseSafeJson(readRes.text);
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        out.push({ source: full, manifest });
      }
    } catch (err) {
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_PARSE_ERR', normalizeSafeReasonCode(String(err && err.code ? err.code : ''), 'ERR_MANIFEST_INVALID_JSON'));
      }
    }
  }
  return out;
}

function readRegisteredManifestsFallback(addonsDir, recordDiag = null) {
  const out = [];
  if (!addonsDir || typeof addonsDir !== 'string' || isUnsafePlatformPath(addonsDir)) return out;
  let dirStat;
  try {
    if (hasUnsafeAncestorDirectory(addonsDir)) return out;
    dirStat = lstatSafeNoFollow(addonsDir);
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_STAT_ERR', normalizeSafeReasonCode(String(err.code || ''), 'ERR_MANIFEST_STAT_FAILED'));
    }
    return out;
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return out;
  let files;
  try {
    files = fs.readdirSync(addonsDir).filter((f) => f.endsWith('.json')).sort((a, b) => (a < b ? -1 : 1));
  } catch (err) {
    if (err && err.code !== 'ENOENT' && typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_READDIR_ERR', normalizeSafeReasonCode(String(err.code || ''), 'ERR_MANIFEST_READDIR_FAILED'));
    }
    return out;
  }
  for (let i = 0; i < files.length; i += 1) {
    const full = path.join(addonsDir, files[i]);
    const readRes = readFileBoundedNoFollowSync(full, {
      maxBytes: MAX_JSON_STORE_BYTES,
      encoding: 'utf8',
    });
    if (!readRes.ok || typeof readRes.text !== 'string') continue;
    try {
      const manifest = parseSafeJson(readRes.text);
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        out.push({ source: full, manifest });
      }
    } catch (err) {
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANIFEST_PARSE_ERR', normalizeSafeReasonCode(String(err && err.code ? err.code : ''), 'ERR_MANIFEST_INVALID_JSON'));
      }
    }
  }
  return out;
}

function normalizePluginSourceEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawOwner = ownProp(raw, 'owner');
  const rawRepo = ownProp(raw, 'repo');
  if (typeof rawOwner !== 'string' || typeof rawRepo !== 'string') return null;
  const parsed = parseGitHubRepoUrl(`${rawOwner}/${rawRepo}`);
  if (!parsed.ok) return null;
  const rawRef = ownProp(raw, 'ref');
  const rawReleaseTag = ownProp(raw, 'releaseTag');
  const rawVersion = ownProp(raw, 'version');
  const rawAssetSha256 = ownProp(raw, 'assetSha256');
  const rawVerifiedTier = ownProp(raw, 'verifiedTier');
  const rawInstalledAt = ownProp(raw, 'installedAt');
  const rawUpdatedAt = ownProp(raw, 'updatedAt');
  const rawBoundBy = ownProp(raw, 'boundBy');
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    url: parsed.repoUrl,
    ref: typeof rawRef === 'string' && rawRef ? rawRef : null,
    releaseTag: typeof rawReleaseTag === 'string' && rawReleaseTag ? rawReleaseTag : null,
    version: typeof rawVersion === 'string' && rawVersion ? rawVersion : null,
    assetSha256: typeof rawAssetSha256 === 'string' && rawAssetSha256 ? rawAssetSha256 : null,
    verifiedTier: typeof rawVerifiedTier === 'string' && rawVerifiedTier ? rawVerifiedTier : null,
    signatureVerified: Boolean(ownProp(raw, 'signatureVerified')),
    installedAt: typeof rawInstalledAt === 'string' ? rawInstalledAt : null,
    updatedAt: typeof rawUpdatedAt === 'string' ? rawUpdatedAt : null,
    boundBy: typeof rawBoundBy === 'string' && rawBoundBy ? rawBoundBy : UPDATE_BIND_SOURCES.INSTALLED,
  };
}

function emptyPluginSources() {
  return { schemaVersion: 1, plugins: {} };
}

function emptyUpdateState() {
  return {
    schemaVersion: 1,
    lastCheckedAt: null,
    host: null,
    plugins: {},
    pendingHostRestart: null,
  };
}

/**
 * Checks whether pending host restart satisfied.
 *
 * @param {unknown} staged
 * @param {string} currentHostVersion
 * @param {unknown} currentBuildSha8
 * @returns {boolean}
 */
function isPendingHostRestartSatisfied(staged, currentHostVersion, currentBuildSha8) {
  if (!staged || typeof staged !== 'object') return false;
  const rawStagedVersion = ownProp(staged, 'version');
  const rawStagedSha = ownProp(staged, 'buildSha8');
  const stagedVersion = typeof rawStagedVersion === 'string' ? rawStagedVersion.trim() : '';
  const stagedSha = typeof rawStagedSha === 'string' ? rawStagedSha.trim() : '';
  if (!stagedVersion && !stagedSha) return true;

  const curVer = typeof currentHostVersion === 'string' ? currentHostVersion.trim() : '';
  const curSha = typeof currentBuildSha8 === 'string' ? currentBuildSha8.trim() : '';
  const hasConcreteCurSha = Boolean(curSha && curSha !== 'dev');
  if (stagedSha && hasConcreteCurSha && stagedSha === curSha) return true;

  if (ownProp(staged, 'allowDowngrade') === true) {
    const rawFromSha = ownProp(staged, 'fromBuildSha8');
    const fromSha = typeof rawFromSha === 'string' ? rawFromSha.trim() : '';
    if (fromSha && hasConcreteCurSha) return fromSha !== curSha;
    const rawFromVer = ownProp(staged, 'fromVersion');
    const fromVer = typeof rawFromVer === 'string' ? rawFromVer.trim() : '';
    if (!fromSha && fromVer && curVer) {
      const cmp = compareSemver(curVer, fromVer);
      return typeof cmp === 'number' && cmp !== 0;
    }
    return false;
  }

  if (stagedVersion && curVer) {
    const cmp = compareSemver(curVer, stagedVersion);
    if (typeof cmp === 'number') {
      if (cmp > 0) return true;
      if (cmp === 0) return !stagedSha || !hasConcreteCurSha;
    }
  }
  return false;
}

/**
 * Reconciles a cached plugin update entry against the currently installed manifest version.
 * Never allows a cached version equal to or older than `installedVersion` to advertise `updateAvailable: true`.
 *
 * @param {Record<string, unknown> | null | undefined} cachedPlugin
 * @param {string | null | undefined} installedVersion
 * @returns {{ record: Record<string, unknown> | null, changed: boolean }}
 */
function reconcilePluginUpdateRecord(cachedPlugin, installedVersion) {
  if (!cachedPlugin || typeof cachedPlugin !== 'object' || Array.isArray(cachedPlugin)) {
    return { record: null, changed: false };
  }
  const curVer = typeof installedVersion === 'string' ? installedVersion.trim() : '';
  if (!curVer) {
    return { record: cachedPlugin, changed: false };
  }
  const latestVer = typeof cachedPlugin.latestVersion === 'string' ? cachedPlugin.latestVersion.trim() : '';
  const cmp = latestVer ? compareSemver(latestVer, curVer) : null;
  if (typeof cmp === 'number' && cmp > 0) {
    if (cachedPlugin.currentVersion !== curVer) {
      return { record: { ...cachedPlugin, currentVersion: curVer }, changed: true };
    }
    return { record: cachedPlugin, changed: false };
  }
  if (typeof cmp === 'number' && cmp < 0) {
    return {
      record: {
        ...cachedPlugin,
        currentVersion: curVer,
        latestVersion: curVer,
        updateAvailable: false,
        releaseTag: null,
        releaseUrl: null,
        publishedAt: null,
      },
      changed: true,
    };
  }
  const resolvedLatest = typeof cmp === 'number' ? latestVer : latestVer || curVer;
  if (
    cachedPlugin.updateAvailable === true ||
    cachedPlugin.currentVersion !== curVer ||
    cachedPlugin.latestVersion !== resolvedLatest
  ) {
    return {
      record: {
        ...cachedPlugin,
        currentVersion: curVer,
        latestVersion: resolvedLatest,
        updateAvailable: false,
      },
      changed: true,
    };
  }
  return { record: cachedPlugin, changed: false };
}

/**
 * Creates the host & addon update manager coordinating GitHub release polling, checksum verification, and safe apply.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createUpdateManager({
  hostVersion = HOST_VERSION,
  buildSha8 = 'dev',
  hostDataDir = null,
  trustedSourcesPath = null,
  pluginSourcesPath = null,
  updateStatePath = null,
  loaderScriptPath = null,
  runtimeBaseDir = null,
  addonsDir = null,
  pluginsRootDir = null,
  profile = {},
  fsPort = null,
  loadRawManifests = null,
  loadRawManifestsAsync = null,
  onPolicyOrAddonsChanged = null,
  onUpdateAvailable = null,
  trustedSourcesPolicy = null,
  httpsModule = null,
  lookupFn = null,
  fetchJson = null,
  fetchBuffer = null,
  recordDiag = () => {},
  disableScheduler = false,
  initialDelayMs = 15000,
  pluginCheckCooldownMs = DEFAULT_PLUGIN_CHECK_COOLDOWN_MS,
  pluginRequestCooldownMs = DEFAULT_PLUGIN_REQUEST_COOLDOWN_MS,
} = {}) {
  const effectiveHostDataDir = hostDataDir || (addonsDir ? path.dirname(path.resolve(addonsDir)) : null);
  const effectiveTrustedSourcesPath =
    trustedSourcesPath || (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_TRUSTED_SOURCES_FILENAME) : null);
  const effectivePluginSourcesPath =
    pluginSourcesPath || (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_PLUGIN_SOURCES_FILENAME) : null);
  const effectiveUpdateStatePath =
    updateStatePath || (effectiveHostDataDir ? path.join(effectiveHostDataDir, DEFAULT_UPDATE_STATE_FILENAME) : null);
  const effectiveLoaderPath =
    loaderScriptPath || (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'addon-host-loader.js') : null);
  const effectiveRuntimeBase =
    runtimeBaseDir || (effectiveHostDataDir ? path.join(effectiveHostDataDir, 'runtime') : null);

  let inMemoryPolicy = trustedSourcesPolicy ? normalizeTrustedSourcesPolicy(trustedSourcesPolicy) : null;
  let stateCache = (() => {
    const res = readSafeJsonStore(effectiveUpdateStatePath, emptyUpdateState);
    if (!res.ok || !res.data) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'UPDATE_STATE_LOAD_ERR',
        normalizeSafeReasonCode(res && res.reason, 'ERR_STORE_READ_FAILED')
      );
      return emptyUpdateState();
    }
    const rawLastChecked = ownProp(res.data, 'lastCheckedAt');
    const rawHost = ownObj(res.data, 'host');
    const rawPlugins = ownObj(res.data, 'plugins');
    const rawPending = ownObj(res.data, 'pendingHostRestart');
    return {
      schemaVersion: 1,
      lastCheckedAt: typeof rawLastChecked === 'string' ? rawLastChecked : null,
      host: rawHost,
      plugins: rawPlugins || {},
      pendingHostRestart: rawPending,
    };
  })();

  const checkingInFlightByKey = new Map();
  let hostStateEpoch = 0;
  const pluginStateEpochById = new Map();
  let hostUpdateBusy = false;
  const pluginUpdateBusyIds = new Set();
  const inFlightOps = new Set();
  const lastPluginCheckAt = new Map();
  const lastPluginRequestAt = new Map();
  let startupTimer = null;
  let intervalTimer = null;
  let disposed = false;

  function trackInFlight(promise) {
    inFlightOps.add(promise);
    const cleanup = () => {
      inFlightOps.delete(promise);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  async function persistUpdateStateAsync() {
    if (disposed) return false;
    if (!effectiveUpdateStatePath) return true;
    if (isUnsafePlatformPath(effectiveUpdateStatePath)) return false;
    try {
      return await withExclusiveFileLockAsync(
        `${path.resolve(effectiveUpdateStatePath)}.lock`,
        async () => {
          await writeAtomicUtf8FileSafeAsync(effectiveUpdateStatePath, JSON.stringify(stateCache, null, 2) + '\n', {
            maxBytes: MAX_JSON_STORE_BYTES,
            mode: 0o600,
            dirMode: 0o700,
            tmpPrefix: 'update-state',
            errPrefix: 'ERR_UPDATE_STATE',
            throwOnError: true,
          });
          return true;
        },
        {
          onLockError: (lockRes) => {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', (lockRes && lockRes.code) || 'LOCK_FAILED');
            return false;
          },
        }
      );
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', normalizeSafeReasonCode(String((err && err.code) || ''), 'ERR_UPDATE_STATE_WRITE_FAILED'));
      return false;
    }
  }

  function persistUpdateState() {
    if (disposed) return false;
    if (!effectiveUpdateStatePath) return true;
    if (isUnsafePlatformPath(effectiveUpdateStatePath)) return false;
    try {
      return withExclusiveFileLockSync(
        `${path.resolve(effectiveUpdateStatePath)}.lock`,
        () => {
          const writeRes = writeAtomicUtf8FileSafe(effectiveUpdateStatePath, JSON.stringify(stateCache, null, 2) + '\n', {
            maxBytes: MAX_JSON_STORE_BYTES,
            mode: 0o600,
            dirMode: 0o700,
            tmpPrefix: 'update-state',
            errPrefix: 'ERR_UPDATE_STATE',
            throwOnError: false,
          });
          if (!writeRes || !writeRes.ok) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', (writeRes && writeRes.reason) || 'ERR_UPDATE_STATE_WRITE_FAILED');
            return false;
          }
          return true;
        },
        {
          onLockError: (lockRes) => {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', (lockRes && lockRes.code) || 'LOCK_FAILED');
            return false;
          },
        }
      );
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', normalizeSafeReasonCode(String((err && err.code) || ''), 'ERR_UPDATE_STATE_WRITE_FAILED'));
      return false;
    }
  }

  function reconcileStaleHostState({ persist = true } = {}) {
    let changed = false;
    if (stateCache.pendingHostRestart && isPendingHostRestartSatisfied(stateCache.pendingHostRestart, hostVersion, buildSha8)) {
      stateCache.pendingHostRestart = null;
      if (stateCache.host && typeof stateCache.host === 'object') {
        delete stateCache.host.restartRequired;
        delete stateCache.host.stagedVersion;
        delete stateCache.host.stagedBuildSha8;
      }
      changed = true;
    }
    const hostLatestCmp =
      stateCache.host &&
      typeof stateCache.host === 'object' &&
      typeof stateCache.host.latestVersion === 'string' &&
      stateCache.host.latestVersion &&
      hostVersion
        ? compareSemver(hostVersion, stateCache.host.latestVersion)
        : null;
    if (
      typeof hostLatestCmp === 'number' &&
      hostLatestCmp >= 0 &&
      (stateCache.host.updateAvailable === true ||
        (hostLatestCmp > 0 && (stateCache.host.latestVersion !== hostVersion || stateCache.host.releaseTag != null || stateCache.host.releaseUrl != null)))
    ) {
      stateCache.host.updateAvailable = false;
      stateCache.host.currentVersion = hostVersion;
      if (hostLatestCmp > 0) {
        stateCache.host.latestVersion = hostVersion;
        stateCache.host.releaseTag = null;
        stateCache.host.releaseUrl = null;
        stateCache.host.publishedAt = null;
      }
      changed = true;
    }
    if (changed && persist && !persistUpdateState()) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', 'ERR_UPDATE_STATE_WRITE_FAILED');
    }
    return changed;
  }

  function reconcileStalePluginStates(manifestsById, { persist = true } = {}) {
    if (!manifestsById || typeof manifestsById.get !== 'function') return false;
    let changed = false;
    for (const pluginId of Object.keys(stateCache.plugins)) {
      const manifest = manifestsById.get(pluginId);
      const installedVersion = manifest && typeof manifest.version === 'string' ? manifest.version : '';
      if (!installedVersion) continue;
      const existing = getOwnPlainRecord(stateCache.plugins, pluginId);
      const res = reconcilePluginUpdateRecord(existing, installedVersion);
      if (res.changed && res.record) {
        stateCache.plugins[pluginId] = res.record;
        changed = true;
      }
    }
    if (changed && persist && !persistUpdateState()) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', 'ERR_UPDATE_STATE_WRITE_FAILED');
    }
    return changed;
  }

  function syncPluginCacheForVersion(pluginId, version) {
    const existing = getOwnPlainRecord(stateCache.plugins, pluginId);
    if (!existing || typeof version !== 'string' || !version.trim()) return false;
    const res = reconcilePluginUpdateRecord(existing, version);
    if (!res.changed || !res.record) return false;
    stateCache.plugins[pluginId] = res.record;
    return true;
  }

  reconcileStaleHostState();
  if (Object.keys(stateCache.plugins).length > 0 && (addonsDir || typeof loadRawManifests === 'function')) {
    reconcileStalePluginStates(readAllRegisteredManifests());
  }

  function getTrustedSources() {
    if (inMemoryPolicy && !effectiveTrustedSourcesPath) {
      return { ok: true, missing: false, path: null, reason: null, error: null, policy: inMemoryPolicy };
    }
    const loaded = loadTrustedSourcesPolicy(effectiveTrustedSourcesPath);
    if (inMemoryPolicy && loaded.missing) {
      return { ok: true, missing: true, path: effectiveTrustedSourcesPath, reason: null, error: null, policy: inMemoryPolicy };
    }
    return loaded;
  }

  async function getTrustedSourcesAsync() {
    if (inMemoryPolicy && !effectiveTrustedSourcesPath) {
      return { ok: true, missing: false, path: null, reason: null, error: null, policy: inMemoryPolicy };
    }
    const loaded = await loadTrustedSourcesPolicyAsync(effectiveTrustedSourcesPath);
    if (inMemoryPolicy && loaded.missing) {
      return { ok: true, missing: true, path: effectiveTrustedSourcesPath, reason: null, error: null, policy: inMemoryPolicy };
    }
    return loaded;
  }

  function finishUpdateTrustedSourcesResult(res) {
    if (res.ok && res.policy) {
      inMemoryPolicy = null;
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.INFO,
        'TRUSTED_SOURCES_UPDATED',
        `owners=${res.policy.trustedOwners.length}, repos=${res.policy.trustedRepos.length}`
      );
    }
    return res;
  }

  function validateUpdateTrustedSourcesPreconditions() {
    if (disposed) {
      return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', policy: inMemoryPolicy };
    }
    if (inMemoryPolicy && !effectiveTrustedSourcesPath) {
      return { ok: false, reason: 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED', policy: inMemoryPolicy };
    }
    return null;
  }

  function updateTrustedSources(patch = {}) {
    const preErr = validateUpdateTrustedSourcesPreconditions();
    if (preErr) return preErr;
    return finishUpdateTrustedSourcesResult(updateTrustedSourcesPolicy(effectiveTrustedSourcesPath, patch));
  }

  async function updateTrustedSourcesAsync(patch = {}) {
    const preErr = validateUpdateTrustedSourcesPreconditions();
    if (preErr) return preErr;
    return finishUpdateTrustedSourcesResult(await updateTrustedSourcesPolicyAsync(effectiveTrustedSourcesPath, patch));
  }

  function getPluginSources() {
    const res = readSafeJsonStore(effectivePluginSourcesPath, emptyPluginSources);
    const plugins = {};
    if (res.ok && res.data && res.data.plugins && typeof res.data.plugins === 'object') {
      for (const [id, rec] of Object.entries(res.data.plugins)) {
        const norm = normalizePluginSourceEntry(rec);
        if (norm) plugins[id] = norm;
      }
    }
    return {
      ok: res.ok,
      reason: res.reason || null,
      path: effectivePluginSourcesPath,
      plugins,
    };
  }

  async function getPluginSourcesAsync() {
    const res = await readSafeJsonStoreAsync(effectivePluginSourcesPath, emptyPluginSources);
    const plugins = {};
    if (res.ok && res.data && res.data.plugins && typeof res.data.plugins === 'object') {
      for (const [id, rec] of Object.entries(res.data.plugins)) {
        const norm = normalizePluginSourceEntry(rec);
        if (norm) plugins[id] = norm;
      }
    }
    return {
      ok: res.ok,
      reason: res.reason || null,
      path: effectivePluginSourcesPath,
      plugins,
    };
  }

  async function readAllRegisteredManifestsAsync() {
    const raw =
      typeof loadRawManifestsAsync === 'function'
        ? (await Promise.resolve(loadRawManifestsAsync(addonsDir))) || []
        : typeof loadRawManifests === 'function'
          ? (await Promise.resolve(loadRawManifests(addonsDir))) || []
          : await readRegisteredManifestsFallbackAsync(addonsDir, recordDiag);
    const byId = new Map();
    for (let i = 0; i < raw.length; i += 1) {
      const m = raw[i] && raw[i].manifest;
      if (m && typeof m.pluginId === 'string' && !byId.has(m.pluginId)) {
        byId.set(m.pluginId, m);
      }
    }
    return byId;
  }

  function readAllRegisteredManifests() {
    const raw =
      (typeof loadRawManifests === 'function'
        ? loadRawManifests(addonsDir)
        : readRegisteredManifestsFallback(addonsDir, recordDiag)) || [];
    const byId = new Map();
    for (let i = 0; i < raw.length; i += 1) {
      const m = raw[i] && raw[i].manifest;
      if (m && typeof m.pluginId === 'string' && !byId.has(m.pluginId)) {
        byId.set(m.pluginId, m);
      }
    }
    return byId;
  }

  function savePluginSourcesMap(pluginsMap) {
    if (disposed) return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED' };
    if (!effectivePluginSourcesPath) return { ok: false, reason: 'ERR_PLUGIN_SOURCES_PATH_UNCONFIGURED' };
    try {
      const writeRes = writeAtomicUtf8FileSafe(
        effectivePluginSourcesPath,
        JSON.stringify({ schemaVersion: 1, plugins: pluginsMap }, null, 2) + '\n',
        {
          maxBytes: MAX_JSON_STORE_BYTES,
          mode: 0o600,
          dirMode: 0o700,
          tmpPrefix: 'plugin-sources',
          errPrefix: 'ERR_PLUGIN_SOURCES',
          throwOnError: false,
        }
      );
      if (!writeRes || !writeRes.ok) {
        return { ok: false, reason: (writeRes && writeRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED' };
      }
      return { ok: true, reason: null };
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
        ? err.code
        : err && typeof err.message === 'string' && /^ERR_[A-Z0-9_]{1,40}$/.test(err.message)
          ? err.message
          : 'ERR_PLUGIN_SOURCES_WRITE_FAILED';
      return { ok: false, reason: code };
    }
  }

  async function savePluginSourcesMapAsync(pluginsMap, { allowWhenDisposed = false } = {}) {
    if (disposed && !allowWhenDisposed) return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED' };
    if (!effectivePluginSourcesPath) return { ok: false, reason: 'ERR_PLUGIN_SOURCES_PATH_UNCONFIGURED' };
    try {
      const writeRes = await writeAtomicUtf8FileSafeAsync(
        effectivePluginSourcesPath,
        JSON.stringify({ schemaVersion: 1, plugins: pluginsMap }, null, 2) + '\n',
        {
          maxBytes: MAX_JSON_STORE_BYTES,
          mode: 0o600,
          dirMode: 0o700,
          tmpPrefix: 'plugin-sources',
          errPrefix: 'ERR_PLUGIN_SOURCES',
          throwOnError: false,
        }
      );
      if (!writeRes || !writeRes.ok) {
        return { ok: false, reason: (writeRes && writeRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED' };
      }
      return { ok: true, reason: null };
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
        ? err.code
        : err && typeof err.message === 'string' && /^ERR_[A-Z0-9_]{1,40}$/.test(err.message)
          ? err.message
          : 'ERR_PLUGIN_SOURCES_WRITE_FAILED';
      return { ok: false, reason: code };
    }
  }

  function buildNextPluginSourceEntry(pluginId, installResult, existingPlugins) {
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) return { ok: false, reason: idCheck.reason };
    const src = installResult && installResult.source ? installResult.source : null;
    if (!src || !src.owner || !src.repo) return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    const existing = getOwnPlainRecord(existingPlugins, pluginId);
    const nowIso = new Date().toISOString();
    const nextEntry = normalizePluginSourceEntry({
      owner: src.owner,
      repo: src.repo,
      ref: src.ref || null,
      releaseTag: installResult.releaseTag || null,
      version: installResult.version || (existing && existing.version) || null,
      assetSha256: installResult.assetSha256 || null,
      verifiedTier: installResult.verifiedTier || null,
      signatureVerified: Boolean(installResult.signatureVerified),
      installedAt: (existing && existing.installedAt) || nowIso,
      updatedAt: nowIso,
      boundBy: installResult.boundBy || (existing && existing.boundBy) || UPDATE_BIND_SOURCES.INSTALLED,
    });
    if (!nextEntry) return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    return { ok: true, nextEntry, nextMap: { ...existingPlugins, [pluginId]: nextEntry } };
  }

  function mapPluginSourcesLockError(lockRes) {
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.SYMLINK_REJECTED) {
      return { ok: false, reason: 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK' };
    }
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.LOCK_BUSY) {
      return { ok: false, reason: 'ERR_PLUGIN_SOURCES_LOCK_BUSY' };
    }
    return { ok: false, reason: 'ERR_PLUGIN_SOURCES_WRITE_FAILED' };
  }

  function validatePluginSourcesPreconditions(pluginId, installResult, options = null) {
    const allowWhenDisposed = Boolean(ownProp(options, 'allowWhenDisposed'));
    if (disposed && !allowWhenDisposed) return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED' };
    if (!effectivePluginSourcesPath) return { ok: false, reason: 'ERR_PLUGIN_SOURCES_PATH_UNCONFIGURED' };
    if (isUnsafePlatformPath(effectivePluginSourcesPath)) {
      return { ok: false, reason: 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK' };
    }
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) return { ok: false, reason: idCheck.reason };
    const src = ownObj(installResult, 'source');
    if (!src || !ownProp(src, 'owner') || !ownProp(src, 'repo')) return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    return null;
  }

  function recordPluginSource(pluginId, installResult = {}) {
    const preErr = validatePluginSourcesPreconditions(pluginId, installResult);
    if (preErr) return preErr;
    const out = withExclusiveFileLockSync(
      `${path.resolve(effectivePluginSourcesPath)}.lock`,
      () => {
        const loaded = getPluginSources();
        if (!loaded.ok) return { ok: false, reason: loaded.reason || 'ERR_PLUGIN_SOURCES_READ_FAILED' };
        const built = buildNextPluginSourceEntry(pluginId, installResult, loaded.plugins);
        if (!built.ok) return built;
        const saved = savePluginSourcesMap(built.nextMap);
        return saved.ok ? { ok: true, reason: null, pluginId, entry: built.nextEntry } : saved;
      },
      { onLockError: mapPluginSourcesLockError }
    );
    if (out && out.ok && syncPluginCacheForVersion(pluginId, out.entry && out.entry.version)) {
      if (!persistUpdateState()) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', `${pluginId}: ERR_UPDATE_STATE_WRITE_FAILED`);
        return { ...out, statePersisted: false };
      }
    }
    return out;
  }

  async function recordPluginSourceAsync(pluginId, installResult = {}, options = null) {
    const allowWhenDisposed = Boolean(ownProp(options, 'allowWhenDisposed'));
    const preErr = validatePluginSourcesPreconditions(pluginId, installResult, { allowWhenDisposed });
    if (preErr) return preErr;
    const out = await withExclusiveFileLockAsync(
      `${path.resolve(effectivePluginSourcesPath)}.lock`,
      async () => {
        const loaded = await getPluginSourcesAsync();
        if (!loaded.ok) return { ok: false, reason: loaded.reason || 'ERR_PLUGIN_SOURCES_READ_FAILED' };
        const built = buildNextPluginSourceEntry(pluginId, installResult, loaded.plugins);
        if (!built.ok) return built;
        const saved = await savePluginSourcesMapAsync(built.nextMap, { allowWhenDisposed });
        return saved.ok ? { ok: true, reason: null, pluginId, entry: built.nextEntry } : saved;
      },
      { onLockError: mapPluginSourcesLockError }
    );
    if (out && out.ok && syncPluginCacheForVersion(pluginId, out.entry && out.entry.version)) {
      const persisted = await persistUpdateStateAsync();
      if (!persisted) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', `${pluginId}: ERR_UPDATE_STATE_WRITE_FAILED`);
        return { ...out, statePersisted: false };
      }
    }
    return out;
  }

  function resolveEffectivePluginSource(pluginId, manifest = null, pluginSourcesMap = null) {
    const sourcesMap = pluginSourcesMap || getPluginSources().plugins;
    const pinned = getOwnPlainRecord(sourcesMap, pluginId);
    const manifestUpdate = ownObj(manifest, 'update');
    const manifestChannel = ownProp(manifestUpdate, 'channel');
    const manifestAssetName = ownProp(manifestUpdate, 'assetName');
    const manifestChecksumAsset = ownProp(manifestUpdate, 'checksumAsset');
    if (pinned) {
      return {
        owner: pinned.owner,
        repo: pinned.repo,
        url: pinned.url,
        boundBy: pinned.boundBy || UPDATE_BIND_SOURCES.INSTALLED,
        channel:
          manifestChannel === UPDATE_CHANNELS.PRERELEASE
            ? UPDATE_CHANNELS.PRERELEASE
            : UPDATE_CHANNELS.STABLE,
        assetName: typeof manifestAssetName === 'string' && manifestAssetName ? manifestAssetName : null,
        checksumAsset: typeof manifestChecksumAsset === 'string' && manifestChecksumAsset ? manifestChecksumAsset : null,
      };
    }
    const rawManifestGithub = ownProp(manifestUpdate, 'github');
    const manifestGithub = typeof rawManifestGithub === 'string' ? rawManifestGithub : null;
    if (manifestGithub) {
      const parsed = parseGitHubRepoUrl(manifestGithub);
      if (parsed.ok) {
        return {
          owner: parsed.owner,
          repo: parsed.repo,
          url: parsed.repoUrl,
          boundBy: UPDATE_BIND_SOURCES.MANIFEST,
          channel:
            manifestChannel === UPDATE_CHANNELS.PRERELEASE
              ? UPDATE_CHANNELS.PRERELEASE
              : UPDATE_CHANNELS.STABLE,
          assetName: typeof manifestAssetName === 'string' && manifestAssetName ? manifestAssetName : null,
          checksumAsset: typeof manifestChecksumAsset === 'string' && manifestChecksumAsset ? manifestChecksumAsset : null,
        };
      }
    }
    return null;
  }

  function validateBindPluginSourceArgs(pluginId, repoUrl) {
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) return { ok: false, result: { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, pluginId } };
    const parsed = parseGitHubRepoUrl(repoUrl);
    if (!parsed.ok) return { ok: false, result: { ok: false, reason: parsed.reason, pluginId } };
    return { ok: true, parsed };
  }

  function validateBindPluginSourceTrustAndManifest(pluginId, parsed, tsRes, manifestsById) {
    if (!tsRes.ok || !tsRes.policy) {
      return { ok: false, result: { ok: false, reason: tsRes.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED', pluginId } };
    }
    const evalRes = evaluateTrustedSource({ owner: parsed.owner, repo: parsed.repo, pluginId }, tsRes.policy);
    if (!evalRes.ok) {
      return { ok: false, result: { ok: false, reason: evalRes.reason, pluginId } };
    }
    const manifest = manifestsById.get(pluginId);
    if (!manifest) {
      return { ok: false, result: { ok: false, reason: 'ERR_MANIFEST_NOT_REGISTERED', pluginId } };
    }
    return {
      ok: true,
      installPayload: {
        version: manifest.version || null,
        boundBy: UPDATE_BIND_SOURCES.USER,
        source: {
          owner: parsed.owner,
          repo: parsed.repo,
          ref: parsed.ref || null,
        },
      },
    };
  }

  function formatBindPluginSourceResult(pluginId, rec) {
    if (!rec.ok) return rec;
    return { ok: true, reason: null, pluginId, source: rec.entry };
  }

  function bindPluginSource(pluginId, repoUrl) {
    const argCheck = validateBindPluginSourceArgs(pluginId, repoUrl);
    if (!argCheck.ok) return argCheck.result;
    const pre = validateBindPluginSourceTrustAndManifest(
      pluginId,
      argCheck.parsed,
      getTrustedSources(),
      readAllRegisteredManifests()
    );
    if (!pre.ok) return pre.result;
    return formatBindPluginSourceResult(pluginId, recordPluginSource(pluginId, pre.installPayload));
  }

  async function bindPluginSourceAsync(pluginId, repoUrl) {
    const argCheck = validateBindPluginSourceArgs(pluginId, repoUrl);
    if (!argCheck.ok) return argCheck.result;
    const [tsRes, manifestsById] = await Promise.all([
      getTrustedSourcesAsync(),
      readAllRegisteredManifestsAsync(),
    ]);
    const pre = validateBindPluginSourceTrustAndManifest(pluginId, argCheck.parsed, tsRes, manifestsById);
    if (!pre.ok) return pre.result;
    return formatBindPluginSourceResult(pluginId, await recordPluginSourceAsync(pluginId, pre.installPayload));
  }

  async function checkSinglePluginUpdate(pluginId, { manifest, policy, pluginSourcesMap }) {
    const checkedAt = new Date().toISOString();
    const currentVersion = manifest && typeof manifest.version === 'string' ? manifest.version : '0.0.0';
    const src = resolveEffectivePluginSource(pluginId, manifest, pluginSourcesMap);
    if (!src) {
      return {
        ok: true,
        pluginId,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseTag: null,
        releaseUrl: null,
        publishedAt: null,
        source: null,
        boundBy: null,
        trustedSource: false,
        reason: 'NO_UPDATE_SOURCE',
        checkedAt,
      };
    }

    const sourceEval = evaluateTrustedSource({ owner: src.owner, repo: src.repo, pluginId }, policy);
    if (!sourceEval.ok) {
      return {
        ok: false,
        pluginId,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseTag: null,
        releaseUrl: null,
        publishedAt: null,
        source: `${src.owner}/${src.repo}`,
        boundBy: src.boundBy,
        trustedSource: false,
        reason: sourceEval.reason,
        checkedAt,
      };
    }

    const { fetchJsonFn } = createGitHubFetchers({ httpsModule, lookupFn, hostVersion, fetchJson });
    const latestUrl = `https://api.github.com/repos/${src.owner}/${src.repo}/releases/latest`;
    const res = await fetchJsonFn(latestUrl);
    if (!res || !res.ok || !res.data) {
      return {
        ok: false,
        pluginId,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseTag: null,
        releaseUrl: null,
        publishedAt: null,
        source: `${src.owner}/${src.repo}`,
        boundBy: src.boundBy,
        trustedSource: true,
        reason: (res && res.reason) || 'ERR_UNTRUSTED_NO_RELEASE',
        checkedAt,
      };
    }

    const relMeta = verifyGitHubReleaseMetadata(res.data, policy);
    if (!relMeta.ok) {
      return {
        ok: false,
        pluginId,
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        releaseTag: null,
        releaseUrl: null,
        publishedAt: null,
        source: `${src.owner}/${src.repo}`,
        boundBy: src.boundBy,
        trustedSource: true,
        reason: relMeta.reason,
        checkedAt,
      };
    }

    const latestVersion = normalizeTagToSemver(relMeta.tagName);
    const cmp = latestVersion ? compareSemver(latestVersion, currentVersion) : null;
    const updateAvailable = cmp !== null && cmp > 0;

    return {
      ok: true,
      pluginId,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      updateAvailable,
      releaseTag: relMeta.tagName,
      releaseUrl: relMeta.releaseUrl,
      publishedAt: relMeta.publishedAt,
      source: `${src.owner}/${src.repo}`,
      boundBy: src.boundBy,
      trustedSource: true,
      requiresSignature: Boolean(sourceEval.requireSignature),
      reason: latestVersion ? null : 'ERR_PLUGIN_RELEASE_INVALID_VERSION',
      checkedAt,
    };
  }

  function buildHostSummary() {
    const cached = stateCache.host;
    const staged = stateCache.pendingHostRestart;
    return {
      currentVersion: hostVersion,
      buildSha8,
      latestVersion: (cached && cached.latestVersion) || hostVersion,
      updateAvailable: Boolean(cached && cached.updateAvailable && !(staged && staged.version === cached.latestVersion)),
      releaseTag: (cached && cached.releaseTag) || null,
      releaseUrl: (cached && cached.releaseUrl) || null,
      publishedAt: (cached && cached.publishedAt) || null,
      source: (cached && cached.source) || null,
      trustedSource: cached ? Boolean(cached.trustedSource) : true,
      requiresSignature: Boolean(cached && cached.requiresSignature),
      hasRuntimeArchiveAsset: Boolean(cached && cached.hasRuntimeArchiveAsset),
      hasChecksumAsset: Boolean(cached && cached.hasChecksumAsset),
      hasSignatureAsset: Boolean(cached && cached.hasSignatureAsset),
      reason: (cached && cached.reason) || null,
      checkedAt: (cached && cached.checkedAt) || null,
      restartRequired: Boolean(staged),
      stagedVersion: staged ? staged.version : null,
      stagedBuildSha8: staged ? staged.buildSha8 : null,
    };
  }

  function getCachedState() {
    const tsRes = getTrustedSources();
    const psRes = getPluginSources();
    return {
      trustedSources: tsRes.ok ? tsRes.policy : null,
      trustedSourcesOk: Boolean(tsRes.ok),
      trustedSourcesReason: tsRes.reason || null,
      host: buildHostSummary(),
      plugins: { ...stateCache.plugins },
      pluginSources: psRes.plugins,
      pendingHostRestart: stateCache.pendingHostRestart ? { ...stateCache.pendingHostRestart } : null,
      lastCheckedAt: stateCache.lastCheckedAt,
      checking: checkingInFlightByKey.size > 0,
      hostUpdateBusy,
      pluginUpdateBusy: pluginUpdateBusyIds.size > 0,
    };
  }

  async function getCachedStateAsync() {
    const [tsRes, psRes] = await Promise.all([getTrustedSourcesAsync(), getPluginSourcesAsync()]);
    return {
      trustedSources: tsRes.ok ? tsRes.policy : null,
      trustedSourcesOk: Boolean(tsRes.ok),
      trustedSourcesReason: tsRes.reason || null,
      host: buildHostSummary(),
      plugins: { ...stateCache.plugins },
      pluginSources: psRes.plugins,
      pendingHostRestart: stateCache.pendingHostRestart ? { ...stateCache.pendingHostRestart } : null,
      lastCheckedAt: stateCache.lastCheckedAt,
      checking: checkingInFlightByKey.size > 0,
      hostUpdateBusy,
      pluginUpdateBusy: pluginUpdateBusyIds.size > 0,
    };
  }

  function emitUpdateNotification(payload) {
    if (disposed || typeof onUpdateAvailable !== 'function') return;
    try {
      onUpdateAvailable(payload);
    } catch (err) {
      const safeCode = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_UPDATE_NOTIFY_CALLBACK_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_NOTIFY_CALLBACK_ERR', safeCode);
    }
  }

  async function checkHostUpdateTarget(policy, prevHostAvail) {
    hostStateEpoch += 1;
    const startEpoch = hostStateEpoch;
    const hostRes = await checkHostUpdate({
      currentHostVersion: hostVersion,
      trustedSourcesPath: effectiveTrustedSourcesPath,
      trustedSourcesPolicy: policy,
      httpsModule,
      lookupFn,
      fetchJson,
    });
    if (disposed) return { disposed: true, newlyAvailable: false };
    if (hostStateEpoch !== startEpoch) {
      return { disposed: false, newlyAvailable: false, staleSkipped: true };
    }
    stateCache.host = hostRes;
    return { disposed: false, newlyAvailable: Boolean(hostRes.ok && hostRes.updateAvailable && !prevHostAvail) };
  }

  function pruneMissingCachedPlugins(manifestsById) {
    for (const existingId of Object.keys(stateCache.plugins)) {
      if (!manifestsById.has(existingId)) {
        delete stateCache.plugins[existingId];
      }
    }
  }

  async function checkPluginsUpdateTarget(policy, pluginId) {
    const [manifestsById, psRes] = await Promise.all([readAllRegisteredManifestsAsync(), getPluginSourcesAsync()]);
    const pluginSourcesMap = psRes.plugins;
    let targetIds;
    if (!pluginId) {
      targetIds = Array.from(manifestsById.keys());
      pruneMissingCachedPlugins(manifestsById);
    } else {
      targetIds = manifestsById.has(pluginId) ? [pluginId] : [];
    }
    let newlyAvailable = false;
    for (let i = 0; i < targetIds.length; i += 1) {
      if (disposed) return { disposed: true, newlyAvailable: false };
      const id = targetIds[i];
      const prevPlugin = getOwnPlainRecord(stateCache.plugins, id);
      const prevPluginAvail = Boolean(prevPlugin && prevPlugin.updateAvailable);
      const startEpoch = (pluginStateEpochById.get(id) || 0) + 1;
      pluginStateEpochById.set(id, startEpoch);
      const pRes = await checkSinglePluginUpdate(id, {
        manifest: manifestsById.get(id),
        policy,
        pluginSourcesMap,
      });
      if (disposed) return { disposed: true, newlyAvailable: false };
      if ((pluginStateEpochById.get(id) || 0) !== startEpoch) {
        continue;
      }
      stateCache.plugins[id] = pRes;
      lastPluginCheckAt.set(id, Date.now());
      if (pRes.ok && pRes.updateAvailable && !prevPluginAvail) {
        newlyAvailable = true;
      }
    }
    return { disposed: false, newlyAvailable };
  }

  async function executeSelectedUpdateTargets(target, pluginId, policy, prevHostAvail) {
    let newlyAvailable = false;
    if (target === UPDATE_TARGETS.ALL || target === UPDATE_TARGETS.HOST) {
      const hostStep = await checkHostUpdateTarget(policy, prevHostAvail);
      if (hostStep.disposed) return { disposed: true, newlyAvailable: false };
      newlyAvailable = newlyAvailable || hostStep.newlyAvailable;
    }
    if (target === UPDATE_TARGETS.ALL || target === UPDATE_TARGETS.PLUGINS) {
      const pluginsStep = await checkPluginsUpdateTarget(policy, pluginId);
      if (pluginsStep.disposed) return { disposed: true, newlyAvailable: false };
      newlyAvailable = newlyAvailable || pluginsStep.newlyAvailable;
    }
    return { disposed: false, newlyAvailable };
  }

  async function runCheckAllUpdatesInner(target, pluginId) {
    const tsRes = await getTrustedSourcesAsync();
    if (!tsRes.ok || !tsRes.policy) {
      return { ok: false, reason: tsRes.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED', state: await getCachedStateAsync() };
    }
    const nowIso = new Date().toISOString();
    const prevHostAvail = Boolean(stateCache.host && stateCache.host.updateAvailable);
    const step = await executeSelectedUpdateTargets(target, pluginId, tsRes.policy, prevHostAvail);
    if (step.disposed || disposed) return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', state: await getCachedStateAsync() };
    if (!stateCache.lastCheckedAt || nowIso > stateCache.lastCheckedAt) {
      stateCache.lastCheckedAt = nowIso;
    }
    if (target === UPDATE_TARGETS.ALL || target === UPDATE_TARGETS.HOST) reconcileStaleHostState({ persist: false });
    const persisted = await persistUpdateStateAsync();
    const snapshot = await getCachedStateAsync();
    if (!persisted) {
      return makeUpdateFailure({ ok: false, reason: 'ERR_UPDATE_STATE_WRITE_FAILED', state: snapshot });
    }
    if (step.newlyAvailable && !disposed) emitUpdateNotification({ kind: 'updates-checked', state: snapshot });
    return { ok: true, reason: null, ...snapshot };
  }

  async function checkAllUpdates(options = null) {
    const rawTarget = ownProp(options, 'target');
    const target = rawTarget !== undefined ? rawTarget : UPDATE_TARGETS.ALL;
    const rawPluginId = ownProp(options, 'pluginId');
    const pluginId = rawPluginId !== undefined ? rawPluginId : null;
    if (disposed) return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', state: await getCachedStateAsync() };
    const key = `${target}:${pluginId || ''}`;
    const existing = checkingInFlightByKey.get(key);
    if (existing) return existing;
    const promise = (async () => {
      try {
        return await runCheckAllUpdatesInner(target, pluginId);
      } catch (err) {
        const rawMsg = err && typeof err.message === 'string' ? err.message : '';
        const reason = normalizeSafeReasonCode(rawMsg, 'ERR_UPDATE_CHECK_FAILED');
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_CHECK_ERR', reason);
        return makeUpdateFailure({ ok: false, reason, state: await getCachedStateAsync() });
      } finally {
        if (checkingInFlightByKey.get(key) === promise) {
          checkingInFlightByKey.delete(key);
        }
      }
    })();
    checkingInFlightByKey.set(key, promise);
    return trackInFlight(promise);
  }

  async function applyHostSelfUpdate(options = null) {
    const rawRef = ownProp(options, 'ref');
    const ref = rawRef !== undefined ? rawRef : null;
    const allowDowngrade = Boolean(ownProp(options, 'allowDowngrade'));
    if (disposed) {
      return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', state: await getCachedStateAsync() };
    }
    if (hostUpdateBusy) {
      return { ok: false, reason: 'ERR_HOST_UPDATE_BUSY', state: await getCachedStateAsync() };
    }
    hostUpdateBusy = true;
    const run = (async () => {
      try {
        const tsRes = await getTrustedSourcesAsync();
        if (!tsRes.ok || !tsRes.policy) {
          return { ok: false, reason: tsRes.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED', state: await getCachedStateAsync() };
        }
        const res = await applyHostUpdate({
          currentHostVersion: hostVersion,
          hostDataDir: effectiveHostDataDir,
          loaderScriptPath: effectiveLoaderPath,
          runtimeBaseDir: effectiveRuntimeBase,
          ref,
          allowDowngrade,
          trustedSourcesPath: effectiveTrustedSourcesPath,
          trustedSourcesPolicy: tsRes.policy,
          httpsModule,
          lookupFn,
          fetchJson,
          fetchBuffer,
          recordDiag,
        });
        if (disposed) {
          return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', state: await getCachedStateAsync() };
        }
        if (res && res.ok && res.applied) {
          hostStateEpoch += 1;
          stateCache.pendingHostRestart = {
            version: res.version,
            buildSha8: res.buildSha8,
            releaseTag: res.releaseTag || null,
            releaseUrl: res.releaseUrl || null,
            verifiedTier: res.verifiedTier || null,
            signatureVerified: Boolean(res.signatureVerified),
            allowDowngrade: Boolean(allowDowngrade),
            fromVersion: hostVersion,
            fromBuildSha8: buildSha8,
            stagedAt: new Date().toISOString(),
          };
          stateCache.host = {
            ...(stateCache.host || {}),
            ok: true,
            currentVersion: hostVersion,
            latestVersion: res.version,
            updateAvailable: false,
            restartRequired: true,
            stagedVersion: res.version,
            stagedBuildSha8: res.buildSha8,
          };
          const persisted = await persistUpdateStateAsync();
          const latestState = await getCachedStateAsync();
          if (!persisted) {
            return { ...res, ok: false, reason: 'ERR_UPDATE_STATE_WRITE_FAILED', state: latestState };
          }
          emitUpdateNotification({ kind: 'host-update-staged', result: res, state: latestState });
          return { ...res, state: latestState };
        }
        return { ...res, state: await getCachedStateAsync() };
      } finally {
        hostUpdateBusy = false;
      }
    })();
    return trackInFlight(run);
  }

  async function applyPluginSelfUpdate(pluginId, options = null) {
    const rawRef = ownProp(options, 'ref');
    const ref = rawRef !== undefined ? rawRef : null;
    const allowDowngrade = Boolean(ownProp(options, 'allowDowngrade'));
    const rawDisallow = ownProp(options, 'disallowPermissionExpansionFrom');
    const disallowPermissionExpansionFrom = rawDisallow !== undefined ? rawDisallow : null;
    if (disposed) {
      return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', pluginId, state: await getCachedStateAsync() };
    }
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, pluginId, state: await getCachedStateAsync() };
    }
    if (pluginUpdateBusyIds.has(pluginId)) {
      return { ok: false, reason: 'ERR_PLUGIN_UPDATE_BUSY', pluginId, state: await getCachedStateAsync() };
    }
    pluginUpdateBusyIds.add(pluginId);
    const run = (async () => {
      try {
        const [manifestsById, tsRes, psRes] = await Promise.all([
          readAllRegisteredManifestsAsync(),
          getTrustedSourcesAsync(),
          getPluginSourcesAsync(),
        ]);
        const currentManifest = manifestsById.get(pluginId);
        if (!currentManifest) {
          return { ok: false, reason: 'ERR_MANIFEST_NOT_REGISTERED', pluginId, state: await getCachedStateAsync() };
        }
        const effectiveSource = resolveEffectivePluginSource(pluginId, currentManifest, psRes.plugins);
        if (!effectiveSource) {
          return { ok: false, reason: 'ERR_UPDATE_SOURCE_UNBOUND', pluginId, state: await getCachedStateAsync() };
        }
        if (!tsRes.ok || !tsRes.policy) {
          return { ok: false, reason: tsRes.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED', pluginId, state: await getCachedStateAsync() };
        }

        const installRes = await installAddonFromGitHub({
          repoUrl: `${effectiveSource.owner}/${effectiveSource.repo}`,
          ref,
          addonsDir,
          pluginsRootDir,
          profile,
          hostVersion,
          trustedSourcesPath: effectiveTrustedSourcesPath,
          trustedSourcesPolicy: tsRes.policy,
          expectedPluginId: pluginId,
          minVersionExclusive: currentManifest.version || null,
          allowDowngrade,
          existingPluginSources: psRes.plugins,
          disallowPermissionExpansionFrom,
          fsPort,
          httpsModule,
          lookupFn,
          fetchJson,
          fetchBuffer,
          loadRawManifests,
          loadRawManifestsAsync,
          recordDiag,
        });

        if (!installRes || !installRes.ok) {
          if (disposed) {
            return { ok: false, reason: 'ERR_UPDATE_MANAGER_DISPOSED', pluginId, state: await getCachedStateAsync() };
          }
          return {
            ...(installRes || { ok: false, reason: 'ERR_PLUGIN_UPDATE_FAILED', pluginId }),
            state: await getCachedStateAsync(),
          };
        }

        pluginStateEpochById.set(pluginId, (pluginStateEpochById.get(pluginId) || 0) + 1);
        const recRes = await recordPluginSourceAsync(pluginId, {
          ...installRes,
          boundBy: effectiveSource.boundBy || UPDATE_BIND_SOURCES.INSTALLED,
        }, { allowWhenDisposed: true });
        const sourceRecorded = Boolean(recRes && recRes.ok);
        if (!sourceRecorded) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'PLUGIN_SOURCE_RECORD_ERR',
            `${pluginId}: ${(recRes && recRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED'}`
          );
        }
        if (disposed) {
          return {
            ok: false,
            reason: 'ERR_UPDATE_MANAGER_DISPOSED',
            pluginId,
            sourceRecorded,
            state: await getCachedStateAsync(),
          };
        }
        stateCache.plugins[pluginId] = {
          ok: true,
          pluginId,
          currentVersion: installRes.version,
          latestVersion: installRes.version,
          updateAvailable: false,
          releaseTag: installRes.releaseTag || null,
          releaseUrl: installRes.releaseUrl || null,
          source: `${effectiveSource.owner}/${effectiveSource.repo}`,
          boundBy: effectiveSource.boundBy || UPDATE_BIND_SOURCES.INSTALLED,
          trustedSource: true,
          verifiedTier: installRes.verifiedTier || null,
          signatureVerified: Boolean(installRes.signatureVerified),
          reason: null,
          checkedAt: new Date().toISOString(),
        };
        const statePersisted = await persistUpdateStateAsync();
        if (!statePersisted) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATE_WRITE_ERR', `${pluginId}: ERR_UPDATE_STATE_PERSIST_FAILED`);
        }

        if (!disposed && typeof onPolicyOrAddonsChanged === 'function') {
          try {
            await onPolicyOrAddonsChanged();
          } catch (cbErr) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PLUGIN_UPDATE_RECONCILE_ERR', normalizeSafeReasonCode(String((cbErr && cbErr.code) || ''), 'ERR_PLUGIN_UPDATE_RECONCILE_FAILED'));
          }
        }

        const latestState = await getCachedStateAsync();
        if (!disposed) {
          emitUpdateNotification({ kind: 'plugin-updated', pluginId, result: installRes, state: latestState });
        }

        return {
          ...installRes,
          applied: true,
          sourceRecorded,
          ...(sourceRecorded ? {} : { sourceRecordReason: (recRes && recRes.reason) || 'ERR_PLUGIN_SOURCES_WRITE_FAILED' }),
          statePersisted,
          state: latestState,
        };
      } finally {
        pluginUpdateBusyIds.delete(pluginId);
      }
    })();
    return trackInFlight(run);
  }

  function formatPluginSelfUpdateStatus(pluginId, manifest, effectiveSource, pendingTrustApproval) {
    const rawCachedPlugin = getOwnPlainRecord(stateCache.plugins, pluginId);
    const installedVersion = manifest && typeof manifest.version === 'string' ? manifest.version : null;
    const cachedPlugin = rawCachedPlugin
      ? reconcilePluginUpdateRecord(rawCachedPlugin, installedVersion).record
      : null;
    const hostSummary = buildHostSummary();
    return {
      ok: true,
      supported: true,
      pluginId,
      currentVersion: installedVersion || (cachedPlugin && cachedPlugin.currentVersion) || null,
      latestVersion: (cachedPlugin && cachedPlugin.latestVersion) || installedVersion || null,
      updateAvailable: Boolean(cachedPlugin && cachedPlugin.updateAvailable),
      releaseTag: (cachedPlugin && cachedPlugin.releaseTag) || null,
      releaseUrl: (cachedPlugin && cachedPlugin.releaseUrl) || null,
      publishedAt: (cachedPlugin && cachedPlugin.publishedAt) || null,
      source: (cachedPlugin && cachedPlugin.source) || (effectiveSource ? `${effectiveSource.owner}/${effectiveSource.repo}` : null),
      trustedSource: cachedPlugin ? Boolean(cachedPlugin.trustedSource) : Boolean(effectiveSource),
      reason: (cachedPlugin && cachedPlugin.reason) || null,
      checkedAt: (cachedPlugin && cachedPlugin.checkedAt) || null,
      pendingTrustApproval: Boolean(pendingTrustApproval),
      host: {
        currentVersion: hostSummary.currentVersion,
        latestVersion: hostSummary.latestVersion,
        updateAvailable: hostSummary.updateAvailable,
        restartRequired: hostSummary.restartRequired,
        stagedVersion: hostSummary.stagedVersion,
      },
    };
  }

  function getPluginSelfUpdateStatus(pluginId, options = null) {
    const pendingTrustApproval = Boolean(ownProp(options, 'pendingTrustApproval'));
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) {
      return makeUpdateFailure({ ok: false, supported: true, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    const manifestsById = readAllRegisteredManifests();
    const manifest = manifestsById.get(pluginId);
    const effectiveSource = manifest ? resolveEffectivePluginSource(pluginId, manifest) : null;
    return formatPluginSelfUpdateStatus(pluginId, manifest, effectiveSource, pendingTrustApproval);
  }

  async function getPluginSelfUpdateStatusAsync(pluginId, options = null) {
    const pendingTrustApproval = Boolean(ownProp(options, 'pendingTrustApproval'));
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) {
      return makeUpdateFailure({ ok: false, supported: true, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    const [manifestsById, psRes] = await Promise.all([readAllRegisteredManifestsAsync(), getPluginSourcesAsync()]);
    const manifest = manifestsById.get(pluginId);
    const effectiveSource = manifest ? resolveEffectivePluginSource(pluginId, manifest, psRes.plugins) : null;
    return formatPluginSelfUpdateStatus(pluginId, manifest, effectiveSource, pendingTrustApproval);
  }

  async function checkPluginSelfUpdate(pluginId, options = null) {
    const pendingTrustApproval = Boolean(ownProp(options, 'pendingTrustApproval'));
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) {
      return makeUpdateFailure({ ok: false, supported: true, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    const lastTs = lastPluginCheckAt.get(pluginId) || 0;
    if (lastTs > 0 && Date.now() - lastTs < pluginCheckCooldownMs && getOwnPlainRecord(stateCache.plugins, pluginId)) {
      return getPluginSelfUpdateStatusAsync(pluginId, { pendingTrustApproval });
    }
    await checkAllUpdates({ target: UPDATE_TARGETS.PLUGINS, pluginId });
    return getPluginSelfUpdateStatusAsync(pluginId, { pendingTrustApproval });
  }

  async function requestPluginSelfUpdate(pluginId) {
    const idCheck = validatePluginId(pluginId);
    if (!idCheck.ok) {
      return makeUpdateFailure({ ok: false, supported: true, applied: false, pluginId, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    const nowMs = Date.now();
    const prevReqAt = lastPluginRequestAt.get(pluginId) || 0;
    if (prevReqAt > 0 && nowMs - prevReqAt < pluginRequestCooldownMs) {
      return makeUpdateFailure({
        ok: false,
        supported: true,
        applied: false,
        pluginId,
        reason: 'ERR_UPDATE_REQUEST_RATE_LIMITED',
      });
    }
    if (pluginUpdateBusyIds.has(pluginId)) {
      return makeUpdateFailure({ ok: false, supported: true, applied: false, pluginId, reason: 'ERR_PLUGIN_UPDATE_BUSY' });
    }
    const tsRes = await getTrustedSourcesAsync();
    if (!tsRes.ok || !tsRes.policy) {
      return makeUpdateFailure({
        ok: false,
        supported: true,
        applied: false,
        pluginId,
        reason: tsRes.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED',
      });
    }
    const au = tsRes.policy.autoUpdate || {};
    if (au.enabled === false) {
      return makeUpdateFailure({
        ok: false,
        supported: true,
        applied: false,
        requiresHostApproval: true,
        pluginId,
        reason: 'ERR_AUTO_UPDATE_DISABLED_BY_POLICY',
      });
    }
    const currentManifest = (await readAllRegisteredManifestsAsync()).get(pluginId);
    if (!currentManifest) {
      return makeUpdateFailure({ ok: false, supported: true, applied: false, pluginId, reason: 'ERR_MANIFEST_NOT_REGISTERED' });
    }
    const effectiveTrust = currentManifest.trustLevel === TRUST_LEVELS.TRUSTED ? TRUST_LEVELS.TRUSTED : TRUST_LEVELS.RESTRICTED;
    if (effectiveTrust === TRUST_LEVELS.TRUSTED) {
      return makeUpdateFailure({
        ok: false,
        supported: true,
        applied: false,
        requiresHostApproval: true,
        pluginId,
        reason: 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL',
      });
    }
    if (!au.autoApplyRestrictedPlugins) {
      return makeUpdateFailure({
        ok: false,
        supported: true,
        applied: false,
        requiresHostApproval: true,
        pluginId,
        reason: 'ERR_SELF_UPDATE_POLICY_DISABLED',
      });
    }
    lastPluginRequestAt.set(pluginId, nowMs);

    const res = await applyPluginSelfUpdate(pluginId, {
      disallowPermissionExpansionFrom: currentManifest,
    });
    const out = {
      ok: Boolean(res && res.ok),
      supported: true,
      applied: Boolean(res && res.applied),
      pluginId,
      version: res && res.version ? res.version : null,
      requiresTrustApproval: Boolean(res && res.requiresTrustApproval),
      requiresHostApproval: Boolean(res && res.requiresHostApproval),
      expandedPermissions: Array.isArray(res && res.expandedPermissions) ? res.expandedPermissions : undefined,
      liveRendererBundleSha256: (res && res.liveRendererBundleSha256) || null,
      verifiedTier: (res && res.verifiedTier) || null,
      signatureVerified: Boolean(res && res.signatureVerified),
      reason: (res && res.reason) || null,
    };
    if (!out.ok) {
      out.diagnostic =
        res && res.diagnostic && typeof res.diagnostic === 'object'
          ? res.diagnostic
          : normalizeHostDiagnostic({ code: out.reason || 'ERR_PLUGIN_UPDATE_FAILED' });
    }
    return out;
  }

  async function runScheduledTick() {
    if (disposed) return;
    const tickPromise = (async () => {
      const tsRes = await getTrustedSourcesAsync();
      if (!tsRes.ok || !tsRes.policy) return;
      const au = tsRes.policy.autoUpdate || {};
      if (!au.enabled) return;

      const checkRes = await checkAllUpdates({ target: UPDATE_TARGETS.ALL });
      if (disposed || !checkRes || !checkRes.ok) return;

      if (au.autoApplyHost && checkRes.host && checkRes.host.updateAvailable && !stateCache.pendingHostRestart) {
        await applyHostSelfUpdate();
      }
      if (disposed) return;
      if (au.autoApplyRestrictedPlugins) {
        const manifestsById = await readAllRegisteredManifestsAsync();
        const pluginEntries = Object.entries(checkRes.plugins || {});
        for (let i = 0; i < pluginEntries.length; i += 1) {
          if (disposed) break;
          const [pId, pInfo] = pluginEntries[i];
          const m = manifestsById.get(pId);
          if (pInfo && pInfo.updateAvailable && m && m.trustLevel === TRUST_LEVELS.RESTRICTED) {
            await applyPluginSelfUpdate(pId, { disallowPermissionExpansionFrom: m });
          }
        }
      }
    })();
    return trackInFlight(tickPromise);
  }

  function startScheduler() {
    if (disposed || disableScheduler) return;
    if (startupTimer || intervalTimer) return;
    const tsRes = getTrustedSources();
    const au = tsRes.ok && tsRes.policy ? tsRes.policy.autoUpdate : null;
    if (!au || !au.enabled || !au.checkIntervalHours || au.checkIntervalHours <= 0) {
      return;
    }

    const intervalMs = Math.max(60 * 1000, Math.round(au.checkIntervalHours * 3600 * 1000));
    startupTimer = setTimeout(() => {
      startupTimer = null;
      void runScheduledTick().catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SCHEDULER_TICK_ERR', err && err.code ? String(err.code) : 'ERR_UPDATE_TICK_FAILED');
      });
    }, Math.max(0, initialDelayMs));
    if (startupTimer && typeof startupTimer.unref === 'function') {
      startupTimer.unref();
    }

    intervalTimer = setInterval(() => {
      void runScheduledTick().catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_SCHEDULER_TICK_ERR', err && err.code ? String(err.code) : 'ERR_UPDATE_TICK_FAILED');
      });
    }, intervalMs);
    if (intervalTimer && typeof intervalTimer.unref === 'function') {
      intervalTimer.unref();
    }
  }

  function dispose() {
    disposed = true;
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (intervalTimer) {
      clearInterval(intervalTimer);
      intervalTimer = null;
    }
    if (inFlightOps.size === 0) {
      return Promise.resolve();
    }
    return Promise.allSettled(Array.from(inFlightOps)).then(() => {});
  }

  return Object.freeze({
    getTrustedSources,
    getTrustedSourcesAsync,
    updateTrustedSources,
    updateTrustedSourcesAsync,
    getPluginSources,
    getPluginSourcesAsync,
    recordPluginSource,
    recordPluginSourceAsync,
    resolveEffectivePluginSource,
    bindPluginSource,
    bindPluginSourceAsync,
    getCachedState,
    getCachedStateAsync,
    checkAllUpdates,
    applyHostUpdate: applyHostSelfUpdate,
    applyPluginUpdate: applyPluginSelfUpdate,
    getPluginSelfUpdateStatus,
    getPluginSelfUpdateStatusAsync,
    checkPluginSelfUpdate,
    requestPluginSelfUpdate,
    startScheduler,
    dispose,
  });
}

module.exports = {
  DEFAULT_PLUGIN_SOURCES_FILENAME,
  DEFAULT_UPDATE_STATE_FILENAME,
  DEFAULT_PLUGIN_CHECK_COOLDOWN_MS,
  isPendingHostRestartSatisfied,
  reconcilePluginUpdateRecord,
  createUpdateManager,
};
