'use strict';

/**
 * Host-neutral Strictly Read-Only Raw Addon Manifest Directory Loader (Adapter Layer).
 *
 * Reads `*.json` manifest files directly from `addonsDir` with full-chain ancestor symlink
 * rejection, `O_NOFOLLOW`, hardlink blocking, size capping, and prototype-pollution-safe
 * JSON parsing (`parseSafeJson`). Shared by Electron, Remote Web, and Main-process runtime.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('./fs-safety');
const { parseSafeJson } = require('../runtime/shared/safe-json');

const MAX_MANIFEST_JSON_BYTES = 512 * 1024;

function parseSingleManifestReadResult(full, readRes) {
  if (!readRes.ok) return null;
  const manifest = parseSafeJson(readRes.text || '');
  return { source: full, manifest };
}

function buildManifestReadErrorEntry(full, err) {
  return {
    source: full,
    manifest: null,
    parseError: err && err.message ? err.message : String(err),
  };
}

function isRegularDirStat(dirStat) {
  return Boolean(dirStat && !dirStat.isSymbolicLink() && dirStat.isDirectory());
}

function isValidManifestDirArg(addonsDir) {
  return Boolean(addonsDir && typeof addonsDir === 'string' && !isUnsafePlatformPath(addonsDir));
}

function sortJsonNames(names) {
  return names.filter((name) => name.endsWith('.json')).sort((a, b) => (a < b ? -1 : Number(a > b)));
}

function isSafeManifestDir(addonsDir) {
  if (!isValidManifestDirArg(addonsDir)) return false;
  try {
    if (hasUnsafeAncestorDirectory(addonsDir)) return false;
    return isRegularDirStat(lstatSafeNoFollow(addonsDir));
  } catch (_dirErr) {
    return false;
  }
}

function readSingleManifestEntry(full) {
  try {
    return parseSingleManifestReadResult(full, readFileBoundedNoFollowSync(full, { maxBytes: MAX_MANIFEST_JSON_BYTES, encoding: 'utf8' }));
  } catch (err) {
    return buildManifestReadErrorEntry(full, err);
  }
}

/**
 * Loads raw JSON manifest entries from `addonsDir`, failing closed on unsafe paths or links.
 *
 * @param {string} addonsDir
 * @returns {Array<Record<string, unknown>>}
 */
function loadRawManifestsFromDir(addonsDir) {
  const entries = [];
  if (!isSafeManifestDir(addonsDir)) return entries;
  let names = [];
  try {
    names = sortJsonNames(fs.readdirSync(addonsDir));
  } catch (_err) {
    return entries;
  }
  for (const name of names) {
    const entry = readSingleManifestEntry(path.join(addonsDir, name));
    if (entry) entries.push(entry);
  }
  return entries;
}

async function isSafeManifestDirAsync(addonsDir) {
  if (!isValidManifestDirArg(addonsDir)) return false;
  try {
    if (await hasUnsafeAncestorDirectoryAsync(addonsDir)) return false;
    return isRegularDirStat(await lstatSafeNoFollowAsync(addonsDir));
  } catch (_dirErr) {
    return false;
  }
}

async function readSingleManifestEntryAsync(full) {
  try {
    return parseSingleManifestReadResult(
      full,
      await readFileBoundedNoFollowAsync(full, { maxBytes: MAX_MANIFEST_JSON_BYTES, encoding: 'utf8' })
    );
  } catch (err) {
    return buildManifestReadErrorEntry(full, err);
  }
}

/**
 * Asynchronously loads raw JSON manifest entries from `addonsDir` using non-blocking `fs.promises`,
 * failing closed on unsafe paths or links.
 *
 * @param {string} addonsDir
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function loadRawManifestsFromDirAsync(addonsDir) {
  const entries = [];
  if (!(await isSafeManifestDirAsync(addonsDir))) return entries;
  let names = [];
  try {
    names = sortJsonNames(await fs.promises.readdir(addonsDir));
  } catch (_err) {
    return entries;
  }
  for (const name of names) {
    const entry = await readSingleManifestEntryAsync(path.join(addonsDir, name));
    if (entry) entries.push(entry);
  }
  return entries;
}

module.exports = {
  loadRawManifestsFromDir,
  loadRawManifestsFromDirAsync,
};
