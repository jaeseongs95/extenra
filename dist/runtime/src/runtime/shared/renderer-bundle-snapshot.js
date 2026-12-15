'use strict';

/**
 * Zero-Dependency Renderer Bundle Snapshot Engine (`AddonManifest.v4`, v6.0.0).
 *
 * - Single-read in-memory `Buffer` snapshot for modular CJS renderer bundles.
 * - Cross-OS fail-closed FS invariants: BigInt `lstat` on ALL entries, symlink/junction/hardlink
 *   rejection, directory cycle detection (`ino !== 0n ? dev:ino : realPath`), NFC & trailing
 *   dot/space checks, case-insensitive directory & file collision rejection, and domain-separated
 *   tree SHA-256 (`format` + `entry`).
 * - Hardened `computeBundleStatVector()` for non-security cache validation (returns `null` on any
 *   anomaly to force uncached fail-closed snapshot fallback).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
} = require('../../adapters/fs-safety');
const { parseSafeJson } = require('./safe-json');
const { RENDERER_BUNDLE_FORMATS, BOUNDED_READ_FAILURE_KINDS, CORE_ERROR_CODES } = require('../../core/domain-enums');

const ALLOWED_RENDERER_BUNDLE_EXTS = new Set(['.js', '.cjs', '.json']);
const TEST_SPEC_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_DIRS = 256;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const DEFAULT_SKIP_DIRS = new Set(['node_modules', '.git']);

/**
 * Computes lowercase hexadecimal SHA-256 digest of a Buffer or UTF-8 string.
 *
 * @param {Buffer | string} buf
 * @returns {string}
 */
function sha256Hex(buf) {
  return crypto.hash('sha256', buf, 'hex');
}

function toPosixPath(rel) {
  return String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function hasPathPrefixCaseInsensitive(childPosix, parentPosix) {
  const c = childPosix.toLowerCase();
  const p = parentPosix.toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

function isWindowsReservedSegment(seg) {
  let end = seg.length;
  while (end > 0 && (seg[end - 1] === '.' || seg[end - 1] === ' ')) end -= 1;
  const clean = seg.slice(0, end);
  const dot = clean.indexOf('.');
  let baseEnd = dot === -1 ? clean.length : dot;
  while (baseEnd > 0 && (clean[baseEnd - 1] === '.' || clean[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WINDOWS_RESERVED_NAME_RE.test(clean.slice(0, baseEnd));
}

function validateSegmentName(seg) {
  if (!seg || seg === '.' || seg === '..') return false;
  if (seg !== seg.normalize('NFC')) return false;
  if (hasTrailingDotOrSpaceSegment(seg) || isWindowsReservedSegment(seg)) return false;
  for (let i = 0; i < seg.length; i += 1) {
    const c = seg.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f || c === 0x3a) return false;
  }
  return true;
}

function normalizePosixRelStrict(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\\') || raw.startsWith('/')) {
    return null;
  }
  const segs = raw.split('/').filter((s) => s && s !== '.');
  if (segs.length === 0) return null;
  for (let i = 0; i < segs.length; i += 1) {
    if (!validateSegmentName(segs[i])) return null;
  }
  return segs.join('/');
}

function buildExcludeSet(bundleSpec) {
  const set = new Set();
  const raw = bundleSpec && Array.isArray(bundleSpec.excludeDirs) ? bundleSpec.excludeDirs : [];
  for (let i = 0; i < raw.length; i += 1) {
    const norm = normalizePosixRelStrict(raw[i]);
    if (norm) set.add(norm.toLowerCase());
  }
  return set;
}

function isExcludedRelDir(relPosix, excludeLowerSet) {
  const lower = relPosix.toLowerCase();
  const baseLower = path.posix.basename(lower);
  if (DEFAULT_SKIP_DIRS.has(baseLower)) return true;
  if (excludeLowerSet.has(lower)) return true;
  for (const ex of excludeLowerSet) {
    if (lower.startsWith(`${ex}/`)) return true;
  }
  return false;
}

function makeCycleKey(st, realPath) {
  if (st && typeof st.ino === 'bigint' && st.ino !== 0n) {
    return `${st.dev}:${st.ino}`;
  }
  return realPath;
}

/**
 * Computes domain-separated SHA-256 tree digest incorporating `format` and normalized `entryKey`.
 *
 * @param {Map<string, { buf: Buffer, sha256: string, realPath: string }>} files
 * @param {string} format
 * @param {string} entryKey
 * @returns {string}
 */
function computeRendererBundleSha256(files, format, entryKey) {
  const sortedKeys = Array.from(files.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const hasher = crypto.createHash('sha256');
  hasher.update('extenra-renderer-bundle-v1\n', 'utf8');
  hasher.update(`format:${String(format || 'cjs')}\n`, 'utf8');
  hasher.update(`entry:${String(entryKey || '')}\n`, 'utf8');
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const k = sortedKeys[i];
    hasher.update(k, 'utf8');
    hasher.update('\0', 'utf8');
    hasher.update(files.get(k).sha256, 'utf8');
    hasher.update('\n', 'utf8');
  }
  return hasher.digest('hex');
}

/**
 * Extracts a closed `ERR_*` diagnostic code from a bundle snapshot error, stripping any `:detail` suffix.
 *
 * @param {unknown} err
 * @param {string} [fallback='ERR_BUNDLE_SNAPSHOT_FAILED']
 * @returns {string}
 */
function extractSnapshotErrorReason(err, fallback = 'ERR_BUNDLE_SNAPSHOT_FAILED') {
  const raw = err && typeof err.message === 'string' ? err.message.trim() : '';
  if (!raw) return fallback;
  const colonIdx = raw.indexOf(':');
  const code = colonIdx > 0 ? raw.slice(0, colonIdx) : raw;
  return /^ERR_[A-Z0-9_]+$/.test(code) ? code : fallback;
}

function validateBundleRootSpecArgs(pluginRootDir, bundleSpec) {
  if (
    typeof pluginRootDir !== 'string' ||
    !pluginRootDir.trim() ||
    isUnsafePlatformPath(pluginRootDir) ||
    hasTrailingDotOrSpaceSegment(pluginRootDir)
  ) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (!bundleSpec || typeof bundleSpec !== 'object' || bundleSpec.format !== RENDERER_BUNDLE_FORMATS.CJS) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const rootPosix = normalizePosixRelStrict(bundleSpec.rootDir);
  const entryPosix = normalizePosixRelStrict(bundleSpec.entryFile);
  if (!rootPosix || !entryPosix) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (hasPathPrefixCaseInsensitive(rootPosix, 'data')) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return { rootPosix, entryPosix };
}

function assertRealBundleRootConfined(realPluginRoot, realBundleRoot) {
  const relFromPlugin = toPosixPath(path.relative(realPluginRoot, realBundleRoot));
  if (!relFromPlugin || relFromPlugin.startsWith('..') || path.isAbsolute(relFromPlugin)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  if (hasPathPrefixCaseInsensitive(relFromPlugin, 'data')) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return relFromPlugin;
}

const UNC_OR_MIXED_SLASH_PREFIX_RE = /^(?:\\\\|\/\/|\\\/|\/\\)/;
const WINDOWS_DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/**
 * Validates that a manifest `entry.mainHookScript` path is a strictly safe relative path
 * confined inside `realPluginRoot` WITHOUT issuing any OS filesystem/realpath calls.
 *
 * @param {string} realPluginRoot
 * @param {unknown} mainHookScript
 * @returns {{ mhCand: string, mhPosix: string } | null}
 */
function validateMainHookScriptRelPath(realPluginRoot, mainHookScript) {
  if (mainHookScript === null || mainHookScript === undefined) return null;
  if (typeof mainHookScript !== 'string') {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const trimmed = mainHookScript.trim();
  if (!trimmed) return null;
  if (
    UNC_OR_MIXED_SLASH_PREFIX_RE.test(trimmed) ||
    WINDOWS_DRIVE_PREFIX_RE.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    path.isAbsolute(trimmed) ||
    isUnsafePlatformPath(trimmed) ||
    hasTrailingDotOrSpaceSegment(trimmed)
  ) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhNorm = normalizePosixRelStrict(trimmed);
  if (!mhNorm) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhCand = path.resolve(realPluginRoot, mhNorm);
  if (isUnsafePlatformPath(mhCand) || hasTrailingDotOrSpaceSegment(mhCand)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const mhPosix = toPosixPath(path.relative(realPluginRoot, mhCand));
  if (!mhPosix || mhPosix.startsWith('..') || path.isAbsolute(mhPosix)) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  return { mhCand, mhPosix };
}

function checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript) {
  const checked = validateMainHookScriptRelPath(realPluginRoot, mainHookScript);
  if (!checked) return null;
  if (hasPathPrefixCaseInsensitive(checked.mhPosix, relFromPlugin)) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
  return checked.mhCand;
}

function assertRealMainHookNoOverlap(realBundleRoot, realMh) {
  if (!realMh) return;
  const mhRelBundle = toPosixPath(path.relative(realBundleRoot, realMh));
  if (mhRelBundle === '' || (!mhRelBundle.startsWith('..') && !path.isAbsolute(mhRelBundle))) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }
}

function resolveValidatedBundleRoots(pluginRootDir, bundleSpec, mainHookScript) {
  const { rootPosix, entryPosix } = validateBundleRootSpecArgs(pluginRootDir, bundleSpec);
  if (hasUnsafeAncestorDirectory(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  const pluginStat = lstatSafeNoFollow(pluginRootDir, fs, { bigint: true });
  if (!pluginStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  if (pluginStat.isSymbolicLink() || !pluginStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  const realPluginRoot = fs.realpathSync(pluginRootDir);

  const rootSegs = rootPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < rootSegs.length; i += 1) {
    walkCur = path.join(walkCur, rootSegs[i]);
    if (isUnsafePlatformPath(walkCur) || hasTrailingDotOrSpaceSegment(walkCur)) {
      throw new Error('ERR_BUNDLE_UNSAFE_PATH');
    }
    const segStat = lstatSafeNoFollow(walkCur, fs, { bigint: true });
    if (!segStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
    if (segStat.isSymbolicLink() || !segStat.isDirectory()) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
    }
  }

  const realBundleRoot = fs.realpathSync(walkCur);
  const relFromPlugin = assertRealBundleRootConfined(realPluginRoot, realBundleRoot);
  const mhCand = checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript);
  if (mhCand) {
    let realMh = null;
    try {
      realMh = fs.realpathSync(mhCand);
    } catch (missingErr) {
      if (missingErr && missingErr.code !== 'ENOENT' && missingErr.code !== 'ENOTDIR') {
        throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE', { cause: missingErr });
      }
    }
    assertRealMainHookNoOverlap(realBundleRoot, realMh);
  }

  const bundleRootStat = lstatSafeNoFollow(realBundleRoot, fs, { bigint: true });
  return { realPluginRoot, realBundleRoot, bundleRootStat, rootPosix, entryPosix };
}

async function resolveValidatedBundleRootsAsync(pluginRootDir, bundleSpec, mainHookScript) {
  const fsp = fs.promises;
  const { rootPosix, entryPosix } = validateBundleRootSpecArgs(pluginRootDir, bundleSpec);
  if (await hasUnsafeAncestorDirectoryAsync(pluginRootDir, { fsPromises: fsp })) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  const pluginStat = await lstatSafeNoFollowAsync(pluginRootDir, fsp, { bigint: true });
  if (!pluginStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
  if (pluginStat.isSymbolicLink() || !pluginStat.isDirectory()) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  const realPluginRoot = await fsp.realpath(pluginRootDir);

  const rootSegs = rootPosix.split('/');
  let walkCur = realPluginRoot;
  for (let i = 0; i < rootSegs.length; i += 1) {
    walkCur = path.join(walkCur, rootSegs[i]);
    if (isUnsafePlatformPath(walkCur) || hasTrailingDotOrSpaceSegment(walkCur)) {
      throw new Error('ERR_BUNDLE_UNSAFE_PATH');
    }
    const segStat = await lstatSafeNoFollowAsync(walkCur, fsp, { bigint: true });
    if (!segStat) throw new Error(CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND);
    if (segStat.isSymbolicLink() || !segStat.isDirectory()) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
    }
  }

  const realBundleRoot = await fsp.realpath(walkCur);
  const relFromPlugin = assertRealBundleRootConfined(realPluginRoot, realBundleRoot);
  const mhCand = checkMainHookStaticOverlap(realPluginRoot, relFromPlugin, mainHookScript);
  if (mhCand) {
    let realMh = null;
    try {
      realMh = await fsp.realpath(mhCand);
    } catch (missingErr) {
      if (missingErr && missingErr.code !== 'ENOENT' && missingErr.code !== 'ENOTDIR') {
        throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE', { cause: missingErr });
      }
    }
    assertRealMainHookNoOverlap(realBundleRoot, realMh);
  }

  const bundleRootStat = await lstatSafeNoFollowAsync(realBundleRoot, fsp, { bigint: true });
  return { realPluginRoot, realBundleRoot, bundleRootStat, rootPosix, entryPosix };
}

function assertEntryRelConfined(realBundleRoot, entName, realFull) {
  const relFromRoot = path.relative(realBundleRoot, realFull);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return toPosixPath(relFromRoot);
}

function verifyEntryConfinement(realBundleRoot, entName, entryStat, realFull) {
  const posixRel = assertEntryRelConfined(realBundleRoot, entName, realFull);
  const st = lstatSafeNoFollow(realFull, fs, { bigint: true });
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return { st, posixRel };
}

async function verifyEntryConfinementAsync(realBundleRoot, entName, entryStat, realFull) {
  const posixRel = assertEntryRelConfined(realBundleRoot, entName, realFull);
  const st = await lstatSafeNoFollowAsync(realFull, fs.promises, { bigint: true });
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return { st, posixRel };
}

function prepareSnapshotFileRead(entName, posixRel, st, ctx) {
  if (statNlinkExceedsOne(st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const lowerName = entName.toLowerCase();
  const ext = path.extname(lowerName);
  if (!ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) || TEST_SPEC_FILE_RE.test(lowerName)) {
    return null;
  }
  const lowerPosix = posixRel.toLowerCase();
  if (ctx.seenLowerFiles.has(lowerPosix)) {
    throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
  }
  ctx.seenLowerFiles.add(lowerPosix);
  if (ctx.files.size >= MAX_BUNDLE_FILES) {
    throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
  }
  const remaining = MAX_BUNDLE_TOTAL_BYTES - ctx.totalBytes;
  const maxForFile = Math.min(MAX_SINGLE_FILE_BYTES, remaining);
  if (statSizeExceedsLimit(st, MAX_SINGLE_FILE_BYTES) || statSizeExceedsLimit(st, remaining)) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  return { ext, maxForFile };
}

function commitSnapshotFileBuffer(realFull, entName, posixRel, ext, readRes, ctx) {
  if (!readRes.ok || !readRes.buffer) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const buf = readRes.buffer;
  if (buf.length > MAX_SINGLE_FILE_BYTES || ctx.totalBytes + buf.length > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
  }
  if (ext === '.json') {
    parseSafeJson(buf.toString('utf8'));
  }
  ctx.totalBytes += buf.length;
  ctx.files.set(posixRel, { buf, sha256: sha256Hex(buf), realPath: realFull });
}

function readSnapshotBundleFile(realFull, entName, posixRel, st, ctx) {
  const prep = prepareSnapshotFileRead(entName, posixRel, st, ctx);
  if (!prep) return;
  const readRes = readFileBoundedNoFollowSync(realFull, { maxBytes: prep.maxForFile });
  commitSnapshotFileBuffer(realFull, entName, posixRel, prep.ext, readRes, ctx);
}

async function readSnapshotBundleFileAsync(realFull, entName, posixRel, st, ctx) {
  const prep = prepareSnapshotFileRead(entName, posixRel, st, ctx);
  if (!prep) return;
  const readRes = await readFileBoundedNoFollowAsync(realFull, { maxBytes: prep.maxForFile });
  commitSnapshotFileBuffer(realFull, entName, posixRel, prep.ext, readRes, ctx);
}

/**
 * Reads a modular CJS renderer bundle ONCE into memory with Zero-TOCTOU & cross-OS invariants.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {{ realPluginRoot: string, realBundleRoot: string, entryKey: string, format: 'cjs', files: Map<string, { buf: Buffer, sha256: string, realPath: string }>, fileCount: number, totalBytes: number, bundleSha256: string }}
 */
function snapshotRendererBundleInMemory(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const { realPluginRoot, realBundleRoot, bundleRootStat, entryPosix } = resolveValidatedBundleRoots(
    pluginRootDir,
    bundleSpec,
    mainHookScript
  );
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const ctx = {
    files: new Map(),
    visitedDirs: new Set([makeCycleKey(bundleRootStat, realBundleRoot)]),
    seenLowerDirs: new Set(),
    seenLowerFiles: new Set(),
    totalBytes: 0,
  };

  function walk(dirPath) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
      if (isExcludedRelDir(relCand, excludeLowerSet)) continue;
      if (!validateSegmentName(ent.name)) {
        throw new Error('ERR_BUNDLE_UNSAFE_PATH');
      }
      const sibLow = ent.name.toLowerCase();
      if (siblingLower.has(sibLow)) {
        throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
      }
      siblingLower.add(sibLow);

      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full) || hasTrailingDotOrSpaceSegment(full)) {
        throw new Error('ERR_BUNDLE_UNSAFE_PATH');
      }
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : lstatSafeNoFollow(full, fs, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
      const realFull = fs.realpathSync(full);
      const { st, posixRel } = verifyEntryConfinement(realBundleRoot, ent.name, entryStat, realFull);
      if (st.isDirectory()) {
        const lowDir = posixRel.toLowerCase();
        if (ctx.seenLowerDirs.has(lowDir)) throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
        ctx.seenLowerDirs.add(lowDir);
        const cycKey = makeCycleKey(st, realFull);
        if (ctx.visitedDirs.has(cycKey)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${ent.name}`);
        if (ctx.visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
        ctx.visitedDirs.add(cycKey);
        walk(realFull);
      } else if (st.isFile()) {
        readSnapshotBundleFile(realFull, ent.name, posixRel, st, ctx);
      } else {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
    }
  }

  walk(realBundleRoot);
  if (!ctx.files.has(entryPosix)) {
    throw new Error(CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND);
  }
  const bundleSha256 = computeRendererBundleSha256(ctx.files, bundleSpec.format, entryPosix);
  return {
    realPluginRoot,
    realBundleRoot,
    entryKey: entryPosix,
    format: RENDERER_BUNDLE_FORMATS.CJS,
    files: ctx.files,
    fileCount: ctx.files.size,
    totalBytes: ctx.totalBytes,
    bundleSha256,
  };
}

/**
 * Asynchronously reads a modular CJS renderer bundle ONCE into memory via `node:fs/promises`
 * with the exact same Zero-TOCTOU & cross-OS invariants as {@link snapshotRendererBundleInMemory}.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {Promise<{ realPluginRoot: string, realBundleRoot: string, entryKey: string, format: 'cjs', files: Map<string, { buf: Buffer, sha256: string, realPath: string }>, fileCount: number, totalBytes: number, bundleSha256: string }>}
 */
async function snapshotRendererBundleInMemoryAsync(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const fsp = fs.promises;
  const { realPluginRoot, realBundleRoot, bundleRootStat, entryPosix } = await resolveValidatedBundleRootsAsync(
    pluginRootDir,
    bundleSpec,
    mainHookScript
  );
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const ctx = {
    files: new Map(),
    visitedDirs: new Set([makeCycleKey(bundleRootStat, realBundleRoot)]),
    seenLowerDirs: new Set(),
    seenLowerFiles: new Set(),
    totalBytes: 0,
  };

  async function walkAsync(dirPath) {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      const ent = entries[i];
      const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
      if (isExcludedRelDir(relCand, excludeLowerSet)) continue;
      if (!validateSegmentName(ent.name)) {
        throw new Error('ERR_BUNDLE_UNSAFE_PATH');
      }
      const sibLow = ent.name.toLowerCase();
      if (siblingLower.has(sibLow)) {
        throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
      }
      siblingLower.add(sibLow);

      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full) || hasTrailingDotOrSpaceSegment(full)) {
        throw new Error('ERR_BUNDLE_UNSAFE_PATH');
      }
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : await lstatSafeNoFollowAsync(full, fsp, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
      const realFull = await fsp.realpath(full);
      const { st, posixRel } = await verifyEntryConfinementAsync(realBundleRoot, ent.name, entryStat, realFull);
      if (st.isDirectory()) {
        const lowDir = posixRel.toLowerCase();
        if (ctx.seenLowerDirs.has(lowDir)) throw new Error('ERR_RENDERER_BUNDLE_CASE_COLLISION');
        ctx.seenLowerDirs.add(lowDir);
        const cycKey = makeCycleKey(st, realFull);
        if (ctx.visitedDirs.has(cycKey)) throw new Error(`ERR_BUNDLE_SYMLINK_CYCLE:${ent.name}`);
        if (ctx.visitedDirs.size >= MAX_BUNDLE_DIRS) throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
        ctx.visitedDirs.add(cycKey);
        await walkAsync(realFull);
      } else if (st.isFile()) {
        await readSnapshotBundleFileAsync(realFull, ent.name, posixRel, st, ctx);
      } else {
        throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${ent.name}`);
      }
    }
  }

  await walkAsync(realBundleRoot);
  if (!ctx.files.has(entryPosix)) {
    throw new Error(CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND);
  }
  const bundleSha256 = computeRendererBundleSha256(ctx.files, bundleSpec.format, entryPosix);
  return {
    realPluginRoot,
    realBundleRoot,
    entryKey: entryPosix,
    format: RENDERER_BUNDLE_FORMATS.CJS,
    files: ctx.files,
    fileCount: ctx.files.size,
    totalBytes: ctx.totalBytes,
    bundleSha256,
  };
}

/**
 * Computes a fail-closed composite stat vector for non-security cache validation.
 * Returns `null` on ANY symlink, hardlink (including non-JS files), cycle, realpath confinement
 * breach, mainHook overlap, limit, case/NFC, or path anomaly to force uncached fail-closed snapshot evaluation.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {{ cacheKey: string, statVector: string, realBundleRoot: string } | null}
 */
function computeBundleStatVector(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  let rootInfo;
  try {
    rootInfo = resolveValidatedBundleRoots(pluginRootDir, bundleSpec, mainHookScript);
  } catch (_err) {
    return null;
  }
  const { realBundleRoot, bundleRootStat, entryPosix } = rootInfo;
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const visitedDirs = new Set([makeCycleKey(bundleRootStat, realBundleRoot)]);
  const seenLowerDirs = new Set();
  const seenLowerFiles = new Set();
  const fileSigs = [];
  let dirCount = 1;
  let anomaly = false;

  function walkStat(dirPath) {
    if (anomaly) return;
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch (_err) {
      anomaly = true;
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      if (anomaly) return;
      const ent = entries[i];
      const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
      if (isExcludedRelDir(relCand, excludeLowerSet)) continue;
      if (!validateSegmentName(ent.name)) {
        anomaly = true;
        return;
      }
      const sibLow = ent.name.toLowerCase();
      if (siblingLower.has(sibLow)) {
        anomaly = true;
        return;
      }
      siblingLower.add(sibLow);

      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full) || hasTrailingDotOrSpaceSegment(full)) {
        anomaly = true;
        return;
      }
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : lstatSafeNoFollow(full, fs, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        anomaly = true;
        return;
      }
      let realFull;
      let st;
      let posixRel;
      try {
        realFull = fs.realpathSync(full);
        ({ st, posixRel } = verifyEntryConfinement(realBundleRoot, ent.name, entryStat, realFull));
      } catch (_rpErr) {
        anomaly = true;
        return;
      }
      if (st.isDirectory()) {
        const lowDir = posixRel.toLowerCase();
        if (seenLowerDirs.has(lowDir)) {
          anomaly = true;
          return;
        }
        seenLowerDirs.add(lowDir);
        const cycKey = makeCycleKey(st, realFull);
        if (visitedDirs.has(cycKey) || visitedDirs.size >= MAX_BUNDLE_DIRS) {
          anomaly = true;
          return;
        }
        visitedDirs.add(cycKey);
        dirCount += 1;
        walkStat(realFull);
      } else if (st.isFile()) {
        if (statNlinkExceedsOne(st)) {
          anomaly = true;
          return;
        }
        const lowerName = ent.name.toLowerCase();
        const ext = path.extname(lowerName);
        if (ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) && !TEST_SPEC_FILE_RE.test(lowerName)) {
          if (fileSigs.length >= MAX_BUNDLE_FILES) {
            anomaly = true;
            return;
          }
          const lowFile = posixRel.toLowerCase();
          if (seenLowerFiles.has(lowFile)) {
            anomaly = true;
            return;
          }
          seenLowerFiles.add(lowFile);
          fileSigs.push(`${posixRel}\0${st.dev}:${st.ino}:${st.nlink}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
        }
      } else {
        anomaly = true;
        return;
      }
    }
  }

  walkStat(realBundleRoot);
  if (anomaly) return null;
  fileSigs.sort((a, b) => (a < b ? -1 : Number(a > b)));
  const sortedExcludes = Array.from(excludeLowerSet).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const statVector = `${fileSigs.length}|${dirCount}|${fileSigs.join('\n')}`;
  const cacheKey = `${realBundleRoot}\0${bundleSpec.format}\0${entryPosix}\0${sortedExcludes.join('\0')}\0${statVector}`;
  return { cacheKey, statVector, realBundleRoot };
}

/**
 * Asynchronously computes a fail-closed composite stat vector for non-security cache validation
 * using non-blocking `fs.promises` I/O.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @param {{ mainHookScript?: string | null }} [options]
 * @returns {Promise<{ cacheKey: string, statVector: string, realBundleRoot: string } | null>}
 */
async function computeBundleStatVectorAsync(pluginRootDir, bundleSpec, { mainHookScript = null } = {}) {
  const fsp = fs.promises;
  let rootInfo;
  try {
    rootInfo = await resolveValidatedBundleRootsAsync(pluginRootDir, bundleSpec, mainHookScript);
  } catch (_err) {
    return null;
  }
  const { realBundleRoot, bundleRootStat, entryPosix } = rootInfo;
  const excludeLowerSet = buildExcludeSet(bundleSpec);
  const visitedDirs = new Set([makeCycleKey(bundleRootStat, realBundleRoot)]);
  const seenLowerDirs = new Set();
  const seenLowerFiles = new Set();
  const fileSigs = [];
  let dirCount = 1;
  let anomaly = false;

  async function walkStatAsync(dirPath) {
    if (anomaly) return;
    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch (_err) {
      anomaly = true;
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
    const siblingLower = new Set();
    for (let i = 0; i < entries.length; i += 1) {
      if (anomaly) return;
      const ent = entries[i];
      const relCand = toPosixPath(path.relative(realBundleRoot, path.join(dirPath, ent.name)));
      if (isExcludedRelDir(relCand, excludeLowerSet)) continue;
      if (!validateSegmentName(ent.name)) {
        anomaly = true;
        return;
      }
      const sibLow = ent.name.toLowerCase();
      if (siblingLower.has(sibLow)) {
        anomaly = true;
        return;
      }
      siblingLower.add(sibLow);

      const full = path.join(dirPath, ent.name);
      if (isUnsafePlatformPath(full) || hasTrailingDotOrSpaceSegment(full)) {
        anomaly = true;
        return;
      }
      const isSymEnt = typeof ent.isSymbolicLink === 'function' && ent.isSymbolicLink();
      const entryStat = isSymEnt ? null : await lstatSafeNoFollowAsync(full, fsp, { bigint: true });
      if (isSymEnt || !entryStat || entryStat.isSymbolicLink()) {
        anomaly = true;
        return;
      }
      let realFull;
      let st;
      let posixRel;
      try {
        realFull = await fsp.realpath(full);
        ({ st, posixRel } = await verifyEntryConfinementAsync(realBundleRoot, ent.name, entryStat, realFull, fsp));
      } catch (_rpErr) {
        anomaly = true;
        return;
      }
      if (st.isDirectory()) {
        const lowDir = posixRel.toLowerCase();
        if (seenLowerDirs.has(lowDir)) {
          anomaly = true;
          return;
        }
        seenLowerDirs.add(lowDir);
        const cycKey = makeCycleKey(st, realFull);
        if (visitedDirs.has(cycKey) || visitedDirs.size >= MAX_BUNDLE_DIRS) {
          anomaly = true;
          return;
        }
        visitedDirs.add(cycKey);
        dirCount += 1;
        await walkStatAsync(realFull);
      } else if (st.isFile()) {
        if (statNlinkExceedsOne(st)) {
          anomaly = true;
          return;
        }
        const lowerName = ent.name.toLowerCase();
        const ext = path.extname(lowerName);
        if (ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) && !TEST_SPEC_FILE_RE.test(lowerName)) {
          if (fileSigs.length >= MAX_BUNDLE_FILES) {
            anomaly = true;
            return;
          }
          const lowFile = posixRel.toLowerCase();
          if (seenLowerFiles.has(lowFile)) {
            anomaly = true;
            return;
          }
          seenLowerFiles.add(lowFile);
          fileSigs.push(`${posixRel}\0${st.dev}:${st.ino}:${st.nlink}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
        }
      } else {
        anomaly = true;
        return;
      }
    }
  }

  await walkStatAsync(realBundleRoot);
  if (anomaly) return null;
  fileSigs.sort((a, b) => (a < b ? -1 : Number(a > b)));
  const sortedExcludes = Array.from(excludeLowerSet).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const statVector = `${fileSigs.length}|${dirCount}|${fileSigs.join('\n')}`;
  const cacheKey = `${realBundleRoot}\0${bundleSpec.format}\0${entryPosix}\0${sortedExcludes.join('\0')}\0${statVector}`;
  return { cacheKey, statVector, realBundleRoot };
}

module.exports = {
  ALLOWED_RENDERER_BUNDLE_EXTS,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_DIRS,
  MAX_SINGLE_FILE_BYTES,
  MAX_BUNDLE_TOTAL_BYTES,
  sha256Hex,
  validateMainHookScriptRelPath,
  extractSnapshotErrorReason,
  computeRendererBundleSha256,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
};
