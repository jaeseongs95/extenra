'use strict';

/**
 * Runtime- & vendor-neutral `AddonManifest.v4` validator backed by a zero-dependency
 * JSON Schema validator, injected `FileSystemPort` realpath & symlink confinement,
 * defensive `minHostVersion` pre-check, compatibility checks, Default-Deny trust metadata,
 * and v4 modular rendererBundle normalization.
 *
 * ZERO direct `node:fs`, `node:path`, `node:os`, `node:child_process`, vendor,
 * or runtime `ajv` imports (SOLID DIP — TC-001 / TC-023 / 0-dep AST gate).
 */

/**
 * Recursively freezes a loaded schema definition object in place.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function deepFreezeSchema(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreezeSchema(value[key]);
  }
  return value;
}

const MANIFEST_SCHEMA_V4 = deepFreezeSchema(require('../../schemas/addon-manifest.v4.schema.json'));
const { compileSchemaValidator } = require('./json-schema-validator');
const defaultValidateV4 = compileSchemaValidator(MANIFEST_SCHEMA_V4);
const { assertFileSystemPort } = require('./fs-port');
const { normalizeManifest } = require('./manifest-normalizer');
const { getPrivilegedRequirements } = require('./trust-policy-port');
const { validateNetPermissions } = require('./net-policy');
const { validateServicePermissions } = require('./service-bus-policy');
const { validateSecretsPermissions } = require('./secrets-policy');
const {
  TRUST_LEVELS,
  CAPABILITIES,
  RENDERER_BUNDLE_FORMATS,
  HOST_SURFACES,
  SLOT_KINDS,
  SLOT_SCOPES,
  CORE_ERROR_CODES,
} = require('./domain-enums');

const FORBIDDEN_ID_LIST = Object.freeze(['__proto__', 'constructor', 'prototype', 'host']);
const FORBIDDEN_IDS = new Set(FORBIDDEN_ID_LIST);
const RESERVED_SETTINGS_BRIDGE_FILE_LIST = Object.freeze([
  'trust-policy.json',
  'trusted-sources.json',
  'plugin-sources.json',
  'update-state.json',
  'remote-bridge.json',
  'remote-preferences.json',
  'host-preferences.json',
  'secrets-vault.json',
  'port-allocations.json',
  'host-cli.json',
  'config.json',
  'index.json',
  'build-manifest.json',
  'package.json',
]);
const RESERVED_SETTINGS_BRIDGE_FILES = new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
const SETTINGS_FILE_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.json$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;
const WINDOWS_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const DIGITS_ONLY_RE = /^\d+$/;
const MAX_SEMVER_LENGTH = 256;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const BUNDLE_ENTRY_EXT_RE = /\.(?:js|cjs)$/i;
const BUNDLE_TEST_SPEC_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const BUNDLE_WILDCARD_RE = /[*?[\]]/;
const FORBIDDEN_BUNDLE_ROOT_DIRS = new Set(['node_modules', '.git']);

function isReservedSettingsFileName(fileName) {
  if (typeof fileName !== 'string' || !SETTINGS_FILE_RE.test(fileName)) return true;
  if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return true;
  const lower = fileName.toLowerCase();
  if (RESERVED_SETTINGS_BRIDGE_FILES.has(lower)) return true;
  if (lower.endsWith('.orig.json')) return true;
  if (WINDOWS_DOS_DEVICE_RE.test(lower)) return true;
  return false;
}

function validatePluginId(pluginId) {
  if (typeof pluginId !== 'string' || !PLUGIN_ID_RE.test(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId.includes('..') || pluginId.endsWith('.')) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (FORBIDDEN_IDS.has(pluginId) || pluginId.startsWith('host.') || WINDOWS_DOS_DEVICE_RE.test(pluginId)) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  return { ok: true, pluginId };
}

function parseSemver(ver) {
  if (typeof ver !== 'string') return null;
  const trimmed = ver.trim();
  if (!trimmed || trimmed.length > MAX_SEMVER_LENGTH) return null;
  const m = trimmed.match(SEMVER_RE);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = m[4] ? m[4].split('.') : null;
  if (prerelease) {
    for (let i = 0; i < prerelease.length; i += 1) {
      const id = prerelease[i];
      if (DIGITS_ONLY_RE.test(id)) {
        if ((id.length > 1 && id.startsWith('0')) || !Number.isSafeInteger(Number(id))) {
          return null;
        }
      }
    }
  }
  return { major, minor, patch, prerelease };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;

  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = DIGITS_ONLY_RE.test(ia);
    const nb = DIGITS_ONLY_RE.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na) return -1;
    if (nb) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function hasControlChar(s) {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function hasLeadingOrTrailingSpaceSegment(rawPath) {
  const segs = String(rawPath || '').split(/[\\/]+/);
  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    if (!seg || seg === '.' || seg === '..') continue;
    if (seg.startsWith(' ') || seg.endsWith('.') || seg.endsWith(' ')) return true;
  }
  return false;
}

function trimRightDotsAndSpaces(s) {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end -= 1;
  return end === s.length ? s : s.slice(0, end);
}

function hasTrailingDotOrSpaceSegment(rawPath) {
  return hasLeadingOrTrailingSpaceSegment(rawPath);
}

function hasDisallowedEntrySegmentOrColon(relScript) {
  if (relScript.includes(':')) return true;
  for (const rawSeg of relScript.split(/[\\/]+/)) {
    const clean = trimRightDotsAndSpaces(rawSeg);
    const dotPos = clean.indexOf('.');
    const base = trimRightDotsAndSpaces(dotPos === -1 ? clean : clean.slice(0, dotPos));
    if (WINDOWS_RESERVED_ENTRY_BASE_RE.test(base)) return true;
  }
  return false;
}

function normalizePortableSegments(rawPath) {
  const slashNorm = String(rawPath || '').replace(/\\/g, '/');
  const isAbs = slashNorm.startsWith('/') || /^[A-Za-z]:\//.test(slashNorm);
  const parts = slashNorm.split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!isAbs) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  return { isAbs, normalized: (isAbs ? '/' : '') + stack.join('/') };
}

function stripTrailingPathSeparators(rawPath) {
  const s = String(rawPath || '');
  let end = s.length;
  while (end > 0 && (s[end - 1] === '/' || s[end - 1] === '\\')) {
    end -= 1;
  }
  return end === s.length ? s : s.slice(0, end);
}

function isEscapingRelativePath(rel, sep) {
  if (rel === '..') return true;
  if (rel.startsWith('../') || rel.startsWith('..\\')) return true;
  if (sep && rel.startsWith(`..${sep}`)) return true;
  return false;
}

function isUnsafeCoreRelPath(raw) {
  if (typeof raw !== 'string') return true;
  if (!raw || raw !== raw.trim() || hasControlChar(raw)) return true;
  if (raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\') || raw.includes(':')) return true;
  if (hasTrailingDotOrSpaceSegment(raw) || hasDisallowedEntrySegmentOrColon(raw)) return true;
  return false;
}

function parseSafePosixSubpath(raw, { allowEscapeReason = 'ERR_BUNDLE_UNSAFE_PATH' } = {}) {
  if (isUnsafeCoreRelPath(raw)) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const rawSegs = raw.split('/');
  const out = [];
  for (let i = 0; i < rawSegs.length; i += 1) {
    const seg = rawSegs[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      return { ok: false, reason: allowEscapeReason };
    }
    if (seg !== seg.normalize('NFC')) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
    out.push(seg);
  }
  if (out.length === 0) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  return { ok: true, segments: out, posix: out.join('/') };
}

function hasPathPrefixCaseInsensitive(childPosix, parentPosix) {
  const c = childPosix.toLowerCase();
  const p = parentPosix.toLowerCase();
  return c === p || c.startsWith(`${p}/`);
}

async function checkAncestorSymlinksWithPortAsync(io, baseDir, relSegments) {
  const isSym = typeof io.isSymbolicLinkAsync === 'function' ? io.isSymbolicLinkAsync : (p) => io.isSymbolicLinkSync(p);
  let cur = baseDir;
  if (await isSym(cur)) return true;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = io.join(cur, relSegments[i]);
    if (await isSym(cur)) return true;
  }
  return false;
}

async function resolveConfinedScriptPathAsync(
  relScript,
  pluginDir,
  { pluginsRootDir = null, checkExists = true, fsPort = null } = {}
) {
  if (!checkExists || !fsPort) {
    return resolveConfinedScriptPath(relScript, pluginDir, { pluginsRootDir, checkExists, fsPort });
  }
  const io = assertFileSystemPort(fsPort);
  if (
    typeof io.existsAsync !== 'function' ||
    typeof io.isFileAsync !== 'function' ||
    typeof io.realpathAsync !== 'function'
  ) {
    return resolveConfinedScriptPath(relScript, pluginDir, { pluginsRootDir, checkExists, fsPort });
  }
  const staticCheck = resolveConfinedScriptPath(relScript, pluginDir, {
    pluginsRootDir,
    checkExists: false,
    fsPort: io,
  });
  if (!staticCheck.ok) return staticCheck;
  const resolvedBase = io.resolve(pluginDir);
  const resolvedTarget = staticCheck.resolvedPath;
  const rel = io.relative(resolvedBase, resolvedTarget);
  const relSegs = rel.split(/[\\/]+/).filter(Boolean);
  if (await checkAncestorSymlinksWithPortAsync(io, resolvedBase, relSegs)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  if (!(await io.existsAsync(resolvedTarget)) || !(await io.isFileAsync(resolvedTarget))) {
    return { ok: false, reason: 'ERR_ENTRY_SCRIPT_NOT_FOUND', resolvedPath: resolvedTarget };
  }
  try {
    const realBase = await io.realpathAsync(resolvedBase);
    if (pluginsRootDir) {
      const realRoot = await io.realpathAsync(io.resolve(pluginsRootDir));
      const realRootRel = io.relative(realRoot, realBase);
      if (!realRootRel || isEscapingRelativePath(realRootRel, io.sep) || io.isAbsolute(realRootRel)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = await io.realpathAsync(resolvedTarget);
    const realRel = io.relative(realBase, realTarget);
    if (!realRel || isEscapingRelativePath(realRel, io.sep) || io.isAbsolute(realRel)) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function checkAncestorSymlinksWithPort(io, baseDir, relSegments) {
  let cur = baseDir;
  if (io.isSymbolicLinkSync(cur)) return true;
  for (let i = 0; i < relSegments.length; i += 1) {
    cur = io.join(cur, relSegments[i]);
    if (io.isSymbolicLinkSync(cur)) return true;
  }
  return false;
}

function resolveConfinedScriptPath(
  relScript,
  pluginDir,
  { pluginsRootDir = null, checkExists = true, fsPort = null } = {}
) {
  if (typeof relScript !== 'string' || !relScript.trim()) {
    return { ok: false, reason: 'EMPTY_ENTRY_SCRIPT' };
  }
  if (
    relScript !== relScript.trim() ||
    relScript.includes('\\') ||
    hasControlChar(relScript) ||
    relScript !== relScript.normalize('NFC') ||
    hasTrailingDotOrSpaceSegment(relScript) ||
    hasDisallowedEntrySegmentOrColon(relScript) ||
    relScript.startsWith('/') ||
    relScript.split('/').includes('..')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  const portable = normalizePortableSegments(relScript);
  if (
    portable.isAbs ||
    !portable.normalized ||
    portable.normalized === '..' ||
    portable.normalized.startsWith('../') ||
    portable.normalized.includes('/../')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (!fsPort) {
    if (checkExists) return { ok: false, reason: 'ERR_FS_PORT_REQUIRED' };
    const baseClean = stripTrailingPathSeparators(pluginDir);
    return { ok: true, resolvedPath: baseClean ? `${baseClean}/${portable.normalized}` : portable.normalized };
  }

  const io = assertFileSystemPort(fsPort);
  if (io.isAbsolute(relScript)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const normalized = io.normalize(portable.normalized);
  if (
    isEscapingRelativePath(normalized, io.sep) ||
    normalized.includes(`${io.sep}..${io.sep}`) ||
    normalized.includes('/../')
  ) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  const resolvedBase = io.resolve(pluginDir);
  const resolvedTarget = io.resolve(resolvedBase, normalized);
  const rel = io.relative(resolvedBase, resolvedTarget);
  if (!rel || isEscapingRelativePath(rel, io.sep) || io.isAbsolute(rel)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }

  if (pluginsRootDir) {
    const resolvedRoot = io.resolve(pluginsRootDir);
    const rootRel = io.relative(resolvedRoot, resolvedBase);
    if (!rootRel || isEscapingRelativePath(rootRel, io.sep) || io.isAbsolute(rootRel)) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
    }
  }

  if (!checkExists) {
    return { ok: true, resolvedPath: resolvedTarget };
  }

  const relSegs = rel.split(/[\\/]+/).filter(Boolean);
  if (checkAncestorSymlinksWithPort(io, resolvedBase, relSegs)) {
    return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
  }
  if (!io.existsSync(resolvedTarget) || !io.isFileSync(resolvedTarget)) {
    return { ok: false, reason: 'ERR_ENTRY_SCRIPT_NOT_FOUND', resolvedPath: resolvedTarget };
  }

  try {
    const realBase = io.realpathSync(resolvedBase);
    if (pluginsRootDir) {
      const realRoot = io.realpathSync(io.resolve(pluginsRootDir));
      const realRootRel = io.relative(realRoot, realBase);
      if (!realRootRel || isEscapingRelativePath(realRootRel, io.sep) || io.isAbsolute(realRootRel)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = io.realpathSync(resolvedTarget);
    const realRel = io.relative(realBase, realTarget);
    if (!realRel || isEscapingRelativePath(realRel, io.sep) || io.isAbsolute(realRel)) {
      return { ok: false, reason: CORE_ERROR_CODES.ENTRY_ESCAPES_PLUGIN_DIR };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function validateBundleExcludeDirs(rawExclude, entryPosix) {
  if (rawExclude === undefined) return { ok: true };
  if (!Array.isArray(rawExclude) || rawExclude.length > 16) {
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID };
  }
  for (let i = 0; i < rawExclude.length; i += 1) {
    const item = rawExclude[i];
    if (typeof item !== 'string' || BUNDLE_WILDCARD_RE.test(item)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
    const parsed = parseSafePosixSubpath(item);
    if (!parsed.ok) return parsed;
    if (hasPathPrefixCaseInsensitive(entryPosix, parsed.posix)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
  }
  return { ok: true };
}

function validateRendererBundleStaticSpec(bundleSpec, mainHookScript) {
  if (!bundleSpec || typeof bundleSpec !== 'object' || Array.isArray(bundleSpec)) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }
  if (bundleSpec.format !== RENDERER_BUNDLE_FORMATS.CJS) {
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID };
  }
  const rootParsed = parseSafePosixSubpath(bundleSpec.rootDir);
  if (!rootParsed.ok) {
    return { ok: false, reason: rootParsed.reason };
  }
  for (let i = 0; i < rootParsed.segments.length; i += 1) {
    const low = rootParsed.segments[i].toLowerCase();
    if (low === 'data') {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
    if (FORBIDDEN_BUNDLE_ROOT_DIRS.has(low)) {
      return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
    }
  }
  const entryParsed = parseSafePosixSubpath(bundleSpec.entryFile, {
    allowEscapeReason: 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE',
  });
  if (!entryParsed.ok) {
    return { ok: false, reason: entryParsed.reason };
  }
  if (!BUNDLE_ENTRY_EXT_RE.test(entryParsed.posix) || BUNDLE_TEST_SPEC_RE.test(entryParsed.posix)) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const excludeRes = validateBundleExcludeDirs(bundleSpec.excludeDirs, entryParsed.posix);
  if (!excludeRes.ok) {
    return { ok: false, reason: excludeRes.reason };
  }
  if (typeof mainHookScript === 'string' && mainHookScript.trim()) {
    const mhNorm = normalizePortableSegments(mainHookScript.trim());
    if (!mhNorm.isAbs && mhNorm.normalized && hasPathPrefixCaseInsensitive(mhNorm.normalized, rootParsed.posix)) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
  }
  return {
    ok: true,
    rootSegments: rootParsed.segments,
    rootPosix: rootParsed.posix,
    entrySegments: entryParsed.segments,
    entryPosix: entryParsed.posix,
  };
}

function isConfinedWithinRealDir(io, baseReal, targetReal) {
  const rel = io.relative(baseReal, targetReal);
  return Boolean(rel) && !isEscapingRelativePath(rel, io.sep) && !io.isAbsolute(rel);
}

function checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec) {
  if (realRoot !== null && !isConfinedWithinRealDir(io, realRoot, realBase)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
  }
  if (!isConfinedWithinRealDir(io, realBase, realBundleRoot)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const relBundleFromBase = io.relative(realBase, realBundleRoot).replace(/\\/g, '/');
  if (hasPathPrefixCaseInsensitive(relBundleFromBase, 'data')) {
    return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
  }
  if (!isConfinedWithinRealDir(io, realBundleRoot, realEntry)) {
    return { ok: false, reason: 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE' };
  }
  if (mainHookRealPath) {
    const mhRel = io.relative(realBundleRoot, mainHookRealPath).replace(/\\/g, '/');
    if (mhRel === '' || (!isEscapingRelativePath(mhRel, '/') && !io.isAbsolute(mhRel))) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
    const normMh = mainHookRealPath.replace(/\\/g, '/');
    const normRoot = realBundleRoot.replace(/\\/g, '/');
    if (hasPathPrefixCaseInsensitive(normMh, normRoot)) {
      return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
    }
  }
  return {
    ok: true,
    rendererBundleRoot: realBundleRoot,
    rendererBundleEntry: realEntry,
    rendererBundleEntryKey: staticSpec.entryPosix,
  };
}

function precheckBundleRootConfinement(io, pluginDir, pluginsRootDir) {
  const resolvedBase = io.resolve(pluginDir);
  if (pluginsRootDir && !isConfinedWithinRealDir(io, io.resolve(pluginsRootDir), resolvedBase)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
  }
  return { ok: true, resolvedBase };
}

function resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath }) {
  const baseCheck = precheckBundleRootConfinement(io, pluginDir, pluginsRootDir);
  if (!baseCheck.ok) return baseCheck;
  const { resolvedBase } = baseCheck;
  if (checkAncestorSymlinksWithPort(io, resolvedBase, staticSpec.rootSegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const bundleRootCand = io.resolve(resolvedBase, ...staticSpec.rootSegments);
  if (!io.existsSync(bundleRootCand) || !io.isDirectorySync(bundleRootCand)) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND };
  }
  if (checkAncestorSymlinksWithPort(io, bundleRootCand, staticSpec.entrySegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const entryCand = io.resolve(bundleRootCand, ...staticSpec.entrySegments);
  if (!io.existsSync(entryCand) || !io.isFileSync(entryCand)) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND };
  }
  try {
    const realBase = io.realpathSync(resolvedBase);
    const realRoot = pluginsRootDir ? io.realpathSync(io.resolve(pluginsRootDir)) : null;
    const realBundleRoot = io.realpathSync(bundleRootCand);
    const realEntry = io.realpathSync(entryCand);
    return checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec);
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function resolveEffectiveHostSurface(hostSurface, hostProfileId) {
  if (typeof hostSurface === 'string' && hostSurface.trim()) return hostSurface.trim();
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-remote-web')) return HOST_SURFACES.REMOTE_WEB;
  if (typeof hostProfileId === 'string' && hostProfileId.endsWith('-desktop')) return HOST_SURFACES.DESKTOP;
  return null;
}

function validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) {
  if (!hostProfileId) return null;
  if (Array.isArray(compat.excludeHostProfiles) && compat.excludeHostProfiles.includes(hostProfileId)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
      errors: [`Host profile "${hostProfileId}" is excluded by compatibility.excludeHostProfiles`],
    };
  }
  if (Array.isArray(compat.hostProfiles) && compat.hostProfiles.length > 0) {
    if (!compat.hostProfiles.includes(hostProfileId)) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile in [${compat.hostProfiles.join(', ')}], current is "${hostProfileId}"`],
      };
    }
    return null;
  }
  if (compat.hostProfile && compat.hostProfile !== hostProfileId) {
    const acceptedCompat =
      Array.isArray(compatibleHostProfiles) && compatibleHostProfiles.includes(compat.hostProfile);
    if (!acceptedCompat) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INCOMPATIBLE_HOST_PROFILE,
        errors: [`Requires hostProfile "${compat.hostProfile}", current is "${hostProfileId}"`],
      };
    }
  }
  return null;
}

function validateMinHostVersionCompatibility(minHostVersion, hostVersion) {
  if (!minHostVersion) return null;
  if (!parseSemver(minHostVersion)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 minHostVersion: ${minHostVersion}`],
    };
  }
  if (hostVersion !== undefined) {
    const cmp = compareSemver(hostVersion, minHostVersion);
    if (cmp === null || cmp < 0) {
      return {
        ok: false,
        reason: 'ERR_INCOMPATIBLE_HOST_VERSION',
        errors: [`Requires hostVersion >= ${minHostVersion}, current is ${hostVersion}`],
      };
    }
  }
  return null;
}

function validateDefensiveMinHostVersionPrecheck(manifest, hostVersion) {
  if (hostVersion === undefined) return null;
  const compat = manifest.compatibility;
  if (!compat || typeof compat !== 'object' || Array.isArray(compat)) return null;
  if (typeof compat.minHostVersion !== 'string' || !parseSemver(compat.minHostVersion)) return null;
  const cmp = compareSemver(hostVersion, compat.minHostVersion);
  if (cmp === null || cmp < 0) {
    return {
      ok: false,
      reason: 'ERR_INCOMPATIBLE_HOST_VERSION',
      errors: [`Requires hostVersion >= ${compat.minHostVersion}, current is ${hostVersion}`],
    };
  }
  return null;
}

function validateCompatibilityBlock(compat, { hostSurface, hostProfileId, compatibleHostProfiles, hostVersion }) {
  if (!compat) return null;
  const effectiveHostSurface = resolveEffectiveHostSurface(hostSurface, hostProfileId);
  if (
    effectiveHostSurface &&
    Array.isArray(compat.surfaces) &&
    compat.surfaces.length > 0 &&
    !compat.surfaces.includes(effectiveHostSurface)
  ) {
    return {
      ok: false,
      reason: 'ERR_INCOMPATIBLE_HOST_SURFACE',
      errors: [`Requires host surface in [${compat.surfaces.join(', ')}], current is "${effectiveHostSurface}"`],
    };
  }
  return (
    validateHostProfileCompatibility(compat, hostProfileId, compatibleHostProfiles) ||
    validateMinHostVersionCompatibility(compat.minHostVersion, hostVersion)
  );
}

function filterSupportedCapabilities(caps, supportedCapabilities) {
  const skippedCapabilities = [];
  if (!Array.isArray(supportedCapabilities) || supportedCapabilities.length === 0) {
    return { ok: true, skippedCapabilities };
  }
  const supportedSet = new Set(supportedCapabilities);
  let supportedCount = 0;
  for (const c of caps) {
    if (supportedSet.has(c)) supportedCount += 1;
    else skippedCapabilities.push(c);
  }
  if (supportedCount === 0) {
    return {
      ok: false,
      reason: 'ERR_UNSUPPORTED_HOST_CAPABILITY',
      errors: [
        `None of declared capabilities [${Array.from(caps).join(', ')}] are supported by host [${supportedCapabilities.join(', ')}]`,
      ],
    };
  }
  return { ok: true, skippedCapabilities };
}

function validateCapabilitiesAndEntries(manifest, supportedCapabilities) {
  const caps = new Set(manifest.capabilities || []);
  const supportRes = filterSupportedCapabilities(caps, supportedCapabilities);
  if (!supportRes.ok) return supportRes;
  const entry = manifest.entry || {};
  const integrity = manifest.integrity && typeof manifest.integrity === 'object' ? manifest.integrity : null;
  const hasRendererBundle = Boolean(entry.rendererBundle && typeof entry.rendererBundle === 'object');
  const hasRendererIntegrity = Boolean(integrity && integrity.rendererBundleSha256 != null);
  const checks = [
    [caps.has(CAPABILITIES.RENDERER) && !hasRendererBundle, 'ERR_MISSING_RENDERER_ENTRY', 'Capability "renderer" requires entry.rendererBundle'],
    [caps.has(CAPABILITIES.MAIN_HOOK) && !entry.mainHookScript, 'ERR_MISSING_MAIN_HOOK_ENTRY', 'Capability "mainHook" requires entry.mainHookScript'],
    [!caps.has(CAPABILITIES.RENDERER) && hasRendererBundle, 'ERR_UNDECLARED_RENDERER_CAPABILITY', 'entry.rendererBundle declared without "renderer" capability'],
    [!caps.has(CAPABILITIES.RENDERER) && hasRendererIntegrity, CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID, 'integrity.rendererBundleSha256 forbidden without "renderer" capability'],
    [!caps.has(CAPABILITIES.MAIN_HOOK) && Boolean(entry.mainHookScript), 'ERR_UNDECLARED_MAIN_HOOK_CAPABILITY', 'entry.mainHookScript declared without "mainHook" capability'],
  ];
  for (const [failed, reason, message] of checks) {
    if (failed) return { ok: false, reason, errors: [message] };
  }
  return { ok: true, caps, skippedCapabilities: supportRes.skippedCapabilities, entry };
}

function validateDocumentTransformSlot(slotDef, manifest) {
  if (slotDef.shadow === true) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW',
      errors: ['document-transform slot cannot set shadow: true'],
    };
  }
  if (slotDef.scope !== SLOT_SCOPES.NATIVE_HOST_ONLY) {
    return {
      ok: false,
      reason: 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED',
      errors: ['document-transform slot MUST explicitly set scope: "native-host-only"'],
    };
  }
  if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
      errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
    };
  }
  return null;
}

function validateUiSlotsAndDomTransform(manifest, perms) {
  const uiSlots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  const seenSlotIds = new Set();
  let hasDocumentTransformSlot = false;
  for (const s of uiSlots) {
    if (seenSlotIds.has(s.slotId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_SLOT_ID_IN_MANIFEST',
        errors: [`Duplicate slotId "${s.slotId}" within the same manifest`],
      };
    }
    seenSlotIds.add(s.slotId);
    if (s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) {
      hasDocumentTransformSlot = true;
      const dtErr = validateDocumentTransformSlot(s, manifest);
      if (dtErr) return dtErr;
    }
  }
  if (perms && perms.dom && perms.dom.documentTransform === true) {
    hasDocumentTransformSlot = true;
    if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE,
        errors: ['document-transform addons must keep isolation.respectsNoTranslate !== false'],
      };
    }
  }
  return { ok: true, hasDocumentTransformSlot };
}

function validateSettingsBridgeDecl(settingsBridge) {
  if (!settingsBridge || typeof settingsBridge !== 'object') return null;
  if (isReservedSettingsFileName(settingsBridge.fileName)) {
    return {
      ok: false,
      reason: 'ERR_RESERVED_SETTINGS_BRIDGE_FILE',
      errors: [`settingsBridge.fileName "${String(settingsBridge.fileName || '')}" is reserved or invalid`],
    };
  }
  if (
    Object.hasOwn(settingsBridge, 'rejectSecrets') &&
    settingsBridge.rejectSecrets !== undefined &&
    typeof settingsBridge.rejectSecrets !== 'boolean'
  ) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: ['settingsBridge.rejectSecrets must be a boolean'],
    };
  }
  return null;
}

function validateSingleConfigBridgeScopes(configBridgeObj) {
  if (!configBridgeObj || typeof configBridgeObj !== 'object' || !Array.isArray(configBridgeObj.scopes)) {
    return null;
  }
  const seenScopes = new Set();
  for (const sc of configBridgeObj.scopes) {
    if (!sc || typeof sc.scopeId !== 'string') continue;
    if (seenScopes.has(sc.scopeId)) {
      return {
        ok: false,
        reason: 'ERR_DUPLICATE_CONFIG_SCOPE_IN_MANIFEST',
        errors: [`Duplicate configBridge scopeId "${sc.scopeId}" within the same manifest`],
      };
    }
    seenScopes.add(sc.scopeId);
  }
  return null;
}

function canonicalizeConfigBridgeScopes(configBridgeObj) {
  return configBridgeObj.scopes
    .filter((sc) => sc && typeof sc === 'object' && typeof sc.scopeId === 'string')
    .map((sc) => ({
      scopeId: sc.scopeId,
      access: sc.access === 'rw' ? 'rw' : 'ro',
      maxBytes:
        Number.isInteger(sc.maxBytes) && sc.maxBytes >= 1024 && sc.maxBytes <= 262144 ? sc.maxBytes : 262144,
    }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : Number(a.scopeId > b.scopeId)));
}

function validateConfigBridgeDecl(manifest) {
  const permsConfig =
    manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions.configBridge : null;
  const topConfig = manifest.configBridge && typeof manifest.configBridge === 'object' ? manifest.configBridge : null;
  const dupErr = validateSingleConfigBridgeScopes(topConfig) || validateSingleConfigBridgeScopes(permsConfig);
  if (dupErr) return dupErr;
  if (topConfig && Array.isArray(topConfig.scopes) && permsConfig && Array.isArray(permsConfig.scopes)) {
    const topCanon = canonicalizeConfigBridgeScopes(topConfig);
    const permsCanon = canonicalizeConfigBridgeScopes(permsConfig);
    if (JSON.stringify(topCanon) !== JSON.stringify(permsCanon)) {
      return {
        ok: false,
        reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
        errors: ['Conflicting configBridge and permissions.configBridge declarations within the same manifest'],
      };
    }
  }
  return null;
}

function validateRestrictedTrustPolicy(caps, hasDocumentTransformSlot, reqs) {
  const forbiddenChecks = [
    [caps.has(CAPABILITIES.MAIN_HOOK), 'ERR_RESTRICTED_MAIN_HOOK_FORBIDDEN', 'Restricted plugins cannot declare "mainHook" capability; requires trustLevel: "trusted" and host trust approval'],
    [hasDocumentTransformSlot, 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN', 'Restricted plugins cannot declare "document-transform" slot; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSettingsBridge, 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "settingsBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasConfigBridge, 'ERR_RESTRICTED_CONFIG_BRIDGE_FORBIDDEN', 'Restricted plugins cannot declare "configBridge"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasLocalLoopback, CORE_ERROR_CODES.RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN, 'Restricted plugins cannot declare "permissions.net.localLoopback"; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasHostServiceProvide, 'ERR_RESTRICTED_HOST_SERVICE_FORBIDDEN', 'Restricted plugins cannot provide well-known "host.*" services; requires trustLevel: "trusted" and host trust approval'],
    [reqs.hasSecrets, CORE_ERROR_CODES.RESTRICTED_SECRETS_FORBIDDEN, 'Restricted plugins cannot declare "permissions.secrets"; requires trustLevel: "trusted" and host trust approval'],
  ];
  for (const [violated, reason, msg] of forbiddenChecks) {
    if (violated) return { ok: false, reason, errors: [msg] };
  }
  return null;
}

function validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts) {
  if (!perms) return null;
  if (perms.net) {
    const netCheck = validateNetPermissions(perms.net, {
      trustLevel: effectiveTrustLevel,
      forbiddenHosts: Array.isArray(forbiddenNetHosts) ? forbiddenNetHosts : [],
    });
    if (!netCheck.ok) return { ok: false, reason: netCheck.reason, errors: netCheck.errors || [netCheck.reason] };
  }
  if (perms.secrets) {
    const secretsCheck = validateSecretsPermissions(perms.secrets, { trustLevel: effectiveTrustLevel });
    if (!secretsCheck.ok) {
      return { ok: false, reason: secretsCheck.reason, errors: secretsCheck.errors || [secretsCheck.reason] };
    }
  }
  if (perms.services) {
    const svcCheck = validateServicePermissions(manifest.pluginId, perms.services);
    if (!svcCheck.ok) return { ok: false, reason: svcCheck.reason, errors: svcCheck.errors || [svcCheck.reason] };
  }
  return null;
}

function computePluginDirectory(pluginId, pluginsRootDir, activeFsPort) {
  if (activeFsPort) {
    return pluginsRootDir ? activeFsPort.join(pluginsRootDir, pluginId) : activeFsPort.join('plugins', pluginId);
  }
  return pluginsRootDir ? `${stripTrailingPathSeparators(pluginsRootDir)}/${pluginId}` : `plugins/${pluginId}`;
}

function resolveManifestEntryPaths(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort }) {
  const pluginDir = computePluginDirectory(manifest.pluginId, pluginsRootDir, activeFsPort);
  const resolvedEntries = {
    pluginRootDir: activeFsPort ? activeFsPort.resolve(pluginDir) : pluginDir,
    rendererBundleRoot: null,
    rendererBundleEntry: null,
    rendererBundleEntryKey: null,
    mainHookScript: null,
  };
  const mustCheckDisk = Boolean(checkFilesExist && pluginsRootDir);

  if (entry.mainHookScript) {
    const checkMhExists = mustCheckDisk && !skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK);
    const mhRes = resolveConfinedScriptPath(entry.mainHookScript, pluginDir, {
      pluginsRootDir,
      checkExists: checkMhExists,
      fsPort: activeFsPort,
    });
    if (!mhRes.ok) return { ok: false, reason: mhRes.reason, errors: [`mainHookScript: ${mhRes.reason}`] };
    if (checkMhExists || !skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK)) {
      resolvedEntries.mainHookScript = mhRes.resolvedPath;
    }
  }

  if (entry.rendererBundle) {
    const staticSpec = validateRendererBundleStaticSpec(entry.rendererBundle, entry.mainHookScript);
    if (!staticSpec.ok) {
      return { ok: false, reason: staticSpec.reason, errors: [`rendererBundle: ${staticSpec.reason}`] };
    }
    if (!skippedCapabilities.includes(CAPABILITIES.RENDERER)) {
      if (!activeFsPort) {
        if (mustCheckDisk) {
          return { ok: false, reason: 'ERR_FS_PORT_REQUIRED', errors: ['rendererBundle: ERR_FS_PORT_REQUIRED'] };
        }
        const baseClean = stripTrailingPathSeparators(pluginDir);
        const bundleRoot = baseClean ? `${baseClean}/${staticSpec.rootPosix}` : staticSpec.rootPosix;
        resolvedEntries.rendererBundleRoot = bundleRoot;
        resolvedEntries.rendererBundleEntry = `${bundleRoot}/${staticSpec.entryPosix}`;
        resolvedEntries.rendererBundleEntryKey = staticSpec.entryPosix;
        return { ok: true, resolvedEntries };
      }
      const io = assertFileSystemPort(activeFsPort);
      if (!mustCheckDisk) {
        const resolvedBase = io.resolve(pluginDir);
        const bundleRoot = io.resolve(resolvedBase, ...staticSpec.rootSegments);
        resolvedEntries.rendererBundleRoot = bundleRoot;
        resolvedEntries.rendererBundleEntry = io.resolve(bundleRoot, ...staticSpec.entrySegments);
        resolvedEntries.rendererBundleEntryKey = staticSpec.entryPosix;
        return { ok: true, resolvedEntries };
      }
      const diskRes = resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, {
        pluginsRootDir,
        mainHookRealPath: resolvedEntries.mainHookScript,
      });
      if (!diskRes.ok) {
        return { ok: false, reason: diskRes.reason, errors: [`rendererBundle: ${diskRes.reason}`] };
      }
      resolvedEntries.rendererBundleRoot = diskRes.rendererBundleRoot;
      resolvedEntries.rendererBundleEntry = diskRes.rendererBundleEntry;
      resolvedEntries.rendererBundleEntryKey = diskRes.rendererBundleEntryKey;
    }
  }

  return { ok: true, resolvedEntries };
}

async function resolveConfinedRendererBundleOnDiskAsync(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath }) {
  if (
    typeof io.existsAsync !== 'function' ||
    typeof io.isDirectoryAsync !== 'function' ||
    typeof io.isFileAsync !== 'function' ||
    typeof io.realpathAsync !== 'function'
  ) {
    return resolveConfinedRendererBundleOnDisk(io, pluginDir, staticSpec, { pluginsRootDir, mainHookRealPath });
  }
  const baseCheck = precheckBundleRootConfinement(io, pluginDir, pluginsRootDir);
  if (!baseCheck.ok) return baseCheck;
  const { resolvedBase } = baseCheck;
  if (await checkAncestorSymlinksWithPortAsync(io, resolvedBase, staticSpec.rootSegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const bundleRootCand = io.resolve(resolvedBase, ...staticSpec.rootSegments);
  if (!(await io.existsAsync(bundleRootCand)) || !(await io.isDirectoryAsync(bundleRootCand))) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND };
  }
  if (await checkAncestorSymlinksWithPortAsync(io, bundleRootCand, staticSpec.entrySegments)) {
    return { ok: false, reason: 'ERR_BUNDLE_SYMLINK_ESCAPE' };
  }
  const entryCand = io.resolve(bundleRootCand, ...staticSpec.entrySegments);
  if (!(await io.existsAsync(entryCand)) || !(await io.isFileAsync(entryCand))) {
    return { ok: false, reason: CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND };
  }
  try {
    const realBase = await io.realpathAsync(resolvedBase);
    const realRoot = pluginsRootDir ? await io.realpathAsync(io.resolve(pluginsRootDir)) : null;
    const realBundleRoot = await io.realpathAsync(bundleRootCand);
    const realEntry = await io.realpathAsync(entryCand);
    return checkRealBundleConfinement(io, realRoot, realBase, realBundleRoot, realEntry, mainHookRealPath, staticSpec);
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

async function resolveManifestEntryPathsAsync(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort }) {
  const mustCheckDisk = Boolean(checkFilesExist && pluginsRootDir);
  if (!mustCheckDisk || !activeFsPort) {
    return resolveManifestEntryPaths(manifest, entry, skippedCapabilities, { pluginsRootDir, checkFilesExist, activeFsPort });
  }
  const pluginDir = computePluginDirectory(manifest.pluginId, pluginsRootDir, activeFsPort);
  const resolvedEntries = {
    pluginRootDir: activeFsPort.resolve(pluginDir),
    rendererBundleRoot: null,
    rendererBundleEntry: null,
    rendererBundleEntryKey: null,
    mainHookScript: null,
  };

  if (entry.mainHookScript) {
    if (!skippedCapabilities.includes(CAPABILITIES.MAIN_HOOK)) {
      const mhRes = await resolveConfinedScriptPathAsync(entry.mainHookScript, pluginDir, {
        pluginsRootDir,
        checkExists: true,
        fsPort: activeFsPort,
      });
      if (!mhRes.ok) return { ok: false, reason: mhRes.reason, errors: [`mainHookScript: ${mhRes.reason}`] };
      resolvedEntries.mainHookScript = mhRes.resolvedPath;
    } else {
      const mhStatic = resolveConfinedScriptPath(entry.mainHookScript, pluginDir, {
        pluginsRootDir,
        checkExists: false,
        fsPort: activeFsPort,
      });
      if (!mhStatic.ok) return { ok: false, reason: mhStatic.reason, errors: [`mainHookScript: ${mhStatic.reason}`] };
    }
  }

  if (entry.rendererBundle) {
    const staticSpec = validateRendererBundleStaticSpec(entry.rendererBundle, entry.mainHookScript);
    if (!staticSpec.ok) {
      return { ok: false, reason: staticSpec.reason, errors: [`rendererBundle: ${staticSpec.reason}`] };
    }
    if (!skippedCapabilities.includes(CAPABILITIES.RENDERER)) {
      const io = assertFileSystemPort(activeFsPort);
      const diskRes = await resolveConfinedRendererBundleOnDiskAsync(io, pluginDir, staticSpec, {
        pluginsRootDir,
        mainHookRealPath: resolvedEntries.mainHookScript,
      });
      if (!diskRes.ok) {
        return { ok: false, reason: diskRes.reason, errors: [`rendererBundle: ${diskRes.reason}`] };
      }
      resolvedEntries.rendererBundleRoot = diskRes.rendererBundleRoot;
      resolvedEntries.rendererBundleEntry = diskRes.rendererBundleEntry;
      resolvedEntries.rendererBundleEntryKey = diskRes.rendererBundleEntryKey;
    }
  }

  return { ok: true, resolvedEntries };
}

function validateManifestEnvelope(manifest, validateV4, hostVersion) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'INVALID_MANIFEST_OBJECT', errors: ['Manifest must be a JSON object'] };
  }
  const preMinVerErr = validateDefensiveMinHostVersionPrecheck(manifest, hostVersion);
  if (preMinVerErr) return preMinVerErr;

  if (manifest.schemaVersion !== 4) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.UNSUPPORTED_MANIFEST_SCHEMA_VERSION,
      errors: [`/schemaVersion must be 4 (got ${String(manifest.schemaVersion)})`],
    };
  }
  if (!validateV4(manifest)) {
    const errors = (validateV4.errors || []).map((e) => `${e.instancePath || '/'} ${e.message}`);
    return { ok: false, reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID, errors };
  }
  const idCheck = validatePluginId(manifest.pluginId);
  if (!idCheck.ok) {
    return { ok: false, reason: idCheck.reason, errors: [`Invalid or forbidden pluginId: ${manifest.pluginId}`] };
  }
  if (manifest.version !== undefined && !parseSemver(manifest.version)) {
    return {
      ok: false,
      reason: CORE_ERROR_CODES.MANIFEST_SCHEMA_INVALID,
      errors: [`Invalid SemVer 2.0.0 version: ${String(manifest.version)}`],
    };
  }
  return null;
}

function validateManifestStaticPhases(manifest, validateV4, opts) {
  const {
    hostProfileId = null,
    hostSurface = null,
    compatibleHostProfiles = null,
    supportedCapabilities = null,
    forbiddenNetHosts = null,
    hostVersion = undefined,
  } = opts;
  const envErr = validateManifestEnvelope(manifest, validateV4, hostVersion);
  if (envErr) return { ok: false, err: envErr };

  const compatErr = validateCompatibilityBlock(manifest.compatibility, {
    hostSurface,
    hostProfileId,
    compatibleHostProfiles,
    hostVersion,
  });
  if (compatErr) return { ok: false, err: compatErr };

  const capRes = validateCapabilitiesAndEntries(manifest, supportedCapabilities);
  if (!capRes.ok) return { ok: false, err: capRes };

  const perms = manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
  const bridgeErr = validateSettingsBridgeDecl(manifest.settingsBridge) || validateConfigBridgeDecl(manifest);
  if (bridgeErr) return { ok: false, err: bridgeErr };

  const slotRes = validateUiSlotsAndDomTransform(manifest, perms);
  if (!slotRes.ok) return { ok: false, err: slotRes };

  const declaredTrust = manifest.trustLevel || null;
  const reqs = getPrivilegedRequirements(manifest);
  const effectiveTrustLevel = declaredTrust || TRUST_LEVELS.RESTRICTED;
  if (effectiveTrustLevel === TRUST_LEVELS.RESTRICTED) {
    const trustErr = validateRestrictedTrustPolicy(capRes.caps, slotRes.hasDocumentTransformSlot, reqs);
    if (trustErr) return { ok: false, err: trustErr };
  }

  const permErr = validateManifestPermissions(manifest, perms, effectiveTrustLevel, forbiddenNetHosts);
  if (permErr) return { ok: false, err: permErr };

  return { ok: true, capRes, slotRes, declaredTrust, reqs, effectiveTrustLevel };
}

function buildValidatedManifestResult(manifest, pre, entryRes) {
  const normalizedManifest = normalizeManifest(manifest);
  return {
    ok: true,
    pluginId: manifest.pluginId,
    sourceSchemaVersion: normalizedManifest.sourceSchemaVersion,
    rendererMode: normalizedManifest.rendererMode,
    loadOrder: normalizedManifest.loadOrder,
    trustLevel: pre.effectiveTrustLevel,
    implicitTrustLevel: !pre.declaredTrust,
    requiresTrustApproval: pre.reqs.requiresTrustApproval,
    privilegedCapabilities: pre.reqs.privilegedCapabilities,
    hasDocumentTransformSlot: pre.slotRes.hasDocumentTransformSlot,
    hasSettingsBridge: pre.reqs.hasSettingsBridge,
    hasConfigBridge: pre.reqs.hasConfigBridge,
    hasSecrets: pre.reqs.hasSecrets,
    skippedCapabilities: pre.capRes.skippedCapabilities,
    resolvedEntries: entryRes.resolvedEntries,
    manifest: normalizedManifest,
    rawManifest: manifest,
  };
}

/**
 * Creates a reusable `AddonManifest.v4` validator bound to optional schema validators and a {@link import('./fs-port').FileSystemPort}.
 *
 * @param {{ validators?: Record<number, Function> | null, fsPort?: import('./fs-port').FileSystemPort | null }} [deps]
 * @returns {{ validate: (manifest: Record<string, unknown>, opts?: Record<string, unknown>) => Record<string, unknown>, validateAsync: (manifest: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<Record<string, unknown>> }}
 */
function createManifestValidator({ validators = null, fsPort = null } = {}) {
  const defaultFsPort = fsPort ? assertFileSystemPort(fsPort) : null;
  const validateV4 = (validators && validators[4]) || defaultValidateV4;

  function validate(manifest, opts = {}) {
    const pre = validateManifestStaticPhases(manifest, validateV4, opts);
    if (!pre.ok) return pre.err;
    const activeFsPort = opts.fsPort ? assertFileSystemPort(opts.fsPort) : defaultFsPort;
    const entryRes = resolveManifestEntryPaths(manifest, pre.capRes.entry, pre.capRes.skippedCapabilities, {
      pluginsRootDir: opts.pluginsRootDir ?? null,
      checkFilesExist: opts.checkFilesExist ?? false,
      activeFsPort,
    });
    if (!entryRes.ok) return entryRes;
    return buildValidatedManifestResult(manifest, pre, entryRes);
  }

  async function validateAsync(manifest, opts = {}) {
    const pre = validateManifestStaticPhases(manifest, validateV4, opts);
    if (!pre.ok) return pre.err;
    const activeFsPort = opts.fsPort ? assertFileSystemPort(opts.fsPort) : defaultFsPort;
    const entryRes = await resolveManifestEntryPathsAsync(manifest, pre.capRes.entry, pre.capRes.skippedCapabilities, {
      pluginsRootDir: opts.pluginsRootDir ?? null,
      checkFilesExist: opts.checkFilesExist ?? false,
      activeFsPort,
    });
    if (!entryRes.ok) return entryRes;
    return buildValidatedManifestResult(manifest, pre, entryRes);
  }

  return Object.freeze({ validate, validateAsync });
}

const defaultValidator = createManifestValidator();

function validateAddonManifest(manifest, opts = {}) {
  return defaultValidator.validate(manifest, opts);
}

async function validateAddonManifestAsync(manifest, opts = {}) {
  return defaultValidator.validateAsync(manifest, opts);
}

const manifestValidatorExports = {
  MANIFEST_SCHEMA_V4,
  isReservedSettingsFileName,
  validatePluginId,
  parseSemver,
  compareSemver,
  resolveConfinedScriptPath,
  resolveConfinedScriptPathAsync,
  validateRendererBundleStaticSpec,
  createManifestValidator,
  validateAddonManifest,
  validateAddonManifestAsync,
};

Object.defineProperty(manifestValidatorExports, 'FORBIDDEN_IDS', {
  enumerable: true,
  get() {
    return new Set(FORBIDDEN_ID_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'RESERVED_SETTINGS_BRIDGE_FILES', {
  enumerable: true,
  get() {
    return new Set(RESERVED_SETTINGS_BRIDGE_FILE_LIST);
  },
});
Object.defineProperty(manifestValidatorExports, 'SETTINGS_FILE_RE', {
  enumerable: true,
  get() {
    return new RegExp(SETTINGS_FILE_RE.source, SETTINGS_FILE_RE.flags);
  },
});
Object.defineProperty(manifestValidatorExports, 'PLUGIN_ID_RE', {
  enumerable: true,
  get() {
    return new RegExp(PLUGIN_ID_RE.source, PLUGIN_ID_RE.flags);
  },
});

module.exports = manifestValidatorExports;
