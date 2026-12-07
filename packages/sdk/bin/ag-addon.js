#!/usr/bin/env node
'use strict';

/**
 * `@extenra/sdk` Developer CLI (`extenra-addon` / `ag-addon init|check|dev|build|pack`).
 * Zero external runtime dependencies: uses Node built-ins + host manifest validator / acorn when present,
 * and falls back to the bundled zero-dependency ES2023+ ESTree parser feeding the exact same semantic analyzer.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Lazy-load parser and static analyzer only after checkSdkNodeVersion() passes so Node < 24
// fails fast with ERR_UNSUPPORTED_NODE_VERSION before loading large ES2023+/Node 24 modules.
function loadFallbackParser() {
  return require('../src/js-fallback-parser').parseJsFallbackToEstree;
}

function loadSinkAnalyzer() {
  return require('../src/js-sink-analyzer').analyzeEstreeProgram;
}

const WIN_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const RAW_UNC_OR_EXTENDED_PREFIX_RE = /^(?:\\\\|\/\/|\\\/|\/\\|\\\?)/;
const DRIVE_RELATIVE_RE = /^[a-zA-Z]:(?![\\/])/;

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

const MIN_SDK_NODE_MAJOR = 24;
const STRICT_SDK_NODE_SEMVER_RE = /^v?(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Validates that the active Node.js runtime meets the `@extenra/sdk` minimum version (`>= 24.0.0`).
 * Rejects trailing garbage or unsafe integer majors fail-closed.
 *
 * @param {string} [versionStr=process.versions.node]
 * @returns {{ ok: boolean, major: number | null, version: string, minMajor: number, error: string | null }}
 */
function checkSdkNodeVersion(versionStr = process.versions.node) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const match = STRICT_SDK_NODE_SEMVER_RE.exec(normalized);
  const parsed = match ? Number.parseInt(match[1], 10) : null;
  const major = parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
  if (major !== null && major >= MIN_SDK_NODE_MAJOR) {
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

/**
 * Computes a lowercase hex SHA-256 digest of a file using Node 24's one-shot `crypto.hash`.
 *
 * @param {string} filePath
 * @returns {string}
 */
function sha256File(filePath) {
  return crypto.hash('sha256', fs.readFileSync(filePath), 'hex');
}

function isInsideDir(parentReal, childPath) {
  const normParent = parentReal.endsWith(path.sep) ? parentReal : parentReal + path.sep;
  if (process.platform === 'win32') {
    return childPath.toLowerCase().startsWith(normParent.toLowerCase());
  }
  return childPath.startsWith(normParent);
}

function isReservedWinEntrySegment(rawSeg) {
  let end = rawSeg.length;
  while (end > 0 && (rawSeg[end - 1] === '.' || rawSeg[end - 1] === ' ')) end -= 1;
  const dotPos = rawSeg.slice(0, end).indexOf('.');
  let baseEnd = dotPos === -1 ? end : dotPos;
  while (baseEnd > 0 && (rawSeg[baseEnd - 1] === '.' || rawSeg[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WIN_RESERVED_ENTRY_BASE_RE.test(rawSeg.slice(0, baseEnd));
}

/**
 * Returns `true` when a raw SDK path contains traversal, null bytes, UNC prefixes, drive-relative paths, or reserved Windows names.
 *
 * @param {string} rawPath
 * @returns {boolean}
 */
function isUnsafeSdkPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) return true;
  const trimmed = rawPath.trim();
  if (RAW_UNC_OR_EXTENDED_PREFIX_RE.test(trimmed) || path.win32.normalize(trimmed).startsWith('\\\\')) return true;
  if (DRIVE_RELATIVE_RE.test(trimmed)) return true;
  const colonStart = /^[a-zA-Z]:[\\/]/.test(trimmed) ? 2 : 0;
  if (trimmed.indexOf(':', colonStart) !== -1) return true;
  const segments = trimmed.split(/[\\/]+/);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || (i === 0 && /^[a-zA-Z]:$/.test(seg))) continue;
    if (isReservedWinEntrySegment(seg)) return true;
  }
  return false;
}

function hasUnsafeSdkAncestorDirectory(resolvedPath) {
  let cur = path.dirname(resolvedPath);
  let prev = null;
  while (cur && cur !== prev) {
    const st = lstatOrNull(cur);
    if (st && (st.isSymbolicLink() || !st.isDirectory())) return true;
    prev = cur;
    cur = path.dirname(cur);
  }
  return false;
}

function inspectSafeRootDir(rootDir, label) {
  if (isUnsafeSdkPath(rootDir)) {
    return { ok: false, error: `Forbidden unsafe root directory for ${label}` };
  }
  const resolvedRoot = path.resolve(rootDir.trim());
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
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    return { ok: false, error: `Invalid ${label} path: empty` };
  }
  const rel = rawRelPath.trim();
  if (rel.includes('\0') || rel.includes(':') || rel.includes('\\') || path.isAbsolute(rel)) {
    return { ok: false, error: `Forbidden ${label} path (must be relative POSIX path inside addon root): ${rel}` };
  }
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || isReservedWinEntrySegment(seg))) {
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
  if (isLast && !expectDir && !st.isFile()) {
    return { ok: false, error: `Non-regular file entry forbidden in ${label} path: ${rel}` };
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
 * @param {{ mustExist?: boolean, label?: string }} [options]
 * @returns {{ ok: boolean, resolvedPath?: string, normalizedRel?: string, error?: string }}
 */
function resolveContainedRelativePath(rootDir, rawRelPath, { mustExist = true, label = 'entry' } = {}) {
  const segCheck = validateRelativePosixSegments(rawRelPath, label);
  if (!segCheck.ok) return segCheck;
  const rootInfo = inspectSafeRootDir(rootDir, label);
  if (!rootInfo.ok) return rootInfo;
  let walked;
  try {
    walked = walkContainedSegments(rootInfo.rootReal, segCheck.segments, segCheck.rel, label);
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
  const candidates = ['acorn', path.resolve(__dirname, '..', '..', '..', 'node_modules', 'acorn')];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (_err) {
      // fall through
    }
  }
  return null;
}

function scanWithAcornAst(acorn, source) {
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
  } catch (scriptErr) {
    try {
      ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch (_modErr) {
      return { ok: false, violations: [`Syntax error: ${scriptErr.message}`] };
    }
  }
  return loadSinkAnalyzer()(ast);
}

function scanWithFallbackParser(source) {
  let ast;
  try {
    ast = loadFallbackParser()(source);
  } catch (err) {
    return { ok: false, violations: [`Syntax error: ${err && err.message ? err.message : String(err)}`] };
  }
  return loadSinkAnalyzer()(ast);
}

/**
 * Scans JavaScript source for unsafe DOM/code-execution sinks via Acorn or the zero-dependency fallback parser.
 *
 * @param {string} source
 * @param {{ forceFallback?: boolean }} [options]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function scanUnsafeSinksAst(source, { forceFallback = false } = {}) {
  const acorn = forceFallback ? null : tryLoadAcorn();
  return acorn ? scanWithAcornAst(acorn, source) : scanWithFallbackParser(source);
}

/**
 * Scaffolds a new `AddonManifest.v3` plugin project with no-follow directory and file containment checks.
 *
 * @param {string} targetDir
 * @param {string} [pluginId='my-addon']
 * @returns {{ ok: boolean, command: 'init', dir?: string, pluginId?: string, errors?: string[] }}
 */
function cmdInit(targetDir, pluginId = 'my-addon') {
  const rawDir = targetDir || '.';
  if (isUnsafeSdkPath(rawDir)) {
    return { ok: false, command: 'init', errors: ['Forbidden unsafe target directory path'] };
  }
  const dir = path.resolve(rawDir.trim());
  try {
    if (hasUnsafeSdkAncestorDirectory(dir)) {
      return { ok: false, command: 'init', errors: ['Symlink ancestor forbidden for init directory'] };
    }
    const existingStat = lstatOrNull(dir);
    if (existingStat && (existingStat.isSymbolicLink() || !existingStat.isDirectory())) {
      return { ok: false, command: 'init', errors: ['Target init directory must be a non-symlink directory'] };
    }
    if (!existingStat) fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { ok: false, command: 'init', errors: [`Cannot inspect init directory: ${err.message}`] };
  }
  const srcCheck = ensureContainedSubdir(dir, 'src', 'init src');
  if (!srcCheck.ok) return { ok: false, command: 'init', errors: [srcCheck.error] };
  const manifestPathCheck = resolveContainedRelativePath(dir, 'addon-manifest.json', {
    mustExist: false,
    label: 'addon-manifest.json',
  });
  if (!manifestPathCheck.ok) return { ok: false, command: 'init', errors: [manifestPathCheck.error] };
  const entryPathCheck = resolveContainedRelativePath(dir, 'src/index.js', {
    mustExist: false,
    label: 'src/index.js',
  });
  if (!entryPathCheck.ok) return { ok: false, command: 'init', errors: [entryPathCheck.error] };
  const manifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId,
    displayName: pluginId,
    description: 'Antigravity AddonManifest.v3 plugin',
    version: '0.1.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererScript: 'src/index.js',
    },
    permissions: {
      ui: { toasts: true, overlays: true, statusItems: true, settingsPages: true },
      storage: { maxBytes: 65536 },
    },
  };
  fs.writeFileSync(manifestPathCheck.resolvedPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const entryCode = `'use strict';

// AddonManifest.v3 renderer entry receives frozen AddonContextV3 as \`addonHost\`.
(function setup(ctx) {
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
            ctx.ui.showToast({ message: 'Hello from v3 API!', variant: 'success' });
          }
        },
      });
    },
  });
})(addonHost);
`;
  fs.writeFileSync(entryPathCheck.resolvedPath, entryCode, 'utf8');
  return { ok: true, command: 'init', dir, pluginId };
}

function runOptionalWorkspaceSchemaCheck(manifest, errors) {
  try {
    const validatorPath = path.resolve(__dirname, '..', '..', '..', 'src', 'core', 'manifest-validator.js');
    const validatorStat = lstatOrNull(validatorPath);
    if (validatorStat && !validatorStat.isSymbolicLink() && validatorStat.isFile()) {
      const { validateAddonManifest } = require(validatorPath);
      const res = validateAddonManifest(manifest, { checkFilesExist: false, strictTrustPolicy: true });
      if (!res.ok) errors.push(...(res.errors || [res.reason]));
    }
  } catch (_e) {
    // standalone SDK install without parent workspace validator
  }
}

function checkManifestEntries(dir, manifest, errors) {
  const rendererRel = manifest.entry && manifest.entry.rendererScript;
  let rendererSha256 = null;
  if (rendererRel) {
    const pathCheck = resolveContainedRelativePath(dir, rendererRel, { mustExist: true, label: 'rendererScript' });
    if (!pathCheck.ok) {
      errors.push(pathCheck.error);
    } else {
      const astRes = scanUnsafeSinksAst(fs.readFileSync(pathCheck.resolvedPath, 'utf8'));
      if (!astRes.ok) errors.push(`Unsafe DOM/eval sink detected in ${rendererRel}: ${astRes.violations.join('; ')}`);
      rendererSha256 = sha256File(pathCheck.resolvedPath);
    }
  }
  const mainHookRel = manifest.entry && manifest.entry.mainHookScript;
  if (mainHookRel) {
    const hookCheck = resolveContainedRelativePath(dir, mainHookRel, { mustExist: true, label: 'mainHookScript' });
    if (!hookCheck.ok) errors.push(hookCheck.error);
  }
  return rendererSha256;
}

/**
 * Validates an addon project's manifest, confined entry scripts, and static sink compliance.
 *
 * @param {string} targetDir
 * @returns {{ ok: boolean, command: 'check', pluginId?: string | null, schemaVersion?: number | null, rendererSha256?: string | null, errors: string[] }}
 */
function cmdCheck(targetDir) {
  const rawDir = targetDir || '.';
  if (isUnsafeSdkPath(rawDir)) {
    return { ok: false, command: 'check', errors: ['Forbidden unsafe target directory path'] };
  }
  const dir = path.resolve(rawDir.trim());
  const manifestCheck = resolveContainedRelativePath(dir, 'addon-manifest.json', {
    mustExist: true,
    label: 'addon-manifest.json',
  });
  if (!manifestCheck.ok) return { ok: false, command: 'check', errors: [manifestCheck.error] };

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestCheck.resolvedPath, 'utf8'));
  } catch (err) {
    return { ok: false, command: 'check', errors: [`Invalid JSON: ${err.message}`] };
  }

  const errors = [];
  if (manifest.schemaVersion !== 3) errors.push(`Expected schemaVersion: 3 (got ${String(manifest.schemaVersion)})`);
  if (typeof manifest.pluginId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(manifest.pluginId)) {
    errors.push(`Invalid pluginId: ${String(manifest.pluginId)}`);
  }
  runOptionalWorkspaceSchemaCheck(manifest, errors);
  const rendererSha256 = checkManifestEntries(dir, manifest, errors);

  return {
    ok: errors.length === 0,
    command: 'check',
    pluginId: manifest.pluginId || null,
    schemaVersion: manifest.schemaVersion || null,
    rendererSha256,
    errors,
  };
}

function copyRendererToDist(dir, distDir, rendererRel) {
  const srcCheck = resolveContainedRelativePath(dir, rendererRel, { mustExist: true, label: 'rendererScript' });
  const dstCheck = resolveContainedRelativePath(distDir, rendererRel, { mustExist: false, label: 'dist rendererScript' });
  if (!srcCheck.ok || !dstCheck.ok) return { ok: false, error: srcCheck.error || dstCheck.error };
  const relParent = dstCheck.normalizedRel.includes('/')
    ? dstCheck.normalizedRel.slice(0, dstCheck.normalizedRel.lastIndexOf('/'))
    : '';
  if (relParent) {
    const dirCheck = ensureContainedSubdir(distDir, relParent, 'dist rendererScript dir');
    if (!dirCheck.ok) return { ok: false, error: dirCheck.error };
  }
  fs.copyFileSync(srcCheck.resolvedPath, dstCheck.resolvedPath);
  return { ok: true };
}

/**
 * Builds or packs a validated addon project into `<targetDir>/dist` with `SHA256SUMS.txt`.
 *
 * @param {string} targetDir
 * @param {'build' | 'pack'} [mode='build']
 * @returns {{ ok: boolean, command: 'build' | 'pack', distDir?: string, pluginId?: string, rendererSha256?: string | null, errors?: string[] }}
 */
function cmdBuildOrPack(targetDir, mode = 'build') {
  const check = cmdCheck(targetDir);
  if (!check.ok) return { ...check, command: mode };
  const dir = path.resolve((targetDir || '.').trim());
  const manifestCheck = resolveContainedRelativePath(dir, 'addon-manifest.json', {
    mustExist: true,
    label: 'addon-manifest.json',
  });
  if (!manifestCheck.ok) return { ok: false, command: mode, errors: [manifestCheck.error] };

  const distCheck = ensureContainedSubdir(dir, 'dist', 'dist');
  if (!distCheck.ok) return { ok: false, command: mode, errors: [distCheck.error] };
  const distDir = distCheck.resolvedDir;

  const manifest = JSON.parse(fs.readFileSync(manifestCheck.resolvedPath, 'utf8'));
  const rendererRel = manifest.entry && manifest.entry.rendererScript;
  const outManifest = { ...manifest, integrity: { ...(manifest.integrity || {}), rendererSha256: check.rendererSha256 } };
  const outManifestCheck = resolveContainedRelativePath(distDir, 'addon-manifest.json', {
    mustExist: false,
    label: 'dist addon-manifest.json',
  });
  if (!outManifestCheck.ok) return { ok: false, command: mode, errors: [outManifestCheck.error] };
  fs.writeFileSync(outManifestCheck.resolvedPath, JSON.stringify(outManifest, null, 2) + '\n', 'utf8');

  if (rendererRel) {
    const copied = copyRendererToDist(dir, distDir, rendererRel);
    if (!copied.ok) return { ok: false, command: mode, errors: [copied.error] };
  }
  const shaCheck = resolveContainedRelativePath(distDir, 'SHA256SUMS.txt', {
    mustExist: false,
    label: 'dist SHA256SUMS.txt',
  });
  if (!shaCheck.ok) return { ok: false, command: mode, errors: [shaCheck.error] };

  const lines = [];
  if (check.rendererSha256 && rendererRel) lines.push(`${check.rendererSha256}  ${rendererRel}`);
  lines.push(`${sha256File(outManifestCheck.resolvedPath)}  addon-manifest.json`);
  fs.writeFileSync(shaCheck.resolvedPath, lines.join('\n') + '\n', 'utf8');
  return { ok: true, command: mode, distDir, pluginId: manifest.pluginId, rendererSha256: check.rendererSha256 };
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
    return { ok: false, reason: 'ERR_UNSUPPORTED_NODE_VERSION', errors: [nodeCheck.error] };
  }
  const [cmd, ...rest] = argv;
  const positional = rest[0] === '--' ? rest.slice(1) : rest;
  const arg1 = positional[0];
  const arg2 = positional[1];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    return { ok: true, usage: 'ag-addon <init|check|dev|build|pack> [dir] [pluginId]' };
  }
  if (typeof arg1 === 'string' && arg1.startsWith('-')) {
    return { ok: false, errors: [`Unsafe option-like directory argument: ${arg1}`] };
  }
  if (cmd === 'init') return cmdInit(arg1 || '.', arg2 || 'my-addon');
  if (cmd === 'check') return cmdCheck(arg1 || '.');
  if (cmd === 'dev') return { ...cmdCheck(arg1 || '.'), command: 'dev', watchReady: true };
  if (cmd === 'build' || cmd === 'pack') return cmdBuildOrPack(arg1 || '.', cmd);
  return { ok: false, errors: [`Unknown command: ${cmd}`] };
}

if (require.main === module) {
  const res = runSdkCli(process.argv.slice(2));
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  if (!res.ok) process.exitCode = 1;
}

module.exports = {
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  runSdkCli,
};
