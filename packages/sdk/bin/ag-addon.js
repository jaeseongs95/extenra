#!/usr/bin/env node
'use strict';

/**
 * `@extenra/sdk` Developer CLI (`extenra-addon` / `ag-addon init|check|dev|build|pack`).
 * Zero external runtime dependencies: uses Node built-ins, host manifest validator,
 * zero-dep renderer bundle snapshot/emitter, Acorn 8.19 AST cross-module sink analyzer,
 * and optional strict immutable DAG `--from-esm` transpiler.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function loadMonorepoOrSdkDist(monoRelParts, sdkDistFile) {
  const monoPath = path.resolve(__dirname, '..', '..', '..', ...monoRelParts);
  let st = null;
  try {
    st = fs.lstatSync(monoPath);
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
  }
  if (st) {
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Unsafe monorepo module entry: ${monoPath}`);
    }
    return require(monoPath);
  }
  return require(path.resolve(__dirname, '..', 'dist', sdkDistFile));
}

// Lazy-load static analyzer only after checkSdkNodeVersion() passes so Node < 24
// fails fast with ERR_UNSUPPORTED_NODE_VERSION before loading ES2023+/Node 24 modules.
function loadSinkAnalyzerModule() {
  return require('../src/js-sink-analyzer');
}

function loadAnalyzerPolicyModule() {
  return require('../src/analyzer-policy');
}

function loadEsmTranspiler() {
  return require('../src/esm-cjs-transpiler');
}

function loadBundleSnapshotModule() {
  return loadMonorepoOrSdkDist(['src', 'runtime', 'shared', 'renderer-bundle-snapshot.js'], 'renderer-bundle-snapshot.cjs');
}

function loadModuleEmitterModule() {
  return loadMonorepoOrSdkDist(['src', 'runtime', 'shared', 'plugin-module-emitter.js'], 'plugin-module-emitter.cjs');
}

const {
  freezeEnum,
  TRUST_LEVELS: SDK_TRUST_LEVELS,
  CAPABILITIES: SDK_CAPABILITIES,
  RENDERER_BUNDLE_FORMATS: SDK_RENDERER_BUNDLE_FORMATS,
  HOST_SURFACES: SDK_HOST_SURFACES,
  CORE_ERROR_CODES: SDK_CORE_ERROR_CODES,
} = loadMonorepoOrSdkDist(['src', 'core', 'domain-enums.js'], 'domain-enums.cjs');

const WIN_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9]|LPT[1-9])$/i;
const RAW_UNC_OR_EXTENDED_PREFIX_RE = /^(?:\\\\|\/\/|\\\/|\/\\|\\\?)/;
const DRIVE_RELATIVE_RE = /^[a-zA-Z]:(?![\\/])/;
const DIGITS_ONLY_RE = /^\d+$/;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const FORBIDDEN_PLUGIN_IDS = new Set(['__proto__', 'constructor', 'prototype', 'host']);
const DARWIN_SYSTEM_SYMLINK_DIRS = new Set(['/var', '/tmp', '/etc']);
const EXPECTED_FS_PROBE_ERR_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);
const AUTO_MANIFEST_CANDIDATES = Object.freeze(['addon-manifest.v4.json', 'addon-manifest.json']);
const MAX_MANIFEST_JSON_BYTES = 512 * 1024;
const MAX_MAIN_HOOK_BYTES = 512 * 1024;
const SDK_COMMAND = freezeEnum({
  INIT: 'init',
  CHECK: 'check',
  DEV: 'dev',
  BUILD: 'build',
  PACK: 'pack',
});
const SDK_CLI_ERROR = freezeEnum({
  INVALID_CLI_OPTION: 'ERR_INVALID_CLI_OPTION',
  UNSUPPORTED_NODE_VERSION: 'ERR_UNSUPPORTED_NODE_VERSION',
  INVALID_MANIFEST_PATH: 'ERR_INVALID_MANIFEST_PATH',
  MANIFEST_READ_FAILED: 'ERR_MANIFEST_READ_FAILED',
  AMBIGUOUS_MANIFEST: 'ERR_AMBIGUOUS_MANIFEST',
  MANIFEST_VALIDATOR_UNAVAILABLE: 'ERR_SDK_MANIFEST_VALIDATOR_UNAVAILABLE',
  INVALID_PLUGIN_ID: SDK_CORE_ERROR_CODES.INVALID_PLUGIN_ID,
  ACORN_UNAVAILABLE: 'ERR_SDK_ACORN_UNAVAILABLE',
  ESM_UNSUPPORTED_SYNTAX: 'ERR_SDK_ESM_UNSUPPORTED_SYNTAX',
  BUNDLE_SYNTAX_INVALID: 'ERR_BUNDLE_SYNTAX_INVALID',
  MANIFEST_BUNDLE_INTEGRITY_MISMATCH: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
});
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const SDK_OUTPUT_FORMAT = freezeEnum({
  JSON: 'json',
  TEXT: 'text',
});
const POLICY_COMMANDS = new Set([SDK_COMMAND.CHECK, SDK_COMMAND.DEV, SDK_COMMAND.BUILD, SDK_COMMAND.PACK]);

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function isHardlinkedStat(st) {
  if (!st || st.nlink === undefined || st.nlink === null) return false;
  return typeof st.nlink === 'bigint' ? st.nlink > 1n : st.nlink > 1;
}

const FORBIDDEN_PATH_CHAR_RE = /[\x00-\x1f\x7f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;

function hasControlChar(s) {
  return FORBIDDEN_PATH_CHAR_RE.test(s);
}

function hasSameStatIdentity(preStat, openStat) {
  if (!preStat || !openStat) return false;
  if (
    typeof preStat.dev !== 'bigint' ||
    typeof openStat.dev !== 'bigint' ||
    typeof preStat.ino !== 'bigint' ||
    typeof openStat.ino !== 'bigint'
  ) {
    return false;
  }
  if (preStat.ino === 0n || openStat.ino === 0n) return false;
  return preStat.dev === openStat.dev && preStat.ino === openStat.ino;
}

function makeCodedError(code, message, cause) {
  const err = cause === undefined ? new Error(message) : new Error(message, { cause });
  err.code = code;
  return err;
}

function readVerifiedFdBounded(fd, preStat, maxBytes, label, tooLargeCode, readFailedCode) {
  let st;
  try {
    st = fs.fstatSync(fd, { bigint: true });
  } catch (statErr) {
    throw makeCodedError(readFailedCode, `${readFailedCode}:${label}: ${statErr.message}`, statErr);
  }
  if (st.isSymbolicLink() || !st.isFile() || !hasSameStatIdentity(preStat, st)) {
    throw makeCodedError(
      SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:non-regular:${label}`
    );
  }
  if (isHardlinkedStat(st)) {
    throw makeCodedError(
      SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:hardlink:${label}`
    );
  }
  if (st.size > BigInt(maxBytes)) {
    throw makeCodedError(SDK_CLI_ERROR.INVALID_MANIFEST_PATH, tooLargeCode);
  }
  const chunks = [];
  let totalBytes = 0;
  const scratch = Buffer.allocUnsafe(16384);
  while (true) {
    let bytesRead;
    try {
      bytesRead = fs.readSync(fd, scratch, 0, scratch.length, null);
    } catch (readErr) {
      throw makeCodedError(readFailedCode, `${readFailedCode}:${label}: ${readErr.message}`, readErr);
    }
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
    if (totalBytes > maxBytes) {
      throw makeCodedError(SDK_CLI_ERROR.INVALID_MANIFEST_PATH, tooLargeCode);
    }
    chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks, totalBytes);
}

/**
 * Reads a regular non-symlink, non-hardlinked file strictly bounded to `maxBytes` via a single `O_NOFOLLOW` descriptor
 * with ancestor symlink inspection and pre-open `lstat` / `fstat` BigInt `(dev, ino)` parity.
 *
 * @param {string} resolvedPath
 * @param {number} maxBytes
 * @param {string} label
 * @param {{ tooLargeCode?: string, readFailedCode?: string }} [opts]
 * @returns {Buffer}
 */
function readBoundedRegularFileNoFollow(resolvedPath, maxBytes, label, opts = {}) {
  const tooLargeCode = opts.tooLargeCode || `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:manifest-too-large:${label}`;
  const readFailedCode = opts.readFailedCode || SDK_CLI_ERROR.MANIFEST_READ_FAILED;
  let unsafeAncestor = false;
  let preStat;
  try {
    unsafeAncestor = hasUnsafeSdkAncestorDirectory(resolvedPath);
    if (!unsafeAncestor) {
      preStat = lstatOrNull(resolvedPath);
    }
  } catch (statErr) {
    throw makeCodedError(readFailedCode, `${readFailedCode}:${label}: ${statErr.message}`, statErr);
  }
  if (unsafeAncestor) {
    throw makeCodedError(
      SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:non-regular:${label}`
    );
  }
  if (!preStat) {
    throw makeCodedError(readFailedCode, `${readFailedCode}:${label}: ENOENT`);
  }
  if (preStat.isSymbolicLink() || !preStat.isFile()) {
    throw makeCodedError(
      SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:non-regular:${label}`
    );
  }
  if (isHardlinkedStat(preStat)) {
    throw makeCodedError(
      SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:hardlink:${label}`
    );
  }
  const openFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(resolvedPath, openFlags);
  } catch (openErr) {
    throw makeCodedError(readFailedCode, `${readFailedCode}:${label}: ${openErr.message}`, openErr);
  }
  let primaryErr = null;
  let closeErr = null;
  let outBuf = null;
  try {
    outBuf = readVerifiedFdBounded(fd, preStat, maxBytes, label, tooLargeCode, readFailedCode);
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    try {
      fs.closeSync(fd);
    } catch (err) {
      closeErr = err;
    }
  }
  if (!primaryErr && closeErr) throw closeErr;
  return outBuf;
}

/**
 * Safely reads and parses a manifest JSON file (512 KiB max, `O_NOFOLLOW`, post-open `fstatSync`, separated I/O vs JSON errors).
 *
 * @param {string} resolvedPath
 * @param {string} label
 * @returns {unknown}
 */
function readContainedManifestJson(resolvedPath, label) {
  const buf = readBoundedRegularFileNoFollow(resolvedPath, MAX_MANIFEST_JSON_BYTES, label, {
    tooLargeCode: `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:manifest-too-large:${label}`,
    readFailedCode: SDK_CLI_ERROR.MANIFEST_READ_FAILED,
  });
  let decoded;
  try {
    decoded = STRICT_UTF8_DECODER.decode(buf);
  } catch (utf8Err) {
    throw makeCodedError(
      'ERR_MANIFEST_INVALID_JSON',
      `ERR_MANIFEST_INVALID_JSON:${label}: invalid-utf8`,
      utf8Err
    );
  }
  try {
    return JSON.parse(decoded);
  } catch (parseErr) {
    throw makeCodedError(
      'ERR_MANIFEST_INVALID_JSON',
      `ERR_MANIFEST_INVALID_JSON:${label}: ${parseErr.message}`,
      parseErr
    );
  }
}

const MIN_SDK_NODE_MAJOR = 24;
const MAX_SDK_VERSION_LENGTH = 256;
const STRICT_SDK_NODE_SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseStrictSdkNodeSemver(versionStr) {
  if (typeof versionStr !== 'string') return null;
  const clean = versionStr.trim();
  const match = clean && clean.length <= MAX_SDK_VERSION_LENGTH ? STRICT_SDK_NODE_SEMVER_RE.exec(clean) : null;
  if (!match) return null;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (![major, minor, patch].every(Number.isSafeInteger)) return null;
  const prerelease = match[4] ? match[4].split('.') : null;
  if (prerelease && prerelease.some((id) => DIGITS_ONLY_RE.test(id) && ((id.length > 1 && id[0] === '0') || !Number.isSafeInteger(Number(id))))) {
    return null;
  }
  return { major, minor, patch, prerelease };
}

/**
 * Validates that the active Node.js runtime meets the `@extenra/sdk` minimum version (`>= 24.0.0`).
 *
 * @param {string} [versionStr=process.versions.node]
 * @returns {{ ok: boolean, major: number | null, version: string, minMajor: number, error: string | null }}
 */
function checkSdkNodeVersion(versionStr = process.versions.node) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const parsed = parseStrictSdkNodeSemver(normalized);
  const major = parsed ? parsed.major : null;
  const satisfies = Boolean(
    parsed !== null &&
      (parsed.major > MIN_SDK_NODE_MAJOR ||
        (parsed.major === MIN_SDK_NODE_MAJOR && (parsed.minor > 0 || parsed.patch > 0 || parsed.prerelease === null)))
  );
  if (satisfies) {
    return { ok: true, major, version: normalized, minMajor: MIN_SDK_NODE_MAJOR, error: null };
  }
  const display = normalized || 'unknown';
  return {
    ok: false,
    major,
    version: display,
    minMajor: MIN_SDK_NODE_MAJOR,
    error: `@extenra/sdk requires Node.js >= ${MIN_SDK_NODE_MAJOR}.0.0 (detected: ${display}).`,
  };
}

function isFilesystemCaseInsensitiveAtPath(probePath) {
  let cur = path.resolve(probePath);
  for (let depth = 0; depth < 32; depth += 1) {
    let stOrig = null;
    try {
      stOrig = fs.lstatSync(cur, { bigint: true });
    } catch (err) {
      if (!err || !EXPECTED_FS_PROBE_ERR_CODES.has(err.code)) throw err;
      const parent = path.dirname(cur);
      if (!parent || parent === cur) return false;
      cur = parent;
      continue;
    }
    const lower = cur.toLowerCase();
    const flipped = lower === cur ? cur.toUpperCase() : lower;
    if (flipped === cur) return false;
    try {
      const stFlip = fs.lstatSync(flipped, { bigint: true });
      return stOrig.dev === stFlip.dev && stOrig.ino === stFlip.ino;
    } catch (flipErr) {
      if (!flipErr || !EXPECTED_FS_PROBE_ERR_CODES.has(flipErr.code)) throw flipErr;
      return false;
    }
  }
  return false;
}

function isInsideDir(parentReal, childPath) {
  const caseInsensitive = isFilesystemCaseInsensitiveAtPath(parentReal);
  const cmpParent = caseInsensitive ? parentReal.toLowerCase() : parentReal;
  const cmpChild = caseInsensitive ? childPath.toLowerCase() : childPath;
  const rel = path.relative(cmpParent, cmpChild);
  return Boolean(rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !rel.startsWith('../') && !path.isAbsolute(rel));
}

function isReservedWinEntrySegment(rawSeg) {
  let end = rawSeg.length;
  while (end > 0 && (rawSeg[end - 1] === '.' || rawSeg[end - 1] === ' ')) end -= 1;
  const dotPos = rawSeg.slice(0, end).indexOf('.');
  let baseEnd = dotPos === -1 ? end : dotPos;
  while (baseEnd > 0 && (rawSeg[baseEnd - 1] === '.' || rawSeg[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WIN_RESERVED_ENTRY_BASE_RE.test(rawSeg.slice(0, baseEnd));
}

function isValidSdkPluginId(rawId) {
  if (typeof rawId !== 'string' || !PLUGIN_ID_RE.test(rawId)) return false;
  if (rawId.includes('..') || rawId.endsWith('.')) return false;
  if (FORBIDDEN_PLUGIN_IDS.has(rawId) || rawId.startsWith('host.')) return false;
  return !isReservedWinEntrySegment(rawId);
}

function cleanupTmpFileBestEffort(tmpPath) {
  try {
    if (lstatOrNull(tmpPath)) {
      fs.unlinkSync(tmpPath);
    }
  } catch (unlinkErr) {
    if (unlinkErr && unlinkErr.code !== 'ENOENT') {
      return unlinkErr;
    }
  }
  return null;
}

function assertWritableRegularNoFollow(targetPath, verb) {
  const st = lstatOrNull(targetPath);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Refusing to ${verb} non-regular or symlink target: ${path.basename(targetPath)}`);
  }
  if (isHardlinkedStat(st)) {
    throw new Error(`Refusing to ${verb} hardlinked target: ${path.basename(targetPath)}`);
  }
}

function writeFileAtomicNoFollow(targetPath, data) {
  assertWritableRegularNoFollow(targetPath, 'overwrite');
  const dir = path.dirname(targetPath);
  const tmpName = `${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  const openFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL;
  const fd = fs.openSync(tmpPath, openFlags, 0o600);
  let fdClosed = false;
  let committed = false;
  let primaryErr = null;
  let secondaryErr = null;
  try {
    fs.writeFileSync(fd, data);
    fs.closeSync(fd);
    fdClosed = true;
    assertWritableRegularNoFollow(targetPath, 'replace');
    fs.renameSync(tmpPath, targetPath);
    committed = true;
  } catch (err) {
    primaryErr = err;
    throw err;
  } finally {
    if (!fdClosed) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        secondaryErr = closeErr;
      }
    }
    if (!committed) {
      const cleanupErr = cleanupTmpFileBestEffort(tmpPath);
      if (cleanupErr && !secondaryErr) secondaryErr = cleanupErr;
    }
  }
  if (!primaryErr && secondaryErr) throw secondaryErr;
}

/**
 * Returns `true` when a raw SDK path contains whitespace padding, control/bidi chars, traversal, UNC prefixes, drive-relative paths, or reserved Windows names.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function isUnsafeSdkPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath || rawPath.trim() !== rawPath || hasControlChar(rawPath)) return true;
  if (RAW_UNC_OR_EXTENDED_PREFIX_RE.test(rawPath) || path.win32.normalize(rawPath).startsWith('\\\\')) return true;
  if (DRIVE_RELATIVE_RE.test(rawPath)) return true;
  const colonStart = /^[a-zA-Z]:[\\/]/.test(rawPath) ? 2 : 0;
  if (rawPath.indexOf(':', colonStart) !== -1) return true;
  const segments = rawPath.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || (i === 0 && /^[a-zA-Z]:$/.test(seg))) continue;
    if (seg === '..') return true;
    if (seg !== '.' && (seg.endsWith('.') || seg.endsWith(' '))) return true;
    if (isReservedWinEntrySegment(seg)) return true;
  }
  return false;
}

function isCanonicalPrivateSystemSymlink(cur) {
  if (!DARWIN_SYSTEM_SYMLINK_DIRS.has(cur)) return false;
  try {
    const rawTarget = fs.readlinkSync(cur);
    const resolvedTarget = path.resolve(path.dirname(cur), rawTarget);
    return resolvedTarget === `/private${cur}`;
  } catch (readlinkErr) {
    if (!readlinkErr || !EXPECTED_FS_PROBE_ERR_CODES.has(readlinkErr.code)) throw readlinkErr;
    return false;
  }
}

function hasUnsafeSdkAncestorDirectory(resolvedPath) {
  let cur = path.dirname(resolvedPath);
  let prev = null;
  while (cur && cur !== prev) {
    const st = lstatOrNull(cur);
    if (st) {
      if (st.isSymbolicLink()) {
        if (isCanonicalPrivateSystemSymlink(cur)) {
          prev = cur;
          cur = path.dirname(cur);
          continue;
        }
        return true;
      }
      if (!st.isDirectory()) return true;
    }
    prev = cur;
    cur = path.dirname(cur);
  }
  return false;
}

function inspectSafeRootDir(rootDir, label) {
  if (isUnsafeSdkPath(rootDir)) {
    return { ok: false, error: `Forbidden unsafe root directory for ${label}` };
  }
  const resolvedRoot = path.resolve(rootDir);
  try {
    if (hasUnsafeSdkAncestorDirectory(resolvedRoot)) {
      return { ok: false, error: `Symlink ancestor forbidden for ${label} root directory` };
    }
    const rootStat = lstatOrNull(resolvedRoot);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { ok: false, error: `Root directory for ${label} must be an existing non-symlink directory` };
    }
    return { ok: true, rootReal: fs.realpathSync(resolvedRoot) };
  } catch (err) {
    return { ok: false, error: `Cannot inspect root directory for ${label}: ${err.message}` };
  }
}

function validateRelativePosixSegments(rawRelPath, label) {
  if (typeof rawRelPath !== 'string' || !rawRelPath || rawRelPath.trim() !== rawRelPath) {
    return { ok: false, error: `Invalid ${label} path: empty or whitespace-padded` };
  }
  const rel = rawRelPath;
  if (hasControlChar(rel) || rel.includes(':') || rel.includes('\\') || path.isAbsolute(rel)) {
    return { ok: false, error: `Forbidden ${label} path (must be relative POSIX path inside addon root): ${rel}` };
  }
  const segments = rel.split('/');
  if (
    segments.some(
      (seg) =>
        !seg ||
        seg === '.' ||
        seg === '..' ||
        /[. ]$/.test(seg) ||
        seg !== seg.normalize('NFC') ||
        isReservedWinEntrySegment(seg)
    )
  ) {
    return { ok: false, error: `Path traversal segment or reserved name forbidden in ${label}: ${rel}` };
  }
  return { ok: true, rel, segments };
}

function inspectSegmentEntry(rootReal, cursor, isLast, expectDir, rel, label) {
  const st = lstatOrNull(cursor);
  if (!st) return { ok: true };
  if (st.isSymbolicLink()) return { ok: false, error: `Symlink forbidden in ${label} path: ${rel}` };
  if ((!isLast || expectDir) && !st.isDirectory()) {
    return { ok: false, error: `Non-directory entry forbidden in ${label} path: ${rel}` };
  }
  if (isLast && !expectDir) {
    if (!st.isFile()) {
      return { ok: false, error: `Non-regular file entry forbidden in ${label} path: ${rel}` };
    }
    if (isHardlinkedStat(st)) {
      return { ok: false, error: `Hardlinked file entry forbidden in ${label} path: ${rel}` };
    }
  }
  const segReal = fs.realpathSync(cursor);
  if (!isInsideDir(rootReal, segReal)) {
    return { ok: false, error: `Realpath of ${label} escapes root directory: ${rel}` };
  }
  return { ok: true };
}

function walkContainedSegments(rootReal, segments, rel, label, { expectDir = false } = {}) {
  let cursor = rootReal;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    if (!isInsideDir(rootReal, cursor)) {
      return { ok: false, error: `Resolved ${label} escapes root directory: ${rel}` };
    }
    const segCheck = inspectSegmentEntry(rootReal, cursor, i === segments.length - 1, expectDir, rel, label);
    if (!segCheck.ok) return segCheck;
  }
  return { ok: true, cursor };
}

function ensureContainedSubdir(rootDir, rawRelDir, label) {
  const segCheck = validateRelativePosixSegments(rawRelDir, label);
  if (!segCheck.ok) return segCheck;
  const rootInfo = inspectSafeRootDir(rootDir, label);
  if (!rootInfo.ok) return rootInfo;
  try {
    let cursor = rootInfo.rootReal;
    for (const seg of segCheck.segments) {
      cursor = path.join(cursor, seg);
      if (!isInsideDir(rootInfo.rootReal, cursor)) {
        return { ok: false, error: `Resolved ${label} escapes root directory: ${segCheck.rel}` };
      }
      const st = lstatOrNull(cursor);
      if (st && (st.isSymbolicLink() || !st.isDirectory())) {
        return { ok: false, error: `${label} directory must be a non-symlink directory` };
      }
      if (!st) fs.mkdirSync(cursor);
      const realCursor = fs.realpathSync(cursor);
      if (!isInsideDir(rootInfo.rootReal, realCursor)) {
        return { ok: false, error: `Realpath of ${label} escapes root directory: ${segCheck.rel}` };
      }
    }
    return { ok: true, resolvedDir: cursor };
  } catch (err) {
    return { ok: false, error: `Cannot prepare ${label} directory: ${err.message}` };
  }
}

/**
 * Resolves a relative POSIX entry path strictly inside `rootDir` with segment-by-segment no-follow and realpath checks.
 *
 * @param {string} rootDir
 * @param {string} rawRelPath
 * @param {{ mustExist?: boolean, expectDir?: boolean, label?: string }} [options]
 * @returns {{ ok: boolean, resolvedPath?: string, normalizedRel?: string, error?: string }}
 */
function resolveContainedRelativePath(rootDir, rawRelPath, { mustExist = true, expectDir = false, label = 'entry' } = {}) {
  const segCheck = validateRelativePosixSegments(rawRelPath, label);
  if (!segCheck.ok) return segCheck;
  const rootInfo = inspectSafeRootDir(rootDir, label);
  if (!rootInfo.ok) return rootInfo;
  let walked;
  try {
    walked = walkContainedSegments(rootInfo.rootReal, segCheck.segments, segCheck.rel, label, { expectDir });
  } catch (err) {
    return { ok: false, error: `Cannot inspect ${label} path: ${err.message}` };
  }
  if (!walked.ok) return walked;
  if (!mustExist) return { ok: true, resolvedPath: walked.cursor, normalizedRel: segCheck.segments.join('/') };

  const targetStat = lstatOrNull(walked.cursor);
  if (!targetStat) return { ok: false, error: `Missing ${label}: ${segCheck.rel}` };
  return { ok: true, resolvedPath: fs.realpathSync(walked.cursor), normalizedRel: segCheck.segments.join('/') };
}

function tryLoadAcorn() {
  const candidates = [
    path.resolve(__dirname, '..', 'dist', 'acorn.cjs'),
    'acorn',
    path.resolve(__dirname, '..', '..', '..', 'node_modules', 'acorn'),
  ];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      const st = lstatOrNull(candidate);
      if (!st) continue;
      if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) {
        throw new Error(`Unsafe acorn candidate: ${candidate}`);
      }
      if (st.isFile()) {
        return require(candidate);
      }
      let resolvedPkg;
      try {
        resolvedPkg = require.resolve(candidate);
      } catch (resErr) {
        if (resErr && resErr.code === 'MODULE_NOT_FOUND') continue;
        throw resErr;
      }
      return require(resolvedPkg);
    }
    let resolvedBare;
    try {
      resolvedBare = require.resolve(candidate);
    } catch (resErr) {
      if (resErr && resErr.code === 'MODULE_NOT_FOUND') continue;
      throw resErr;
    }
    return require(resolvedBare);
  }
  return null;
}

function scanWithAcornAst(acorn, source) {
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, locations: true });
  } catch (scriptErr) {
    try {
      ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    } catch (modErr) {
      const policy = loadAnalyzerPolicyModule();
      const violations = [`Syntax error: ${scriptErr.message} (module: ${modErr.message})`];
      return {
        ok: false,
        violations,
        diagnostics: policy.buildDiagnosticsFromEntries(violations, null),
        policyVersion: policy.POLICY_VERSION,
        policyRevision: policy.POLICY_REVISION,
      };
    }
  }
  return loadSinkAnalyzerModule().analyzeEstreeProgram(ast);
}

/**
 * Scans JavaScript source for unsafe DOM/code-execution sinks via standard Acorn 8.19 ESTree AST parsing.
 *
 * @param {string} source
 * @returns {{ ok: boolean, violations: string[] }}
 */
function scanUnsafeSinksAst(source) {
  const acorn = tryLoadAcorn();
  if (!acorn) {
    return { ok: false, violations: [SDK_CLI_ERROR.ACORN_UNAVAILABLE] };
  }
  return scanWithAcornAst(acorn, source);
}

function resolveTargetSurfaceForManifest(manifest, emitterSurfaces) {
  const surfaces = manifest && manifest.compatibility && Array.isArray(manifest.compatibility.surfaces)
    ? manifest.compatibility.surfaces
    : null;
  if (surfaces && surfaces.length === 1 && surfaces[0] === SDK_HOST_SURFACES.DESKTOP) {
    return emitterSurfaces.DESKTOP;
  }
  return emitterSurfaces.REMOTE;
}

/**
 * Scaffolds a new `AddonManifest.v4` modular CJS plugin project with no-follow containment checks.
 *
 * @param {string} targetDir
 * @param {string} [pluginId='my-addon']
 * @returns {{ ok: boolean, command: 'init', dir?: string, pluginId?: string, reason?: string, errors?: string[] }}
 */
function cmdInit(targetDir, pluginId = 'my-addon') {
  if (!isValidSdkPluginId(pluginId)) {
    return {
      ok: false,
      command: SDK_COMMAND.INIT,
      reason: SDK_CLI_ERROR.INVALID_PLUGIN_ID,
      errors: [`Invalid pluginId: ${String(pluginId)}`],
    };
  }
  const rawDir = targetDir || '.';
  if (isUnsafeSdkPath(rawDir)) {
    return { ok: false, command: SDK_COMMAND.INIT, errors: ['Forbidden unsafe target directory path'] };
  }
  const dir = path.resolve(rawDir);
  try {
    if (hasUnsafeSdkAncestorDirectory(dir)) {
      return { ok: false, command: SDK_COMMAND.INIT, errors: ['Symlink ancestor forbidden for init directory'] };
    }
    const existingStat = lstatOrNull(dir);
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isDirectory())) {
      return { ok: false, command: SDK_COMMAND.INIT, errors: ['Target init directory must be a non-symlink directory'] };
    }
    if (!existingStat) fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { ok: false, command: SDK_COMMAND.INIT, errors: [`Cannot inspect init directory: ${err.message}`] };
  }
  const srcCheck = ensureContainedSubdir(dir, 'src', 'init src');
  if (!srcCheck.ok) return { ok: false, command: SDK_COMMAND.INIT, errors: [srcCheck.error] };
  const manifestPathCheck = resolveContainedRelativePath(dir, 'addon-manifest.json', {
    mustExist: false,
    label: 'addon-manifest.json',
  });
  if (!manifestPathCheck.ok) return { ok: false, command: SDK_COMMAND.INIT, errors: [manifestPathCheck.error] };
  const entryPathCheck = resolveContainedRelativePath(dir, 'src/index.js', {
    mustExist: false,
    label: 'src/index.js',
  });
  if (!entryPathCheck.ok) return { ok: false, command: SDK_COMMAND.INIT, errors: [entryPathCheck.error] };
  const uiPathCheck = resolveContainedRelativePath(dir, 'src/ui.js', {
    mustExist: false,
    label: 'src/ui.js',
  });
  if (!uiPathCheck.ok) return { ok: false, command: SDK_COMMAND.INIT, errors: [uiPathCheck.error] };

  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId,
    displayName: pluginId,
    description: 'Extenra AddonManifest.v4 modular plugin',
    version: '0.1.0',
    trustLevel: SDK_TRUST_LEVELS.RESTRICTED,
    capabilities: [SDK_CAPABILITIES.RENDERER],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: SDK_RENDERER_BUNDLE_FORMATS.CJS,
      },
    },
    permissions: {
      ui: { toasts: true, overlays: true, statusItems: true, settingsPages: true },
      storage: { maxBytes: 65536 },
    },
  };
  const uiCode = `'use strict';

function mountStatusItem(ctx) {
  ctx.ui.registerStatusItem({
    id: 'main',
    label: ctx.meta.displayName,
    onClick: ({ anchorEl }) => {
      ctx.ui.openPopup({
        title: ctx.meta.displayName,
        placement: { zone: 'anchor', anchorEl, prefer: 'top-end' },
        tree: {
          type: 'stack',
          children: [
            { type: 'text', text: 'Hello from ' + ctx.meta.displayName + ' (' + ctx.env.surface + ')' },
            { type: 'button', id: 'toast-btn', label: 'Say Hi', variant: 'primary', actionId: 'hi' },
          ],
        },
        onAction: ({ actionId }) => {
          if (actionId === 'hi') {
            ctx.ui.showToast({ message: 'Hello from Extenra v6!', variant: 'success' });
          }
        },
      });
    },
  });
}

module.exports = { mountStatusItem };
`;
  const entryCode = `'use strict';

const { mountStatusItem } = require('./ui.js');

// AddonManifest.v4 CJS entry exports a function(ctx) or { setup(ctx) }.
module.exports = function setup(ctx) {
  mountStatusItem(ctx);
};
`;
  try {
    writeFileAtomicNoFollow(manifestPathCheck.resolvedPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'));
    writeFileAtomicNoFollow(uiPathCheck.resolvedPath, Buffer.from(uiCode, 'utf8'));
    writeFileAtomicNoFollow(entryPathCheck.resolvedPath, Buffer.from(entryCode, 'utf8'));
  } catch (writeErr) {
    return { ok: false, command: SDK_COMMAND.INIT, errors: [writeErr.message] };
  }
  return { ok: true, command: SDK_COMMAND.INIT, dir, pluginId };
}

function runRequiredWorkspaceSchemaCheck(manifest, errors, validatorCandidates = null) {
  const candidates = Array.isArray(validatorCandidates)
    ? validatorCandidates
    : [
        path.resolve(__dirname, '..', '..', '..', 'src', 'core', 'manifest-validator.js'),
        path.resolve(__dirname, '..', 'dist', 'manifest-validator.cjs'),
      ];
  for (let i = 0; i < candidates.length; i += 1) {
    const validatorPath = candidates[i];
    const validatorStat = lstatOrNull(validatorPath);
    if (!validatorStat) {
      continue;
    }
    if (validatorStat.isSymbolicLink() || !validatorStat.isFile()) {
      errors.push(`${SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE}: unsafe validator entry`);
      return { ok: false, reason: SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE };
    }
    let loaded;
    try {
      loaded = require(validatorPath);
    } catch (loadErr) {
      errors.push(
        `${SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE}: ${loadErr && loadErr.message ? loadErr.message : String(loadErr)}`
      );
      return { ok: false, reason: SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE };
    }
    const validateAddonManifest = loaded && loaded.validateAddonManifest;
    if (typeof validateAddonManifest !== 'function') {
      errors.push(`${SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE}: missing validateAddonManifest export`);
      return { ok: false, reason: SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE };
    }
    const res = validateAddonManifest(manifest, { checkFilesExist: false });
    if (!res.ok) errors.push(...(res.errors || [res.reason]));
    return { ok: true };
  }
  errors.push(SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE);
  return { ok: false, reason: SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE };
}

function resolveProjectManifest(dir, explicitManifest = null) {
  if (explicitManifest !== null && explicitManifest !== undefined) {
    const rawRel = typeof explicitManifest === 'string' ? explicitManifest : '';
    if (!rawRel || rawRel.trim() !== rawRel || hasControlChar(rawRel) || !rawRel.toLowerCase().endsWith('.json')) {
      return {
        ok: false,
        reason: SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
        error: `Invalid --manifest path: ${String(explicitManifest)}`,
      };
    }
    const check = resolveContainedRelativePath(dir, rawRel, { mustExist: true, label: rawRel });
    if (!check.ok) return { ok: false, error: check.error };
    return { ok: true, resolvedPath: check.resolvedPath, manifestFileName: check.normalizedRel };
  }

  const existing = [];
  for (let i = 0; i < AUTO_MANIFEST_CANDIDATES.length; i += 1) {
    const candidate = AUTO_MANIFEST_CANDIDATES[i];
    const probe = resolveContainedRelativePath(dir, candidate, { mustExist: false, label: candidate });
    if (!probe.ok) return { ok: false, error: probe.error };
    const st = lstatOrNull(probe.resolvedPath);
    if (st) {
      if (st.isSymbolicLink() || !st.isFile() || isHardlinkedStat(st)) {
        return { ok: false, error: `Invalid manifest entry (must be regular non-symlink, non-hardlinked file): ${candidate}` };
      }
      existing.push({ candidate, resolvedPath: fs.realpathSync(probe.resolvedPath), normalizedRel: probe.normalizedRel });
    }
  }
  if (existing.length > 1) {
    return {
      ok: false,
      reason: SDK_CLI_ERROR.AMBIGUOUS_MANIFEST,
      error: `${SDK_CLI_ERROR.AMBIGUOUS_MANIFEST}: Both addon-manifest.v4.json and addon-manifest.json exist; specify --manifest <path>`,
    };
  }
  if (existing.length === 1) {
    return { ok: true, resolvedPath: existing[0].resolvedPath, manifestFileName: existing[0].normalizedRel };
  }
  return { ok: false, error: 'Missing addon-manifest.json' };
}

function checkManifestEntries(dir, manifest, errors) {
  const bundleSpec = manifest.entry && manifest.entry.rendererBundle;
  const mainHookRel = manifest.entry && manifest.entry.mainHookScript;
  let rendererBundleSha256 = null;
  let rendererBundleFileCount = null;
  let bundleSnapshot = null;
  let mainHookBundleSha256 = null;
  let mainHookBuffer = null;
  const diagnostics = [];

  if (bundleSpec && typeof bundleSpec === 'object') {
    const { snapshotRendererBundleInMemory } = loadBundleSnapshotModule();
    const {
      EMITTER_SURFACES,
      DESKTOP_WRAPPER_PARAMS,
      REMOTE_WRAPPER_PARAMS,
      emitRegisterModulesFunctionSource,
    } = loadModuleEmitterModule();
    const acorn = tryLoadAcorn();
    if (!acorn) {
      errors.push(SDK_CLI_ERROR.ACORN_UNAVAILABLE);
    } else {
      try {
        bundleSnapshot = snapshotRendererBundleInMemory(dir, bundleSpec, {
          mainHookScript: mainHookRel || null,
        });
        rendererBundleSha256 = bundleSnapshot.bundleSha256;
        rendererBundleFileCount = bundleSnapshot.fileCount;
        const surface = resolveTargetSurfaceForManifest(manifest, EMITTER_SURFACES);
        const wrapperParams = surface === EMITTER_SURFACES.DESKTOP ? DESKTOP_WRAPPER_PARAMS : REMOTE_WRAPPER_PARAMS;
        emitRegisterModulesFunctionSource(bundleSnapshot, { surface });
        const graphRes = loadSinkAnalyzerModule().analyzeModuleGraph(
          bundleSnapshot.files,
          bundleSnapshot.entryKey,
          { wrapperParams, acorn }
        );
        if (!graphRes.ok) {
          errors.push(`Unsafe DOM/eval sink or module error in rendererBundle: ${graphRes.violations.join('; ')}`);
          if (Array.isArray(graphRes.diagnostics)) diagnostics.push(...graphRes.diagnostics);
        }
      } catch (snapErr) {
        const snapMsg = snapErr && snapErr.message ? snapErr.message : String(snapErr);
        errors.push(snapMsg);
        const policyMod = loadAnalyzerPolicyModule();
        if (policyMod && typeof policyMod.buildDiagnosticsFromEntries === 'function') {
          const snapDiags = policyMod.buildDiagnosticsFromEntries([snapMsg]);
          if (Array.isArray(snapDiags) && snapDiags.length > 0) {
            diagnostics.push(...snapDiags);
          }
        }
      }
    }
  }

  if (mainHookRel) {
    const hookCheck = resolveContainedRelativePath(dir, mainHookRel, { mustExist: true, label: 'mainHookScript' });
    if (!hookCheck.ok) {
      errors.push(hookCheck.error);
    } else {
      try {
        mainHookBuffer = readBoundedRegularFileNoFollow(hookCheck.resolvedPath, MAX_MAIN_HOOK_BYTES, 'mainHookScript', {
          tooLargeCode: `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:main-hook-too-large:mainHookScript`,
          readFailedCode: SDK_CLI_ERROR.MANIFEST_READ_FAILED,
        });
        mainHookBundleSha256 = crypto.hash('sha256', mainHookBuffer, 'hex');
      } catch (hookErr) {
        errors.push(hookErr && hookErr.message ? hookErr.message : String(hookErr));
      }
    }
  }
  return { rendererBundleSha256, rendererBundleFileCount, bundleSnapshot, mainHookBundleSha256, mainHookBuffer, diagnostics };
}

function checkDeclaredIntegrity(manifest, rendererBundleSha256, mainHookBundleSha256, errors) {
  const integrity = manifest && manifest.integrity && typeof manifest.integrity === 'object' ? manifest.integrity : null;
  if (!integrity) return;
  if (
    typeof integrity.rendererBundleSha256 === 'string' &&
    rendererBundleSha256 &&
    integrity.rendererBundleSha256.toLowerCase() !== rendererBundleSha256.toLowerCase()
  ) {
    errors.push(
      `${SDK_CLI_ERROR.MANIFEST_BUNDLE_INTEGRITY_MISMATCH}: expected=${integrity.rendererBundleSha256} actual=${rendererBundleSha256}`
    );
  }
  if (
    typeof integrity.mainHookBundleSha256 === 'string' &&
    mainHookBundleSha256 &&
    integrity.mainHookBundleSha256.toLowerCase() !== mainHookBundleSha256.toLowerCase()
  ) {
    errors.push(
      `${SDK_CLI_ERROR.MANIFEST_BUNDLE_INTEGRITY_MISMATCH}: mainHook expected=${integrity.mainHookBundleSha256} actual=${mainHookBundleSha256}`
    );
  }
}

function makePolicyFailureResult(command, policy, extra = {}) {
  return {
    ok: false,
    command,
    policyVersion: policy.POLICY_VERSION,
    policyRevision: policy.POLICY_REVISION,
    diagnostics: [],
    ...extra,
  };
}

function runCheckInternal(targetDir, options = {}) {
  const policy = loadAnalyzerPolicyModule();
  if (options && Object.hasOwn(options, 'policy') && options.policy !== undefined) {
    const pvCheck = policy.validatePolicyVersion(options.policy);
    if (!pvCheck.ok) {
      return {
        result: makePolicyFailureResult(SDK_COMMAND.CHECK, policy, {
          reason: pvCheck.reason,
          errors: [pvCheck.error],
        }),
        bundleSnapshot: null,
        mainHookBuffer: null,
      };
    }
  }
  const rawDir = targetDir || '.';
  if (isUnsafeSdkPath(rawDir)) {
    return {
      result: makePolicyFailureResult(SDK_COMMAND.CHECK, policy, { errors: ['Forbidden unsafe target directory path'] }),
      bundleSnapshot: null,
      mainHookBuffer: null,
    };
  }
  const dir = path.resolve(rawDir);
  let manifestCheck = options && options.preloadedManifestCheck ? options.preloadedManifestCheck : null;
  if (!manifestCheck) {
    const explicitManifest = options && typeof options === 'object' && options.manifest !== undefined ? options.manifest : null;
    manifestCheck = resolveProjectManifest(dir, explicitManifest);
    if (!manifestCheck.ok) {
      return {
        result: makePolicyFailureResult(SDK_COMMAND.CHECK, policy, {
          ...(manifestCheck.reason ? { reason: manifestCheck.reason } : {}),
          errors: [manifestCheck.error],
        }),
        bundleSnapshot: null,
        mainHookBuffer: null,
      };
    }
  }

  let manifest = options && options.preloadedManifest ? options.preloadedManifest : null;
  if (!manifest) {
    try {
      manifest = readContainedManifestJson(manifestCheck.resolvedPath, manifestCheck.manifestFileName);
    } catch (err) {
      return {
        result: makePolicyFailureResult(SDK_COMMAND.CHECK, policy, {
          reason: err && err.code ? err.code : SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
          errors: [err && err.message ? err.message : String(err)],
        }),
        bundleSnapshot: null,
        mainHookBuffer: null,
      };
    }
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return {
      result: makePolicyFailureResult(SDK_COMMAND.CHECK, policy, { errors: ['Manifest JSON must be an object'] }),
      bundleSnapshot: null,
      mainHookBuffer: null,
    };
  }

  const errors = [];
  if (manifest.schemaVersion !== 4) errors.push(`Expected schemaVersion: 4 (got ${String(manifest.schemaVersion)})`);
  if (!isValidSdkPluginId(manifest.pluginId)) {
    errors.push(`Invalid pluginId: ${String(manifest.pluginId)}`);
  }
  const validatorRes = runRequiredWorkspaceSchemaCheck(
    manifest,
    errors,
    options && Array.isArray(options.validatorCandidates) ? options.validatorCandidates : null
  );
  const {
    rendererBundleSha256,
    rendererBundleFileCount,
    bundleSnapshot,
    mainHookBundleSha256,
    mainHookBuffer,
    diagnostics,
  } = checkManifestEntries(dir, manifest, errors);

  if (!options || options.allowIntegrityRefresh !== true) {
    checkDeclaredIntegrity(manifest, rendererBundleSha256, mainHookBundleSha256, errors);
  }

  const validatorFailed = Boolean(validatorRes && !validatorRes.ok);
  return {
    result: {
      ok: !validatorFailed && errors.length === 0,
      command: SDK_COMMAND.CHECK,
      ...(validatorFailed ? { reason: validatorRes.reason } : {}),
      pluginId: manifest.pluginId || null,
      schemaVersion: manifest.schemaVersion || null,
      manifestFileName: manifestCheck.manifestFileName,
      rendererBundleSha256,
      rendererBundleFileCount,
      mainHookBundleSha256,
      policyVersion: policy.POLICY_VERSION,
      policyRevision: policy.POLICY_REVISION,
      diagnostics,
      errors,
    },
    bundleSnapshot,
    mainHookBuffer,
  };
}

/**
 * Validates an `AddonManifest.v4` project's manifest, confined modular renderer bundle, and cross-module AST sinks.
 *
 * @param {string} targetDir
 * @param {{ manifest?: string | null, validatorCandidates?: string[] }} [options]
 * @returns {Record<string, unknown>}
 */
function cmdCheck(targetDir, options = {}) {
  return runCheckInternal(targetDir, options).result;
}

function writeBufferToStage(stageDir, entryRel, content, label) {
  const dstCheck = resolveContainedRelativePath(stageDir, entryRel, { mustExist: false, label: `stage ${label}` });
  if (!dstCheck.ok) return { ok: false, error: dstCheck.error };
  const relParent = dstCheck.normalizedRel.includes('/')
    ? dstCheck.normalizedRel.slice(0, dstCheck.normalizedRel.lastIndexOf('/'))
    : '';
  if (relParent) {
    const dirCheck = ensureContainedSubdir(stageDir, relParent, `stage ${label} dir`);
    if (!dirCheck.ok) return { ok: false, error: dirCheck.error };
  }
  try {
    writeFileAtomicNoFollow(dstCheck.resolvedPath, content);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  return { ok: true, normalizedRel: dstCheck.normalizedRel, resolvedPath: dstCheck.resolvedPath };
}

function stripDotSlashAndTrailingSlashes(relPath) {
  const segs = String(relPath || '').split('/');
  const out = [];
  for (let i = 0; i < segs.length; i += 1) {
    const s = segs[i];
    if (!s || s === '.') continue;
    out.push(s);
  }
  return out.join('/');
}

function writeStagedBundleFiles(stageDir, rootDirRel, filesMap) {
  const rootPrefix = stripDotSlashAndTrailingSlashes(rootDirRel);
  const checksumEntries = [];
  const sortedKeys = Array.from(filesMap.keys()).sort((a, b) => (a < b ? -1 : Number(a > b)));
  for (let i = 0; i < sortedKeys.length; i += 1) {
    const posixKey = sortedKeys[i];
    const item = filesMap.get(posixKey);
    const buf = Buffer.isBuffer(item) ? item : item.buf;
    const relPath = `${rootPrefix}/${posixKey}`;
    const dstCheck = resolveContainedRelativePath(stageDir, relPath, { mustExist: false, label: `stage ${relPath}` });
    if (!dstCheck.ok) throw new Error(dstCheck.error);
    const parentRel = dstCheck.normalizedRel.includes('/')
      ? dstCheck.normalizedRel.slice(0, dstCheck.normalizedRel.lastIndexOf('/'))
      : '';
    if (parentRel) {
      const dirRes = ensureContainedSubdir(stageDir, parentRel, `stage dir ${parentRel}`);
      if (!dirRes.ok) throw new Error(dirRes.error);
    }
    writeFileAtomicNoFollow(dstCheck.resolvedPath, buf);
    checksumEntries.push({
      rel: dstCheck.normalizedRel,
      sha256: crypto.hash('sha256', buf, 'hex'),
    });
  }
  return checksumEntries;
}

function assertSafeExistingDistTree(distDir) {
  const stack = [distDir];
  let visited = 0;
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur);
    for (let i = 0; i < entries.length; i += 1) {
      visited += 1;
      if (visited > 4096) {
        throw new Error('Refusing to replace oversized existing dist tree');
      }
      const full = path.join(cur, entries[i]);
      const st = fs.lstatSync(full, { bigint: true });
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to replace dist tree containing symlink: ${entries[i]}`);
      }
      if (st.isDirectory()) {
        stack.push(full);
      } else if (st.isFile()) {
        if (st.nlink > 1n) {
          throw new Error(`Refusing to replace dist tree containing hardlink: ${entries[i]}`);
        }
      } else {
        throw new Error(`Refusing to replace dist tree containing non-regular entry: ${entries[i]}`);
      }
    }
  }
}

function swapStagingDirToDist(projectRootReal, stageDir) {
  const distDir = path.join(projectRootReal, 'dist');
  const distStat = lstatOrNull(distDir);
  if (distStat && (distStat.isSymbolicLink() || !distStat.isDirectory())) {
    throw new Error('Refusing to replace non-directory or symlink dist target');
  }
  if (distStat) {
    assertSafeExistingDistTree(distDir);
  }
  const backupDir = path.join(projectRootReal, `dist.bak-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
  let backedUp = false;
  try {
    if (distStat) {
      fs.renameSync(distDir, backupDir);
      backedUp = true;
    }
    fs.renameSync(stageDir, distDir);
  } catch (swapErr) {
    if (backedUp && !lstatOrNull(distDir) && lstatOrNull(backupDir)) {
      try {
        fs.renameSync(backupDir, distDir);
      } catch (rollbackErr) {
        throw new Error(
          `Failed to swap dist (${swapErr && swapErr.message ? swapErr.message : String(swapErr)}) and rollback from ${path.basename(backupDir)} failed (${rollbackErr && rollbackErr.message ? rollbackErr.message : String(rollbackErr)})`,
          { cause: new AggregateError([swapErr, rollbackErr], 'dist swap and rollback failed') }
        );
      }
    }
    throw swapErr;
  }
  if (backedUp) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (rmBakErr) {
      if (rmBakErr && rmBakErr.code !== 'ENOENT') {
        process.stderr.write(`[ag-addon] backup cleanup warning (${path.basename(backupDir)}): ${rmBakErr.message || String(rmBakErr)}\n`);
      }
    }
  }
  return distDir;
}

function pathsOverlapCaseInsensitive(relA, relB) {
  const a = stripDotSlashAndTrailingSlashes(relA).toLowerCase();
  const b = stripDotSlashAndTrailingSlashes(relB).toLowerCase();
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function buildStageFromEsm(dir, stageDir, manifest, outManifestRel, fromEsmRel) {
  const bundleSpec = manifest.entry && manifest.entry.rendererBundle;
  if (!bundleSpec || typeof bundleSpec !== 'object' || bundleSpec.format !== SDK_RENDERER_BUNDLE_FORMATS.CJS) {
    return { ok: false, reason: SDK_CLI_ERROR.ESM_UNSUPPORTED_SYNTAX, errors: ['--from-esm requires AddonManifest.v4 entry.rendererBundle with format: "cjs"'] };
  }
  const esmCheck = resolveContainedRelativePath(dir, fromEsmRel, { mustExist: true, expectDir: true, label: '--from-esm' });
  if (!esmCheck.ok) return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, errors: [esmCheck.error] };
  if (pathsOverlapCaseInsensitive(esmCheck.normalizedRel, 'dist') || pathsOverlapCaseInsensitive(esmCheck.normalizedRel, bundleSpec.rootDir)) {
    return {
      ok: false,
      reason: SDK_CLI_ERROR.INVALID_CLI_OPTION,
      errors: [`--from-esm directory (${esmCheck.normalizedRel}) must not overlap dist/ or rendererBundle.rootDir (${bundleSpec.rootDir})`],
    };
  }
  const acorn = tryLoadAcorn();
  if (!acorn) return { ok: false, reason: SDK_CLI_ERROR.ACORN_UNAVAILABLE, errors: [SDK_CLI_ERROR.ACORN_UNAVAILABLE] };

  const outBundleDirCheck = ensureContainedSubdir(stageDir, bundleSpec.rootDir, 'stage rendererBundle');
  if (!outBundleDirCheck.ok) return { ok: false, errors: [outBundleDirCheck.error] };

  try {
    loadEsmTranspiler().transpileEsmTreeToCjsDir(esmCheck.resolvedPath, outBundleDirCheck.resolvedDir, {
      acorn,
      excludeDirs: Array.isArray(bundleSpec.excludeDirs) ? bundleSpec.excludeDirs : [],
    });
  } catch (esmErr) {
    const msg = esmErr && esmErr.message ? esmErr.message : String(esmErr);
    const policyMod = loadAnalyzerPolicyModule();
    const isBundleSyntaxErr = Boolean(esmErr && esmErr.code === SDK_CLI_ERROR.BUNDLE_SYNTAX_INVALID);
    const isParseLikeEsmErr =
      isBundleSyntaxErr ||
      (esmErr &&
        esmErr.code === SDK_CLI_ERROR.ESM_UNSUPPORTED_SYNTAX &&
        /parse-error|parse_error|invalid-json|invalid-utf8|not valid json|syntax error/i.test(msg));
    if (isParseLikeEsmErr) {
      const diagnostics =
        policyMod && typeof policyMod.buildDiagnosticsFromEntries === 'function'
          ? policyMod.buildDiagnosticsFromEntries([msg])
          : [];
      return {
        ok: false,
        reason: isBundleSyntaxErr ? SDK_CLI_ERROR.BUNDLE_SYNTAX_INVALID : SDK_CLI_ERROR.ESM_UNSUPPORTED_SYNTAX,
        diagnostics,
        errors: [msg],
      };
    }
    return { ok: false, reason: SDK_CLI_ERROR.ESM_UNSUPPORTED_SYNTAX, errors: [msg] };
  }

  let mainHookBundleSha256 = null;
  let copiedMainHookRel = null;
  const mainHookRel = manifest.entry && manifest.entry.mainHookScript;
  if (mainHookRel) {
    const srcCheck = resolveContainedRelativePath(dir, mainHookRel, { mustExist: true, label: 'mainHookScript' });
    if (!srcCheck.ok) return { ok: false, errors: [srcCheck.error] };
    let hookBuf;
    try {
      hookBuf = readBoundedRegularFileNoFollow(srcCheck.resolvedPath, MAX_MAIN_HOOK_BYTES, 'mainHookScript', {
        tooLargeCode: `${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:main-hook-too-large:mainHookScript`,
        readFailedCode: SDK_CLI_ERROR.MANIFEST_READ_FAILED,
      });
    } catch (hookErr) {
      return { ok: false, errors: [hookErr && hookErr.message ? hookErr.message : String(hookErr)] };
    }
    const stagedHook = writeBufferToStage(stageDir, mainHookRel, hookBuf, 'mainHookScript');
    if (!stagedHook.ok) return { ok: false, errors: [stagedHook.error] };
    copiedMainHookRel = stagedHook.normalizedRel;
    mainHookBundleSha256 = crypto.hash('sha256', hookBuf, 'hex');
  }

  const { snapshotRendererBundleInMemory } = loadBundleSnapshotModule();
  const {
    EMITTER_SURFACES,
    DESKTOP_WRAPPER_PARAMS,
    REMOTE_WRAPPER_PARAMS,
    emitRegisterModulesFunctionSource,
  } = loadModuleEmitterModule();
  let snap;
  try {
    snap = snapshotRendererBundleInMemory(stageDir, bundleSpec, { mainHookScript: mainHookRel || null });
    const surface = resolveTargetSurfaceForManifest(manifest, EMITTER_SURFACES);
    const wrapperParams = surface === EMITTER_SURFACES.DESKTOP ? DESKTOP_WRAPPER_PARAMS : REMOTE_WRAPPER_PARAMS;
    emitRegisterModulesFunctionSource(snap, { surface });
    const graphRes = loadSinkAnalyzerModule().analyzeModuleGraph(snap.files, snap.entryKey, { wrapperParams, acorn });
    if (!graphRes.ok) {
      return {
        ok: false,
        diagnostics: Array.isArray(graphRes.diagnostics) ? graphRes.diagnostics : [],
        errors: [`Unsafe DOM/eval sink or module error in rendererBundle: ${graphRes.violations.join('; ')}`],
      };
    }
  } catch (snapErr) {
    return { ok: false, errors: [snapErr && snapErr.message ? snapErr.message : String(snapErr)] };
  }

  const nextIntegrity = {
    ...(manifest.integrity || {}),
    rendererBundleSha256: snap.bundleSha256,
    ...(mainHookBundleSha256 ? { mainHookBundleSha256 } : {}),
  };
  const outManifest = { ...manifest, integrity: nextIntegrity };
  const outManifestBuf = Buffer.from(JSON.stringify(outManifest, null, 2) + '\n', 'utf8');
  if (outManifestBuf.length > MAX_MANIFEST_JSON_BYTES) {
    return {
      ok: false,
      reason: SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      errors: [`${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:manifest-too-large:${outManifestRel}`],
    };
  }
  writeStagedManifestFile(stageDir, outManifestRel, outManifestBuf);

  const rootPrefix = stripDotSlashAndTrailingSlashes(bundleSpec.rootDir);
  const checksumEntries = [];
  for (const [posixKey, meta] of snap.files.entries()) {
    checksumEntries.push({ rel: `${rootPrefix}/${posixKey}`, sha256: meta.sha256 });
  }
  if (mainHookBundleSha256 && copiedMainHookRel) {
    checksumEntries.push({ rel: copiedMainHookRel, sha256: mainHookBundleSha256 });
  }
  checksumEntries.push({ rel: outManifestRel, sha256: crypto.hash('sha256', outManifestBuf, 'hex') });
  writeStagedChecksumsFile(stageDir, checksumEntries);

  return {
    ok: true,
    rendererBundleSha256: snap.bundleSha256,
    rendererBundleFileCount: snap.fileCount,
    mainHookBundleSha256,
  };
}

function writeStagedManifestFile(stageDir, outManifestRel, outManifestBuf) {
  if (outManifestRel.includes('/')) {
    const manifestParent = outManifestRel.slice(0, outManifestRel.lastIndexOf('/'));
    const parentCheck = ensureContainedSubdir(stageDir, manifestParent, 'stage manifest dir');
    if (!parentCheck.ok) throw new Error(parentCheck.error);
  }
  const outManifestCheck = resolveContainedRelativePath(stageDir, outManifestRel, {
    mustExist: false,
    label: `stage ${outManifestRel}`,
  });
  if (!outManifestCheck.ok) throw new Error(outManifestCheck.error);
  writeFileAtomicNoFollow(outManifestCheck.resolvedPath, outManifestBuf);
  return outManifestCheck.resolvedPath;
}

function writeStagedChecksumsFile(stageDir, checksumEntries) {
  checksumEntries.sort((a, b) => (a.rel < b.rel ? -1 : Number(a.rel > b.rel)));
  const shaCheck = resolveContainedRelativePath(stageDir, 'SHA256SUMS.txt', {
    mustExist: false,
    label: 'stage SHA256SUMS.txt',
  });
  if (!shaCheck.ok) throw new Error(shaCheck.error);
  const lines = checksumEntries.map((e) => `${e.sha256}  ${e.rel}`);
  writeFileAtomicNoFollow(shaCheck.resolvedPath, Buffer.from(`${lines.join('\n')}\n`, 'utf8'));
}

/**
 * Builds or packs a validated `AddonManifest.v4` project into `<targetDir>/dist` with per-file `SHA256SUMS.txt`.
 * Supports optional `--from-esm <esmSrcDir>` immutable DAG transpilation and Windows-safe backup-swap replacement.
 *
 * @param {string} targetDir
 * @param {'build' | 'pack'} [mode='build']
 * @param {{ manifest?: string | null, fromEsm?: string | null, policy?: string | null, validatorCandidates?: string[] }} [options]
 * @returns {Record<string, unknown>}
 */
function cmdBuildOrPack(targetDir, mode = SDK_COMMAND.BUILD, options = {}) {
  const policy = loadAnalyzerPolicyModule();
  if (options && Object.hasOwn(options, 'policy') && options.policy !== undefined) {
    const pvCheck = policy.validatePolicyVersion(options.policy);
    if (!pvCheck.ok) {
      return makePolicyFailureResult(mode, policy, { reason: pvCheck.reason, errors: [pvCheck.error] });
    }
  }
  const rawDir = targetDir || '.';
  if (isUnsafeSdkPath(rawDir)) {
    return makePolicyFailureResult(mode, policy, { errors: ['Forbidden unsafe target directory path'] });
  }
  const rootInfo = inspectSafeRootDir(rawDir, mode);
  if (!rootInfo.ok) return makePolicyFailureResult(mode, policy, { errors: [rootInfo.error] });
  const dir = rootInfo.rootReal;

  const fromEsm = options && typeof options.fromEsm === 'string' && options.fromEsm.length > 0 ? options.fromEsm : null;
  const explicitManifest = options && typeof options === 'object' && options.manifest !== undefined ? options.manifest : null;
  const manifestCheck = resolveProjectManifest(dir, explicitManifest);
  if (!manifestCheck.ok) {
    return makePolicyFailureResult(mode, policy, {
      ...(manifestCheck.reason ? { reason: manifestCheck.reason } : {}),
      errors: [manifestCheck.error],
    });
  }

  let manifest;
  try {
    manifest = readContainedManifestJson(manifestCheck.resolvedPath, manifestCheck.manifestFileName);
  } catch (err) {
    return makePolicyFailureResult(mode, policy, {
      reason: err && err.code ? err.code : SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      errors: [err && err.message ? err.message : String(err)],
    });
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return makePolicyFailureResult(mode, policy, { errors: ['Manifest JSON must be an object'] });
  }

  const preBundleSpec = manifest.entry && manifest.entry.rendererBundle;
  if (
    preBundleSpec &&
    typeof preBundleSpec === 'object' &&
    typeof preBundleSpec.rootDir === 'string' &&
    pathsOverlapCaseInsensitive(manifestCheck.manifestFileName, preBundleSpec.rootDir)
  ) {
    return makePolicyFailureResult(mode, policy, {
      reason: SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
      errors: [
        `Manifest path (${manifestCheck.manifestFileName}) must not overlap rendererBundle.rootDir (${preBundleSpec.rootDir})`,
      ],
    });
  }

  const stageName = `.extenra-dist-stage-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const stageDir = path.join(dir, stageName);
  fs.mkdirSync(stageDir, { mode: 0o700 });

  try {
    let buildMeta;
    if (fromEsm) {
      const schemaErrors = [];
      if (manifest.schemaVersion !== 4) schemaErrors.push(`Expected schemaVersion: 4 (got ${String(manifest.schemaVersion)})`);
      if (!isValidSdkPluginId(manifest.pluginId)) schemaErrors.push(`Invalid pluginId: ${String(manifest.pluginId)}`);
      const valRes = runRequiredWorkspaceSchemaCheck(
        manifest,
        schemaErrors,
        options && Array.isArray(options.validatorCandidates) ? options.validatorCandidates : null
      );
      if (!valRes.ok || schemaErrors.length > 0) {
        return makePolicyFailureResult(mode, policy, {
          ...(valRes && !valRes.ok ? { reason: valRes.reason } : {}),
          errors: schemaErrors,
        });
      }
      buildMeta = buildStageFromEsm(dir, stageDir, manifest, manifestCheck.manifestFileName, fromEsm);
      if (!buildMeta.ok) {
        return makePolicyFailureResult(mode, policy, {
          ...(buildMeta.reason ? { reason: buildMeta.reason } : {}),
          diagnostics: Array.isArray(buildMeta.diagnostics) ? buildMeta.diagnostics : [],
          errors: buildMeta.errors,
        });
      }
    } else {
      const checked = runCheckInternal(dir, {
        ...options,
        preloadedManifest: manifest,
        preloadedManifestCheck: manifestCheck,
        allowIntegrityRefresh: true,
      });
      const check = checked.result;
      if (!check.ok) {
        return {
          ok: false,
          command: mode,
          ...(check.reason ? { reason: check.reason } : {}),
          pluginId: check.pluginId,
          manifestFileName: check.manifestFileName,
          rendererBundleSha256: check.rendererBundleSha256,
          mainHookBundleSha256: check.mainHookBundleSha256,
          policyVersion: check.policyVersion,
          policyRevision: check.policyRevision,
          diagnostics: Array.isArray(check.diagnostics) ? check.diagnostics : [],
          errors: check.errors,
        };
      }
      const bundleSpec = manifest.entry && manifest.entry.rendererBundle;
      const mainHookRel = manifest.entry && manifest.entry.mainHookScript;
      const checksumEntries = [];
      const bundleSnap = checked.bundleSnapshot;
      if (bundleSpec) {
        if (!bundleSnap) {
          return makePolicyFailureResult(mode, policy, { errors: ['Missing verified rendererBundle snapshot'] });
        }
        checksumEntries.push(...writeStagedBundleFiles(stageDir, bundleSpec.rootDir, bundleSnap.files));
      }
      let copiedMainHookRel = null;
      if (mainHookRel) {
        if (!checked.mainHookBuffer) {
          return makePolicyFailureResult(mode, policy, { errors: ['Missing verified mainHookScript buffer'] });
        }
        const copiedHook = writeBufferToStage(stageDir, mainHookRel, checked.mainHookBuffer, 'mainHookScript');
        if (!copiedHook.ok) return makePolicyFailureResult(mode, policy, { errors: [copiedHook.error] });
        copiedMainHookRel = copiedHook.normalizedRel;
        checksumEntries.push({ rel: copiedMainHookRel, sha256: check.mainHookBundleSha256 });
      }
      const nextIntegrity = {
        ...(manifest.integrity || {}),
        ...(bundleSnap ? { rendererBundleSha256: bundleSnap.bundleSha256 } : {}),
        ...(mainHookRel && check.mainHookBundleSha256 ? { mainHookBundleSha256: check.mainHookBundleSha256 } : {}),
      };
      const outManifest = { ...manifest, integrity: nextIntegrity };
      const outManifestBuf = Buffer.from(JSON.stringify(outManifest, null, 2) + '\n', 'utf8');
      if (outManifestBuf.length > MAX_MANIFEST_JSON_BYTES) {
        return makePolicyFailureResult(mode, policy, {
          reason: SDK_CLI_ERROR.INVALID_MANIFEST_PATH,
          errors: [`${SDK_CLI_ERROR.INVALID_MANIFEST_PATH}:manifest-too-large:${manifestCheck.manifestFileName}`],
        });
      }
      const stagedManifest = writeBufferToStage(stageDir, manifestCheck.manifestFileName, outManifestBuf, manifestCheck.manifestFileName);
      if (!stagedManifest.ok) return makePolicyFailureResult(mode, policy, { errors: [stagedManifest.error] });
      checksumEntries.push({ rel: manifestCheck.manifestFileName, sha256: crypto.hash('sha256', outManifestBuf, 'hex') });
      writeStagedChecksumsFile(stageDir, checksumEntries);
      buildMeta = {
        ok: true,
        rendererBundleSha256: bundleSnap ? bundleSnap.bundleSha256 : null,
        rendererBundleFileCount: bundleSnap ? bundleSnap.fileCount : null,
        mainHookBundleSha256: check.mainHookBundleSha256,
      };
    }

    const distDir = swapStagingDirToDist(dir, stageDir);
    return {
      ok: true,
      command: mode,
      distDir,
      pluginId: manifest.pluginId,
      manifestFileName: manifestCheck.manifestFileName,
      rendererBundleSha256: buildMeta.rendererBundleSha256,
      rendererBundleFileCount: buildMeta.rendererBundleFileCount,
      mainHookBundleSha256: buildMeta.mainHookBundleSha256,
      policyVersion: policy.POLICY_VERSION,
      policyRevision: policy.POLICY_REVISION,
      diagnostics: [],
    };
  } catch (err) {
    return makePolicyFailureResult(mode, policy, { errors: [err && err.message ? err.message : String(err)] });
  } finally {
    if (lstatOrNull(stageDir)) {
      try {
        fs.rmSync(stageDir, { recursive: true, force: true });
      } catch (rmErr) {
        if (rmErr && rmErr.code !== 'ENOENT') {
          process.stderr.write(`[ag-addon] staging cleanup warning (${path.basename(stageDir)}): ${rmErr.message || String(rmErr)}\n`);
        }
      }
    }
  }
}

function parseNamedOptionValue(rest, idx, flagName) {
  const tok = rest[idx];
  let val;
  let nextIdx = idx;
  if (tok === flagName) {
    if (idx + 1 >= rest.length) {
      return { ok: false, error: `Missing value for ${flagName} option`, nextIdx };
    }
    nextIdx = idx + 1;
    val = rest[nextIdx];
  } else {
    val = tok.slice(`${flagName}=`.length);
  }
  if (typeof val !== 'string' || !val || val.trim() !== val || hasControlChar(val) || val.startsWith('-')) {
    return { ok: false, error: `Invalid ${flagName} option value: ${String(val)}`, nextIdx };
  }
  return { ok: true, value: val, nextIdx };
}

function parseSdkCliArgs(rest, cmd) {
  const positional = [];
  let manifestPath = null;
  let fromEsm = null;
  let policyVersion = null;
  let outputFormat = null;
  let seenDoubleDash = false;
  let i = 0;
  while (i < rest.length) {
    const tok = rest[i];
    if (!seenDoubleDash && tok === '--') {
      seenDoubleDash = true;
      i += 1;
      continue;
    }
    if (!seenDoubleDash && (tok === '--manifest' || tok.startsWith('--manifest='))) {
      if (cmd === SDK_COMMAND.INIT) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Option --manifest is not supported for init' };
      }
      if (manifestPath !== null) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Duplicate --manifest option' };
      }
      const parsed = parseNamedOptionValue(rest, i, '--manifest');
      if (!parsed.ok) return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: parsed.error };
      manifestPath = parsed.value;
      i = parsed.nextIdx + 1;
      continue;
    }
    if (!seenDoubleDash && (tok === '--from-esm' || tok.startsWith('--from-esm='))) {
      if (cmd !== SDK_COMMAND.BUILD && cmd !== SDK_COMMAND.PACK) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: `Option --from-esm is only supported for build/pack` };
      }
      if (fromEsm !== null) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Duplicate --from-esm option' };
      }
      const parsed = parseNamedOptionValue(rest, i, '--from-esm');
      if (!parsed.ok) return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: parsed.error };
      fromEsm = parsed.value;
      i = parsed.nextIdx + 1;
      continue;
    }
    if (!seenDoubleDash && (tok === '--policy' || tok.startsWith('--policy='))) {
      if (cmd === SDK_COMMAND.INIT) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Option --policy is not supported for init' };
      }
      if (policyVersion !== null) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Duplicate --policy option' };
      }
      const parsed = parseNamedOptionValue(rest, i, '--policy');
      if (!parsed.ok) return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: parsed.error };
      policyVersion = parsed.value;
      i = parsed.nextIdx + 1;
      continue;
    }
    if (!seenDoubleDash && (tok === '--format' || tok.startsWith('--format='))) {
      if (cmd === SDK_COMMAND.INIT) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Option --format is not supported for init' };
      }
      if (outputFormat !== null) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: 'Duplicate --format option' };
      }
      const parsed = parseNamedOptionValue(rest, i, '--format');
      if (!parsed.ok) return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: parsed.error };
      if (parsed.value !== SDK_OUTPUT_FORMAT.JSON && parsed.value !== SDK_OUTPUT_FORMAT.TEXT) {
        return { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, error: `Invalid --format option value: ${parsed.value}` };
      }
      outputFormat = parsed.value;
      i = parsed.nextIdx + 1;
      continue;
    }
    if ((!seenDoubleDash || positional.length === 0) && typeof tok === 'string' && tok.startsWith('-')) {
      return {
        ok: false,
        reason: SDK_CLI_ERROR.INVALID_CLI_OPTION,
        error: `Unsafe option-like directory argument: ${tok}`,
      };
    }
    positional.push(tok);
    i += 1;
  }
  return { ok: true, positional, manifestPath, fromEsm, policyVersion, outputFormat };
}

/**
 * Executes the `@extenra/sdk` CLI command (`init`, `check`, `dev`, `build`, `pack`).
 *
 * @param {string[]} [argv=process.argv.slice(2)]
 * @param {{ nodeVersion?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function runSdkCli(argv = process.argv.slice(2), options = {}) {
  const nodeCheck = checkSdkNodeVersion(options.nodeVersion);
  if (!nodeCheck.ok) {
    return { ok: false, reason: SDK_CLI_ERROR.UNSUPPORTED_NODE_VERSION, errors: [nodeCheck.error] };
  }
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    return {
      ok: true,
      usage: 'ag-addon <init|check|dev|build|pack> [--manifest <path>] [--from-esm <esmDir>] [--policy <1>] [--format <json|text>] [dir] [pluginId]',
    };
  }
  const policy = POLICY_COMMANDS.has(cmd) ? loadAnalyzerPolicyModule() : null;
  const parsedArgs = parseSdkCliArgs(rest, cmd);
  if (!parsedArgs.ok) {
    return policy
      ? makePolicyFailureResult(cmd, policy, { reason: parsedArgs.reason, errors: [parsedArgs.error] })
      : { ok: false, reason: parsedArgs.reason, errors: [parsedArgs.error] };
  }
  const maxPositionals = cmd === SDK_COMMAND.INIT ? 2 : POLICY_COMMANDS.has(cmd) ? 1 : 2;
  if (parsedArgs.positional.length > maxPositionals) {
    const extraErr = `Unexpected extra argument: ${String(parsedArgs.positional[maxPositionals])}`;
    return policy
      ? makePolicyFailureResult(cmd, policy, { reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, errors: [extraErr] })
      : { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, errors: [extraErr] };
  }
  if (parsedArgs.policyVersion !== null) {
    const pvPolicy = policy || loadAnalyzerPolicyModule();
    const pvCheck = pvPolicy.validatePolicyVersion(parsedArgs.policyVersion);
    if (!pvCheck.ok) {
      return policy
        ? makePolicyFailureResult(cmd, pvPolicy, { reason: pvCheck.reason, errors: [pvCheck.error] })
        : { ok: false, reason: pvCheck.reason, errors: [pvCheck.error] };
    }
  }
  const arg1 = parsedArgs.positional[0];
  const arg2 = parsedArgs.positional[1];
  if (typeof arg1 === 'string' && arg1.startsWith('-')) {
    const flagErr = `Unsafe option-like directory argument: ${arg1}`;
    return policy
      ? makePolicyFailureResult(cmd, policy, { reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, errors: [flagErr] })
      : { ok: false, reason: SDK_CLI_ERROR.INVALID_CLI_OPTION, errors: [flagErr] };
  }
  const cmdOpts = {
    ...(parsedArgs.manifestPath ? { manifest: parsedArgs.manifestPath } : {}),
    ...(parsedArgs.fromEsm ? { fromEsm: parsedArgs.fromEsm } : {}),
    ...(parsedArgs.policyVersion !== null ? { policy: Number(parsedArgs.policyVersion) } : {}),
  };
  if (cmd === SDK_COMMAND.INIT) return cmdInit(arg1 || '.', arg2 || 'my-addon');
  if (cmd === SDK_COMMAND.CHECK) return cmdCheck(arg1 || '.', cmdOpts);
  if (cmd === SDK_COMMAND.DEV) {
    const checkRes = cmdCheck(arg1 || '.', cmdOpts);
    return { ...checkRes, command: SDK_COMMAND.DEV, watchReady: Boolean(checkRes && checkRes.ok) };
  }
  if (cmd === SDK_COMMAND.BUILD || cmd === SDK_COMMAND.PACK) return cmdBuildOrPack(arg1 || '.', cmd, cmdOpts);
  return { ok: false, errors: [`Unknown command: ${cmd}`] };
}

function detectOutputFormat(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return SDK_OUTPUT_FORMAT.JSON;
  const [cmd, ...rest] = argv;
  if (!POLICY_COMMANDS.has(cmd)) return SDK_OUTPUT_FORMAT.JSON;
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (tok === '--') break;
    if (tok === '--format' && i + 1 < rest.length) {
      return rest[i + 1] === SDK_OUTPUT_FORMAT.TEXT ? SDK_OUTPUT_FORMAT.TEXT : SDK_OUTPUT_FORMAT.JSON;
    }
    if (typeof tok === 'string' && tok.startsWith('--format=')) {
      return tok.slice('--format='.length) === SDK_OUTPUT_FORMAT.TEXT ? SDK_OUTPUT_FORMAT.TEXT : SDK_OUTPUT_FORMAT.JSON;
    }
  }
  return SDK_OUTPUT_FORMAT.JSON;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const res = runSdkCli(argv);
  if (detectOutputFormat(argv) === SDK_OUTPUT_FORMAT.TEXT) {
    process.stdout.write(loadAnalyzerPolicyModule().formatDiagnosticsText(res) + '\n');
  } else {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  }
  if (!res.ok) process.exitCode = 1;
}

module.exports = {
  MIN_SDK_NODE_MAJOR,
  MAX_MANIFEST_JSON_BYTES,
  MAX_MAIN_HOOK_BYTES,
  SDK_COMMAND,
  SDK_CLI_ERROR,
  SDK_OUTPUT_FORMAT,
  checkSdkNodeVersion,
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  readBoundedRegularFileNoFollow,
  readContainedManifestJson,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  runSdkCli,
};
