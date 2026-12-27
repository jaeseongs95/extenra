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
const { normalizeSafeReasonCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { ASSET_VERIFICATION_TIERS, BOUNDED_READ_FAILURE_KINDS, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const { parseSafeJson } = require('../shared/safe-json');
const { sha256Hex } = require('./trust-verifier');
const {
  loadTrustedSourcesPolicyAsync,
  normalizeTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
} = require('./trusted-asset-verifier');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafeAsync,
  unlinkTempNoFollowSafeAsync,
} = require('./fs-safety');
const {
  createGitHubFetchers,
  extractTarGzSafeAsync,
  lstatSafeNoFollow,
  removePathWithRetries,
  renamePathWithRetries,
} = require('./github-addon-installer');
const acorn = require('../../../packages/sdk/dist/acorn.cjs');

const REQUIRED_RUNTIME_FILES = Object.freeze([
  'build-manifest.json',
  'main/init-main.js',
  'preload/preload-bridge.cjs',
  'renderer/kernel-bundle.cjs',
  'tools/build-remote-cli.cjs',
]);

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const UNSUPPORTED_CHMOD_CODES = new Set(['ENOSYS', 'EOPNOTSUPP', 'EINVAL']);
const RUNTIME_DIR_SEG_RE = /(?:^|([/\\]))runtime([/\\])(dev|[a-f0-9]{8})$/;

function toSafeUpdaterErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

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
  return normalizeSafeReasonCode(msg, fallbackCode);
}

async function loadActiveTrustedPolicyAsync(trustedSourcesPath, trustedSourcesPolicy) {
  if (trustedSourcesPolicy) {
    try {
      return { ok: true, policy: normalizeTrustedSourcesPolicy(trustedSourcesPolicy) };
    } catch (err) {
      const reason = toClosedUpdateReason(err, 'ERR_TRUSTED_SOURCES_CORRUPTED');
      return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }), policy: null };
    }
  }
  return await loadTrustedSourcesPolicyAsync(trustedSourcesPath);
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
  const loadedPolicy = await loadActiveTrustedPolicyAsync(trustedSourcesPath, trustedSourcesPolicy);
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

  if (typeof currentHostVersion !== 'string' || !currentHostVersion.trim() || !parseSemver(currentHostVersion)) {
    return {
      ok: false,
      reason: 'ERR_INVALID_HOST_VERSION',
      currentVersion: currentHostVersion || null,
      latestVersion,
      checkedAt,
    };
  }
  const cmp = compareSemver(latestVersion, currentHostVersion);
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

function parseAndValidateRuntimeBuildManifest(manifestRead) {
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
    !Object.hasOwn(buildManifest, 'buildSha8') ||
    typeof buildManifest.buildSha8 !== 'string' ||
    !/^[a-f0-9]{8}$/.test(buildManifest.buildSha8) ||
    !Object.hasOwn(buildManifest, 'buildSha256') ||
    typeof buildManifest.buildSha256 !== 'string' ||
    !SHA256_HEX_RE.test(buildManifest.buildSha256) ||
    !Object.hasOwn(buildManifest, 'files') ||
    !buildManifest.files ||
    typeof buildManifest.files !== 'object' ||
    Array.isArray(buildManifest.files)
  ) {
    return { ok: false, reason: 'ERR_RUNTIME_BUILD_MANIFEST_INVALID' };
  }
  return { ok: true, buildManifest };
}

async function validateRuntimeManifestEntryAsync(realRuntimeDir, rel, expectedHash, fsPromises = fs.promises) {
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
  if (isUnsafePlatformPath(full) || (await hasUnsafeAncestorDirectoryAsync(full, { fsPromises }))) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  const checkRel = path.relative(realRuntimeDir, path.resolve(full));
  if (!checkRel || checkRel.startsWith('..') || path.isAbsolute(checkRel)) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  try {
    const st = await lstatSafeNoFollowAsync(full, fsPromises, { bigint: true });
    if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const realFull = await fsPromises.realpath(full);
    const realCheckRel = path.relative(realRuntimeDir, realFull);
    if (!realCheckRel || realCheckRel === '..' || realCheckRel.startsWith(`..${path.sep}`) || path.isAbsolute(realCheckRel)) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
  } catch (_err) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  return { ok: true, full };
}

function validateRuntimeManifestEntry(realRuntimeDir, rel, expectedHash) {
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
  if (isUnsafePlatformPath(full) || hasUnsafeAncestorDirectory(full)) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  const checkRel = path.relative(realRuntimeDir, path.resolve(full));
  if (!checkRel || checkRel.startsWith('..') || path.isAbsolute(checkRel)) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  try {
    const st = lstatSafeNoFollow(full, fs, { bigint: true });
    if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const realFull = fs.realpathSync(full);
    const realCheckRel = path.relative(realRuntimeDir, realFull);
    if (!realCheckRel || realCheckRel === '..' || realCheckRel.startsWith(`..${path.sep}`) || path.isAbsolute(realCheckRel)) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
  } catch (_err) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  return { ok: true, full };
}

function finalizeRuntimeIntegrityDigest(hasher, buildManifest, fileCount) {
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
    fileCount,
  };
}

function findUnlistedRuntimeFileSync(realRuntimeDir, buildManifest) {
  let unlisted = null;
  function walk(dir) {
    if (unlisted) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b)));
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const full = path.join(dir, ent.name);
      const st = lstatSafeNoFollow(full);
      if (!st || st.isSymbolicLink()) {
        unlisted = path.relative(realRuntimeDir, full).replace(/\\/g, '/') || ent.name;
        return;
      }
      if (st.isDirectory()) {
        walk(full);
        if (unlisted) return;
      } else if (st.isFile()) {
        const rel = path.relative(realRuntimeDir, full).replace(/\\/g, '/');
        if (rel === 'build-manifest.json') continue;
        if (!Object.hasOwn(buildManifest.files, rel)) {
          unlisted = rel;
          return;
        }
      } else {
        unlisted = path.relative(realRuntimeDir, full).replace(/\\/g, '/') || ent.name;
        return;
      }
    }
  }
  walk(realRuntimeDir);
  return unlisted;
}

async function findUnlistedRuntimeFileAsync(realRuntimeDir, buildManifest, fsPromises) {
  let unlisted = null;
  async function walk(dir) {
    if (unlisted) return;
    const entries = (await fsPromises.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b)));
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const full = path.join(dir, ent.name);
      const st = await lstatSafeNoFollowAsync(full, fsPromises);
      if (!st || st.isSymbolicLink()) {
        unlisted = path.relative(realRuntimeDir, full).replace(/\\/g, '/') || ent.name;
        return;
      }
      if (st.isDirectory()) {
        await walk(full);
        if (unlisted) return;
      } else if (st.isFile()) {
        const rel = path.relative(realRuntimeDir, full).replace(/\\/g, '/');
        if (rel === 'build-manifest.json') continue;
        if (!Object.hasOwn(buildManifest.files, rel)) {
          unlisted = rel;
          return;
        }
      } else {
        unlisted = path.relative(realRuntimeDir, full).replace(/\\/g, '/') || ent.name;
        return;
      }
    }
  }
  await walk(realRuntimeDir);
  return unlisted;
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
  if (isUnsafePlatformPath(runtimeDir)) {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_UNSAFE_PATH' };
  }
  const resolvedRuntimeDir = path.resolve(runtimeDir);
  try {
    if (hasUnsafeAncestorDirectory(resolvedRuntimeDir)) {
      return { ok: false, reason: 'ERR_RUNTIME_DIR_UNSAFE_PATH' };
    }
  } catch (err) {
    return { ok: false, reason: toSafeUpdaterErrCode(err, 'ERR_RUNTIME_DIR_UNSAFE_PATH') };
  }
  let dirStat;
  try {
    dirStat = lstatSafeNoFollow(resolvedRuntimeDir);
  } catch (err) {
    return { ok: false, reason: toSafeUpdaterErrCode(err, 'ERR_RUNTIME_DIR_UNSAFE_PATH') };
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  }
  const realRuntimeDir = fs.realpathSync(resolvedRuntimeDir);
  const manifestRead = readFileBoundedNoFollowSync(path.join(realRuntimeDir, 'build-manifest.json'), {
    maxBytes: 512 * 1024,
    encoding: 'utf8',
  });
  const parsedRes = parseAndValidateRuntimeBuildManifest(manifestRead);
  if (!parsedRes.ok) return parsedRes;
  const { buildManifest } = parsedRes;

  for (let i = 0; i < REQUIRED_RUNTIME_FILES.length; i += 1) {
    const reqRel = REQUIRED_RUNTIME_FILES[i];
    const st = lstatSafeNoFollow(path.join(realRuntimeDir, ...reqRel.split('/')));
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_MISSING:${reqRel}` };
    }
    if (reqRel !== 'build-manifest.json' && !Object.hasOwn(buildManifest.files, reqRel)) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_UNLISTED:${reqRel}` };
    }
  }

  const keys = Object.keys(buildManifest.files).sort((a, b) => (a < b ? -1 : Number(a > b)));
  if (Object.hasOwn(buildManifest, 'fileCount') && Number.isInteger(buildManifest.fileCount) && keys.length !== buildManifest.fileCount) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  const unlistedFile = findUnlistedRuntimeFileSync(realRuntimeDir, buildManifest);
  if (unlistedFile) {
    return { ok: false, reason: `ERR_RUNTIME_FILE_UNLISTED:${unlistedFile}` };
  }

  const hasher = crypto.createHash('sha256');
  for (let i = 0; i < keys.length; i += 1) {
    const rel = keys[i];
    const expectedHash = buildManifest.files[rel];
    const entryCheck = validateRuntimeManifestEntry(realRuntimeDir, rel, expectedHash);
    if (!entryCheck.ok) return entryCheck;
    const fileRead = readFileBoundedNoFollowSync(entryCheck.full, { maxBytes: 16 * 1024 * 1024 });
    if (!fileRead.ok || !fileRead.buffer) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const actualHash = sha256Hex(fileRead.buffer);
    if (actualHash !== expectedHash) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH', file: rel };
    }
    hasher.update(`${rel}\0${actualHash}\n`, 'utf8');
  }

  return finalizeRuntimeIntegrityDigest(hasher, buildManifest, keys.length);
}

async function verifyDistRuntimeTreeIntegrityAsync(runtimeDir, fsPromises = fs.promises) {
  if (!runtimeDir || typeof runtimeDir !== 'string') {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  }
  if (isUnsafePlatformPath(runtimeDir)) {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_UNSAFE_PATH' };
  }
  const resolvedRuntimeDir = path.resolve(runtimeDir);
  try {
    if (await hasUnsafeAncestorDirectoryAsync(resolvedRuntimeDir, { fsPromises })) {
      return { ok: false, reason: 'ERR_RUNTIME_DIR_UNSAFE_PATH' };
    }
  } catch (err) {
    return { ok: false, reason: toSafeUpdaterErrCode(err, 'ERR_RUNTIME_DIR_UNSAFE_PATH') };
  }
  let dirStat;
  try {
    dirStat = await lstatSafeNoFollowAsync(resolvedRuntimeDir, fsPromises);
  } catch (err) {
    return { ok: false, reason: toSafeUpdaterErrCode(err, 'ERR_RUNTIME_DIR_UNSAFE_PATH') };
  }
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  }
  const realRuntimeDir = await fsPromises.realpath(resolvedRuntimeDir);
  const manifestRead = await readFileBoundedNoFollowAsync(path.join(realRuntimeDir, 'build-manifest.json'), {
    maxBytes: 512 * 1024,
    encoding: 'utf8',
    fsPromises,
  });
  const parsedRes = parseAndValidateRuntimeBuildManifest(manifestRead);
  if (!parsedRes.ok) return parsedRes;
  const { buildManifest } = parsedRes;

  for (let i = 0; i < REQUIRED_RUNTIME_FILES.length; i += 1) {
    const reqRel = REQUIRED_RUNTIME_FILES[i];
    const st = await lstatSafeNoFollowAsync(path.join(realRuntimeDir, ...reqRel.split('/')), fsPromises);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_MISSING:${reqRel}` };
    }
    if (reqRel !== 'build-manifest.json' && !Object.hasOwn(buildManifest.files, reqRel)) {
      return { ok: false, reason: `ERR_RUNTIME_FILE_UNLISTED:${reqRel}` };
    }
  }
  const keys = Object.keys(buildManifest.files).sort((a, b) => (a < b ? -1 : Number(a > b)));
  if (Object.hasOwn(buildManifest, 'fileCount') && Number.isInteger(buildManifest.fileCount) && keys.length !== buildManifest.fileCount) {
    return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
  }
  const unlistedFile = await findUnlistedRuntimeFileAsync(realRuntimeDir, buildManifest, fsPromises);
  if (unlistedFile) {
    return { ok: false, reason: `ERR_RUNTIME_FILE_UNLISTED:${unlistedFile}` };
  }
  const hasher = crypto.createHash('sha256');
  for (let i = 0; i < keys.length; i += 1) {
    const rel = keys[i];
    const expectedHash = buildManifest.files[rel];
    const entryCheck = await validateRuntimeManifestEntryAsync(realRuntimeDir, rel, expectedHash, fsPromises);
    if (!entryCheck.ok) return entryCheck;
    const fileRead = await readFileBoundedNoFollowAsync(entryCheck.full, { maxBytes: 16 * 1024 * 1024, fsPromises });
    if (!fileRead.ok || !fileRead.buffer) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH' };
    }
    const actualHash = sha256Hex(fileRead.buffer);
    if (actualHash !== expectedHash) {
      return { ok: false, reason: 'ERR_RUNTIME_INTEGRITY_MISMATCH', file: rel };
    }
    hasher.update(`${rel}\0${actualHash}\n`, 'utf8');
  }
  return finalizeRuntimeIntegrityDigest(hasher, buildManifest, keys.length);
}

async function locateExtractedRuntimeDirAsync(extractDir, fsPromises = fs.promises) {
  const candidates = [
    path.join(extractDir, 'dist', 'runtime'),
    path.join(extractDir, 'runtime'),
    extractDir,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const bm = path.join(candidates[i], 'build-manifest.json');
    const st = await lstatSafeNoFollowAsync(bm, fsPromises);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      return candidates[i];
    }
  }
  return null;
}

async function copyTreeNoSymlinkAsync(srcDir, dstDir, fsPromises = fs.promises) {
  await fsPromises.mkdir(dstDir, { recursive: true });
  const entries = await fsPromises.readdir(srcDir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    const st = await lstatSafeNoFollowAsync(s, fsPromises, { bigint: true });
    if (!st || st.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
    if (st.isDirectory()) {
      await copyTreeNoSymlinkAsync(s, d, fsPromises);
    } else if (st.isFile()) {
      if (statNlinkExceedsOne(st)) {
        throw new Error('ERR_HARDLINK_NOT_ALLOWED');
      }
      const dStat = await lstatSafeNoFollowAsync(d, fsPromises, { bigint: true });
      if (dStat) {
        if (dStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
        if (dStat.isFile() && statNlinkExceedsOne(dStat)) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
      }
      const readRes = await readFileBoundedNoFollowAsync(s, { maxBytes: 64 * 1024 * 1024, fsPromises });
      if (!readRes.ok) {
        if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
        if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
        throw new Error(`ERR_UPDATE_COPY_READ_FAILED:${readRes.kind || 'UNKNOWN'}`);
      }
      const tmpPath = path.join(dstDir, `.${ent.name}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`);
      try {
        await fsPromises.writeFile(tmpPath, readRes.buffer, { mode: 0o600, flag: 'wx' });
        await fsPromises.rename(tmpPath, d);
      } finally {
        await unlinkTempNoFollowSafeAsync(tmpPath, fsPromises === fs.promises ? fs : { promises: fsPromises });
      }
    }
  }
}

function getStaticObjectPropKey(prop) {
  if (!prop || prop.type !== 'Property' || prop.computed || !prop.key) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
  return null;
}

function isModuleExportsAssignment(stmt) {
  if (!stmt || stmt.type !== 'ExpressionStatement' || !stmt.expression) return false;
  const expr = stmt.expression;
  if (expr.type !== 'AssignmentExpression' || expr.operator !== '=') return false;
  const left = expr.left;
  if (!left || left.type !== 'MemberExpression' || left.computed) return false;
  return (
    left.object &&
    left.object.type === 'Identifier' &&
    left.object.name === 'module' &&
    left.property &&
    left.property.type === 'Identifier' &&
    left.property.name === 'exports'
  );
}

function extractRuntimeDirLiteralNode(initNode) {
  if (!initNode) return null;
  if (initNode.type === 'Literal' && typeof initNode.value === 'string') {
    return RUNTIME_DIR_SEG_RE.test(initNode.value) ? initNode : null;
  }
  if (initNode.type === 'CallExpression' && Array.isArray(initNode.arguments)) {
    const matches = initNode.arguments.filter(
      (arg) => arg && arg.type === 'Literal' && typeof arg.value === 'string' && RUNTIME_DIR_SEG_RE.test(arg.value)
    );
    return matches.length === 1 ? matches[0] : null;
  }
  return null;
}

function formatReplacementStringLiteral(origNode, nextValue) {
  const origQuote = typeof origNode.raw === 'string' && origNode.raw[0] === "'" ? "'" : '"';
  if (origQuote === "'") {
    const escaped = nextValue.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return `'${escaped}'`;
  }
  return JSON.stringify(nextValue);
}

function collectShimPatchEdits(shimSource, nextVersion, nextBuildSha8) {
  const comments = [];
  let ast;
  try {
    ast = acorn.parse(shimSource, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      onComment: comments,
    });
  } catch (_parseErr) {
    return null;
  }

  const hostVersionNodes = [];
  const buildSha8Nodes = [];
  const runtimeDirDecls = [];
  let hasModuleExports = false;

  for (let i = 0; i < ast.body.length; i += 1) {
    const stmt = ast.body[i];
    if (isModuleExportsAssignment(stmt)) {
      hasModuleExports = true;
      continue;
    }
    if (stmt.type !== 'VariableDeclaration' || !Array.isArray(stmt.declarations)) continue;
    for (let j = 0; j < stmt.declarations.length; j += 1) {
      const decl = stmt.declarations[j];
      if (!decl || !decl.id || decl.id.type !== 'Identifier') continue;
      if (decl.id.name === 'RUNTIME_DIR') {
        runtimeDirDecls.push(decl);
      } else if ((decl.id.name === 'H' || decl.id.name === 'HOST_CFG') && decl.init && decl.init.type === 'ObjectExpression') {
        for (let k = 0; k < decl.init.properties.length; k += 1) {
          const prop = decl.init.properties[k];
          const key = getStaticObjectPropKey(prop);
          if (key === 'hostVersion' && prop.value && prop.value.type === 'Literal' && typeof prop.value.value === 'string') {
            hostVersionNodes.push(prop.value);
          } else if (key === 'buildSha8' && prop.value && prop.value.type === 'Literal' && typeof prop.value.value === 'string') {
            buildSha8Nodes.push(prop.value);
          }
        }
      }
    }
  }

  if (!hasModuleExports || hostVersionNodes.length !== 1 || buildSha8Nodes.length !== 1 || runtimeDirDecls.length !== 1) {
    return null;
  }

  const runtimeLit = extractRuntimeDirLiteralNode(runtimeDirDecls[0].init);
  if (!runtimeLit) return null;
  const runtimeMatch = RUNTIME_DIR_SEG_RE.exec(runtimeLit.value);
  if (!runtimeMatch) return null;
  const nextRuntimeVal = runtimeLit.value.slice(0, runtimeLit.value.length - runtimeMatch[3].length) + nextBuildSha8;

  const edits = [
    {
      start: hostVersionNodes[0].start,
      end: hostVersionNodes[0].end,
      replacement: formatReplacementStringLiteral(hostVersionNodes[0], nextVersion),
    },
    {
      start: buildSha8Nodes[0].start,
      end: buildSha8Nodes[0].end,
      replacement: formatReplacementStringLiteral(buildSha8Nodes[0], nextBuildSha8),
    },
    {
      start: runtimeLit.start,
      end: runtimeLit.end,
      replacement: formatReplacementStringLiteral(runtimeLit, nextRuntimeVal),
    },
  ];

  if (
    comments.length > 0 &&
    comments[0].type === 'Line' &&
    comments[0].start === 0 &&
    /^ Auto-generated thin v[^\r\n]+ entry shim\.$/.test(comments[0].value)
  ) {
    edits.push({
      start: comments[0].start,
      end: comments[0].end,
      replacement: `// Auto-generated thin v${nextVersion} entry shim.`,
    });
  }

  edits.sort((a, b) => b.start - a.start);
  for (let i = 1; i < edits.length; i += 1) {
    if (edits[i].end > edits[i - 1].start) return null;
  }
  return edits;
}

/**
 * Patches loader shim version and runtime using Acorn AST analysis (fail-closed on comments,
 * strings, template literals, missing bindings, or ambiguous duplicate bindings).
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

  const edits = collectShimPatchEdits(shimSource, nextVersion, nextBuildSha8);
  if (!edits) {
    return { ok: false, reason: 'ERR_LOADER_SHIM_PATCH_FAILED', source: null };
  }

  let updated = shimSource;
  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i];
    updated = updated.slice(0, edit.start) + edit.replacement + updated.slice(edit.end);
  }

  try {
    acorn.parse(updated, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
  } catch (_reparseErr) {
    return { ok: false, reason: 'ERR_LOADER_SHIM_PATCH_FAILED', source: null };
  }

  if (Buffer.byteLength(updated, 'utf8') > 4096) {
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

async function inspectSelfUpdateExistingTargetsAsync(effectiveLoaderPath, effectiveRuntimeBase, fsPromises = fs.promises) {
  try {
    if (
      (await hasUnsafeAncestorDirectoryAsync(effectiveLoaderPath, { fsPromises })) ||
      (await hasUnsafeAncestorDirectoryAsync(effectiveRuntimeBase, { fsPromises }))
    ) {
      return { ok: false, reason: 'ERR_SYMLINK_NOT_ALLOWED' };
    }
    const preBaseStat = await lstatSafeNoFollowAsync(effectiveRuntimeBase, fsPromises, { bigint: true });
    if (preBaseStat && (preBaseStat.isSymbolicLink() || !preBaseStat.isDirectory())) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    const loaderStat = await lstatSafeNoFollowAsync(effectiveLoaderPath, fsPromises, { bigint: true });
    if (!loaderStat || loaderStat.isSymbolicLink() || !loaderStat.isFile()) {
      return { ok: false, reason: 'ERR_HOST_NOT_INSTALLED' };
    }
    if (statNlinkExceedsOne(loaderStat)) {
      return { ok: false, reason: 'ERR_LOADER_SCRIPT_UNREADABLE' };
    }
    return { ok: true };
  } catch (preErr) {
    if (preErr && (preErr.code === 'ELOOP' || preErr.code === 'ENOTDIR')) {
      return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
    }
    return { ok: false, reason: 'ERR_RUNTIME_INSPECT_FAILED', errorCode: toSafeUpdaterErrCode(preErr, 'ERR_RUNTIME_INSPECT_FAILED') };
  }
}

async function validateSelfUpdateHostPathsAsync(hostDataDir, loaderScriptPath, runtimeBaseDir, fsPromises = fs.promises) {
  const effectiveLoaderPath = loaderScriptPath || (hostDataDir ? path.join(hostDataDir, 'addon-host-loader.js') : null);
  const effectiveRuntimeBase = runtimeBaseDir || (hostDataDir ? path.join(hostDataDir, 'runtime') : null);
  if (!effectiveLoaderPath || !effectiveRuntimeBase) return { ok: false, reason: 'ERR_HOST_PATHS_UNCONFIGURED' };
  const hasUnsafe =
    (hostDataDir && isUnsafePlatformPath(hostDataDir)) ||
    isUnsafePlatformPath(effectiveLoaderPath) ||
    isUnsafePlatformPath(effectiveRuntimeBase);
  if (hasUnsafe) return { ok: false, reason: 'ERR_UNSAFE_PLATFORM_PATH' };
  const targetCheck = await inspectSelfUpdateExistingTargetsAsync(effectiveLoaderPath, effectiveRuntimeBase, fsPromises);
  if (!targetCheck.ok) return targetCheck;
  return { ok: true, effectiveLoaderPath, effectiveRuntimeBase };
}

async function downloadNamedHostReleaseAsset(archiveAsset, sourceEval, releaseVerify, fetchBufferFn) {
  const dlRes = await fetchBufferFn(archiveAsset.browser_download_url);
  if (!dlRes || !dlRes.ok || !dlRes.buffer) {
    return { ok: false, reason: dlRes?.reason || 'ERR_GITHUB_DOWNLOAD_FAILED' };
  }
  const hasPublishedChecksums = Boolean(releaseVerify.checksumAssetName || (releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0));
  const integrity = verifyDownloadedAssetIntegrity({
    assetName: archiveAsset.name,
    buffer: dlRes.buffer,
    releaseAsset: archiveAsset,
    checksumsMap: releaseVerify.checksumsMap,
    requireInChecksums: Boolean(sourceEval.requireSignature || hasPublishedChecksums),
  });
  if (!integrity.ok) return { ok: false, reason: integrity.reason };
  let verifiedTier = ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG;
  if (integrity.verifiedByChecksums) {
    verifiedTier = releaseVerify.signatureVerified
      ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
      : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
  } else if (integrity.verifiedByDigest) {
    verifiedTier = ASSET_VERIFICATION_TIERS.RELEASE_DIGEST_VERIFIED;
  }
  return { ok: true, archiveBuffer: dlRes.buffer, archiveSha256: integrity.sha256, verifiedTier };
}

async function downloadHostReleaseArchive(hostSource, sourceEval, relMeta, releaseVerify, targetVersion, fetchBufferFn) {
  const archiveAsset = findHostRuntimeArchiveAsset(relMeta.assets, targetVersion, relMeta.tagName);
  if (archiveAsset) {
    return downloadNamedHostReleaseAsset(archiveAsset, sourceEval, releaseVerify, fetchBufferFn);
  }
  if (sourceEval.requireSignature || releaseVerify.checksumAssetName || (releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0)) {
    return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING' };
  }
  const tarballUrl = `https://codeload.github.com/${hostSource.owner}/${hostSource.repo}/tar.gz/${encodeURIComponent(relMeta.tagName)}`;
  const dlRes = await fetchBufferFn(tarballUrl);
  if (!dlRes || !dlRes.ok || !dlRes.buffer) {
    return { ok: false, reason: dlRes?.reason || 'ERR_GITHUB_DOWNLOAD_FAILED' };
  }
  return {
    ok: true,
    archiveBuffer: dlRes.buffer,
    archiveSha256: sha256Hex(dlRes.buffer),
    verifiedTier: ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG,
  };
}

function checkHostVersionUpgradeAllowed(targetVersion, currentHostVersion, allowDowngrade) {
  if (allowDowngrade) return null;
  if (typeof currentHostVersion !== 'string' || !currentHostVersion.trim() || !parseSemver(currentHostVersion)) {
    return {
      ok: false,
      reason: 'ERR_UPDATE_CURRENT_VERSION_INVALID',
      currentVersion: currentHostVersion || null,
      candidateVersion: targetVersion,
    };
  }
  const cmp = compareSemver(targetVersion, currentHostVersion);
  if (cmp !== null && cmp > 0) return null;
  return {
    ok: false,
    reason: cmp === 0 ? 'ERR_ALREADY_UP_TO_DATE' : 'ERR_UPDATE_DOWNGRADE_BLOCKED',
    currentVersion: currentHostVersion,
    candidateVersion: targetVersion,
  };
}

async function fetchVerifiedHostRelease({ hostSource, sourceEval, policy, ref, currentHostVersion, allowDowngrade, fetchJsonFn, fetchBufferFn }) {
  const apiUrl = ref
    ? `https://api.github.com/repos/${hostSource.owner}/${hostSource.repo}/releases/tags/${encodeURIComponent(String(ref).trim())}`
    : `https://api.github.com/repos/${hostSource.owner}/${hostSource.repo}/releases/latest`;
  const relRes = await fetchJsonFn(apiUrl);
  if (!relRes || !relRes.ok || !relRes.data) {
    return { ok: false, reason: relRes?.reason || 'ERR_GITHUB_API_FAILED' };
  }
  const relMeta = verifyGitHubReleaseMetadata(relRes.data, policy);
  if (!relMeta.ok) return { ok: false, reason: relMeta.reason };
  const targetVersion = normalizeTagToSemver(relMeta.tagName);
  if (!targetVersion) return { ok: false, reason: 'ERR_HOST_RELEASE_INVALID_VERSION', releaseTag: relMeta.tagName };

  const upgradeErr = checkHostVersionUpgradeAllowed(targetVersion, currentHostVersion, allowDowngrade);
  if (upgradeErr) return upgradeErr;
  const releaseVerify = await verifyReleaseChecksumsAndSignature({
    releaseAssets: relMeta.assets,
    sourceRule: sourceEval,
    policy,
    fetchBufferFn,
  });
  if (!releaseVerify.ok) return { ok: false, reason: releaseVerify.reason };

  const dl = await downloadHostReleaseArchive(hostSource, sourceEval, relMeta, releaseVerify, targetVersion, fetchBufferFn);
  if (!dl.ok) return dl;
  return { ok: true, relMeta, targetVersion, releaseVerify, ...dl };
}

async function extractAndVerifyHostRuntimeAsync(archiveBuffer, extractDir, targetVersion, fsPromises = fs.promises) {
  try {
    await extractTarGzSafeAsync(archiveBuffer, extractDir, { fsPromises });
  } catch (err) {
    const reason = toClosedUpdateReason(err, 'ERR_ARCHIVE_EXTRACT_FAILED');
    return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }) };
  }
  const pkgRead = await readFileBoundedNoFollowAsync(path.join(extractDir, 'package.json'), {
    maxBytes: 512 * 1024,
    encoding: 'utf8',
    fsPromises,
  });
  if (!pkgRead.ok || typeof pkgRead.text !== 'string') {
    return { ok: false, reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH' };
  }
  try {
    const extractedPkg = parseSafeJson(pkgRead.text);
    const foundVersion = extractedPkg && typeof extractedPkg === 'object' && typeof extractedPkg.version === 'string'
      ? extractedPkg.version.trim()
      : '';
    if (!foundVersion || !parseSemver(foundVersion) || foundVersion !== targetVersion) {
      return {
        ok: false,
        reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH',
        expectedVersion: targetVersion,
        foundVersion: foundVersion || null,
      };
    }
  } catch (_pkgErr) {
    return { ok: false, reason: 'ERR_HOST_PACKAGE_VERSION_MISMATCH' };
  }
  const extractedRuntimeDir = await locateExtractedRuntimeDirAsync(extractDir, fsPromises);
  if (!extractedRuntimeDir) return { ok: false, reason: 'ERR_RUNTIME_DIR_MISSING' };
  const treeCheck = await verifyDistRuntimeTreeIntegrityAsync(extractedRuntimeDir, fsPromises);
  if (!treeCheck.ok) return { ok: false, reason: treeCheck.reason };
  return { ok: true, extractedRuntimeDir, treeCheck };
}

async function ensureSafeRuntimeBaseDirectoryAsync(effectiveRuntimeBase, fsPromises = fs.promises, recordDiag = null) {
  if (await hasUnsafeAncestorDirectoryAsync(effectiveRuntimeBase, { fsPromises })) return false;
  await fsPromises.mkdir(effectiveRuntimeBase, { recursive: true, mode: 0o700 });
  if (await hasUnsafeAncestorDirectoryAsync(effectiveRuntimeBase, { fsPromises })) return false;
  const baseStat = await lstatSafeNoFollowAsync(effectiveRuntimeBase, fsPromises);
  if (!baseStat || baseStat.isSymbolicLink() || !baseStat.isDirectory()) return false;
  if (typeof fsPromises.chmod === 'function') {
    try {
      await fsPromises.chmod(effectiveRuntimeBase, 0o700);
    } catch (chmodErr) {
      if (chmodErr && !UNSUPPORTED_CHMOD_CODES.has(chmodErr.code) && typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'RUNTIME_BASE_CHMOD_ERR', toSafeUpdaterErrCode(chmodErr, 'ERR_CHMOD_FAILED'));
      }
    }
  }
  return true;
}

function formatRollbackErrorCode(err, fallbackCode) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || toClosedUpdateReason(err, fallbackCode);
}

/**
 * Rolls back a staged runtime directory swap and records structured diagnostics for any failure.
 *
 * @param {Record<string, unknown>} txState
 * @param {Record<string, Function>} fsPromises
 * @param {(level: string, code: string, detail?: string) => void} [recordDiag]
 * @returns {Promise<{ ok: boolean, failures: Array<{ step: string, code: string }> }>}
 */
async function rollbackStagedRuntimeSwap(txState, fsPromises, recordDiag = () => {}) {
  const failures = [];
  if (txState.replacedExistingRuntime && txState.runtimeBackupDir && txState.targetRuntimeDir) {
    try {
      await removePathWithRetries(txState.targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
    } catch (rmErr) {
      if (!rmErr || rmErr.code !== 'ENOENT') {
        const code = formatRollbackErrorCode(rmErr, 'ERR_ROLLBACK_REMOVE_TARGET_FAILED');
        failures.push({ step: 'remove_target', code });
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_SELF_UPDATE_ROLLBACK_ERR', `remove_target:${code}`);
      }
    }
    try {
      await renamePathWithRetries(txState.runtimeBackupDir, txState.targetRuntimeDir, { fsPromises });
      txState.runtimeBackupDir = null;
    } catch (rbErr) {
      const code = formatRollbackErrorCode(rbErr, 'ERR_ROLLBACK_RESTORE_BACKUP_FAILED');
      failures.push({ step: 'restore_backup', code });
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'HOST_SELF_UPDATE_ROLLBACK_ERR', `restore_backup:${code}`);
    }
    txState.rollbackFailures = failures;
    return { ok: failures.length === 0, failures };
  }
  if (txState.createdNewRuntime && txState.targetRuntimeDir) {
    try {
      await removePathWithRetries(txState.targetRuntimeDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
    } catch (rmErr) {
      if (!rmErr || rmErr.code !== 'ENOENT') {
        const code = formatRollbackErrorCode(rmErr, 'ERR_ROLLBACK_REMOVE_NEW_FAILED');
        failures.push({ step: 'remove_new_runtime', code });
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_SELF_UPDATE_ROLLBACK_ERR', `remove_new_runtime:${code}`);
      }
    }
  }
  txState.rollbackFailures = failures;
  return { ok: failures.length === 0, failures };
}

async function stageAndInstallHostRuntimeDir(extractedRuntimeDir, effectiveRuntimeBase, treeCheck, txState, fsPromises, recordDiag = () => {}) {
  txState.targetRuntimeDir = path.join(effectiveRuntimeBase, treeCheck.buildSha8);
  const existingRuntimeStat = await lstatSafeNoFollowAsync(txState.targetRuntimeDir, fsPromises);
  if (existingRuntimeStat && existingRuntimeStat.isSymbolicLink()) {
    return { ok: false, reason: 'ERR_SYMLINK_NOT_ALLOWED' };
  }
  if (existingRuntimeStat) {
    const existingCheck = await verifyDistRuntimeTreeIntegrityAsync(txState.targetRuntimeDir, fsPromises);
    if (existingCheck.ok && existingCheck.buildSha256 === treeCheck.buildSha256) {
      return { ok: true };
    }
  }
  txState.stageTmp = path.join(
    effectiveRuntimeBase,
    `.stage.${treeCheck.buildSha8}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  );
  await copyTreeNoSymlinkAsync(extractedRuntimeDir, txState.stageTmp, fsPromises);
  const stagedCheck = await verifyDistRuntimeTreeIntegrityAsync(txState.stageTmp, fsPromises);
  if (!stagedCheck.ok) return { ok: false, reason: stagedCheck.reason };

  if (!existingRuntimeStat) {
    await renamePathWithRetries(txState.stageTmp, txState.targetRuntimeDir, { fsPromises });
    txState.stageTmp = null;
    txState.createdNewRuntime = true;
    return { ok: true };
  }
  txState.runtimeBackupDir = path.join(
    effectiveRuntimeBase,
    `.bak.${treeCheck.buildSha8}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`
  );
  await renamePathWithRetries(txState.targetRuntimeDir, txState.runtimeBackupDir, { fsPromises });
  try {
    await renamePathWithRetries(txState.stageTmp, txState.targetRuntimeDir, { fsPromises });
    txState.stageTmp = null;
    txState.replacedExistingRuntime = true;
    return { ok: true };
  } catch (swapErr) {
    try {
      await renamePathWithRetries(txState.runtimeBackupDir, txState.targetRuntimeDir, { fsPromises });
      txState.runtimeBackupDir = null;
    } catch (rbErr) {
      const code = formatRollbackErrorCode(rbErr, 'ERR_ROLLBACK_RESTORE_BACKUP_FAILED');
      txState.rollbackFailures = [...(Array.isArray(txState.rollbackFailures) ? txState.rollbackFailures : []), { step: 'restore_backup_after_swap', code }];
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'HOST_SELF_UPDATE_ROLLBACK_ERR', `restore_backup_after_swap:${code}`);
    }
    throw swapErr;
  }
}

async function patchAndSwapLoaderShim(effectiveLoaderPath, targetVersion, buildSha8, txState, fsPromises, recordDiag = () => {}) {
  const loaderRead = await readFileBoundedNoFollowAsync(effectiveLoaderPath, {
    maxBytes: 512 * 1024,
    encoding: 'utf8',
    fsPromises,
  });
  if (!loaderRead.ok || typeof loaderRead.text !== 'string') {
    const rbRes = await rollbackStagedRuntimeSwap(txState, fsPromises, recordDiag);
    const reason = loaderRead.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ? 'ERR_SYMLINK_NOT_ALLOWED' : 'ERR_LOADER_SCRIPT_UNREADABLE';
    return { ok: false, reason, ...(rbRes.ok ? {} : { rollbackFailed: true, rollbackFailures: rbRes.failures }) };
  }
  txState.prevLoaderContent = loaderRead.text;
  const patchRes = patchLoaderShimVersionAndRuntime(txState.prevLoaderContent, {
    nextVersion: targetVersion,
    nextBuildSha8: buildSha8,
  });
  if (!patchRes.ok) {
    const rbRes = await rollbackStagedRuntimeSwap(txState, fsPromises, recordDiag);
    return { ok: false, reason: patchRes.reason, ...(rbRes.ok ? {} : { rollbackFailed: true, rollbackFailures: rbRes.failures }) };
  }
  const backupLoaderPath = path.join(path.dirname(effectiveLoaderPath), 'addon-host-loader.prev.js');
  await writeAtomicUtf8FileSafeAsync(backupLoaderPath, txState.prevLoaderContent, {
    fsPromises,
    tmpPrefix: 'self-upd-loader',
    errCodeSymlink: 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK',
    throwOnError: true,
  });
  await writeAtomicUtf8FileSafeAsync(effectiveLoaderPath, patchRes.source, {
    fsPromises,
    tmpPrefix: 'self-upd-loader',
    errCodeSymlink: 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK',
    throwOnError: true,
  });
  txState.committed = true;
  if (txState.runtimeBackupDir) {
    try {
      await removePathWithRetries(txState.runtimeBackupDir, { fsPromises, maxRetries: 6, retryDelayMs: 50 });
    } catch (bakRmErr) {
      if (!bakRmErr || bakRmErr.code !== 'ENOENT') {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'HOST_SELF_UPDATE_BACKUP_CLEANUP_ERR',
          formatRollbackErrorCode(bakRmErr, 'ERR_BACKUP_CLEANUP_FAILED')
        );
      }
    }
    txState.runtimeBackupDir = null;
  }
  return { ok: true, backupLoaderPath };
}

async function cleanupSelfUpdateTemps(stageTmp, tmpRoot, fsPromises, recordDiag = () => {}) {
  const opts = { fsPromises, maxRetries: 6, retryDelayMs: 50, bottomUpDelaysMs: [25, 50, 100] };
  if (stageTmp) {
    try {
      await removePathWithRetries(stageTmp, opts);
    } catch (stageCleanupErr) {
      if (!stageCleanupErr || stageCleanupErr.code !== 'ENOENT') {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'HOST_SELF_UPDATE_TEMP_CLEANUP_ERR',
          `stage:${formatRollbackErrorCode(stageCleanupErr, 'ERR_STAGE_CLEANUP_FAILED')}`
        );
      }
    }
  }
  try {
    await removePathWithRetries(tmpRoot, opts);
  } catch (cleanupErr) {
    if (!cleanupErr || cleanupErr.code !== 'ENOENT') {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'HOST_SELF_UPDATE_TEMP_CLEANUP_ERR',
        `tmpRoot:${formatRollbackErrorCode(cleanupErr, 'ERR_TEMP_CLEANUP_FAILED')}`
      );
    }
  }
}

async function executeSelfUpdateSwap({ relInfo, effectiveLoaderPath, effectiveRuntimeBase, tmpRoot, txState, fsPromises, currentHostVersion, recordDiag }) {
  const extracted = await extractAndVerifyHostRuntimeAsync(
    relInfo.archiveBuffer,
    path.join(tmpRoot, 'extracted'),
    relInfo.targetVersion,
    fsPromises
  );
  if (!extracted.ok) return extracted;
  if (!(await ensureSafeRuntimeBaseDirectoryAsync(effectiveRuntimeBase, fsPromises, recordDiag))) {
    return { ok: false, reason: 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK' };
  }
  const swapRes = await stageAndInstallHostRuntimeDir(
    extracted.extractedRuntimeDir,
    effectiveRuntimeBase,
    extracted.treeCheck,
    txState,
    fsPromises,
    recordDiag
  );
  if (!swapRes.ok) return swapRes;
  const loaderRes = await patchAndSwapLoaderShim(
    effectiveLoaderPath,
    relInfo.targetVersion,
    extracted.treeCheck.buildSha8,
    txState,
    fsPromises,
    recordDiag
  );
  if (!loaderRes.ok) return loaderRes;

  try {
    recordDiag(
      DIAGNOSTIC_LOG_LEVELS.INFO,
      'HOST_SELF_UPDATED',
      `${currentHostVersion || 'unknown'} -> ${relInfo.targetVersion} (buildSha8=${extracted.treeCheck.buildSha8}, ${relInfo.verifiedTier})`
    );
  } catch (diagErr) {
    // Diagnostic sink itself threw; retain closed code without re-throwing after committed self-update.
    void toSafeUpdaterErrCode(diagErr, 'ERR_DIAG_LOG_FAILED');
  }
  return {
    ok: true,
    applied: true,
    restartRequired: true,
    reason: null,
    previousVersion: currentHostVersion || null,
    version: relInfo.targetVersion,
    buildSha8: extracted.treeCheck.buildSha8,
    buildSha256: extracted.treeCheck.buildSha256,
    fileCount: extracted.treeCheck.fileCount,
    runtimeDir: txState.targetRuntimeDir,
    loaderScriptPath: effectiveLoaderPath,
    backupLoaderPath: loaderRes.backupLoaderPath,
    verifiedTier: relInfo.verifiedTier,
    signatureVerified: Boolean(relInfo.releaseVerify.signatureVerified),
    assetSha256: relInfo.archiveSha256,
    releaseTag: relInfo.relMeta.tagName,
    releaseUrl: relInfo.relMeta.releaseUrl,
  };
}

/**
 * Applies host update.
 *
 * @param {{ currentHostVersion?: unknown, hostDataDir?: unknown | null, loaderScriptPath?: unknown | null, runtimeBaseDir?: unknown | null, ref?: unknown | null, allowDowngrade?: boolean, trustedSourcesPath?: unknown | null, trustedSourcesPolicy?: unknown | null, httpsModule?: unknown | null, lookupFn?: unknown | null, fetchJson?: unknown | null, fetchBuffer?: unknown | null, fsPromises?: unknown, recordDiag?: unknown }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function applyHostUpdate(options = null) {
  const safeOpts =
    options && typeof options === 'object' ? Object.assign(Object.create(null), options) : Object.create(null);
  const {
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
  } = safeOpts;
  const pathCheck = await validateSelfUpdateHostPathsAsync(hostDataDir, loaderScriptPath, runtimeBaseDir, fsPromises);
  if (!pathCheck.ok) return pathCheck;
  const { effectiveLoaderPath, effectiveRuntimeBase } = pathCheck;

  const loadedPolicy = await loadActiveTrustedPolicyAsync(trustedSourcesPath, trustedSourcesPolicy);
  if (!loadedPolicy.ok || !loadedPolicy.policy) {
    const reason = loadedPolicy.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED';
    return { ok: false, reason, diagnostic: loadedPolicy.diagnostic || normalizeHostDiagnostic({ code: reason }) };
  }
  const hostCheck = resolveHostSourceOrError(loadedPolicy.policy);
  if (!hostCheck.ok) return { ok: false, reason: hostCheck.reason };

  const { fetchJsonFn, fetchBufferFn } = createGitHubFetchers({
    httpsModule,
    lookupFn,
    hostVersion: currentHostVersion || HOST_VERSION,
    fetchJson,
    fetchBuffer,
  });
  const relInfo = await fetchVerifiedHostRelease({
    hostSource: hostCheck.hostSource,
    sourceEval: hostCheck.sourceEval,
    policy: loadedPolicy.policy,
    ref,
    currentHostVersion,
    allowDowngrade,
    fetchJsonFn,
    fetchBufferFn,
  });
  if (!relInfo.ok) return relInfo;

  const tmpRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'extenra-self-upd-'));
  const txState = {
    targetRuntimeDir: null,
    stageTmp: null,
    runtimeBackupDir: null,
    createdNewRuntime: false,
    replacedExistingRuntime: false,
    prevLoaderContent: null,
    committed: false,
  };
  try {
    return await executeSelfUpdateSwap({
      relInfo,
      effectiveLoaderPath,
      effectiveRuntimeBase,
      tmpRoot,
      txState,
      fsPromises,
      currentHostVersion,
      recordDiag,
    });
  } catch (err) {
    let rollbackFailures = Array.isArray(txState.rollbackFailures) ? txState.rollbackFailures.slice() : [];
    if (!txState.committed) {
      const rbRes = await rollbackStagedRuntimeSwap(txState, fsPromises, recordDiag);
      if (!rbRes.ok) {
        rollbackFailures = rollbackFailures.concat(rbRes.failures);
      }
    }
    const reason = toClosedUpdateReason(err, 'ERR_HOST_SELF_UPDATE_FAILED');
    return {
      ok: false,
      reason,
      diagnostic: normalizeHostDiagnostic({ code: reason }),
      ...(rollbackFailures.length > 0 ? { rollbackFailed: true, rollbackFailures } : {}),
    };
  } finally {
    await cleanupSelfUpdateTemps(txState.stageTmp, tmpRoot, fsPromises, recordDiag);
  }
}

module.exports = {
  REQUIRED_RUNTIME_FILES,
  normalizeTagToSemver,
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  rollbackStagedRuntimeSwap,
  applyHostUpdate,
};
