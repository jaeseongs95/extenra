'use strict';

/**
 * Thin Entry Shim Builder & Manifest Collector (v5.0.1).
 *
 * - Zero local development repository paths leaked into generated `addon-host-loader.js`.
 * - Zero runtime `require('ajv')`.
 * - Emits a ~60-line CJS shim pointing to the immutable content-addressed `runtime/<buildSha8>/`
 *   bundle staged beside `addon-host-loader.js` (or an explicit `runtimeEntryDir`).
 * - Preserves public helper exports (`isAllowedRendererUrl`, `loadRawManifestsFromDir`,
 *   `collectExecutableAddons`, `serializeSafeInlineJson`, `buildHostLoaderScriptSource`).
 */

const path = require('node:path');
const { planAddonExecution } = require('../../core/lifecycle-coordinator');
const { CONFIG_SCOPE_KINDS, ACCESS_MODES, CONFIG_ACTION_KINDS, PLACEMENT_SIDES, freezeEnum } = require('../../core/domain-enums');
const { HOST_VERSION } = require('../../runtime/shared/constants');
const { serializeSafeInlineJson } = require('../../runtime/shared/safe-json');
const { createNodeFileSystemPort } = require('../node-fs-port');
const { isPluginEnabledInConfig } = require('../config-reader');
const { assertValidElectronHostProfile } = require('./electron-host-profile-port');
const {
  DEFAULT_ALLOWED_PROTOCOLS,
  DEFAULT_ALLOWED_HOSTS,
  isAllowedRendererUrl,
} = require('../../runtime/main/host-origin-resolver');
const { loadRawManifestsFromDir } = require('../manifest-loader');

const SAFE_INSET_SIDES = Object.freeze([
  PLACEMENT_SIDES.TOP,
  PLACEMENT_SIDES.RIGHT,
  PLACEMENT_SIDES.BOTTOM,
  PLACEMENT_SIDES.LEFT,
]);

/**
 * Collects executable addons.
 *
 * @param {Record<string, unknown>} paths
 * @param {{ checkFilesExist?: boolean, hostProfileId?: string | null, hostSurface?: string | null, compatibleHostProfiles?: string[] | null, supportedCapabilities?: string[] | null, forbiddenNetHosts?: string[] | null, hostVersion?: string, fsPort?: Record<string, unknown> | null }} [options]
 * @returns {Record<string, unknown>}
 */
function collectExecutableAddons(
  paths,
  {
    checkFilesExist = true,
    hostProfileId = null,
    hostSurface = null,
    compatibleHostProfiles = undefined,
    supportedCapabilities = undefined,
    forbiddenNetHosts = undefined,
    hostVersion = undefined,
    fsPort = null,
  } = {}
) {
  const activeFsPort = fsPort || createNodeFileSystemPort();
  const rawEntries = loadRawManifestsFromDir(paths.ADDONS_DIR);
  return planAddonExecution(rawEntries, {
    pluginsRootDir: paths.PLUGINS_ROOT_DIR,
    checkFilesExist,
    hostProfileId,
    hostSurface,
    compatibleHostProfiles,
    supportedCapabilities,
    forbiddenNetHosts,
    hostVersion,
    fsPort: activeFsPort,
    isEnabled: (pluginId) => isPluginEnabledInConfig(paths.CONFIG_JSON_PATH, pluginId),
  });
}

function arraysEqualStrings(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

const SHIM_ACTION_KIND_CODES = freezeEnum({
  [CONFIG_ACTION_KINDS.STATE_MAP]: 's',
  [CONFIG_ACTION_KINDS.OAUTH_START]: 'a',
  [CONFIG_ACTION_KINDS.OAUTH_COMPLETE]: 'c',
  [CONFIG_ACTION_KINDS.OAUTH_DISCONNECT]: 'd',
  [CONFIG_ACTION_KINDS.SERVER_REFRESH]: 'r',
});

function compactScopeActionsForShim(actions, baseRpcSpec = null) {
  if (!actions || typeof actions !== 'object' || Array.isArray(actions)) return undefined;
  const baseRpcPath = baseRpcSpec && typeof baseRpcSpec.rpcPath === 'string' ? baseRpcSpec.rpcPath : '';
  const out = {};
  for (const [id, spec] of Object.entries(actions)) {
    if (typeof spec === 'string') {
      out[id] = spec;
      continue;
    }
    if (!spec || typeof spec !== 'object' || typeof spec.kind !== 'string') continue;
    const method = typeof spec.method === 'string' ? spec.method : '';
    if (!method && spec.kind !== CONFIG_ACTION_KINDS.SERVER_REFRESH) continue;
    const prefix = spec.access === ACCESS_MODES.READ_ONLY ? 'ro:' : '';
    const kindCode = SHIM_ACTION_KIND_CODES[spec.kind] || spec.kind;
    if (
      spec.kind === CONFIG_ACTION_KINDS.SERVER_REFRESH &&
      (!method || (baseRpcPath && baseRpcPath.endsWith(`/${method}`)))
    ) {
      out[id] = `${prefix}${kindCode}`;
      continue;
    }
    const suffix = typeof spec.fallback === 'string' && spec.fallback ? `:${spec.fallback}` : '';
    out[id] = `${prefix}${kindCode}:${method}${suffix}`;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function isDefaultScopeDisplayPath(entry) {
  if (typeof entry.displayPath !== 'string' || !entry.displayPath.startsWith('~/')) return false;
  const suffix = entry.displayPath.slice(1);
  if (entry.kind === CONFIG_SCOPE_KINDS.FILE && typeof entry.path === 'string') {
    return entry.path.replace(/\\/g, '/').endsWith(suffix);
  }
  if (
    entry.kind === CONFIG_SCOPE_KINDS.PLUGIN_FILES &&
    typeof entry.rootDir === 'string' &&
    typeof entry.fileName === 'string'
  ) {
    const marker = `/<plugin>/${entry.fileName}`;
    return suffix.endsWith(marker) && entry.rootDir.replace(/\\/g, '/').endsWith(suffix.slice(0, suffix.length - marker.length));
  }
  return false;
}

function compactConfigScopesForShim(scopes) {
  if (!scopes || typeof scopes !== 'object' || Array.isArray(scopes)) return {};
  const out = {};
  for (const [scopeId, raw] of Object.entries(scopes)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = { ...raw };
    if (entry.maxBytes === 262144) delete entry.maxBytes;
    if (entry.maxPlugins === 128) delete entry.maxPlugins;
    if (entry.maxBackups === 10) delete entry.maxBackups;
    if (entry.ancestorSymlinkDepth === 2) delete entry.ancestorSymlinkDepth;
    if (entry.allowRawRecovery === false) delete entry.allowRawRecovery;
    if (isDefaultScopeDisplayPath(entry)) delete entry.displayPath;
    if (entry.scopeActions) {
      const compactActions = compactScopeActionsForShim(entry.scopeActions, entry.postWriteRpc);
      if (compactActions) entry.scopeActions = compactActions;
      else delete entry.scopeActions;
    }
    out[scopeId] = entry;
  }
  return out;
}

function compactUiSurfacesForShim(uiSurfaces, uiAnchors) {
  if (!uiSurfaces || typeof uiSurfaces !== 'object') return {};
  const out = {};
  const anchors = uiAnchors && typeof uiAnchors === 'object' ? uiAnchors : {};
  for (const [id, raw] of Object.entries(uiSurfaces)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = {};
    if (Number.isFinite(raw.priority)) entry.priority = raw.priority;
    const anchorSel = Array.isArray(anchors[id]) ? anchors[id] : null;
    if (Array.isArray(raw.selectors) && raw.selectors.length > 0) {
      if (!anchorSel || JSON.stringify(raw.selectors) !== JSON.stringify(anchorSel)) {
        entry.selectors = raw.selectors;
      }
    }
    if (Array.isArray(raw.excludeLeftSelectors) && raw.excludeLeftSelectors.length > 0) {
      entry.excludeLeftSelectors = raw.excludeLeftSelectors;
    }
    if (Array.isArray(raw.excludeRightSelectors) && raw.excludeRightSelectors.length > 0) {
      entry.excludeRightSelectors = raw.excludeRightSelectors;
    }
    if (Array.isArray(raw.excludeTopSelectors) && raw.excludeTopSelectors.length > 0) {
      entry.excludeTopSelectors = raw.excludeTopSelectors;
    }
    if (Array.isArray(raw.excludeBottomSelectors) && raw.excludeBottomSelectors.length > 0) {
      entry.excludeBottomSelectors = raw.excludeBottomSelectors;
    }
    if (raw.safeInsets && typeof raw.safeInsets === 'object') {
      const insets = {};
      for (const side of SAFE_INSET_SIDES) {
        if (Number.isFinite(raw.safeInsets[side]) && raw.safeInsets[side] > 0) {
          insets[side] = raw.safeInsets[side];
        }
      }
      if (Object.keys(insets).length > 0) entry.safeInsets = insets;
    }
    out[id] = entry;
  }
  return out;
}

const PROTECTED_SHIM_VALUE_KEYS = new Set(['hostVersion', 'buildSha8']);

function isProtectedShimValueAt(text, valueStartIdx) {
  if (valueStartIdx <= 0 || text[valueStartIdx - 1] !== ':') return false;
  const beforeColon = valueStartIdx - 1;
  for (const key of PROTECTED_SHIM_VALUE_KEYS) {
    const quoted = `"${key}"`;
    if (beforeColon >= quoted.length && text.endsWith(quoted, beforeColon)) {
      const prev = beforeColon - quoted.length > 0 ? text[beforeColon - quoted.length - 1] : '';
      if (prev === '{' || prev === ',') return true;
    }
    if (beforeColon >= key.length && text.endsWith(key, beforeColon)) {
      const prev = beforeColon - key.length > 0 ? text[beforeColon - key.length - 1] : '';
      if (prev === '{' || prev === ',') return true;
    }
  }
  return false;
}

function scanStringValueLiterals(text, { skipProtectedKeys = false } = {}) {
  const out = [];
  const tokenRe = /"(?:\\.|[^"\\])*"/g;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    const end = m.index + m[0].length;
    if (text[end] === ':') continue; // Skip object keys
    if (skipProtectedKeys && isProtectedShimValueAt(text, m.index)) continue;
    out.push(m[0]);
  }
  return out;
}

// Token-aware replacement that ONLY replaces JSON string values, NEVER object keys
function replaceStringValueLiterals(text, repMap, { skipProtectedKeys = false } = {}) {
  if (!repMap || repMap.size === 0) return text;
  const tokenRe = /"(?:\\.|[^"\\])*"/g;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    const end = m.index + m[0].length;
    if (text[end] === ':') continue; // Never mutate object keys!
    if (skipProtectedKeys && isProtectedShimValueAt(text, m.index)) continue;
    const rep = repMap.get(m[0]);
    if (rep !== undefined) {
      out += text.slice(lastIdx, m.index) + rep;
      lastIdx = end;
    }
  }
  return lastIdx === 0 ? text : out + text.slice(lastIdx);
}

// Token-aware object-key unquoting for valid JS identifiers (preserves "hostVersion" & legacy regex-matched keys)
const SAFE_JS_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const KEEP_QUOTED_KEYS = new Set([
  'hostVersion',
  '__proto__',
  'settingsUi',
  'uiSurfaces',
  'uiSectionTargets',
  'remoteProfileId',
  'remotePrefsPath',
  'remoteDistDir',
]);

function compactBooleanLiterals(text) {
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < len) {
        if (text[i] === '\\') {
          i += 2;
        } else if (text[i] === ch) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      out += text.slice(start, i);
      continue;
    }
    if (ch === ':') {
      if (text.startsWith(':true', i) && !/[A-Za-z0-9_$]/.test(text[i + 5] || '')) {
        out += ':!0';
        i += 5;
        continue;
      }
      if (text.startsWith(':false', i) && !/[A-Za-z0-9_$]/.test(text[i + 6] || '')) {
        out += ':!1';
        i += 6;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function applyRepMapToTargets(state, repMap) {
  for (let i = 0; i < state.strBindings.length; i += 1) {
    state.strBindings[i] = replaceStringValueLiterals(state.strBindings[i], repMap, { skipProtectedKeys: true });
  }
  for (let i = 0; i < state.arrBindings.length; i += 1) {
    state.arrBindings[i] = replaceStringValueLiterals(state.arrBindings[i], repMap, { skipProtectedKeys: true });
  }
  for (let i = 0; i < state.objBindings.length; i += 1) {
    state.objBindings[i] = replaceStringValueLiterals(state.objBindings[i], repMap, { skipProtectedKeys: true });
  }
  state.expr = replaceStringValueLiterals(state.expr, repMap, { skipProtectedKeys: true });
}

function addSuffixCandidatesForValue(val, sufCounts) {
  const seen = new Set();
  const record = (candidate, minLen) => {
    if (candidate.length >= minLen && !seen.has(candidate)) {
      seen.add(candidate);
      sufCounts.set(candidate, (sufCounts.get(candidate) || 0) + 1);
    }
  };
  for (const delim of ['.', ':', '-', '/', '\\']) {
    let pos = val.indexOf(delim);
    while (pos >= 0) {
      if (pos > 0) record(val.slice(pos), 5);
      record(val.slice(pos + 1), 8);
      pos = val.indexOf(delim, pos + 1);
    }
  }
  for (let ci = 1; ci <= val.length - 6; ci += 1) {
    const prevCode = val.charCodeAt(ci - 1);
    const currCode = val.charCodeAt(ci);
    if (prevCode >= 97 && prevCode <= 122 && currCode >= 65 && currCode <= 90) {
      record(val.slice(ci), 6);
    }
  }
  record(val, 8);
}

const STRICT_HOST_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const STRICT_BUILD_SHA_RE = /^[A-Za-z0-9._-]{1,32}$/;

function tryParseJsonStringLiteral(lit) {
  if (typeof lit !== 'string' || lit.length < 2 || lit[0] !== '"' || lit[lit.length - 1] !== '"') {
    return null;
  }
  try {
    const val = JSON.parse(lit);
    return typeof val === 'string' ? val : null;
  } catch (_parseErr) {
    return null;
  }
}

function collectSuffixCandidates(chunks) {
  const sufCounts = new Map();
  const sufLiterals = new Set();
  for (const chunk of chunks) {
    for (const lit of scanStringValueLiterals(chunk, { skipProtectedKeys: true })) {
      if (lit.length < 8) continue;
      sufLiterals.add(lit);
      const val = tryParseJsonStringLiteral(lit);
      if (val !== null && val.length >= 6) {
        addSuffixCandidatesForValue(val, sufCounts);
      }
    }
  }
  return { sufCounts, sufLiterals };
}

function findBestSuffix(sufCounts, xVar) {
  let bestSfx = null;
  let bestSavings = 0;
  for (const [sfx, count] of sufCounts.entries()) {
    if (count < 2) continue;
    const encBytes = Buffer.byteLength(serializeSafeInlineJson(sfx), 'utf8') - 2;
    const savings = count * (encBytes - (xVar.length + 1)) - (encBytes + xVar.length + 4);
    if (savings > bestSavings) {
      bestSavings = savings;
      bestSfx = sfx;
    }
  }
  return bestSavings >= 1 ? bestSfx : null;
}

function buildSuffixRepMap(sufLiterals, bestSfx, xVar) {
  const sfxRepMap = new Map();
  for (const lit of sufLiterals) {
    const val = tryParseJsonStringLiteral(lit);
    if (val === null || !val.endsWith(bestSfx)) continue;
    if (val.length === bestSfx.length) {
      sfxRepMap.set(lit, xVar);
    } else {
      const head = val.slice(0, val.length - bestSfx.length);
      sfxRepMap.set(lit, `${serializeSafeInlineJson(head)}+${xVar}`);
    }
  }
  return sfxRepMap;
}

// Exclude 'H' and 'R' because the shim wrapper declares `const H=...` and `const R=...`.
const SHORT_SHIM_VARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGIJKLMNOQSTUVWXYZ_';
function createShortVarAllocator() {
  let idx = 0;
  const peek = () => (idx < SHORT_SHIM_VARS.length ? SHORT_SHIM_VARS[idx] : `v${idx - SHORT_SHIM_VARS.length}`);
  const next = () => {
    const v = peek();
    idx += 1;
    return v;
  };
  return { peek, next };
}

function replaceIdentifierOutsideStrings(text, ident, replacement) {
  let out = '';
  let i = 0;
  const len = text.length;
  const isIdentChar = (c) => Boolean(c && /[A-Za-z0-9_$]/.test(c));
  while (i < len) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < len) {
        if (text[i] === '\\') i += 2;
        else if (text[i] === ch) {
          i += 1;
          break;
        } else i += 1;
      }
      out += text.slice(start, i);
      continue;
    }
    if (
      text.startsWith(ident, i) &&
      !isIdentChar(text[i - 1]) &&
      text[i - 1] !== '.' &&
      !isIdentChar(text[i + ident.length]) &&
      text[i + ident.length] !== ':'
    ) {
      out += replacement;
      i += ident.length;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function collapseTrivialAliasBindings(state) {
  for (let i = state.strBindings.length - 1; i >= 0; i -= 1) {
    const aliasMatch = /^([A-Za-z_]\w*)=([A-Za-z_]\w*)$/.exec(state.strBindings[i]);
    if (!aliasMatch) continue;
    const [, aliasVar, targetVar] = aliasMatch;
    state.strBindings.splice(i, 1);
    for (let j = 0; j < state.strBindings.length; j += 1) {
      state.strBindings[j] = replaceIdentifierOutsideStrings(state.strBindings[j], aliasVar, targetVar);
    }
    for (let j = 0; j < state.arrBindings.length; j += 1) {
      state.arrBindings[j] = replaceIdentifierOutsideStrings(state.arrBindings[j], aliasVar, targetVar);
    }
    for (let j = 0; j < state.objBindings.length; j += 1) {
      state.objBindings[j] = replaceIdentifierOutsideStrings(state.objBindings[j], aliasVar, targetVar);
    }
    state.expr = replaceIdentifierOutsideStrings(state.expr, aliasVar, targetVar);
  }
}

function hoistCommonSuffixes(state, vars = createShortVarAllocator()) {
  for (let xPass = 0; xPass < 32; xPass += 1) {
    const xVar = vars.peek();
    const chunks = [...state.strBindings, ...state.arrBindings, ...state.objBindings, state.expr];
    const { sufCounts, sufLiterals } = collectSuffixCandidates(chunks);
    const bestSfx = findBestSuffix(sufCounts, xVar);
    if (!bestSfx) break;
    const sfxRepMap = buildSuffixRepMap(sufLiterals, bestSfx, xVar);
    if (sfxRepMap.size === 0) break;
    vars.next();
    applyRepMapToTargets(state, sfxRepMap);
    state.strBindings.unshift(`${xVar}=${serializeSafeInlineJson(bestSfx)}`);
  }
}

function compactSafeSingleQuotes(text) {
  const tokenRe = /"(?:\\.|[^"\\])*"/g;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    const lit = m[0];
    const end = m.index + lit.length;
    if (text[end] === ':' || !lit.includes('\\"')) continue;
    const inner = lit.slice(1, -1);
    if (inner.includes("'")) continue;
    const unescaped = inner.replace(/\\"/g, '"');
    if (/[\\<>\n\r\u2028\u2029]/.test(unescaped)) continue;
    out += `${text.slice(lastIdx, m.index)}'${unescaped}'`;
    lastIdx = end;
  }
  return lastIdx === 0 ? text : out + text.slice(lastIdx);
}

function unquoteSafeObjectKeys(text) {
  const tokenRe = /"(?:\\.|[^"\\])*"/g;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(text)) !== null) {
    const end = m.index + m[0].length;
    if (text[end] !== ':') continue;
    const prev = m.index > 0 ? text[m.index - 1] : '';
    if (prev !== '{' && prev !== ',') continue;
    const key = m[0].slice(1, -1);
    if (!KEEP_QUOTED_KEYS.has(key) && SAFE_JS_IDENT_RE.test(key)) {
      out += text.slice(lastIdx, m.index) + key;
      lastIdx = end;
    }
  }
  return lastIdx === 0 ? text : out + text.slice(lastIdx);
}

function hoistBaseDirWithSeparator(baseDefs, expr, vars) {
  if (baseDefs.length === 0 || !baseDefs[0].startsWith('_B=')) return expr;
  for (const sepTok of ['\\\\', '/']) {
    const needle = `_B+"${sepTok}`;
    const count = expr.split(needle).length - 1;
    if (count * (1 + sepTok.length) > 8 + sepTok.length) {
      const v = vars.next();
      baseDefs.push(`${v}=_B+"${sepTok}"`);
      return expr.split(`${needle}"`).join(v).split(needle).join(`${v}+"`);
    }
  }
  return expr;
}

function resolveRelativeBaseDirExpr(bestPrefix, loaderDir) {
  if (!loaderDir || typeof loaderDir !== 'string' || typeof bestPrefix !== 'string') return null;
  const resolvedLoader = path.resolve(loaderDir);
  const resolvedPrefix = path.resolve(bestPrefix);
  const rel = path.relative(resolvedLoader, resolvedPrefix);
  let expr = null;
  if (rel === '') {
    expr = '__dirname';
  } else if (/^\.\.(?:[\\/]\.\.){0,2}$/.test(rel) && path.resolve(resolvedLoader, rel) === resolvedPrefix) {
    expr = `require('node:path').resolve(__dirname,${serializeSafeInlineJson(rel.replace(/\\/g, '/'))})`;
  }
  if (!expr) return null;
  const literal = serializeSafeInlineJson(bestPrefix);
  return Buffer.byteLength(expr, 'utf8') < Buffer.byteLength(literal, 'utf8') ? expr : null;
}

function serializeDeduplicatedConfigJs(obj, { loaderDir = null } = {}) {
  const raw = serializeSafeInlineJson(obj);
  const vars = createShortVarAllocator();
  const arrBindings = [];
  const baseDefs = [];
  let expr = raw;

  // 1. Deduplicate repeated non-trivial string-array literals (e.g. selector lists shared across surfaces)
  const counts = new Map();
  const arrRe = /\["(?:\\.|[^"\\]){4,}"(?:,"(?:\\.|[^"\\])+")*]/g;
  let m;
  while ((m = arrRe.exec(raw)) !== null) {
    if (m[0].length >= 28) {
      counts.set(m[0], (counts.get(m[0]) || 0) + 1);
    }
  }
  for (const [literal, count] of counts.entries()) {
    if (count < 2) continue;
    const varName = vars.next();
    arrBindings.push(`${varName}=${literal}`);
    expr = expr.split(literal).join(varName);
  }

  // 1b. Deduplicate repeated surface-chrome trailing fragments (e.g. shared exclude* + safeInsets across uiSurfaces)
  const objBindings = [];
  const chromeRe = /"excludeLeftSelectors":[A-Za-z_]\w*,"excludeRightSelectors":[A-Za-z_]\w*,"excludeBottomSelectors":[A-Za-z_]\w*,"safeInsets":\{"top":\d+}/g;
  const chromeCounts = new Map();
  while ((m = chromeRe.exec(expr)) !== null) {
    chromeCounts.set(m[0], (chromeCounts.get(m[0]) || 0) + 1);
  }
  for (const [frag, count] of chromeCounts.entries()) {
    if (count < 2) continue;
    const varName = vars.next();
    objBindings.push(`${varName}={${frag}}`);
    expr = expr.split(frag).join(`...${varName}`);
  }
  const allowRawFrag = '"allowRawRecovery":true';
  const allowRawCount = expr.split(allowRawFrag).length - 1;
  if (allowRawCount >= 3) {
    const varName = vars.next();
    objBindings.push(`${varName}={${allowRawFrag}}`);
    expr = expr.split(allowRawFrag).join(`...${varName}`);
  }

  // 2. Deduplicate up to 3 shared base directory prefixes repeated across path values (e.g. long Windows/Linux CI paths)
  for (let pass = 0; pass < 3; pass += 1) {
    const varName = pass === 0 ? '_B' : vars.peek();
    const minCount = pass === 0 ? 3 : 2;
    const minSavings = pass === 0 ? 40 : 12;
    const dirPrefixCounts = new Map();
    const matchedStrings = [];
    for (const lit of scanStringValueLiterals(expr, { skipProtectedKeys: true })) {
      if (lit.length < (pass === 0 ? 22 : 9)) continue;
      matchedStrings.push(lit);
      const val = tryParseJsonStringLiteral(lit);
      if (val !== null && (val.includes('\\') || (val.includes('/') && !val.includes('://')))) {
        const sep = val.includes('\\') ? '\\' : '/';
        let cut = val.lastIndexOf(sep);
        let depth = 0;
        const minCut = pass === 0 ? 12 : 6;
        while (cut >= minCut && depth < 3) {
          const dirPrefix = val.slice(0, cut);
          dirPrefixCounts.set(dirPrefix, (dirPrefixCounts.get(dirPrefix) || 0) + 1);
          if (pass > 0 && cut + 1 < val.length) {
            const dirPrefixWithSep = val.slice(0, cut + 1);
            dirPrefixCounts.set(dirPrefixWithSep, (dirPrefixCounts.get(dirPrefixWithSep) || 0) + 1);
          }
          cut = val.lastIndexOf(sep, cut - 1);
          depth += 1;
        }
      }
    }
    let bestPrefix = null;
    let bestSavings = 0;
    let bestRelExpr = null;
    for (const [prefix, count] of dirPrefixCounts.entries()) {
      if (count < minCount) continue;
      const literal = serializeSafeInlineJson(prefix);
      const relExpr = pass === 0 ? resolveRelativeBaseDirExpr(prefix, loaderDir) : null;
      const encBytes = Buffer.byteLength(literal, 'utf8') - 2;
      const defBytes = Buffer.byteLength(relExpr || literal, 'utf8');
      const savings = count * encBytes - (defBytes + 12);
      if (savings > bestSavings) {
        bestSavings = savings;
        bestPrefix = prefix;
        bestRelExpr = relExpr;
      }
    }
    if (!bestPrefix || bestSavings < minSavings) break;
    const uniqueMatches = Array.from(new Set(matchedStrings));
    const repMap = new Map();
    for (const lit of uniqueMatches) {
      const val = tryParseJsonStringLiteral(lit);
      if (val !== null && val.startsWith(bestPrefix)) {
        const rest = val.slice(bestPrefix.length);
        const rep = rest.length === 0 ? varName : `${varName}+${serializeSafeInlineJson(rest)}`;
        repMap.set(lit, rep);
      }
    }
    if (repMap.size < minCount) break;
    if (pass > 0) vars.next();
    expr = replaceStringValueLiterals(expr, repMap, { skipProtectedKeys: true });
    const strippedNonLitExpr = expr.replace(/"(?:\\.|[^"\\])*"/g, '""').split(`_B+${varName}`).join('');
    const strayRefRe = new RegExp(`(?<![A-Za-z0-9_$])${varName}(?![A-Za-z0-9_$])`);
    if (pass > 0 && expr.includes(`_B+${varName}`) && !strayRefRe.test(strippedNonLitExpr)) {
      baseDefs.push(`${varName}=_B+${serializeSafeInlineJson(bestPrefix)}`);
      expr = expr.split(`_B+${varName}`).join(varName);
    } else if (pass === 0) {
      baseDefs.push(`${varName}=${bestRelExpr || serializeSafeInlineJson(bestPrefix)}`);
    } else {
      const passRelExpr = resolveRelativeBaseDirExpr(bestPrefix, loaderDir);
      baseDefs.push(`${varName}=${passRelExpr || serializeSafeInlineJson(bestPrefix)}`);
    }
  }
  expr = hoistBaseDirWithSeparator(baseDefs, expr, vars);

  // 3. Deduplicate repeated non-key string value literals shared across defs & expr (e.g. uiAnchors & uiSurfaces selectors)
  const valCounts = new Map();
  for (const chunk of [...arrBindings, ...objBindings, expr]) {
    for (const lit of scanStringValueLiterals(chunk, { skipProtectedKeys: true })) {
      if (lit.length >= 6) {
        valCounts.set(lit, (valCounts.get(lit) || 0) + 1);
      }
    }
  }
  const strBindings = [];
  const strRepMap = new Map();
  for (const [literal, count] of valCounts.entries()) {
    if (count < 2) continue;
    const varName = vars.peek();
    const bindingOverhead = strBindings.length === 0 ? 8 + varName.length : 2 + varName.length;
    const savings = count * literal.length - (literal.length + bindingOverhead + count * varName.length);
    if (savings < 1) continue;
    vars.next();
    strBindings.push(`${varName}=${literal}`);
    strRepMap.set(literal, varName);
  }
  if (strRepMap.size > 0) {
    for (let i = 0; i < arrBindings.length; i += 1) {
      arrBindings[i] = replaceStringValueLiterals(arrBindings[i], strRepMap, { skipProtectedKeys: true });
    }
    for (let i = 0; i < objBindings.length; i += 1) {
      objBindings[i] = replaceStringValueLiterals(objBindings[i], strRepMap, { skipProtectedKeys: true });
    }
    expr = replaceStringValueLiterals(expr, strRepMap, { skipProtectedKeys: true });
  }

  // 4. Hoist up to 32 high-frequency common string prefixes across remaining non-key string values (keeps thin shim well <4096 B)
  for (let pPass = 0; pPass < 32; pPass += 1) {
    const pVar = vars.peek();
    const prefCounts = new Map();
    const allTargets = [...strBindings, ...arrBindings, ...objBindings, expr];
    const prefLiterals = new Set();
    for (const chunk of allTargets) {
      for (const lit of scanStringValueLiterals(chunk, { skipProtectedKeys: true })) {
        if (lit.length < 9) continue;
        prefLiterals.add(lit);
        const val = tryParseJsonStringLiteral(lit);
        if (val === null || val.length < 7) continue;
        const seenPfx = new Set();
        const recordPrefix = (candidate) => {
          if (!seenPfx.has(candidate)) {
            seenPfx.add(candidate);
            prefCounts.set(candidate, (prefCounts.get(candidate) || 0) + 1);
          }
        };
        for (const delim of ['="', ':', '/', '\\', '-', '.', '"']) {
          let pos = val.indexOf(delim);
          while (pos >= 0) {
            if (delim !== '-' && pos >= 5 && pos < val.length - 2) {
              recordPrefix(val.slice(0, pos));
            }
            if (pos >= 5 && pos + delim.length < val.length - 2) {
              recordPrefix(val.slice(0, pos + delim.length));
            }
            pos = val.indexOf(delim, pos + 1);
          }
        }
        for (let ci = 5; ci < val.length - 2; ci += 1) {
          const prevCode = val.charCodeAt(ci - 1);
          const currCode = val.charCodeAt(ci);
          if (prevCode >= 97 && prevCode <= 122 && currCode >= 65 && currCode <= 90) {
            recordPrefix(val.slice(0, ci));
          }
        }
      }
    }
    let bestValPfx = null;
    let bestValPfxSavings = 0;
    for (const [pfx, count] of prefCounts.entries()) {
      if (count < 2) continue;
      const encBytes = Buffer.byteLength(serializeSafeInlineJson(pfx), 'utf8') - 2;
      const savings = count * (encBytes - (pVar.length + 1)) - (encBytes + pVar.length + 5);
      if (savings > bestValPfxSavings) {
        bestValPfxSavings = savings;
        bestValPfx = pfx;
      }
    }
    if (!bestValPfx || bestValPfxSavings < 5) break;
    const pfxRepMap = new Map();
    for (const lit of prefLiterals) {
      const val = tryParseJsonStringLiteral(lit);
      if (val !== null && val.startsWith(bestValPfx) && val.length > bestValPfx.length) {
        const rest = val.slice(bestValPfx.length);
        pfxRepMap.set(lit, `${pVar}+${serializeSafeInlineJson(rest)}`);
      }
    }
    if (pfxRepMap.size >= 2) {
      vars.next();
      for (let i = 0; i < strBindings.length; i += 1) {
        strBindings[i] = replaceStringValueLiterals(strBindings[i], pfxRepMap, { skipProtectedKeys: true });
      }
      for (let i = 0; i < arrBindings.length; i += 1) {
        arrBindings[i] = replaceStringValueLiterals(arrBindings[i], pfxRepMap, { skipProtectedKeys: true });
      }
      for (let i = 0; i < objBindings.length; i += 1) {
        objBindings[i] = replaceStringValueLiterals(objBindings[i], pfxRepMap, { skipProtectedKeys: true });
      }
      expr = replaceStringValueLiterals(expr, pfxRepMap, { skipProtectedKeys: true });
      strBindings.unshift(`${pVar}=${serializeSafeInlineJson(bestValPfx)}`);
    } else {
      break;
    }
  }

  // 5. Hoist high-frequency common string suffixes across remaining non-key string values
  const suffixState = { strBindings, arrBindings, objBindings, expr };
  hoistCommonSuffixes(suffixState, vars);
  collapseTrivialAliasBindings(suffixState);
  expr = suffixState.expr;

  for (let i = 0; i < strBindings.length; i += 1) {
    strBindings[i] = compactSafeSingleQuotes(strBindings[i]);
  }
  for (let i = 0; i < arrBindings.length; i += 1) {
    arrBindings[i] = compactSafeSingleQuotes(arrBindings[i]);
  }
  for (let i = 0; i < objBindings.length; i += 1) {
    objBindings[i] = compactBooleanLiterals(compactSafeSingleQuotes(unquoteSafeObjectKeys(objBindings[i])));
  }
  expr = compactBooleanLiterals(compactSafeSingleQuotes(unquoteSafeObjectKeys(expr)));

  const defs = [];
  const merged = [...baseDefs, ...strBindings, ...arrBindings, ...objBindings];
  if (merged.length > 0) defs.push(`const ${merged.join(',')};`);

  return { defs, expr };
}

/**
 * Builds host loader script source.
 *
 * @param {Record<string, unknown>} paths
 * @param {Record<string, unknown>} profile
 * @param {{ hostVersion?: string, strictTrustPolicy?: boolean, mainHookTimeoutMs?: number, rendererExecTimeoutMs?: number, runtimeEntryDir?: string | null, buildSha8?: string }} [options]
 * @returns {string}
 */
function buildHostLoaderScriptSource(
  paths,
  profile,
  {
    hostVersion = HOST_VERSION,
    strictTrustPolicy = true,
    mainHookTimeoutMs = 5000,
    rendererExecTimeoutMs = 10000,
    runtimeEntryDir = null,
    buildSha8 = 'dev',
  } = {}
) {
  assertValidElectronHostProfile(profile);
  if (typeof hostVersion !== 'string' || !STRICT_HOST_VERSION_RE.test(hostVersion)) {
    const err = new Error('ERR_INVALID_HOST_VERSION');
    err.code = 'ERR_INVALID_HOST_VERSION';
    throw err;
  }
  if (typeof buildSha8 !== 'string' || !STRICT_BUILD_SHA_RE.test(buildSha8)) {
    const err = new Error('ERR_INVALID_BUILD_SHA8');
    err.code = 'ERR_INVALID_BUILD_SHA8';
    throw err;
  }

  const loaderDir = paths.LOADER_SCRIPT_PATH ? path.dirname(path.resolve(paths.LOADER_SCRIPT_PATH)) : null;
  let relRuntimeDir = null;
  if (runtimeEntryDir && loaderDir) {
    const rel = path.relative(loaderDir, path.resolve(runtimeEntryDir));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      relRuntimeDir = './' + rel.replace(/\\/g, '/');
    }
  }

  const resolvedConfigScopes =
    typeof profile.resolveConfigScopes === 'function' ? profile.resolveConfigScopes(paths) : {};

  const effectiveStrictTrust = strictTrustPolicy !== false;
  const effectiveMainHookTimeout =
    Number.isInteger(mainHookTimeoutMs) && mainHookTimeoutMs >= 100 ? mainHookTimeoutMs : 5000;
  const effectiveRendererTimeout =
    Number.isInteger(rendererExecTimeoutMs) && rendererExecTimeoutMs >= 100 ? rendererExecTimeoutMs : 10000;
  const effectiveWorldId =
    Number.isInteger(profile.isolatedWorldId) && profile.isolatedWorldId > 0 && profile.isolatedWorldId !== 999
      ? profile.isolatedWorldId
      : 998;

  const settingsDataDir =
    paths.HOST_DATA_DIR || loaderDir || (paths.ADDONS_DIR ? path.dirname(path.resolve(paths.ADDONS_DIR)) : null);
  const resolvedTrustPolicyPath =
    paths.TRUST_POLICY_PATH || (loaderDir ? path.join(loaderDir, 'trust-policy.json') : null);
  const isDefaultSibling = (candidate, relName) =>
    Boolean(
      candidate &&
        settingsDataDir &&
        typeof candidate === 'string' &&
        path.resolve(candidate) === path.resolve(settingsDataDir, relName)
    );

  const hostCfg = {
    hostVersion,
    buildSha8,
    ...(!effectiveStrictTrust ? { strictTrustPolicy: false } : {}),
    ...(effectiveMainHookTimeout !== 5000 ? { mainHookTimeoutMs: effectiveMainHookTimeout } : {}),
    ...(effectiveRendererTimeout !== 10000 ? { rendererExecTimeoutMs: effectiveRendererTimeout } : {}),
    ...(effectiveWorldId !== 998 ? { isolatedWorldId: effectiveWorldId } : {}),
    ...(!isDefaultSibling(paths.ADDONS_DIR, 'addons.d') ? { addonsDir: paths.ADDONS_DIR } : {}),
    settingsDataDir,
    pluginsRootDir: paths.PLUGINS_ROOT_DIR,
    configJsonPath: paths.CONFIG_JSON_PATH || null,
    ...(!isDefaultSibling(resolvedTrustPolicyPath, 'trust-policy.json')
      ? { trustPolicyPath: resolvedTrustPolicyPath }
      : {}),
    ...(paths.REMOTE_PREFS_PATH ? { remotePrefsPath: paths.REMOTE_PREFS_PATH } : {}),
    ...(paths.REMOTE_DIST_DIR ? { remoteDistDir: paths.REMOTE_DIST_DIR } : {}),
    configScopes: compactConfigScopesForShim(resolvedConfigScopes),
    profile: {
      id: profile.id,
      ...(Array.isArray(profile.compatibleHostProfiles) ? { compatibleHostProfiles: profile.compatibleHostProfiles } : {}),
      ...(Array.isArray(profile.supportedCapabilities) ? { supportedCapabilities: profile.supportedCapabilities } : {}),
      ...(typeof profile.remoteProfileId === 'string' && profile.remoteProfileId
        ? { remoteProfileId: profile.remoteProfileId }
        : {}),
      ...(Array.isArray(profile.remoteSupportedCapabilities)
        ? { remoteSupportedCapabilities: profile.remoteSupportedCapabilities }
        : {}),
      ...(Array.isArray(profile.remoteAllowedOrigins) && profile.remoteAllowedOrigins.length > 0
        ? { remoteAllowedOrigins: profile.remoteAllowedOrigins }
        : {}),
      patchMarker: profile.patchMarker,
      ...(profile.windowOrigin ? { windowOrigin: profile.windowOrigin } : {}),
      ...(profile.strictWindowOrigin ? { strictWindowOrigin: true } : {}),
      ...(profile.defaultSessionOnly === false ? { defaultSessionOnly: false } : {}),
      ...(Array.isArray(profile.allowedUrlProtocols) && !arraysEqualStrings(profile.allowedUrlProtocols, DEFAULT_ALLOWED_PROTOCOLS)
        ? { allowedUrlProtocols: profile.allowedUrlProtocols }
        : {}),
      ...(Array.isArray(profile.allowedUrlHosts) && !arraysEqualStrings(profile.allowedUrlHosts, DEFAULT_ALLOWED_HOSTS)
        ? { allowedUrlHosts: profile.allowedUrlHosts }
        : {}),
      ...(profile.excludedUrlProtocols ? { excludedUrlProtocols: profile.excludedUrlProtocols } : {}),
      ...(Array.isArray(profile.extraNoTranslateAttributes) && profile.extraNoTranslateAttributes.length > 0
        ? { extraNoTranslateAttributes: profile.extraNoTranslateAttributes }
        : {}),
      uiAnchors: profile.uiAnchors || {},
      ...(profile.uiSurfaces && Object.keys(profile.uiSurfaces).length > 0
        ? { uiSurfaces: compactUiSurfacesForShim(profile.uiSurfaces, profile.uiAnchors) }
        : {}),
      ...(Array.isArray(profile.uiGridMerges) && profile.uiGridMerges.length > 0
        ? { uiGridMerges: profile.uiGridMerges }
        : {}),
      ...(profile.uiSectionTargets && Object.keys(profile.uiSectionTargets).length > 0
        ? { uiSectionTargets: profile.uiSectionTargets }
        : {}),
      ...(profile.settingsUi ? { settingsUi: profile.settingsUi } : {}),
      ...(profile.portalBridge ? { portalBridge: profile.portalBridge } : {}),
      ...(profile.updateSurvival ? { updateSurvival: profile.updateSurvival } : {}),
      ...(Array.isArray(profile.forbiddenNetHosts) && profile.forbiddenNetHosts.length > 0
        ? { forbiddenNetHosts: profile.forbiddenNetHosts }
        : {}),
      ...(profile.namedLoopbackTargets && Object.keys(profile.namedLoopbackTargets).length > 0
        ? { namedLoopbackTargets: profile.namedLoopbackTargets }
        : {}),
    },
  };

  const { defs: cfgDefs, expr: cfgExpr } = serializeDeduplicatedConfigJs(hostCfg, { loaderDir });
  const cfgDecls = cfgDefs.length > 0 ? `${cfgDefs[0].slice(6, -1)},` : '';
  const runtimeLookupExpr = relRuntimeDir
    ? `require('node:path').resolve(__dirname,${serializeSafeInlineJson(relRuntimeDir)})`
    : serializeSafeInlineJson(path.resolve(runtimeEntryDir || path.resolve(__dirname, '..', '..', '..', 'dist', 'runtime')));

  const header = `// Auto-generated thin v${hostVersion} entry shim.\n`;
  const body = `'use strict';const ${cfgDecls}H=${cfgExpr};const RUNTIME_DIR=${runtimeLookupExpr},R=require(RUNTIME_DIR+'/main/init-main.js');module.exports={HOST_CFG:H,RUNTIME_DIR,initMain:(a,d)=>R.initMain(a,H,d),createHostRuntimeController:d=>R.createHostRuntimeController(H,d),getBuildInfo:()=>({hostVersion:H.hostVersion,buildSha8:H.buildSha8,patchMarker:H.profile.patchMarker})};\n`;
  const withHeader = header + body;
  const out = Buffer.byteLength(withHeader, 'utf8') < 4096 ? withHeader : body;
  const outBytes = Buffer.byteLength(out, 'utf8');
  if (outBytes >= 4096) {
    const err = new Error(`ERR_LOADER_SHIM_SIZE_EXCEEDED:${outBytes}`);
    err.code = 'ERR_LOADER_SHIM_SIZE_EXCEEDED';
    throw err;
  }
  return out;
}

module.exports = {
  DEFAULT_ALLOWED_PROTOCOLS,
  DEFAULT_ALLOWED_HOSTS,
  isAllowedRendererUrl,
  serializeSafeInlineJson,
  loadRawManifestsFromDir,
  collectExecutableAddons,
  buildHostLoaderScriptSource,
};
