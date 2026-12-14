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
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  statSizeExceedsLimit,
  hasSameFileIdentity,
  readFileBoundedNoFollowSync,
} = require('../../adapters/fs-safety');
const { parseSafeJson } = require('./safe-json');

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

function resolveValidatedBundleRoots(pluginRootDir, bundleSpec, mainHookScript) {
  if (
    typeof pluginRootDir !== 'string' ||
    !pluginRootDir.trim() ||
    isUnsafePlatformPath(pluginRootDir) ||
    hasTrailingDotOrSpaceSegment(pluginRootDir)
  ) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  if (!bundleSpec || typeof bundleSpec !== 'object' || bundleSpec.format !== 'cjs') {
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
  if (hasUnsafeAncestorDirectory(pluginRootDir)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  const pluginStat = lstatSafeNoFollow(pluginRootDir, fs, { bigint: true });
  if (!pluginStat) throw new Error('ERR_BUNDLE_ROOT_NOT_FOUND');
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
    if (!segStat) throw new Error('ERR_BUNDLE_ROOT_NOT_FOUND');
    if (segStat.isSymbolicLink() || !segStat.isDirectory()) {
      throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
    }
  }

  const realBundleRoot = fs.realpathSync(walkCur);
  const relFromPlugin = toPosixPath(path.relative(realPluginRoot, realBundleRoot));
  if (!relFromPlugin || relFromPlugin.startsWith('..') || path.isAbsolute(relFromPlugin)) {
    throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE');
  }
  if (hasPathPrefixCaseInsensitive(relFromPlugin, 'data')) {
    throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }

  if (typeof mainHookScript === 'string' && mainHookScript.trim()) {
    const mhCand = path.resolve(realPluginRoot, mainHookScript.trim());
    const mhPosix = toPosixPath(path.relative(realPluginRoot, mhCand));
    if (!mhPosix.startsWith('..') && hasPathPrefixCaseInsensitive(mhPosix, relFromPlugin)) {
      throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
    }
    let realMh = null;
    try {
      realMh = fs.realpathSync(mhCand);
    } catch (_missingMh) {
      // Main hook file existence is verified separately when mainHook runs.
    }
    if (realMh) {
      const mhRelBundle = toPosixPath(path.relative(realBundleRoot, realMh));
      if (mhRelBundle === '' || (!mhRelBundle.startsWith('..') && !path.isAbsolute(mhRelBundle))) {
        throw new Error('ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
      }
    }
  }

  const bundleRootStat = lstatSafeNoFollow(realBundleRoot, fs, { bigint: true });
  return { realPluginRoot, realBundleRoot, bundleRootStat, rootPosix, entryPosix };
}

function verifyEntryConfinement(realBundleRoot, entName, entryStat, realFull) {
  const relFromRoot = path.relative(realBundleRoot, realFull);
  if (!relFromRoot || relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const st = lstatSafeNoFollow(realFull, fs, { bigint: true });
  if (!st || st.isSymbolicLink() || !hasSameFileIdentity(entryStat, st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  return { st, posixRel: toPosixPath(relFromRoot) };
}

function readSnapshotBundleFile(realFull, entName, posixRel, st, ctx) {
  if (statNlinkExceedsOne(st)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${entName}`);
  }
  const lowerName = entName.toLowerCase();
  const ext = path.extname(lowerName);
  if (!ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) || TEST_SPEC_FILE_RE.test(lowerName)) {
    return;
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
  const readRes = readFileBoundedNoFollowSync(realFull, { maxBytes: maxForFile });
  if (!readRes.ok || !readRes.buffer) {
    if (readRes.kind === 'TOO_LARGE') throw new Error('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');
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
    throw new Error('ERR_BUNDLE_MODULE_NOT_FOUND');
  }
  const bundleSha256 = computeRendererBundleSha256(ctx.files, bundleSpec.format, entryPosix);
  return {
    realPluginRoot,
    realBundleRoot,
    entryKey: entryPosix,
    format: 'cjs',
    files: ctx.files,
    fileCount: ctx.files.size,
    totalBytes: ctx.totalBytes,
    bundleSha256,
  };
}

/**
 * Computes a fail-closed composite stat vector for non-security cache validation.
 * Returns `null` on ANY symlink, hardlink, cycle, limit, case/NFC, or path anomaly to force
 * uncached fail-closed snapshot evaluation.
 *
 * @param {string} pluginRootDir
 * @param {{ rootDir: string, entryFile: string, format: 'cjs', excludeDirs?: string[] }} bundleSpec
 * @returns {{ cacheKey: string, statVector: string, realBundleRoot: string } | null}
 */
function computeBundleStatVector(pluginRootDir, bundleSpec) {
  let rootInfo;
  try {
    rootInfo = resolveValidatedBundleRoots(pluginRootDir, bundleSpec, null);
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
      const st = lstatSafeNoFollow(full, fs, { bigint: true });
      if (!st || st.isSymbolicLink()) {
        anomaly = true;
        return;
      }
      if (st.isDirectory()) {
        const lowDir = relCand.toLowerCase();
        if (seenLowerDirs.has(lowDir)) {
          anomaly = true;
          return;
        }
        seenLowerDirs.add(lowDir);
        let realSub;
        try {
          realSub = fs.realpathSync(full);
        } catch (_rpErr) {
          anomaly = true;
          return;
        }
        const cycKey = makeCycleKey(st, realSub);
        if (visitedDirs.has(cycKey) || visitedDirs.size >= MAX_BUNDLE_DIRS) {
          anomaly = true;
          return;
        }
        visitedDirs.add(cycKey);
        dirCount += 1;
        walkStat(realSub);
      } else if (st.isFile()) {
        const lowerName = ent.name.toLowerCase();
        const ext = path.extname(lowerName);
        if (ALLOWED_RENDERER_BUNDLE_EXTS.has(ext) && !TEST_SPEC_FILE_RE.test(lowerName)) {
          if (statNlinkExceedsOne(st) || fileSigs.length >= MAX_BUNDLE_FILES) {
            anomaly = true;
            return;
          }
          const lowFile = relCand.toLowerCase();
          if (seenLowerFiles.has(lowFile)) {
            anomaly = true;
            return;
          }
          seenLowerFiles.add(lowFile);
          fileSigs.push(`${relCand}\0${st.dev}:${st.ino}:${st.nlink}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`);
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

module.exports = {
  ALLOWED_RENDERER_BUNDLE_EXTS,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_DIRS,
  MAX_SINGLE_FILE_BYTES,
  MAX_BUNDLE_TOTAL_BYTES,
  sha256Hex,
  computeRendererBundleSha256,
  snapshotRendererBundleInMemory,
  computeBundleStatVector,
};
