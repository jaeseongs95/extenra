'use strict';
const { BOUNDED_READ_FAILURE_KINDS } = require('../../core/domain-enums');
const { ASAR_STATUSES } = require('./asar-enums');

/**
 * Electron ASAR Single-Owner Patcher, Integrity Verifier, Upgrader,
 * External Backup Manager (N=3 pinned-active pruning), Rollback, and Legacy Conflict Doctor.
 *
 * Uses official `@electron/asar`, `acorn`, and native atomic directory locking (`fs-lock-atomic.js`).
 * Strictly vendor-independent: all paths, anchors, and markers come from the injected `HostProfile`.
 * Strict exact-size invariant ONLY (outBuf.length === archive.buf.length).
 * Fail-fast on Windows EBUSY/EPERM (ERR_TARGET_LOCKED_APP_RUNNING).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');
const acorn = require('acorn');

const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../fs-lock-atomic');
const { assertValidElectronHostProfile } = require('./electron-host-profile-port');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  unlinkTempNoFollowSafe,
} = require('../fs-safety');
const { parseSafeJson } = require('../../runtime/shared/safe-json');

const MAX_BACKUP_META_BYTES = 2 * 1024 * 1024;
const MAX_ASAR_ARCHIVE_BYTES = 512 * 1024 * 1024;
const DEFAULT_INTEGRITY_BLOCK_SIZE = 4 * 1024 * 1024;
const SHA256_HEX_64_RE = /^[a-f0-9]{64}$/i;
const STRICT_NON_NEG_INT_STR_RE = /^\d+$/;
const MAX_ASAR_DIAGNOSTICS = 32;
const recentAsarDiagnostics = [];

function recordAsarWarning(op, err) {
  if (recentAsarDiagnostics.length >= MAX_ASAR_DIAGNOSTICS) {
    recentAsarDiagnostics.shift();
  }
  recentAsarDiagnostics.push({
    op,
    code: err && typeof err.code === 'string' && err.code ? err.code : 'UNKNOWN',
    message: err && err.message ? err.message : String(err || 'UNKNOWN'),
    at: Date.now(),
  });
}

const DEFAULT_BACKUP_RETENTION = 3;

const ASAR_PATCH_STATUSES = ASAR_STATUSES;

function isRegularFileNoFollow(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    if (hasUnsafeAncestorDirectory(filePath)) return false;
    const st = lstatSafeNoFollow(filePath, fs, { bigint: true });
    return Boolean(st && !st.isSymbolicLink() && st.isFile() && !statNlinkExceedsOne(st));
  } catch (err) {
    recordAsarWarning('REGULAR_FILE_CHECK_FAILED', err);
    return false;
  }
}

function isRegularDirNoFollow(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    if (hasUnsafeAncestorDirectory(dirPath)) return false;
    const st = lstatSafeNoFollow(dirPath);
    return Boolean(st && !st.isSymbolicLink() && st.isDirectory());
  } catch (err) {
    recordAsarWarning('REGULAR_DIR_CHECK_FAILED', err);
    return false;
  }
}

/**
 * Computes the lowercase SHA-256 hex digest of the input.
 *
 * @param {Buffer | Uint8Array} buf
 * @returns {string}
 */
function sha256Hex(buf) {
  return crypto.hash('sha256', buf, 'hex');
}

/**
 * Sanitizes version for filename.
 *
 * @param {string | number | null | undefined} rawVersion
 * @returns {string}
 */
function sanitizeVersionForFilename(rawVersion) {
  const cleaned = String(rawVersion || '')
    .replace(/\.\./g, '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 64);
  return cleaned || 'unknown';
}

/**
 * Resolves backups dir.
 *
 * @param {Record<string, unknown>} paths
 * @returns {string}
 */
function resolveBackupsDir(paths) {
  if (paths && typeof paths.BACKUPS_DIR === 'string' && paths.BACKUPS_DIR.trim()) {
    return paths.BACKUPS_DIR;
  }
  const base =
    (paths && paths.HOST_DATA_DIR) ||
    (paths && paths.LOADER_SCRIPT_PATH && path.dirname(paths.LOADER_SCRIPT_PATH)) ||
    (paths && paths.ASAR_LOCK_PATH && path.dirname(paths.ASAR_LOCK_PATH)) ||
    path.dirname(paths.ASAR_PATH);
  return path.join(base, 'backups');
}

function getBackupIndexPath(backupsDir) {
  return path.join(backupsDir, 'index.json');
}

function createEmptyBackupIndex(extra = null) {
  return {
    schemaVersion: 1,
    activeOrigSha256: null,
    activePatchedSha256: null,
    activeVersion: null,
    activeBackupPath: null,
    rolledBackAt: null,
    pinnedShas: [],
    ...(extra || {}),
  };
}

/**
 * Reads backup index.
 *
 * @param {string} backupsDir
 * @returns {Record<string, unknown>}
 */
function readBackupIndex(backupsDir) {
  const idxPath = getBackupIndexPath(backupsDir);
  try {
    if (isUnsafePlatformPath(idxPath) || hasUnsafeAncestorDirectory(idxPath)) {
      return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_UNSAFE_PATH' });
    }
    const idxStat = lstatSafeNoFollow(idxPath, fs, { bigint: true });
    if (!idxStat) {
      return createEmptyBackupIndex();
    }
    if (idxStat.isSymbolicLink() || !idxStat.isFile() || statNlinkExceedsOne(idxStat)) {
      return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_NON_REGULAR' });
    }
    const readRes = readFileBoundedNoFollowSync(idxPath, { maxBytes: MAX_BACKUP_META_BYTES, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') {
      return createEmptyBackupIndex({
        corrupted: true,
        error: `ERR_BACKUP_INDEX_${readRes.kind || BOUNDED_READ_FAILURE_KINDS.READ_FAILED}`,
      });
    }
    const parsed = parseSafeJson(readRes.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_INVALID_JSON' });
    }
    if (Object.hasOwn(parsed, 'schemaVersion') && parsed.schemaVersion !== 1) {
      return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_SCHEMA_INVALID' });
    }
    const nullableStringFields = [
      'activeOrigSha256',
      'activePatchedSha256',
      'activeVersion',
      'activeBackupPath',
      'rolledBackAt',
    ];
    for (let i = 0; i < nullableStringFields.length; i += 1) {
      const f = nullableStringFields[i];
      if (Object.hasOwn(parsed, f) && parsed[f] !== null && parsed[f] !== undefined && typeof parsed[f] !== 'string') {
        return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_SCHEMA_INVALID' });
      }
    }
    if (Object.hasOwn(parsed, 'pinnedShas') && parsed.pinnedShas !== undefined) {
      if (!Array.isArray(parsed.pinnedShas) || parsed.pinnedShas.some((s) => typeof s !== 'string')) {
        return createEmptyBackupIndex({ corrupted: true, error: 'ERR_BACKUP_INDEX_SCHEMA_INVALID' });
      }
    }
    return {
      schemaVersion: 1,
      activeOrigSha256: parsed.activeOrigSha256 || null,
      activePatchedSha256: parsed.activePatchedSha256 || null,
      activeVersion: parsed.activeVersion || null,
      activeBackupPath: parsed.activeBackupPath || null,
      rolledBackAt: parsed.rolledBackAt || null,
      pinnedShas: Array.isArray(parsed.pinnedShas) ? /** @type {string[]} */ (parsed.pinnedShas).slice() : [],
    };
  } catch (err) {
    return createEmptyBackupIndex({
      corrupted: true,
      error: err && err.message ? err.message : 'ERR_BACKUP_INDEX_CORRUPTED',
    });
  }
}

function ensureSafeDirNoFollow(dirPath) {
  if (!dirPath || typeof dirPath !== 'string' || isUnsafePlatformPath(dirPath) || hasUnsafeAncestorDirectory(dirPath)) {
    throw new Error('ERR_ASAR_UNSAFE_BACKUP_DIR');
  }
  const existing = lstatSafeNoFollow(dirPath);
  if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
    throw new Error('ERR_ASAR_UNSAFE_BACKUP_DIR');
  }
  fs.mkdirSync(dirPath, { recursive: true });
  if (hasUnsafeAncestorDirectory(dirPath)) {
    throw new Error('ERR_ASAR_UNSAFE_BACKUP_DIR');
  }
  const after = lstatSafeNoFollow(dirPath);
  if (!after || after.isSymbolicLink() || !after.isDirectory()) {
    throw new Error('ERR_ASAR_UNSAFE_BACKUP_DIR');
  }
}

function parseAsarHeaderFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    throw new Error('ERR_ASAR_INVALID_HEADER');
  }
  const u0 = buf.readUInt32LE(0);
  const u4 = buf.readUInt32LE(4);
  if (u0 !== 4 || u4 < 8 || 8 + u4 > buf.length) {
    throw new Error('ERR_ASAR_INVALID_HEADER');
  }
  const u8 = buf.readUInt32LE(8);
  const strLen = buf.readUInt32LE(12);
  if (u8 < 4 || 12 + u8 > 8 + u4 || 16 + strLen > 12 + u8) {
    throw new Error('ERR_ASAR_INVALID_HEADER');
  }
  const headerJson = buf.subarray(16, 16 + strLen).toString('utf8');
  const header = parseSafeJson(headerJson);
  if (!header || typeof header !== 'object' || Array.isArray(header) || !header.files || typeof header.files !== 'object') {
    throw new Error('ERR_ASAR_INVALID_HEADER');
  }
  return { u0, u4, u8, header, dataStart: 8 + u4 };
}

/**
 * Writes backup index.
 *
 * @param {string} backupsDir
 * @param {Record<string, unknown>} indexObj
 * @returns {void}
 */
function writeBackupIndex(backupsDir, indexObj) {
  ensureSafeDirNoFollow(backupsDir);
  writeAtomicSync(getBackupIndexPath(backupsDir), JSON.stringify(indexObj, null, 2) + '\n');
}

function getVersionedBackupPath(backupsDir, safeVer, sha256) {
  return path.join(backupsDir, `app.asar.v${safeVer}.${String(sha256).slice(0, 8)}.orig`);
}

function inspectBackupEntryForPrune(backupsDir, name, protectedShas, activeBackupPath) {
  const origPath = path.join(backupsDir, name);
  const metaPath = `${origPath}.json`;
  if (!isRegularFileNoFollow(origPath)) return null;
  const origStat = lstatSafeNoFollow(origPath);
  if (!origStat) return null;
  const mtimeMs = origStat.mtimeMs;
  let sha = null;
  let metaUnreadable = false;
  let metaExistsOrUnsafe = false;
  try {
    if (hasUnsafeAncestorDirectory(metaPath)) {
      metaExistsOrUnsafe = true;
    } else if (lstatSafeNoFollow(metaPath, fs, { bigint: true })) {
      metaExistsOrUnsafe = true;
    }
  } catch (_metaStatErr) {
    metaUnreadable = true;
  }
  if (metaExistsOrUnsafe && !metaUnreadable) {
    if (!isRegularFileNoFollow(metaPath)) {
      metaUnreadable = true;
    } else {
    try {
      const metaRead = readFileBoundedNoFollowSync(metaPath, { maxBytes: MAX_BACKUP_META_BYTES, encoding: 'utf8' });
      if (!metaRead.ok || typeof metaRead.text !== 'string') {
        metaUnreadable = true;
      } else {
        const meta = parseSafeJson(metaRead.text);
        if (meta && typeof meta.sha256 === 'string' && SHA256_HEX_64_RE.test(meta.sha256)) {
          sha = meta.sha256.toLowerCase();
        } else {
          metaUnreadable = true;
        }
      }
    } catch (_parseErr) {
      // Fail-closed: treat backups with unreadable/corrupt metadata as protected so pinned/active origins are never pruned.
      metaUnreadable = true;
    }
    }
  }
  const isProtected =
    metaUnreadable ||
    Boolean(sha && protectedShas.has(sha)) ||
    Boolean(activeBackupPath && path.resolve(origPath) === path.resolve(activeBackupPath));
  return { origPath, metaPath, sha, mtimeMs, isProtected };
}

/**
 * Handles prune backups within asar patcher.
 *
 * @param {string} backupsDir
 * @param {Record<string, unknown>} indexObj
 * @param {unknown} [maxKeep]
 * @returns {void}
 */
function pruneBackups(backupsDir, indexObj, maxKeep = DEFAULT_BACKUP_RETENTION) {
  if (!isRegularDirNoFollow(backupsDir)) return;
  if (indexObj && indexObj.corrupted) return;
  const protectedShas = new Set(
    (indexObj.pinnedShas || []).filter((s) => typeof s === 'string').map((s) => s.toLowerCase())
  );
  if (typeof indexObj.activeOrigSha256 === 'string' && indexObj.activeOrigSha256) {
    protectedShas.add(indexObj.activeOrigSha256.toLowerCase());
  }

  const items = [];
  for (const name of fs.readdirSync(backupsDir)) {
    if (!name.endsWith('.orig')) continue;
    const entry = inspectBackupEntryForPrune(backupsDir, name, protectedShas, indexObj.activeBackupPath);
    if (entry) items.push(entry);
  }

  if (items.length <= maxKeep) return;
  // Sort newest first; never prune protected entries
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let kept = items.filter((i) => i.isProtected).length;
  for (const item of items) {
    if (item.isProtected) continue;
    if (kept < maxKeep) {
      kept++;
      continue;
    }
    if (isRegularFileNoFollow(item.origPath)) unlinkTempNoFollowSafe(item.origPath);
    if (isRegularFileNoFollow(item.metaPath)) unlinkTempNoFollowSafe(item.metaPath);
  }
}

function computeIntegrity(buf, blockSize = DEFAULT_INTEGRITY_BLOCK_SIZE) {
  const effectiveBlockSize = Number.isSafeInteger(blockSize) && blockSize > 0 ? blockSize : DEFAULT_INTEGRITY_BLOCK_SIZE;
  const blocks = [];
  for (let off = 0; off < buf.length; off += effectiveBlockSize) {
    blocks.push(sha256Hex(buf.subarray(off, Math.min(off + effectiveBlockSize, buf.length))));
  }
  return {
    algorithm: 'SHA256',
    hash: sha256Hex(buf),
    blockSize: effectiveBlockSize,
    blocks: blocks.length > 0 ? blocks : [sha256Hex(Buffer.alloc(0))],
  };
}

function parseStrictAsarOffset(rawOffset) {
  if (typeof rawOffset === 'string') {
    if (!STRICT_NON_NEG_INT_STR_RE.test(rawOffset)) return null;
    const n = Number(rawOffset);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  if (typeof rawOffset === 'number' && Number.isSafeInteger(rawOffset) && rawOffset >= 0) {
    return rawOffset;
  }
  return null;
}

function parseAsarArchiveFromReadResult(readRes) {
  if (!readRes.ok || !readRes.buffer) {
    const kind = readRes.kind || ASAR_STATUSES.FAILED;
    const err = new Error(`ERR_ASAR_READ_${kind}`);
    err.code = `ERR_ASAR_READ_${kind}`;
    throw err;
  }
  const buf = readRes.buffer;
  // Parse the Chromium Pickle header directly from the single already-verified buffer (zero second path-open TOCTOU).
  const { u0, u4, u8, header, dataStart } = parseAsarHeaderFromBuffer(buf);

  const fileMap = new Map();
  const integrityMap = new Map();
  function walk(node, relPath) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error('ERR_ASAR_INVALID_ENTRY_BOUNDS');
    }
    if (node.files) {
      if (typeof node.files !== 'object' || Array.isArray(node.files)) {
        throw new Error('ERR_ASAR_INVALID_ENTRY_BOUNDS');
      }
      for (const [name, child] of Object.entries(node.files)) {
        walk(child, relPath ? `${relPath}/${name}` : name);
      }
    } else if (!node.unpacked && node.offset !== undefined && node.size !== undefined) {
      const offsetNum = parseStrictAsarOffset(node.offset);
      const sizeNum = typeof node.size === 'number' && Number.isSafeInteger(node.size) && node.size >= 0 ? node.size : null;
      if (offsetNum === null || sizeNum === null) {
        throw new Error('ERR_ASAR_INVALID_ENTRY_BOUNDS');
      }
      const start = dataStart + offsetNum;
      const end = start + sizeNum;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < dataStart || end < start || end > buf.length) {
        throw new Error('ERR_ASAR_INVALID_ENTRY_BOUNDS');
      }
      fileMap.set(relPath, buf.subarray(start, end));
      if (Object.hasOwn(node, 'integrity') && node.integrity !== undefined) {
        integrityMap.set(relPath, node.integrity);
      }
    }
  }
  walk(header, '');

  let appVersion = 'unknown';
  const pkgBuf = fileMap.get('package.json');
  if (pkgBuf) {
    try {
      const pkg = parseSafeJson(pkgBuf.toString('utf8'));
      if (pkg && typeof pkg.version === 'string') appVersion = sanitizeVersionForFilename(pkg.version);
    } catch (pkgErr) {
      recordAsarWarning('PACKAGE_JSON_PARSE_FAILED', pkgErr);
      appVersion = 'unknown';
    }
  }

  return { buf, u0, u4, u8, header, dataStart, fileMap, integrityMap, appVersion };
}

/**
 * Reads asar archive.
 *
 * @param {string} asarPath
 * @returns {Record<string, unknown>}
 */
function readAsarArchive(asarPath) {
  const readRes = readFileBoundedNoFollowSync(asarPath, { maxBytes: MAX_ASAR_ARCHIVE_BYTES });
  return parseAsarArchiveFromReadResult(readRes);
}

/**
 * Asynchronously reads an ASAR archive using non-blocking `fs.promises` I/O.
 *
 * @param {string} asarPath
 * @returns {Promise<Record<string, unknown>>}
 */
async function readAsarArchiveAsync(asarPath) {
  const readRes = await readFileBoundedNoFollowAsync(asarPath, { maxBytes: MAX_ASAR_ARCHIVE_BYTES });
  return parseAsarArchiveFromReadResult(readRes);
}

/**
 * Verifies all asar integrity.
 *
 * @param {Record<string, unknown>} archive
 * @returns {boolean}
 */
function verifyAllAsarIntegrity(archive) {
  for (const [relPath, expected] of archive.integrityMap.entries()) {
    const data = archive.fileMap.get(relPath);
    if (!data) return false;
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) return false;
    if (expected.algorithm !== 'SHA256') return false;
    if (typeof expected.hash !== 'string' || !SHA256_HEX_64_RE.test(expected.hash)) return false;
    if (!Number.isSafeInteger(expected.blockSize) || expected.blockSize <= 0) return false;
    if (!Array.isArray(expected.blocks) || expected.blocks.length === 0) return false;
    const expectedBlockCount = data.length === 0 ? 1 : Math.ceil(data.length / expected.blockSize);
    if (expected.blocks.length !== expectedBlockCount) return false;
    const actual = computeIntegrity(data, expected.blockSize);
    if (actual.hash !== expected.hash.toLowerCase()) return false;
    if (expected.blocks.length !== actual.blocks.length) return false;
    for (let i = 0; i < expected.blocks.length; i += 1) {
      if (typeof expected.blocks[i] !== 'string' || expected.blocks[i].toLowerCase() !== actual.blocks[i]) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Detects archive markers.
 *
 * @param {Record<string, unknown>} archive
 * @param {Record<string, unknown>} profile
 * @returns {Record<string, unknown>}
 */
function detectArchiveMarkers(archive, profile) {
  assertValidElectronHostProfile(profile);
  const mainBuf = archive.fileMap.get(profile.mainEntry);
  if (!mainBuf) {
    return { mainPresent: false, hostInstalled: false, priorHostMarkersInstalled: [], legacyMarkers: [] };
  }
  const text = mainBuf.toString('utf8');
  const hostInstalled = text.includes(profile.patchMarker);
  const priorHostMarkersInstalled = (profile.priorHostMarkers || []).filter(
    (m) => m !== profile.patchMarker && text.includes(m)
  );
  const legacyMarkers = (profile.legacyPatchMarkers || []).filter((m) => text.includes(m));
  return { mainPresent: true, hostInstalled, priorHostMarkersInstalled, legacyMarkers };
}

/**
 * Checks whether pure unpatched archive.
 *
 * @param {Record<string, unknown>} archive
 * @param {Record<string, unknown>} profile
 * @returns {boolean}
 */
function isPureUnpatchedArchive(archive, profile) {
  const info = detectArchiveMarkers(archive, profile);
  if (!info.mainPresent) return false;
  return !info.hostInstalled && info.priorHostMarkersInstalled.length === 0 && info.legacyMarkers.length === 0;
}

/**
 * Checks whether asar host installed.
 *
 * @param {string} asarPath
 * @param {Record<string, unknown>} profile
 * @returns {boolean}
 */
function isAsarHostInstalled(asarPath, profile) {
  assertValidElectronHostProfile(profile);
  try {
    if (!isRegularFileNoFollow(asarPath)) return false;
    const archive = readAsarArchive(asarPath);
    return detectArchiveMarkers(archive, profile).hostInstalled;
  } catch (err) {
    recordAsarWarning('ASAR_HOST_CHECK_FAILED', err);
    return false;
  }
}

function isJsLineTerminator(ch) {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/**
 * Parses java script with acorn.
 *
 * @param {string} sourceText
 * @param {unknown} [onComment]
 * @returns {Record<string, unknown>}
 */
function parseJavaScriptWithAcorn(sourceText, onComment = null) {
  const tryParse = (sourceType) => {
    const collected = onComment ? [] : null;
    const opts = {
      ecmaVersion: 'latest',
      sourceType,
      allowHashBang: true,
      allowReturnOutsideFunction: sourceType === 'script',
    };
    if (collected) {
      opts.onComment = (block, text, start, end) => {
        collected.push({ block, text, start, end });
      };
    }
    const ast = acorn.parse(sourceText, opts);
    if (collected) {
      for (const c of collected) {
        onComment(c.block, c.text, c.start, c.end);
      }
    }
    return ast;
  };
  try {
    return tryParse('script');
  } catch (_scriptErr) {
    return tryParse('module');
  }
}

/**
 * Finds safe standalone comment ranges.
 *
 * @param {string} sourceText
 * @returns {Record<string, unknown>}
 */
function findSafeStandaloneCommentRanges(sourceText) {
  const rawComments = [];
  parseJavaScriptWithAcorn(sourceText, (block, _text, start, end) => {
    if (!block) {
      rawComments.push({ start, end });
    }
  });

  const ranges = [];
  const len = sourceText.length;
  for (const c of rawComments) {
    let lineStart = c.start;
    while (lineStart > 0 && !isJsLineTerminator(sourceText[lineStart - 1])) {
      lineStart--;
    }
    const prefix = sourceText.slice(lineStart, c.start);
    if (!/^[ \t]*$/.test(prefix)) continue;

    let lineEnd = c.end;
    if (lineEnd < len) {
      const ch = sourceText[lineEnd];
      if (ch === '\r' && lineEnd + 1 < len && sourceText[lineEnd + 1] === '\n') {
        lineEnd += 2;
      } else if (isJsLineTerminator(ch)) {
        lineEnd += 1;
      } else {
        continue;
      }
    }
    ranges.push({
      lineStart,
      lineEnd,
      commentStart: c.start,
      commentEnd: c.end,
      text: sourceText.slice(lineStart, c.end),
    });
  }
  return ranges;
}

function isSafeStandaloneAsciiComment(lineText) {
  let idx = 0;
  while (idx < lineText.length && (lineText[idx] === ' ' || lineText[idx] === '\t')) {
    idx += 1;
  }
  if (lineText[idx] !== '/' || lineText[idx + 1] !== '/') return false;
  idx += 2;
  while (idx < lineText.length && (lineText[idx] === ' ' || lineText[idx] === '\t')) {
    idx += 1;
  }
  return /^[A-Za-z0-9#*\-_=.,:;()[\]{}@/'" ]*$/.test(lineText.slice(idx));
}

/**
 * Handles transform exact size within asar patcher.
 *
 * @param {Buffer | Uint8Array} origBuf
 * @param {string} targetStr
 * @param {string} replacementStr
 * @param {unknown} marker
 * @returns {Record<string, unknown>}
 */
function transformExactSize(origBuf, targetStr, replacementStr, marker) {
  const origText = origBuf.toString('utf8');
  const firstIdx = origText.indexOf(targetStr);
  if (firstIdx === -1) throw new Error('ANCHOR_NOT_FOUND');
  if (origText.indexOf(targetStr, firstIdx + 1) !== -1) throw new Error('ANCHOR_NOT_UNIQUE');

  let nextText = origText.slice(0, firstIdx) + replacementStr + origText.slice(firstIdx + targetStr.length);
  let delta = Buffer.byteLength(nextText, 'utf8') - origBuf.length;

  if (delta > 0) {
    const safeRanges = findSafeStandaloneCommentRanges(nextText);
    const toRemove = [];
    for (const r of safeRanges) {
      if (delta <= 0) break;
      if (marker && r.text.includes(marker)) continue;
      if (!isSafeStandaloneAsciiComment(r.text)) continue;
      const sliceBytes = Buffer.byteLength(nextText.slice(r.lineStart, r.lineEnd), 'utf8');
      if (sliceBytes <= 0) continue;
      toRemove.push(r);
      delta -= sliceBytes;
    }
    if (toRemove.length > 0) {
      const parts = [];
      let cursor = 0;
      for (const r of toRemove) {
        if (r.lineStart < cursor) continue;
        parts.push(nextText.slice(cursor, r.lineStart));
        cursor = r.lineEnd;
      }
      parts.push(nextText.slice(cursor));
      nextText = parts.join('');
    }
  }

  const finalDiff = origBuf.length - Buffer.byteLength(nextText, 'utf8');
  if (finalDiff < 0) {
    throw new Error(`INSUFFICIENT_BYTE_HEADROOM:${-finalDiff}`);
  }
  if (finalDiff > 0) {
    nextText = nextText + ' '.repeat(finalDiff);
  }
  parseJavaScriptWithAcorn(nextText);
  const outBuf = Buffer.from(nextText, 'utf8');
  if (outBuf.length !== origBuf.length) {
    throw new Error('EXACT_SIZE_MISMATCH');
  }
  return outBuf;
}

/**
 * Verifies orig backup strict.
 *
 * @param {string} backupPath
 * @param {string} metaPath
 * @param {string} expectedVersion
 * @param {Record<string, unknown>} profile
 * @returns {Record<string, unknown>}
 */
function verifyOrigBackupStrict(backupPath, metaPath, expectedVersion, profile) {
  assertValidElectronHostProfile(profile);
  if (!isRegularFileNoFollow(backupPath)) return { ok: false, status: ASAR_STATUSES.ERR_ORIG_MISSING };
  let archive;
  try {
    archive = readAsarArchive(backupPath);
  } catch (_err) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_CORRUPTED };
  }
  if (expectedVersion && archive.appVersion !== expectedVersion) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_VERSION_MISMATCH };
  }
  if (!isPureUnpatchedArchive(archive, profile)) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_NOT_PURE };
  }
  if (!verifyAllAsarIntegrity(archive)) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_INTEGRITY_MISMATCH };
  }
  const actualHash = sha256Hex(archive.buf);
  if (!isRegularFileNoFollow(metaPath)) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_META_MISSING };
  }
  let parsedMeta = null;
  try {
    const metaRead = readFileBoundedNoFollowSync(metaPath, { maxBytes: MAX_BACKUP_META_BYTES, encoding: 'utf8' });
    if (!metaRead.ok || typeof metaRead.text !== 'string') {
      return { ok: false, status: ASAR_STATUSES.ERR_ORIG_META_CORRUPTED };
    }
    const meta = parseSafeJson(metaRead.text);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
      return { ok: false, status: ASAR_STATUSES.ERR_ORIG_META_CORRUPTED };
    }
    const expectedBytes = typeof meta.bytes === 'number' ? meta.bytes : meta.size;
    if (meta.sha256 !== actualHash || expectedBytes !== archive.buf.length) {
      return { ok: false, status: ASAR_STATUSES.ERR_ORIG_META_MISMATCH };
    }
    parsedMeta = meta;
  } catch (_err) {
    return { ok: false, status: ASAR_STATUSES.ERR_ORIG_META_CORRUPTED };
  }
  return { ok: true, archive, sha256: actualHash, meta: parsedMeta, backupPath, metaPath };
}

/**
 * Checks whether a candidate filesystem path is strictly confined within `dirPath`.
 *
 * @param {string} dirPath
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathConfinedToDir(dirPath, candidatePath) {
  if (!dirPath || !candidatePath) return false;
  const resolvedDir = path.resolve(dirPath);
  const resolvedCandidate = path.resolve(candidatePath);
  const rel = path.relative(resolvedDir, resolvedCandidate);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Finds the best candidate `.orig` backup for `appVersion` across the active backup index
 * and versioned `.orig` files in `BACKUPS_DIR`.
 *
 * @param {Record<string, unknown>} paths
 * @param {string} safeVer
 * @param {string | null} currentSha256
 * @param {{ preferPatchedMatch?: boolean }} [options]
 * @returns {{ backupPath: string, metaPath: string, source: 'index' | 'backupsDir' } | null}
 */
function findCandidateBackup(paths, safeVer, currentSha256, { preferPatchedMatch = false } = {}) {
  const backupsDir = resolveBackupsDir(paths);
  const index = readBackupIndex(backupsDir);
  const candidates = [];

  // Confine index.activeBackupPath strictly inside backupsDir before touching it
  if (
    index.activeBackupPath &&
    isPathConfinedToDir(backupsDir, index.activeBackupPath) &&
    isRegularFileNoFollow(index.activeBackupPath) &&
    (!index.activeVersion || index.activeVersion === safeVer)
  ) {
    candidates.push({ backupPath: index.activeBackupPath, metaPath: `${index.activeBackupPath}.json`, source: 'index' });
  }

  if (isRegularDirNoFollow(backupsDir)) {
    const prefix = `app.asar.v${safeVer}.`;
    for (const name of fs.readdirSync(backupsDir).sort((a, b) => (a < b ? -1 : Number(a > b)))) {
      if (!name.startsWith(prefix) || !name.endsWith('.orig')) continue;
      const bp = path.join(backupsDir, name);
      if (candidates.some((c) => path.resolve(c.backupPath) === path.resolve(bp))) continue;
      candidates.push({ backupPath: bp, metaPath: `${bp}.json`, source: 'backupsDir' });
    }
  }

  if (candidates.length === 0) return null;

  // Prefer candidate whose metadata matches currentSha256 (either as patchedSha256 or orig sha256)
  for (const c of candidates) {
    if (!isRegularFileNoFollow(c.metaPath)) continue;
    try {
      const metaRead = readFileBoundedNoFollowSync(c.metaPath, { maxBytes: MAX_BACKUP_META_BYTES, encoding: 'utf8' });
      if (!metaRead.ok || typeof metaRead.text !== 'string') continue;
      const m = parseSafeJson(metaRead.text);
      if (!m || typeof m !== 'object' || Array.isArray(m)) {
        recordAsarWarning('CANDIDATE_META_INVALID', new Error('ERR_BACKUP_META_INVALID'));
        continue;
      }
      if (preferPatchedMatch && typeof m.patchedSha256 === 'string' && m.patchedSha256 === currentSha256) return c;
      if (!preferPatchedMatch && typeof m.sha256 === 'string' && m.sha256 === currentSha256) return c;
    } catch (metaErr) {
      recordAsarWarning('CANDIDATE_META_PARSE_FAILED', metaErr);
    }
  }

  return candidates[0];
}

function classifyWriteError(err) {
  const code = err && err.code;
  if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
    return { status: ASAR_STATUSES.ERR_TARGET_LOCKED_APP_RUNNING, fsCode: code, error: err.message };
  }
  return null;
}

function rebuildArchiveExactSize(archive, profile) {
  const mainBuf = archive.fileMap.get(profile.mainEntry);
  if (!mainBuf) return { ok: false, status: ASAR_STATUSES.ERR_MAIN_MISSING };

  let patchedMainBuf;
  try {
    patchedMainBuf = transformExactSize(
      mainBuf,
      profile.mainAnchorTarget,
      profile.mainAnchorReplacement,
      profile.patchMarker
    );
  } catch (err) {
    return {
      ok: false,
      status: ASAR_STATUSES.ERR_EXACT_SIZE_TRANSFORM_FAILED,
      error: err && err.message ? err.message : String(err),
    };
  }
  archive.fileMap.set(profile.mainEntry, patchedMainBuf);

  const chunks = [];
  let currentOffset = 0n;
  function rebuild(node, relPath) {
    if (node.files) {
      for (const [name, child] of Object.entries(node.files)) {
        rebuild(child, relPath ? `${relPath}/${name}` : name);
      }
    } else if (!node.unpacked && node.offset !== undefined && node.size !== undefined) {
      const data = archive.fileMap.get(relPath);
      node.size = data.length;
      node.offset = currentOffset.toString();
      if (node.integrity) {
        const preservedBlockSize =
          Number.isInteger(node.integrity.blockSize) && node.integrity.blockSize > 0
            ? node.integrity.blockSize
            : DEFAULT_INTEGRITY_BLOCK_SIZE;
        node.integrity = computeIntegrity(data, preservedBlockSize);
      }
      chunks.push(data);
      currentOffset += BigInt(data.length);
    }
  }
  rebuild(archive.header, '');

  const headerStrBuf = Buffer.from(JSON.stringify(archive.header), 'utf8');
  const alignedStrSize = Math.ceil(headerStrBuf.length / 4) * 4;
  const newU8 = 4 + alignedStrSize;
  const newU4 = 4 + newU8;
  const headerBuf = Buffer.alloc(8 + newU4, 0);
  headerBuf.writeUInt32LE(archive.u0, 0);
  headerBuf.writeUInt32LE(newU4, 4);
  headerBuf.writeUInt32LE(newU8, 8);
  headerBuf.writeUInt32LE(headerStrBuf.length, 12);
  headerStrBuf.copy(headerBuf, 16);

  const outBuf = Buffer.concat([headerBuf, ...chunks]);
  if (outBuf.length !== archive.buf.length) {
    return { ok: false, status: ASAR_STATUSES.ERR_ARCHIVE_SIZE_DRIFT };
  }
  return { ok: true, outBuf };
}

function precheckInstallTargetAsar(paths) {
  const asarPath = paths && paths.ASAR_PATH ? paths.ASAR_PATH : null;
  if (!asarPath) return { ok: false, result: { status: ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR } };
  if (hasUnsafeAncestorDirectory(asarPath)) {
    return { ok: false, result: { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN } };
  }
  const asarStat = lstatSafeNoFollow(asarPath);
  if (!asarStat) return { ok: false, result: { status: ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR } };
  if (!isRegularFileNoFollow(asarPath)) {
    return { ok: false, result: { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN } };
  }
  return { ok: true, asarPath };
}

function resolveInstallBackupPlanFromCandidate({
  existingCandidate,
  archive,
  currentSha256,
  currentIsPure,
  backupsDir,
  safeVer,
  paths,
  profile,
}) {
  const check = verifyOrigBackupStrict(existingCandidate.backupPath, existingCandidate.metaPath, archive.appVersion, profile);
  if (!check.ok) {
    return { ok: false, result: { status: check.status, appVersion: archive.appVersion } };
  }
  if (currentIsPure && currentSha256 !== check.sha256) {
    if (!paths.ALLOW_REFRESH_ORIG) {
      return {
        ok: false,
        result: {
          status: ASAR_STATUSES.ERR_ORIG_BUILD_MISMATCH,
          appVersion: archive.appVersion,
          currentSha256,
          backupSha256: check.sha256,
          backupPath: existingCandidate.backupPath,
        },
      };
    }
    if (!verifyAllAsarIntegrity(archive)) {
      return { ok: false, result: { status: ASAR_STATUSES.ERR_ARCHIVE_INTEGRITY_MISMATCH, appVersion: archive.appVersion } };
    }
    const backupPath = getVersionedBackupPath(backupsDir, safeVer, currentSha256);
    const archivedPrevPath = getVersionedBackupPath(backupsDir, safeVer, check.sha256);
    return {
      ok: true,
      archive,
      backupPath,
      metaPath: `${backupPath}.json`,
      activeMeta: {
        appVersion: archive.appVersion,
        bytes: archive.buf.length,
        sha256: currentSha256,
        createdAt: new Date().toISOString(),
        previousOrigSha256: check.sha256,
      },
      pendingOrigCommit: {
        archivedPrevPath,
        archivedPrevMetaPath: `${archivedPrevPath}.json`,
        prevBuf: check.archive.buf,
        prevMeta: check.meta,
        nextBuf: archive.buf,
      },
    };
  }
  const backupPath = getVersionedBackupPath(backupsDir, safeVer, check.sha256);
  const activeMeta = check.meta
    ? { ...check.meta }
    : {
        appVersion: check.archive.appVersion,
        bytes: check.archive.buf.length,
        sha256: check.sha256,
        createdAt: new Date().toISOString(),
      };
  const pendingOrigCommit =
    path.resolve(existingCandidate.backupPath) !== path.resolve(backupPath)
      ? { archivedPrevPath: null, archivedPrevMetaPath: null, prevBuf: null, prevMeta: null, nextBuf: check.archive.buf }
      : null;
  return { ok: true, archive: check.archive, backupPath, metaPath: `${backupPath}.json`, activeMeta, pendingOrigCommit };
}

function resolveInstallBackupPlan({ archive, currentSha256, currentIsPure, backupsDir, safeVer, paths, profile }) {
  const existingCandidate = findCandidateBackup(paths, safeVer, currentSha256, {
    preferPatchedMatch: !currentIsPure,
  });
  if (existingCandidate) {
    return resolveInstallBackupPlanFromCandidate({
      existingCandidate,
      archive,
      currentSha256,
      currentIsPure,
      backupsDir,
      safeVer,
      paths,
      profile,
    });
  }
  if (!currentIsPure) {
    return { ok: false, result: { status: ASAR_STATUSES.ERR_ORIG_MISSING_FOR_PATCHED_ASAR, appVersion: archive.appVersion } };
  }
  if (!verifyAllAsarIntegrity(archive)) {
    return { ok: false, result: { status: ASAR_STATUSES.ERR_ARCHIVE_INTEGRITY_MISMATCH, appVersion: archive.appVersion } };
  }
  const backupPath = getVersionedBackupPath(backupsDir, safeVer, currentSha256);
  return {
    ok: true,
    archive,
    backupPath,
    metaPath: `${backupPath}.json`,
    activeMeta: {
      appVersion: archive.appVersion,
      bytes: archive.buf.length,
      sha256: currentSha256,
      createdAt: new Date().toISOString(),
    },
    pendingOrigCommit: {
      archivedPrevPath: null,
      archivedPrevMetaPath: null,
      prevBuf: null,
      prevMeta: null,
      nextBuf: archive.buf,
    },
  };
}

function commitPendingOrigBackups(backupsDir, backupPath, metaPath, activeMeta, pendingOrigCommit) {
  ensureSafeDirNoFollow(backupsDir);
  if (!pendingOrigCommit) return;
  if (pendingOrigCommit.archivedPrevPath && !lstatSafeNoFollow(pendingOrigCommit.archivedPrevPath)) {
    writeAtomicSync(pendingOrigCommit.archivedPrevPath, pendingOrigCommit.prevBuf, { isBinary: true });
    writeAtomicSync(
      pendingOrigCommit.archivedPrevMetaPath,
      JSON.stringify(pendingOrigCommit.prevMeta, null, 2) + '\n'
    );
  }
  writeAtomicSync(backupPath, pendingOrigCommit.nextBuf, { isBinary: true });
  writeAtomicSync(metaPath, JSON.stringify(activeMeta, null, 2) + '\n');
}

function finalizePatchedAsarMetadata({ backupsDir, index, safeVer, backupPath, metaPath, activeMeta, patchedSha256, paths, profile }) {
  const nextMeta = {
    ...activeMeta,
    patchedSha256,
    patchMarker: profile.patchMarker,
    patchedAt: new Date().toISOString(),
  };
  delete nextMeta.rolledBackAt;
  writeAtomicSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n');

  const nextIndex = {
    ...index,
    activeOrigSha256: activeMeta.sha256,
    activePatchedSha256: patchedSha256,
    activeVersion: safeVer,
    activeBackupPath: backupPath,
    rolledBackAt: null,
  };
  writeBackupIndex(backupsDir, nextIndex);
  pruneBackups(backupsDir, nextIndex, paths.BACKUP_RETENTION || DEFAULT_BACKUP_RETENTION);
}

/**
 * Installs asar addon host.
 *
 * @param {Record<string, unknown>} paths
 * @param {Record<string, unknown>} profile
 * @returns {Record<string, unknown>}
 */
function installAsarAddonHost(paths, profile) {
  assertValidElectronHostProfile(profile);
  const precheck = precheckInstallTargetAsar(paths);
  if (!precheck.ok) return precheck.result;

  const lockRes = acquireExclusiveLockDetailed(paths.ASAR_LOCK_PATH, 60000);
  if (!lockRes.ok) return { status: lockRes.code, error: lockRes.error, fsCode: lockRes.fsCode };

  try {
    const initialArchive = readAsarArchive(paths.ASAR_PATH);
    const currentSha256 = sha256Hex(initialArchive.buf);
    const currentIsPure = isPureUnpatchedArchive(initialArchive, profile);
    const curMarkers = detectArchiveMarkers(initialArchive, profile);

    if (curMarkers.hostInstalled) {
      return { status: ASAR_PATCH_STATUSES.ALREADY_INSTALLED, appVersion: initialArchive.appVersion, sha256: currentSha256 };
    }
    if (curMarkers.legacyMarkers.length > 0) {
      return {
        status: ASAR_STATUSES.ERR_LEGACY_DIRECT_PATCH_DETECTED,
        appVersion: initialArchive.appVersion,
        legacyMarkers: curMarkers.legacyMarkers,
      };
    }

    const backupsDir = resolveBackupsDir(paths);
    const index = readBackupIndex(backupsDir);
    if (index.corrupted) {
      return { status: ASAR_STATUSES.ERR_ORIG_META_CORRUPTED, appVersion: initialArchive.appVersion, error: index.error };
    }
    const safeVer = sanitizeVersionForFilename(initialArchive.appVersion);
    const plan = resolveInstallBackupPlan({
      archive: initialArchive,
      currentSha256,
      currentIsPure,
      backupsDir,
      safeVer,
      paths,
      profile,
    });
    if (!plan.ok) return plan.result;

    const built = rebuildArchiveExactSize(plan.archive, profile);
    if (!built.ok) {
      return { status: built.status, error: built.error, appVersion: plan.archive.appVersion };
    }

    commitPendingOrigBackups(backupsDir, plan.backupPath, plan.metaPath, plan.activeMeta, plan.pendingOrigCommit);
    const patchedSha256 = sha256Hex(built.outBuf);
    try {
      writeAtomicSync(paths.ASAR_PATH, built.outBuf, { isBinary: true });
    } catch (writeErr) {
      const classified = classifyWriteError(writeErr);
      if (classified) return { ...classified, appVersion: plan.archive.appVersion };
      throw writeErr;
    }
    asar.uncacheAll();
    finalizePatchedAsarMetadata({
      backupsDir,
      index,
      safeVer,
      backupPath: plan.backupPath,
      metaPath: plan.metaPath,
      activeMeta: plan.activeMeta,
      patchedSha256,
      paths,
      profile,
    });

    return {
      status:
        curMarkers.priorHostMarkersInstalled.length > 0
          ? ASAR_PATCH_STATUSES.UPGRADED
          : ASAR_PATCH_STATUSES.INSTALLED,
      upgradedFrom: curMarkers.priorHostMarkersInstalled,
      patchMarker: profile.patchMarker,
      appVersion: plan.archive.appVersion,
      backupPath: plan.backupPath,
      origSha256: plan.activeMeta.sha256,
      sha256: patchedSha256,
    };
  } finally {
    releaseExclusiveLock(paths.ASAR_LOCK_PATH, lockRes.token);
  }
}

/**
 * Handles upgrade asar addon host within asar patcher.
 *
 * @param {Record<string, unknown>} paths
 * @param {Record<string, unknown>} profile
 * @returns {Record<string, unknown>}
 */
function upgradeAsarAddonHost(paths, profile) {
  return installAsarAddonHost(paths, profile);
}

/**
 * Rolls back asar addon host.
 *
 * @param {Record<string, unknown>} paths
 * @param {Record<string, unknown>} profile
 * @param {{ force?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
function rollbackAsarAddonHost(paths, profile, { force = false } = {}) {
  assertValidElectronHostProfile(profile);
  const asarPath = paths && paths.ASAR_PATH ? paths.ASAR_PATH : null;
  if (!asarPath) {
    return { status: ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR };
  }
  if (hasUnsafeAncestorDirectory(asarPath)) {
    return { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN };
  }
  const asarStat = lstatSafeNoFollow(asarPath);
  if (!asarStat) {
    return { status: ASAR_PATCH_STATUSES.SKIPPED_NO_ASAR };
  }
  if (!isRegularFileNoFollow(asarPath)) {
    return { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN };
  }

  const addonsLockRes = paths.ADDONS_LOCK_PATH
    ? acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000)
    : { ok: true, token: null };
  if (!addonsLockRes.ok) {
    return { status: addonsLockRes.code, error: addonsLockRes.error, fsCode: addonsLockRes.fsCode };
  }
  const lockRes = acquireExclusiveLockDetailed(paths.ASAR_LOCK_PATH, 60000);
  if (!lockRes.ok) {
    if (addonsLockRes.token) releaseExclusiveLock(paths.ADDONS_LOCK_PATH, addonsLockRes.token);
    return { status: lockRes.code, error: lockRes.error, fsCode: lockRes.fsCode };
  }
  try {
    let remainingManifests = [];
    if (paths.ADDONS_DIR) {
      if (isUnsafePlatformPath(paths.ADDONS_DIR) || hasUnsafeAncestorDirectory(paths.ADDONS_DIR)) {
        return { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN };
      }
      let addonsStat = null;
      try {
        addonsStat = lstatSafeNoFollow(paths.ADDONS_DIR);
      } catch (addonsStatErr) {
        return {
          status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN,
          error: addonsStatErr && addonsStatErr.message ? addonsStatErr.message : String(addonsStatErr),
        };
      }
      if (addonsStat && (addonsStat.isSymbolicLink() || !addonsStat.isDirectory())) {
        return { status: ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN };
      }
      if (addonsStat) {
        remainingManifests = fs.readdirSync(paths.ADDONS_DIR).filter((f) => f.endsWith('.json'));
      }
    }
    if (remainingManifests.length > 0 && !force) {
      return {
        status: ASAR_STATUSES.BLOCKED_REGISTERED_ADDONS_REMAIN,
        remainingManifests,
      };
    }

    const cur = readAsarArchive(paths.ASAR_PATH);
    if (isPureUnpatchedArchive(cur, profile)) {
      return { status: ASAR_PATCH_STATUSES.ALREADY_UNPATCHED, appVersion: cur.appVersion };
    }
    const backupsDir = resolveBackupsDir(paths);
    const index = readBackupIndex(backupsDir);
    if (index.corrupted) {
      return { status: ASAR_STATUSES.ERR_ORIG_META_CORRUPTED, appVersion: cur.appVersion, error: index.error };
    }
    const curMarkers = detectArchiveMarkers(cur, profile);
    const curSha256 = sha256Hex(cur.buf);
    const safeVer = sanitizeVersionForFilename(cur.appVersion);
    const candidate = findCandidateBackup(paths, safeVer, curSha256, { preferPatchedMatch: true });
    if (!candidate) {
      return { status: ASAR_STATUSES.ERR_ORIG_MISSING, appVersion: cur.appVersion };
    }

    const check = verifyOrigBackupStrict(candidate.backupPath, candidate.metaPath, cur.appVersion, profile);
    if (!check.ok) {
      return { status: check.status, appVersion: cur.appVersion };
    }

    const expectedPatchedSha256 =
      check.meta && typeof check.meta.patchedSha256 === 'string' && check.meta.patchedSha256
        ? check.meta.patchedSha256
        : null;
    const isKnownHostMarker = curMarkers.hostInstalled || curMarkers.priorHostMarkersInstalled.length > 0;
    const unexpectedModification =
      !isKnownHostMarker || (expectedPatchedSha256 && curSha256 !== expectedPatchedSha256);
    if (unexpectedModification && !force) {
      return {
        status: ASAR_STATUSES.ERR_PATCHED_ASAR_UNEXPECTED_MODIFICATION,
        appVersion: cur.appVersion,
        currentSha256: curSha256,
        expectedPatchedSha256,
      };
    }

    try {
      writeAtomicSync(paths.ASAR_PATH, check.archive.buf, { isBinary: true });
    } catch (writeErr) {
      const classified = classifyWriteError(writeErr);
      if (classified) return { ...classified, appVersion: cur.appVersion };
      throw writeErr;
    }
    asar.uncacheAll();

    const rolledBackAt = new Date().toISOString();
    if (check.meta) {
      const cleanedMeta = { ...check.meta, rolledBackAt };
      delete cleanedMeta.patchedSha256;
      delete cleanedMeta.patchedAt;
      writeAtomicSync(candidate.metaPath, JSON.stringify(cleanedMeta, null, 2) + '\n');
    }

    writeBackupIndex(backupsDir, {
      ...index,
      activePatchedSha256: null,
      rolledBackAt,
    });

    return {
      status: ASAR_PATCH_STATUSES.ROLLED_BACK,
      appVersion: cur.appVersion,
      sha256: check.sha256,
      rolledBackAt,
    };
  } finally {
    releaseExclusiveLock(paths.ASAR_LOCK_PATH, lockRes.token);
    if (addonsLockRes.token) releaseExclusiveLock(paths.ADDONS_LOCK_PATH, addonsLockRes.token);
  }
}

/**
 * Handles diagnose asar state within asar patcher.
 *
 * @param {Record<string, unknown>} paths
 * @param {Record<string, unknown>} profile
 * @returns {Record<string, unknown>}
 */
function diagnoseAsarState(paths, profile) {
  assertValidElectronHostProfile(profile);
  if (!isRegularFileNoFollow(paths && paths.ASAR_PATH)) {
    return {
      asarExists: false,
      status: ASAR_PATCH_STATUSES.NO_ASAR,
      legacyMarkers: [],
      priorHostMarkersInstalled: [],
      origBackupValid: false,
      updatedUnpatched: false,
    };
  }
  const archive = readAsarArchive(paths.ASAR_PATH);
  const asarSha256 = sha256Hex(archive.buf);
  const pure = isPureUnpatchedArchive(archive, profile);
  const markers = detectArchiveMarkers(archive, profile);
  const safeVer = sanitizeVersionForFilename(archive.appVersion);
  const backupsDir = resolveBackupsDir(paths);
  const index = readBackupIndex(backupsDir);

  const candidate = findCandidateBackup(paths, safeVer, asarSha256, { preferPatchedMatch: !pure });
  const origCheck = candidate
    ? verifyOrigBackupStrict(candidate.backupPath, candidate.metaPath, archive.appVersion, profile)
    : { ok: false, status: ASAR_STATUSES.ORIG_NOT_CREATED_YET };
  const origBackupSha256 = origCheck.ok ? origCheck.sha256 : null;
  const expectedPatchedSha256 =
    origCheck.ok && origCheck.meta && typeof origCheck.meta.patchedSha256 === 'string'
      ? origCheck.meta.patchedSha256
      : null;

  const origBuildMismatch = Boolean(origCheck.ok && pure && asarSha256 !== origCheck.sha256);
  const patchedShaMismatch = Boolean(
    markers.hostInstalled && expectedPatchedSha256 && asarSha256 !== expectedPatchedSha256
  );

  // Distinguish intentional rollback (`index.rolledBackAt`) from vendor auto-update overwrite (`UPDATED_UNPATCHED`)
  const hadPreviousActiveInstall = Boolean(index.activePatchedSha256 && !index.rolledBackAt);
  const updatedUnpatched = Boolean(
    pure && hadPreviousActiveInstall && asarSha256 !== index.activePatchedSha256
  );
  const needsUpgrade = markers.priorHostMarkersInstalled.length > 0 && !markers.hostInstalled;
  let status = ASAR_PATCH_STATUSES.UNPATCHED;
  if (updatedUnpatched) {
    status = ASAR_PATCH_STATUSES.UPDATED_UNPATCHED;
  } else if (needsUpgrade) {
    status = ASAR_PATCH_STATUSES.NEEDS_UPGRADE;
  } else if (markers.hostInstalled) {
    status = ASAR_PATCH_STATUSES.INSTALLED;
  }

  return {
    asarExists: true,
    appVersion: archive.appVersion,
    asarSha256,
    hostInstalled: markers.hostInstalled,
    priorHostMarkersInstalled: markers.priorHostMarkersInstalled,
    needsUpgrade,
    legacyMarkers: markers.legacyMarkers,
    hasLegacyConflict: markers.legacyMarkers.length > 0,
    backupsDir,
    origBackupPath: candidate ? candidate.backupPath : getVersionedBackupPath(backupsDir, safeVer, asarSha256),
    origBackupValid: Boolean(origCheck.ok),
    origBackupStatus: origCheck.ok ? 'VALID' : origCheck.status,
    origBackupSha256,
    expectedPatchedSha256,
    rolledBackAt: index.rolledBackAt || null,
    updatedUnpatched,
    ...(index.corrupted ? { backupIndexCorrupted: true, backupIndexError: index.error } : {}),
    status,
    origBuildMismatch,
    patchedShaMismatch,
  };
}

/**
 * Returns a snapshot copy of recent ASAR patcher diagnostics.
 *
 * @returns {Array<Record<string, unknown>>}
 */
function getAsarDiagnostics() {
  return recentAsarDiagnostics.slice();
}

module.exports = {
  DEFAULT_BACKUP_RETENTION,
  ASAR_PATCH_STATUSES,
  getAsarDiagnostics,
  sha256Hex,
  sanitizeVersionForFilename,
  resolveBackupsDir,
  readBackupIndex,
  writeBackupIndex,
  pruneBackups,
  acquireExclusiveLockDetailed,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeAtomicSync,
  readAsarArchive,
  readAsarArchiveAsync,
  verifyAllAsarIntegrity,
  detectArchiveMarkers,
  isPureUnpatchedArchive,
  isAsarHostInstalled,
  parseJavaScriptWithAcorn,
  findSafeStandaloneCommentRanges,
  transformExactSize,
  verifyOrigBackupStrict,
  installAsarAddonHost,
  upgradeAsarAddonHost,
  rollbackAsarAddonHost,
  diagnoseAsarState,
};
