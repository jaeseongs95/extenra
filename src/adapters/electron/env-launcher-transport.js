'use strict';

/**
 * Internal Unpackaged Electron Dev/CI/Test Boot Strategy: EnvLauncherTransport.
 *
 * STRICT SCOPE: Unpackaged Electron (`node_modules/electron`) CI, test, and dev harnesses ONLY.
 * Packaged Electron apps block `NODE_OPTIONS=--require` inside `NodeBindings::Initialize`.
 *
 * Guarantees:
 * - Always uses `shell: false`.
 * - Formats Windows paths inside double-quoted `NODE_OPTIONS` with forward slashes (`/`) so
 *   Node's C-style escape parser never strips backslashes.
 * - Bootstrap guards `if (process.type !== 'browser') return;` so Renderer/Utility/GPU/Node
 *   children (`ELECTRON_RUN_AS_NODE=1`) never execute main bootstrap.
 * - Quote-aware `NODE_OPTIONS` scrubber strips ONLY its own `--require` flag while preserving
 *   unrelated user flags and paths with spaces.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { sanitizeChildSpawnEnv, isUnsafePlatformPath } = require('../fs-safety');

const SAFE_NODE_OPTION_FLAGS = new Set([
  '--no-deprecation',
  '--trace-warnings',
  '--pending-deprecation',
  '--no-warnings',
  '--enable-source-maps',
  '--throw-deprecation',
  '--trace-deprecation',
  '--no-experimental-fetch',
  '--zero-fill-buffers',
  '--disable-proto=throw',
  '--disable-proto=delete',
]);

const SAFE_NODE_OPTION_VALUE_RE =
  /^--(?:max-old-space-size=\d{1,7}|max-semi-space-size=\d{1,6}|max-http-header-size=\d{1,7}|stack-size=\d{1,6})$/;

const VALUE_TAKING_NODE_OPTIONS = new Set([
  '--require',
  '-r',
  '--import',
  '--loader',
  '--experimental-loader',
  '--env-file',
  '--env-file-if-exists',
  '--conditions',
  '-C',
  '--title',
  '--redirect-warnings',
  '--diagnostic-dir',
  '--report-dir',
  '--report-filename',
  '--v8-pool-size',
  '--openssl-config',
  '--input-type',
  '--allow-fs-read',
  '--allow-fs-write',
  '--experimental-specifier-resolution',
]);

/**
 * Filters `NODE_OPTIONS` down to an allowlist of safe diagnostic/memory flags.
 *
 * @param {string | null | undefined} rawNodeOptions
 * @returns {string}
 */
function filterSafeNodeOptions(rawNodeOptions) {
  const input = String(rawNodeOptions || '').trim();
  if (!input) return '';
  const tokens = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  // Drop malformed unclosed-quote input completely.
  if (quote) return '';

  const safeTokens = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (VALUE_TAKING_NODE_OPTIONS.has(t)) {
      i += 1;
      continue;
    }
    if (SAFE_NODE_OPTION_FLAGS.has(t) || SAFE_NODE_OPTION_VALUE_RE.test(t)) {
      safeTokens.push(t);
    }
  }
  return safeTokens.join(' ');
}

/**
 * Handles scrub own require from node options within env launcher transport.
 *
 * @param {Record<string, unknown>} rawNodeOptions
 * @param {string} targetPath
 * @returns {string}
 */
function scrubOwnRequireFromNodeOptions(rawNodeOptions, targetPath) {
  const input = String(rawNodeOptions || '');
  const tokens = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);

  const stripQuotes = (s) =>
    s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))
      ? s.slice(1, -1)
      : s;
  const isUnsafePathForProbe = (candidate) => {
    if (typeof candidate !== 'string' || !candidate) return true;
    if (/[\x00-\x1f\x7f]/.test(candidate)) return true;
    if (/^(?:\\\\|\/\/|\\\/|\/\\)/.test(candidate)) return true;
    if (/^[A-Za-z]:(?![\\/])/.test(candidate)) return true;
    const norm = path.normalize(candidate);
    if (norm.startsWith('\\\\') || norm.startsWith('//')) return true;
    const segs = candidate.split(/[\\/]+/);
    for (let i = 0; i < segs.length; i += 1) {
      const seg = segs[i];
      if (!seg) continue;
      let segEnd = seg.length;
      while (segEnd > 0 && (seg.charCodeAt(segEnd - 1) === 46 || seg.charCodeAt(segEnd - 1) === 32)) {
        segEnd -= 1;
      }
      const base = seg.slice(0, segEnd).split('.')[0];
      if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$|CLOCK\$)$/i.test(base)) {
        return true;
      }
    }
    return false;
  };
  const probeCaseInsensitive = (target) => {
    if (isUnsafePathForProbe(target)) return false;
    let cur = path.resolve(target);
    if (isUnsafePathForProbe(cur)) return false;
    for (let depth = 0; depth < 16; depth += 1) {
      try {
        const stOrig = fs.lstatSync(cur, { bigint: true });
        const lower = cur.toLowerCase();
        const alt = lower === cur ? cur.toUpperCase() : lower;
        if (alt === cur) return false;
        const stAlt = fs.lstatSync(alt, { bigint: true });
        return stOrig.ino !== 0n && stAlt.ino !== 0n && stOrig.dev === stAlt.dev && stOrig.ino === stAlt.ino;
      } catch (_probeErr) {
        const parent = path.dirname(cur);
        if (!parent || parent === cur) return false;
        cur = parent;
      }
    }
    return false;
  };
  const normalizeForCompare = (p) => {
    const raw = String(p || '');
    if (isUnsafePathForProbe(raw)) {
      return raw.replace(/\\/g, '/').toLowerCase();
    }
    if (/^[A-Za-z]:[\\/]/.test(raw)) {
      return path.win32.normalize(raw).replace(/\\/g, '/').toLowerCase();
    }
    const resolved = path.resolve(raw).replace(/\\/g, '/');
    return probeCaseInsensitive(raw) ? resolved.toLowerCase() : resolved;
  };
  const normTarget = normalizeForCompare(targetPath);
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if ((t === '--require' || t === '-r') && i + 1 < tokens.length) {
      if (normalizeForCompare(stripQuotes(tokens[i + 1])) === normTarget) {
        i++;
        continue;
      }
    } else if (t.startsWith('--require=')) {
      const val = stripQuotes(t.slice('--require='.length));
      if (normalizeForCompare(val) === normTarget) continue;
    }
    out.push(t);
  }
  return out.join(' ');
}

/**
 * Builds node options with require.
 *
 * @param {Record<string, unknown>} existingNodeOptions
 * @param {string} bootstrapFilePath
 * @returns {string}
 */
function buildNodeOptionsWithRequire(existingNodeOptions, bootstrapFilePath) {
  const raw = String(bootstrapFilePath || '');
  if (isUnsafePlatformPath(raw)) {
    throw new Error('ERR_UNSAFE_BOOTSTRAP_PATH');
  }
  const absPath = /^[A-Za-z]:[\\/]/.test(raw) ? path.win32.normalize(raw) : path.resolve(raw);
  if (isUnsafePlatformPath(absPath)) {
    throw new Error('ERR_UNSAFE_BOOTSTRAP_PATH');
  }
  if (/["\r\n\0]/.test(absPath)) {
    throw new Error('ERR_INVALID_BOOTSTRAP_PATH_CHARS');
  }
  const posixQuoted = `"${absPath.replace(/\\/g, '/')}"`;
  const existing = String(existingNodeOptions || '').trim();
  return existing ? `${existing} --require ${posixQuoted}` : `--require ${posixQuoted}`;
}

/**
 * Builds unpackaged bootstrap source.
 *
 * @param {string} loaderScriptPath
 * @returns {string}
 */
function buildUnpackagedBootstrapSource(loaderScriptPath) {
  if (typeof loaderScriptPath !== 'string' || !loaderScriptPath.trim() || isUnsafePlatformPath(loaderScriptPath)) {
    throw new Error('ERR_UNSAFE_LOADER_PATH');
  }
  const absLoader = /^[A-Za-z]:[\\/]/.test(loaderScriptPath)
    ? path.win32.normalize(loaderScriptPath)
    : path.resolve(loaderScriptPath);
  if (isUnsafePlatformPath(absLoader)) {
    throw new Error('ERR_UNSAFE_LOADER_PATH');
  }
  return `'use strict';
if (process.type !== 'browser') return;
const path = require('node:path');
const fs = require('node:fs');
const scrub = ${scrubOwnRequireFromNodeOptions.toString()};
const nextOpts = scrub(process.env.NODE_OPTIONS || '', __filename);
if (nextOpts) process.env.NODE_OPTIONS = nextOpts;
else delete process.env.NODE_OPTIONS;
const SYSTEM_ALIAS_SYMLINK_DIRS = new Set(['/var', '/tmp', '/etc']);
function hasUnsafeAncestor(target) {
  let cur = path.dirname(path.resolve(target));
  for (let i = 0; i < 256; i += 1) {
    if (!cur) return true;
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        if (!SYSTEM_ALIAS_SYMLINK_DIRS.has(cur)) return true;
        try {
          const linkTarget = fs.readlinkSync(cur);
          const resolvedLink = path.resolve(path.dirname(cur), linkTarget);
          if (resolvedLink !== '/private' + cur) return true;
        } catch (_rlErr) {
          return true;
        }
      } else if (!st.isDirectory()) {
        return true;
      }
    } catch (stErr) {
      if (!stErr || stErr.code !== 'ENOENT') return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
  return true;
}
try {
  const electron = require('electron');
  const loaderPath = ${JSON.stringify(absLoader)};
  let loaderStat = null;
  try { loaderStat = fs.lstatSync(loaderPath, { bigint: true }); } catch (stErr) { if (stErr && stErr.code !== 'ENOENT') throw stErr; }
  if (electron && electron.app && loaderStat && !loaderStat.isSymbolicLink() && loaderStat.isFile() && loaderStat.nlink <= 1n && !hasUnsafeAncestor(loaderPath)) {
    require(loaderPath).initMain(electron.app);
  }
} catch (_err) {
  if (process.stderr && process.stderr.writable && !process.stderr.destroyed) {
    process.stderr.write('[addon-host:env-launcher] ' + (_err && _err.message || _err) + '\\n');
  }
}
`;
}

/**
 * Creates and returns a configured env launcher transport instance.
 *
 * @returns {Record<string, unknown>}
 */
function createEnvLauncherTransport() {
  return Object.freeze({
    id: 'env-launcher-unpackaged',
    scrubOwnRequireFromNodeOptions,
    buildNodeOptionsWithRequire,
    buildUnpackagedBootstrapSource,
    launchUnpackaged({ electronExecPath, appArgs = [], bootstrapFilePath, env = process.env, cwd = undefined }) {
      if (typeof electronExecPath !== 'string' || !electronExecPath.trim() || isUnsafePlatformPath(electronExecPath)) {
        throw new Error('ERR_UNSAFE_EXEC_PATH');
      }
      if (cwd !== undefined && cwd !== null && (typeof cwd !== 'string' || isUnsafePlatformPath(cwd))) {
        throw new Error('ERR_UNSAFE_EXEC_PATH');
      }
      const nextEnv = sanitizeChildSpawnEnv(env);
      let existingNodeOptions = '';
      if (env && typeof env === 'object') {
        for (const [k, v] of Object.entries(env)) {
          const upper = k.toUpperCase();
          if (upper === 'NODE_OPTIONS') {
            if (typeof v === 'string' && v.trim()) {
              existingNodeOptions = existingNodeOptions ? `${existingNodeOptions} ${v.trim()}` : v.trim();
            }
          }
        }
      }
      const safeExistingNodeOptions = filterSafeNodeOptions(existingNodeOptions);
      nextEnv.NODE_OPTIONS = buildNodeOptionsWithRequire(safeExistingNodeOptions, bootstrapFilePath);
      return spawn(electronExecPath, appArgs, {
        cwd,
        env: nextEnv,
        shell: false,
        windowsHide: true,
      });
    },
  });
}

module.exports = {
  filterSafeNodeOptions,
  scrubOwnRequireFromNodeOptions,
  buildNodeOptionsWithRequire,
  buildUnpackagedBootstrapSource,
  createEnvLauncherTransport,
};
