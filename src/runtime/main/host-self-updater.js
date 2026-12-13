'use strict';

/**
 * Extenra Host Self-Updater (Extenra v3.7.0).
 *
 * - Zero external dependencies (Node built-ins + Extenra core/runtime modules).
 * - Strictly vendor-neutral (SOLID #0).
 * - Checks & applies verified Extenra releases:
 *   1. Validates host source against `trusted-sources.json` (`hostSource`).
 *   2. Verifies immutable non-draft GitHub release metadata, optional Ed25519 signature +
 *      `SHA256SUMS.txt` + GitHub `asset.digest`, and strict SemVer anti-downgrade.
 *   3. Extracts safely via `extractTarGzSafe` and re-hashes EVERY file in
 *      `build-manifest.json` + root `buildSha256` before staging.
 *   4. Stages immutably into `<runtimeBaseDir>/<newBuildSha8>/`, writes `.prev.js`
 *      rollback backup, and atomically swaps `addon-host-loader.js` with full compensation
 *      rollback on error (never kills a running Electron process).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseSemver, compareSemver } = require('../../core/manifest-validator');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { ASSET_VERIFICATION_TIERS, BOUNDED_READ_FAILURE_KINDS, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const { parseSafeJson } = require('../shared/safe-json');
const { sha256Hex } = require('./trust-verifier');
const {
  loadTrustedSourcesPolicy,
  normalizeTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
} = require('./trusted-asset-verifier');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
} = require('./fs-safety');
const {
  createGitHubFetchers,
  extractTarGzSafe,
  lstatSafeNoFollow,
  writeAtomicUtf8File,
  removePathWithRetries,
  renamePathWithRetries,
} = require('./github-addon-installer');

const REQUIRED_RUNTIME_FILES = Object.freeze([
  'build-manifest.json',
  'main/init-main.js',
  'preload/preload-bridge.cjs',
  'renderer/kernel-bundle.cjs',
]);

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/**
 * Normalizes tag to semver.
 *
 * @param {string} rawTag
 * @returns {string | null}
 */
function normalizeTagToSemver(rawTag) {
  if (typeof rawTag !== 'string') return null;
  const clean = rawTag.trim().replace(/^[vV]/, '');
  if (!clean) return null;
  return parseSemver(clean) ? clean : null;
}

function resolveHostSourceOrError(policy) {
  const hs = policy && policy.hostSource ? policy.hostSource : null;
  if (!hs || !hs.owner || !hs.repo) {
    return { ok: false, reason: 'ERR_TRUSTED_HOST_SOURCE_UNCONFIGURED' };
  }
  const sourceEval = evaluateTrustedSource({ owner: hs.owner, repo: hs.repo, isHost: true }, policy);
  if (!sourceEval.ok) {
    return { ok: false, reason: sourceEval.reason };
  }
  return { ok: true, hostSource: hs, sourceEval };
}

function summarizeReleaseAssets(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const hasRuntimeArchiveAsset = list.some(
    (a) => a && typeof a.name === 'string' && /^extenra(?:-runtime)?(?:-[\w.-]+)?\.tar\.gz$/i.test(a.name)
  );
  const hasChecksumAsset = list.some(
    (a) =>
      a &&
      typeof a.name === 'string' &&
      /^(?:sha256sums(?:\.txt)?|checksums\.(?:sha256|txt))$/i.test(a.name)
  );
  const hasSignatureAsset = list.some(
    (a) => a && typeof a.name === 'string' && /\.sig$/i.test(a.name)
  );
  return { hasRuntimeArchiveAsset, hasChecksumAsset, hasSignatureAsset };
}

function toClosedUpdateReason(err, fallbackCode) {
  const msg = err && typeof err.message === 'string' ? err.message.trim() : '';
  return isStrictDiagnosticCode(msg) ? msg : fallbackCode;
}

function loadActiveTrustedPolicy(trustedSourcesPath, trustedSourcesPolicy) {
  if (trustedSourcesPolicy) {
    try {
      return { ok: true, policy: normalizeTrustedSourcesPolicy(trustedSourcesPolicy) };
    } catch (err) {
      const reason = toClosedUpdateReason(err, 'ERR_TRUSTED_SOURCES_CORRUPTED');
      return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }), policy: null };
    }
  }
  return loadTrustedSourcesPolicy(trustedSourcesPath);
}

/**
 * Checks host update.
 *
 * @param {{ currentHostVersion?: unknown, trustedSourcesPath?: unknown | null, trustedSourcesPolicy?: unknown | null, httpsModule?: unknown | null, lookupFn?: unknown | null, fetchJson?: unknown | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function checkHostUpdate({
  currentHostVersion,
  trustedSourcesPath = null,
  trustedSourcesPolicy = null,
  httpsModule = null,
  lookupFn = null,
  fetchJson = null,
} = {}) {
  const checkedAt = new Date().toISOString();
  const loadedPolicy = loadActiveTrustedPolicy(trustedSourcesPath, trustedSourcesPolicy);
  if (!loadedPolicy.ok || !loadedPolicy.policy) {
    const reason = loadedPolicy.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED';
    return {
      ok: false,
      reason,
      diagnostic: loadedPolicy.diagnostic || normalizeHostDiagnostic({ code: reason }),
      checkedAt,
    };
  }
  const policy = loadedPolicy.policy;
  const hostCheck = resolveHostSourceOrError(policy);
  if (!hostCheck.ok) {
    return { ok: false, reason: hostCheck.reason, checkedAt };
  }
  const { hostSource, sourceEval } = hostCheck;
  const { fetchJsonFn } = createGitHubFetchers({
    httpsModule,
    lookupFn,
    hostVersion: currentHostVersion || HOST_VERSION,
    fetchJson,
  });

  const latestUrl = `https://api.github.com/repos/${hostSource.owner}/${hostSource.repo}/releases/latest`;
  const res = await fetchJsonFn(latestUrl);
  if (!res || !res.ok || !res.data) {
    return {
      ok: false,
      reason: (res && res.reason) || 'ERR_GITHUB_API_FAILED',
      currentVersion: currentHostVersion || null,
      source: `${hostSource.owner}/${hostSource.repo}`,
      checkedAt,
    };
  }

  const relMeta = verifyGitHubReleaseMetadata(res.data, policy);
  if (!relMeta.ok) {
    return {
      ok: false,
      reason: relMeta.reason,
      currentVersion: currentHostVersion || null,
      source: `${hostSource.owner}/${hostSource.repo}`,
      checkedAt,
    };
  }

  const latestVersion = normalizeTagToSemver(relMeta.tagName);
  if (!latestVersion) {
    return {
      ok: false,
      reason: 'ERR_HOST_RELEASE_INVALID_VERSION',
      currentVersion: currentHostVersion || null,
      releaseTag: relMeta.tagName,
      checkedAt,
    };
  }

  const cmp = currentHostVersion ? compareSemver(latestVersion, currentHostVersion) : 1;
  if (cmp === null) {
    return {
      ok: false,
      reason: 'ERR_INVALID_HOST_VERSION',
      currentVersion: currentHostVersion || null,
      latestVersion,
      checkedAt,
    };
  }

  const assetFlags = summarizeReleaseAssets(relMeta.assets);
  const updateAvailable = cmp > 0;

  return {
    ok: true,
    reason: null,
    currentVersion: currentHostVersion,
    latestVersion,
    updateAvailable,
    releaseTag: relMeta.tagName,
    releaseUrl: relMeta.releaseUrl,
    publishedAt: relMeta.publishedAt,
    prerelease: relMeta.prerelease,
    source: `${hostSource.owner}/${hostSource.repo}`,
    trustedSource: true,
    requiresSignature: Boolean(sourceEval.requireSignature),
    ...assetFlags,
    checkedAt,
  };
}

/**
 * Verifies every file SHA-256 and required entry inside a staged `dist/runtime/` tree against `build-manifest.json`.
 *
 * @param {string} runtimeDir
 * @returns {{ ok: boolean, reason: string | null, file?: string, buildSha8?: string, buildSha256?: string, fileCount?: number }}
 */
function verifyDistRuntimeTreeIntegrity(runtimeDir) {
  if (!runtimeDir || typeof runtimeDir !== 'string') {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  }
  const dirStat = lstatSafeNoFollow(runtimeDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  }
  const realRuntimeDir = fs.realpathSync(runtimeDir);
  const manifestPath = path.join(realRuntimeDir, 'build-manifest.json');
  const manifestRead = readFileBoundedNoFollowSync(manifestPath, { maxBytes: 512 * 1024, encoding: 'utf8' });
  if (!manifestRead.ok || typeof manifestRead.text !== 'string') {
    if (manifestRead.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK) {
      return { ok: false, reason: 'ERR_SYMLINK_NOT_ALLOWED' };
    }
    return { ok: false, reason: 'ERR_RUNTIME_BUILD_MANIFEST_MISSING' };
  }

  let buildManifest;
  try {
    buildManifest = parseSafeJson(manifestRead.text);
  } catch (_err) {
    return { ok: false, reason: 'ERR_RUNTIME_BUILD_MANIFEST_INVALID' };
  }
  if (
    !buildManifest ||
    typeof buildManifest !== 'object' ||
    Array.isArray(buildManifest) ||
    typeof buildManifest.buildSha8 !== 'string' ||
    !/^[a-f0-9]{8}$/.test(buildManifest.buildSha8) ||
    typeof buildManifest.buildSha256 !== 'string' ||
    !SHA256_HEX_RE.test(buildManifest.buildSha256) ||
    !buildManifest.files ||
    typeof buildManifest.files !== 'object' ||
    Array.isArray(buildManifest.files)
  ) {
    return { ok: false, reason: 'ERR_RUNTIME_BUILD_MANIFEST_INVALID' };
  }

  for (let i = 0; i < REQUIRED_RUNTIME_FILES.length; i += 1) {
    const reqRel = REQUIRED_RUNTIME_FILES[i];
    const reqFull = path.join(realRuntimeDir, ...reqRel.split('/'));
    const st = lstatSafeNoFollow(reqFull);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_MISSING:${reqRel}` };
    }
    if (reqRel !== 'build-manifest.json' && !Object.hasOwn(buildManifest.files, reqRel)) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_UNLISTED:${reqRel}` };
    }
  }

  const keys = Object.keys(buildManifest.files).sort((a, b) => (a < b ? -1 : Number(a > b)));
  if (Number.isInteger(buildManifest.fileCount) && keys.length !== buildManifest.fileCount) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }

  const hasher = crypto.createHash('sha256');
  for (let i = 0; i < keys.length; i += 1) {
    const rel = keys[i];
    const expectedHash = buildManifest.files[rel];
    if (
      typeof rel !== 'string' ||
      !rel ||
      rel.includes('\\') ||
      rel.includes('..') ||
      rel.startsWith('/') ||
      typeof expectedHash !== 'string' ||
      !SHA256_HEX_RE.test(expectedHash)
    ) {
      return { ok: false, reason: 'ERR_RUNTIME_BUILD_MANIFEST_INVALID' };
    }
    const full = path.join(realRuntimeDir, ...rel.split('/'));
    const checkRel = path.relative(realRuntimeDir, path.resolve(full));
    if (!checkRel || checkRel.startsWith('..') || path.isAbsolute(checkRel)) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const fileRead = readFileBoundedNoFollowSync(full, { maxBytes: 16 * 1024 * 1024 });
    if (!fileRead.ok || !fileRead.buffer) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const actualHash = sha256Hex(fileRead.buffer);
    if (actualHash !== expectedHash) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH', file: rel };
    }
    hasher.update(`${rel}\0${actualHash}\n`, 'utf8');
  }

  const computedRootSha256 = hasher.digest('hex');
  if (
    computedRootSha256 !== buildManifest.buildSha256 ||
    computedRootSha256.slice(0, 8) !== buildManifest.buildSha8
  ) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }

  return {
    ok: true,
    reason: null,
    buildSha8: buildManifest.buildSha8,
    buildSha256: buildManifest.buildSha256,
    fileCount: keys.length,
  };
}

function locateExtractedRuntimeDir(extractDir) {
  const candidates = [
    path.join(extractDir, 'dist', 'runtime'),
    path.join(extractDir, 'runtime'),
    extractDir,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const bm = path.join(candidates[i], 'build-manifest.json');
    const st = lstatSafeNoFollow(bm);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      return candidates[i];
    }
  }
  return null;
}

function copyTreeNoSymlink(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    const st = lstatSafeNoFollow(s);
    if (!st || st.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
    if (st.isDirectory()) {
      copyTreeNoSymlink(s, d);
    } else if (st.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function replaceJsKeyValue(line, keyName, nextValue) {
  for (const keyToken of [`${keyName}:`, `"${keyName}":`, `'${keyName}':`]) {
    const idx = line.indexOf(keyToken);
    if (idx === -1) continue;
    const afterColon = idx + keyToken.length;
    const quote = line[afterColon];
    if (quote !== '"' && quote !== "'") continue;
    const end = line.indexOf(quote, afterColon + 1);
    if (end !== -1) {
      return `${line.slice(0, afterColon + 1)}${nextValue}${line.slice(end)}`;
    }
  }
  return line;
}

function replaceRuntimeDirSegment(line, nextBuildSha8) {
  if (!line.includes('RUNTIME_DIR')) return { line, replaced: false };
  const markers = ['runtime/', 'runtime\\\\', 'runtime\\'];
  for (let m = 0; m < markers.length; m += 1) {
    const marker = markers[m];
    const idx = line.lastIndexOf(marker);
    if (idx === -1) continue;
    const segStart = idx + marker.length;
    const rest = line.slice(segStart);
    const quoteIdx = rest.search(/["']/);
    if (quoteIdx <= 0) continue;
    const oldSeg = rest.slice(0, quoteIdx);
    if (oldSeg === 'dev' || /^[a-f0-9]{8}$/.test(oldSeg)) {
      return {
        line: `${line.slice(0, segStart)}${nextBuildSha8}${line.slice(segStart + quoteIdx)}`,
        replaced: true,
      };
    }
  }
  return { line, replaced: false };
}

/**
 * Patches loader shim version and runtime.
 *
 * @param {string} shimSource
 * @param {{ nextVersion?: unknown, nextBuildSha8?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function patchLoaderShimVersionAndRuntime(shimSource, { nextVersion, nextBuildSha8 } = {}) {
  if (typeof shimSource !== 'string' || !shimSource.trim()) {
    return { ok: false, reason: 'ERR_LOADER_SHIM_MISSING', source: null };
  }
  if (
    typeof nextVersion !== 'string' ||
    !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion) ||
    !parseSemver(nextVersion) ||
    typeof nextBuildSha8 !== 'string' ||
    !/^[a-f0-9]{8}$/.test(nextBuildSha8)
  ) {
    return { ok: false, reason: 'ERR_LOADER_SHIM_PATCH_FAILED', source: null };
  }

  const lines = shimSource.split(/\r?\n/);
  let runtimeDirLineFound = false;
  let runtimeDirUpdated = false;
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    if (line.startsWith('// Auto-generated thin v') && line.endsWith('entry shim.')) {
      line = `// Auto-generated thin v${nextVersion} entry shim.`;
    }
    line = replaceJsKeyValue(line, 'hostVersion', nextVersion);
    line = replaceJsKeyValue(line, 'buildSha8', nextBuildSha8);
    if (line.includes('const RUNTIME_DIR')) {
      runtimeDirLineFound = true;
      const rep = replaceRuntimeDirSegment(line, nextBuildSha8);
      line = rep.line;
      if (rep.replaced) runtimeDirUpdated = true;
    } else if (line.includes('RUNTIME_DIR')) {
      const rep = replaceRuntimeDirSegment(line, nextBuildSha8);
      line = rep.line;
      if (rep.replaced) runtimeDirUpdated = true;
    }
    lines[i] = line;
  }

  const updated = lines.join('\n');
  if (
    !runtimeDirLineFound ||
    !runtimeDirUpdated ||
    !updated.includes(nextVersion) ||
    !updated.includes(nextBuildSha8) ||
    !updated.includes('module.exports=')
  ) {
    return { ok: false, reason: 'ERR_LOADER_SHIM_PATCH_FAILED', source: null };
  }

  return { ok: true, reason: null, source: updated };
}

function findHostRuntimeArchiveAsset(releaseAssets, targetVersion, releaseTag) {
  const list = Array.isArray(releaseAssets) ? releaseAssets : [];
  const candidates = [
    `extenra-runtime-v${targetVersion}.tar.gz`,
    `extenra-runtime-${targetVersion}.tar.gz`,
    `extenra-runtime-${releaseTag}.tar.gz`,
    'extenra-runtime.tar.gz',
    `extenra-v${targetVersion}.tar.gz`,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const hit = list.find((a) => a && a.name === candidates[i] && typeof a.browser_download_url === 'string');
    if (hit) return hit;
  }
  return list.find(
    (a) => a && typeof a.name === 'string' && /^extenra(?:-runtime)?(?:-[\w.-]+)?\.tar\.gz$/i.test(a.name) && typeof a.browser_download_url === 'string'
  ) || null;
}

/**
 * Applies host update.
 *
 * @param {{ currentHostVersion?: unknown, hostDataDir?: unknown | null, loaderScriptPath?: unknown | null, runtimeBaseDir?: unknown | null, ref?: unknown | null, allowDowngrade?: boolean, trustedSourcesPath?: unknown | null, trustedSourcesPolicy?: unknown | null, httpsModule?: unknown | null, lookupFn?: unknown | null, fetchJson?: unknown | null, fetchBuffer?: unknown | null, fsPromises?: unknown, recordDiag?: unknown }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function applyHostUpdate({
  currentHostVersion,
  hostDataDir = null,
  loaderScriptPath = null,
  runtimeBaseDir = null,
  ref = null,
  allowDowngrade = false,
  trustedSourcesPath = null,
  trustedSourcesPolicy = null,
  httpsModule = null,
  lookupFn = null,
  fetchJson = null,
  fetchBuffer = null,
  fsPromises = fs.promises,
  recordDiag = () => {},
} = {}) {
  const effectiveLoaderPath = loaderScriptPath || (hostDataDir ? path.join(hostDataDir, 'addon-host-loader.js') : null);
  const effectiveRuntimeBase = runtimeBaseDir || (hostDataDir ? path.join(hostDataDir, 'runtime') : null);
  if (!effectiveLoaderPath || !effectiveRuntimeBase) {
    return { ok: false, reason: 'ERR_HOST_PATHS_UNCONFIGURED' };
  }
  if (
    (hostDataDir && isUnsafePlatformPath(hostDataDir)) ||
    isUnsafePlatformPath(effectiveLoaderPath) ||
    isUnsafePlatformPath(effectiveRuntimeBase)
  ) {
    return { ok: false, reason: 'ERR_UNSAFE_PLATFORM_PATH' };
  }
  let loaderStat = null;
  try {
    if (hasUnsafeAncestorDirectory(effectiveLoaderPath) || hasUnsafeAncestorDirectory(effectiveRuntimeBase)) {
      return { ok: false, reason: 'ERR_SYMLINK_NOT_ALLOWED' };
    }
    const preBaseStat = lstatSafeNoFollow(effectiveRuntimeBase);
    if (preBaseStat && (preBaseStat.isSymbolicLink() || !preBaseStat.isDirectory())) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    loaderStat = lstatSafeNoFollow(effectiveLoaderPath);
  } catch (_preErr) {
    return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
  }
  if (!loaderStat || loaderStat.isSymbolicLink() || !loaderStat.isFile()) {
    return { ok: false, reason: 'ERR_HOST_NOT_INSTALLED' };
  }

  const loadedPolicy = loadActiveTrustedPolicy(trustedSourcesPath, trustedSourcesPolicy);
  if (!loadedPolicy.ok || !loadedPolicy.policy) {
    const reason = loadedPolicy.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED';
    return {
      ok: false,
      reason,
      diagnostic: loadedPolicy.diagnostic || normalizeHostDiagnostic({ code: reason }),
    };
  }
  const policy = loadedPolicy.policy;
  const hostCheck = resolveHostSourceOrError(policy);
  if (!hostCheck.ok) {
    return { ok: false, reason: hostCheck.reason };
  }
  const { hostSource, sourceEval } = hostCheck;
  const { fetchJsonFn, fetchBufferFn } = createGitHubFetchers({
    httpsModule,
    lookupFn,
    hostVersion: currentHostVersion || HOST_VERSION,
    fetchJson,
    fetchBuffer,
  });

  const apiUrl = ref
    ? `https://api.github.com/repos/${hostSource.owner}/${hostSource.repo}/releases/tags/${encodeURIComponent(String(ref).trim())}`
    : `https://api.github.com/repos/${hostSource.owner}/${hostSource.repo}/releases/latest`;
  const relRes = await fetchJsonFn(apiUrl);
  if (!relRes || !relRes.ok || !relRes.data) {
    return { ok: false, reason: (relRes && relRes.reason) || 'ERR_GITHUB_API_FAILED' };
  }

  const relMeta = verifyGitHubReleaseMetadata(relRes.data, policy);
  if (!relMeta.ok) {
    return { ok: false, reason: relMeta.reason };
  }
  const targetVersion = normalizeTagToSemver(relMeta.tagName);
  if (!targetVersion) {
    return { ok: false, reason: 'ERR_HOST_RELEASE_INVALID_VERSION', releaseTag: relMeta.tagName };
  }

  if (!allowDowngrade && currentHostVersion) {
    const cmp = compareSemver(targetVersion, currentHostVersion);
    if (cmp === null || cmp <= 0) {
      return {
        ok: false,
        reason: cmp === 0 ? 'ERR_ALREADY_UP_TO_DATE' : 'ERR_UPDATE_DOWNGRADE_BLOCKED',
        currentVersion: currentHostVersion,
        candidateVersion: targetVersion,
      };
    }
  }

  const releaseVerify = await verifyReleaseChecksumsAndSignature({
    releaseAssets: relMeta.assets,
    sourceRule: sourceEval,
    policy,
    fetchBufferFn,
  });
  if (!releaseVerify.ok) {
    return { ok: false, reason: releaseVerify.reason };
  }

  const archiveAsset = findHostRuntimeArchiveAsset(relMeta.assets, targetVersion, relMeta.tagName);
  let archiveBuffer = null;
  let archiveSha256 = null;
  let verifiedTier = ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG;

  if (archiveAsset) {
    const dlRes = await fetchBufferFn(archiveAsset.browser_download_url);
    if (!dlRes || !dlRes.ok || !dlRes.buffer) {
      return { ok: false, reason: (dlRes && dlRes.reason) || 'ERR_GITHUB_DOWNLOAD_FAILED' };
    }
    const hasPublishedChecksums = Boolean(releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0);
    const integrity = verifyDownloadedAssetIntegrity({
      assetName: archiveAsset.name,
      buffer: dlRes.buffer,
      releaseAsset: archiveAsset,
      checksumsMap: releaseVerify.checksumsMap,
      requireInChecksums: Boolean(sourceEval.requireSignature || hasPublishedChecksums),
    });
    if (!integrity.ok) {
      return { ok: false, reason: integrity.reason };
    }
    archiveBuffer = dlRes.buffer;
    archiveSha256 = integrity.sha256;
    if (integrity.verifiedByChecksums) {
      verifiedTier = releaseVerify.signatureVerified
        ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
        : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
    } else if (integrity.verifiedByDigest) {
      verifiedTier = ASSET_VERIFICATION_TIERS.RELEASE_DIGEST_VERIFIED;
    }
  } else {
    if (sourceEval.requireSignature || (releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0)) {
      return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING' };
    }
    const tarballUrl = `https://codeload.github.com/${hostSource.owner}/${hostSource.repo}/tar.gz/${encodeURIComponent(relMeta.tagName)}`;
    const dlRes = await fetchBufferFn(tarballUrl);
    if (!dlRes || !dlRes.ok || !dlRes.buffer) {
      return { ok: false, reason: (dlRes && dlRes.reason) || 'ERR_GITHUB_DOWNLOAD_FAILED' };
    }
    archiveBuffer = dlRes.buffer;
    archiveSha256 = sha256Hex(archiveBuffer);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-self-upd-'));
  let targetRuntimeDir = null;
  let stageTmp = null;
  let runtimeBackupDir = null;
  let createdNewRuntime = false;
  let replacedExistingRuntime = false;
  let prevLoaderContent = null;
  let loaderSwapped = false;

  try {
    const extractDir = path.join(tmpRoot, 'extracted');
    try {
      extractTarGzSafe(archiveBuffer, extractDir);
    } catch (err) {
      const reason = toClosedUpdateReason(err, 'ERR_ARCHIVE_EXTRACT_FAILED');
      return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
    }

    const pkgPath = path.join(extractDir, 'package.json');
    const pkgRead = readFileBoundedNoFollowSync(pkgPath, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (pkgRead.ok && typeof pkgRead.text === 'string') {
      try {
        const extractedPkg = parseSafeJson(pkgRead.text);
        if (extractedPkg && typeof extractedPkg.version === 'string' && extractedPkg.version.trim() !== targetVersion) {
          return {
            ok: false,
            reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH',
            expectedVersion: targetVersion,
            foundVersion: extractedPkg.version,
          };
        }
      } catch (_pkgErr) {
        return { ok: false, reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH' };
      }
    } else if (pkgRead.kind !== BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return { ok: false, reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH' };
    }

    const extractedRuntimeDir = locateExtractedRuntimeDir(extractDir);
    if (!extractedRuntimeDir) {
      return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
    }

    const treeCheck = verifyDistRuntimeTreeIntegrity(extractedRuntimeDir);
    if (!treeCheck.ok) {
      return { ok: false, reason: treeCheck.reason };
    }

    if (hasUnsafeAncestorDirectory(effectiveRuntimeBase)) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    fs.mkdirSync(effectiveRuntimeBase, { recursive: true, mode: 0o700 });
    if (hasUnsafeAncestorDirectory(effectiveRuntimeBase)) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    const baseStat = lstatSafeNoFollow(effectiveRuntimeBase);
    if (!baseStat || baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    try {
      fs.chmodSync(effectiveRuntimeBase, 0o700);
    } catch (_chmodErr) {}

    targetRuntimeDir = path.join(effectiveRuntimeBase, treeCheck.buildSha8);
    const existingRuntimeStat = lstatSafeNoFollow(targetRuntimeDir);
    if (existingRuntimeStat && existingRuntimeStat.isSymbolicLink()) {
      return { ok: false, reason: 'ERR_SYMLINK_NOT_ALLOWED' };
    }

    if (!existingRuntimeStat || !verifyDistRuntimeTreeIntegrity(targetRuntimeDir).ok) {
      stageTmp = path.join(effectiveRuntimeBase, `.stage.${treeCheck.buildSha8}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`);
      copyTreeNoSymlink(extractedRuntimeDir, stageTmp);
      const stagedCheck = verifyDistRuntimeTreeIntegrity(stageTmp);
      if (!stagedCheck.ok) {
        return { ok: false, reason: stagedCheck.reason };
      }
      if (existingRuntimeStat) {
        runtimeBackupDir = path.join(
          effectiveRuntimeBase,
          `.bak.${treeCheck.buildSha8}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
        );
        await renamePathWithRetries(targetRuntimeDir, runtimeBackupDir, { fsPromises });
        try {
          await renamePathWithRetries(stageTmp, targetRuntimeDir, { fsPromises });
          stageTmp = null;
          replacedExistingRuntime = true;
        } catch (swapErr) {
          try {
            await renamePathWithRetries(runtimeBackupDir, targetRuntimeDir, { fsPromises });
            runtimeBackupDir = null;
          } catch (_rbErr) {}
          throw swapErr;
        }
      } else {
        await renamePathWithRetries(stageTmp, targetRuntimeDir, { fsPromises });
        stageTmp = null;
        createdNewRuntime = true;
      }
    }

    const loaderRead = readFileBoundedNoFollowSync(effectiveLoaderPath, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (!loaderRead.ok || typeof loaderRead.text !== 'string') {
      return { ok: false, reason: loaderRead.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ? 'ERR_SYMLINK_NOT_ALLOWED' : 'ERR_LOADER_SCRIPT_UNREADABLE' };
    }
    prevLoaderContent = loaderRead.text;
    const patchRes = patchLoaderShimVersionAndRuntime(prevLoaderContent, {
      nextVersion: targetVersion,
      nextBuildSha8: treeCheck.buildSha8,
    });
    if (!patchRes.ok) {
      if (replacedExistingRuntime && runtimeBackupDir && targetRuntimeDir) {
        try {
          await removePathWithRetries(targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
        } catch (_rmErr) {}
        try {
          await renamePathWithRetries(runtimeBackupDir, targetRuntimeDir, { fsPromises });
          runtimeBackupDir = null;
        } catch (_rbErr) {}
      } else if (createdNewRuntime && targetRuntimeDir) {
        await removePathWithRetries(targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
      }
      return { ok: false, reason: patchRes.reason };
    }

    const backupLoaderPath = path.join(path.dirname(effectiveLoaderPath), 'addon-host-loader.prev.js');
    writeAtomicUtf8File(backupLoaderPath, prevLoaderContent);
    writeAtomicUtf8File(effectiveLoaderPath, patchRes.source);
    loaderSwapped = true;

    if (runtimeBackupDir) {
      try {
        await removePathWithRetries(runtimeBackupDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
      } catch (_bakRmErr) {}
      runtimeBackupDir = null;
    }

    recordDiag(DIAGNOSTIC_LOG_LEVELS.INFO, 'HOST_SELF_UPDATED', `${currentHostVersion || 'unknown'} -> ${targetVersion} (buildSha8=${treeCheck.buildSha8}, ${verifiedTier})`);

    return {
      ok: true,
      applied: true,
      restartRequired: true,
      reason: null,
      previousVersion: currentHostVersion || null,
      version: targetVersion,
      buildSha8: treeCheck.buildSha8,
      buildSha256: treeCheck.buildSha256,
      fileCount: treeCheck.fileCount,
      runtimeDir: targetRuntimeDir,
      loaderScriptPath: effectiveLoaderPath,
      backupLoaderPath,
      verifiedTier,
      signatureVerified: Boolean(releaseVerify.signatureVerified),
      assetSha256: archiveSha256,
      releaseTag: relMeta.tagName,
      releaseUrl: relMeta.releaseUrl,
    };
  } catch (err) {
    if (loaderSwapped && prevLoaderContent !== null) {
      try {
        writeAtomicUtf8File(effectiveLoaderPath, prevLoaderContent);
      } catch (_rbErr) {}
    }
    if (replacedExistingRuntime && runtimeBackupDir && targetRuntimeDir) {
      try {
        await removePathWithRetries(targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
      } catch (_rmPartialErr) {}
      try {
        await renamePathWithRetries(runtimeBackupDir, targetRuntimeDir, { fsPromises });
        runtimeBackupDir = null;
      } catch (_rbDirErr) {}
    } else if (createdNewRuntime && targetRuntimeDir) {
      try {
        await removePathWithRetries(targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
      } catch (_rmErr) {}
    }
    const reason = toClosedUpdateReason(err, 'ERR_HOST_SELF_UPDATE_FAILED');
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  } finally {
    if (stageTmp) {
      try {
        await removePathWithRetries(stageTmp, { fsPromises, maxRetries: 6, retryDelayMs: 50, bottomUpDelaysMs: [25, 50, 100] });
      } catch (_stageCleanupErr) {}
    }
    try {
      await removePathWithRetries(tmpRoot, { fsPromises, maxRetries: 6, retryDelayMs: 50, bottomUpDelaysMs: [25, 50, 100] });
    } catch (_cleanupErr) {}
  }
}

module.exports = {
  REQUIRED_RUNTIME_FILES,
  normalizeTagToSemver,
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  applyHostUpdate,
};
