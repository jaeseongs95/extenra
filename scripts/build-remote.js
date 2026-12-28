'use strict';

/**
 * Deterministic Remote Web Bundle Builder & Acorn AST Security Verifier (v6.0.0 — AddonManifest.v4 only).
 *
 * Uses ONLY Node built-ins + existing `acorn` + `scripts/build-runtime.js` (ZERO new npm deps):
 * 1. Bundles the shared renderer kernel (`buildRendererKernelBundleSource()`) alongside
 *    the vendor-neutral `src/adapters/remote-web/` browser modules and serialized
 *    `ANTIGRAVITY_REMOTE_WEB_PROFILE`.
 * 2. In `--no-addons` mode (CI / deterministic verification), emits a 0-addon host-only
 *    bundle with zero machine paths and zero personal data.
 * 3. In local packing mode, collects verified `AddonManifest.v4` modular renderer addons via
 *    `collectRemoteWebAddons` (auto-including `antigravity-desktop` renderer addons,
 *    fail-closed skipping `mainHook`, verifying single-snapshot SHA-256 & trust policy) and
 *    embeds each verified `rendererBundle` as a lexically isolated anonymous IIFE argument
 *    (ZERO `eval` or `new Function`).
 * 4. Runs unified sound Acorn AST cross-module sink analysis (`analyzeModuleGraph`)
 *    on every packed third-party addon bundle and full AST + public hygiene verification
 *    across generated bundles.
 * 5. `--check` builds twice into clean `os.tmpdir()` directories to prove byte-exact
 *    reproducibility, runs full AST & hygiene verification, and compares against `dist/remote/`
 *    when committed outputs exist on disk.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const acorn = require('../packages/sdk/dist/acorn.cjs');
const { HOST_VERSION } = require('../src/runtime/shared/constants');

const { buildRendererKernelBundleSource, scanPublicHygiene } = require('./build-runtime');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../packages/sdk/src/js-sink-analyzer');
const { POLICY_VERSION, POLICY_REVISION, buildDiagnosticsFromEntries } = require('../packages/sdk/src/analyzer-policy');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  statNlinkExceedsOne,
} = require('../src/adapters/fs-safety');
const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../src/profiles/antigravity-remote-web');
const { validateAddonManifest } = require('../src/core/manifest-validator');
const { CAPABILITIES, TRUST_LEVELS, SHADOW_MODES, BUILD_MODES } = require('../src/core/domain-enums');
const { loadTrustPolicyFile, readVerifiedRendererBundle } = require('../src/runtime/main/trust-verifier');
const { snapshotRendererBundleInMemory } = require('../src/runtime/shared/renderer-bundle-snapshot');
const {
  GM_SHADOW_PARAMS,
  REMOTE_WRAPPER_PARAMS,
  EMITTER_SURFACES,
  MAX_JSON_MODULE_DEPTH,
  assertJsonDepthBounded,
  emitRegisterModulesFunctionSource,
} = require('../src/runtime/shared/plugin-module-emitter');
const { collectRemoteWebAddons } = require('../src/adapters/remote-web/addon-collector');
const {
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  buildMv3ExtensionManifest,
} = require('../src/adapters/remote-web/extension-manifest');
const { parseSafeJson, serializeSafeInlineJson } = require('../src/runtime/shared/safe-json');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_DIST_REMOTE_DIR = path.join(REPO_ROOT, 'dist', 'remote');

const TRUST_LEVEL = TRUST_LEVELS;
const BUILD_MODE = BUILD_MODES;

const REMOTE_BROWSER_MODULES = Object.freeze([
  './origin-guard.js',
  './trusted-types-guard.js',
  './dom-guard.js',
  './remote-host-transport.js',
  './remote-host-bridge.js',
  './remote-bootstrap.js',
]);

const FORBIDDEN_HTML_SINK_PROPERTIES = new Set([
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'setHTMLUnsafe',
  'srcdoc',
]);
const FORBIDDEN_DOM_PARSER_METHODS = new Set(['createContextualFragment', 'parseFromString', 'parseHTMLUnsafe']);
const FORBIDDEN_CREATE_ELEMENT_TAGS = new Set(['script', 'iframe', 'object', 'embed']);
const FORBIDDEN_WORKER_CONSTRUCTORS = new Set(['Worker', 'SharedWorker']);
const FORBIDDEN_STRING_TIMER_CALLS = new Set(['setTimeout', 'setInterval']);
const FORBIDDEN_DOC_METHODS = new Set(['write', 'writeln']);
const FORBIDDEN_GLOBAL_CALLS = new Set(['eval']);
const USERSCRIPT_HEADER_CONTROL_RE = /[\r\n\0\u2028\u2029\x00-\x1f\x7f]/;

/**
 * Validates that a Userscript metadata header field is a single line with no CR/LF/NUL/control injection.
 *
 * @param {string} rawValue
 * @param {string} fieldName
 * @param {{ maxLen?: number }} [options]
 * @returns {string}
 */
function sanitizeUserscriptHeaderValue(rawValue, fieldName, { maxLen = 256 } = {}) {
  if (typeof rawValue !== 'string') {
    throw new Error(`ERR_UNSAFE_USERSCRIPT_HEADER:${fieldName}`);
  }
  if (USERSCRIPT_HEADER_CONTROL_RE.test(rawValue)) {
    throw new Error(`ERR_UNSAFE_USERSCRIPT_HEADER:${fieldName}`);
  }
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > maxLen) {
    throw new Error(`ERR_UNSAFE_USERSCRIPT_HEADER:${fieldName}`);
  }
  return trimmed;
}

/**
 * Validates a Userscript `@namespace` URI as a single-line HTTP(S) URL without control characters or credentials.
 *
 * @param {string} rawNamespace
 * @returns {string}
 */
function normalizeUserscriptNamespace(rawNamespace) {
  const cleaned = sanitizeUserscriptHeaderValue(rawNamespace, 'namespace', { maxLen: 512 });
  const parsed = URL.parse(cleaned);
  if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) {
    throw new Error(`ERR_INVALID_USERSCRIPT_NAMESPACE:${rawNamespace}`);
  }
  return cleaned;
}

/**
 * Runs the unified sound ESTree sink analyzer on a third-party addon renderer source before bundling.
 *
 * @param {string} source
 * @param {string} [pluginId='addon']
 * @returns {{ ok: boolean, violations: string[] }}
 */
function verifyAddonRendererAst(source, pluginId = 'addon') {
  const code = toLf(source || '');
  let ast;
  try {
    ast = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      locations: true,
    });
  } catch (scriptErr) {
    try {
      ast = acorn.parse(code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
      });
    } catch (_modErr) {
      const violations = [`ADDON_AST_PARSE_ERROR:${pluginId}:${scriptErr && scriptErr.message ? scriptErr.message : String(scriptErr)}`];
      return {
        ok: false,
        violations,
        diagnostics: buildDiagnosticsFromEntries(violations, null),
        policyVersion: POLICY_VERSION,
        policyRevision: POLICY_REVISION,
      };
    }
  }
  return analyzeEstreeProgram(ast);
}

function assertSafeLocalFilePath(rawPath, errorCode) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || isUnsafePlatformPath(rawPath)) {
    throw new Error(`${errorCode}:${String(rawPath || '')}`);
  }
  const resolved = path.resolve(rawPath.trim());
  if (hasUnsafeAncestorDirectory(resolved)) {
    throw new Error(`${errorCode}:SYMLINK_ANCESTOR`);
  }
  return resolved;
}

function toLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function sha256Hex(bufOrStr) {
  return crypto.hash('sha256', bufOrStr, 'hex');
}

function writeFileLf(filePath, content) {
  if (isUnsafePlatformPath(filePath)) {
    throw new Error(`ERR_UNSAFE_OUTPUT_PATH:${String(filePath)}`);
  }
  const resolved = path.resolve(filePath);
  if (hasUnsafeAncestorDirectory(resolved)) {
    throw new Error('ERR_UNSAFE_OUTPUT_PATH:SYMLINK_ANCESTOR');
  }
  const existing = lstatSafeNoFollow(resolved, fs, { bigint: true });
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || statNlinkExceedsOne(existing))) {
    throw new Error('ERR_UNSAFE_OUTPUT_PATH:SYMLINK_OR_HARDLINK');
  }
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const data = toLf(content);
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(resolved)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    const flags = (fs.constants.O_WRONLY || 0) | (fs.constants.O_CREAT || 0) | (fs.constants.O_EXCL || 0);
    const fd = fs.openSync(tmpPath, flags, 0o644);
    try {
      fs.writeFileSync(fd, data, 'utf8');
    } finally {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          process.stderr.write(`[build-remote] cleanup closeSync warning: ${closeErr.message || String(closeErr)}\n`);
        }
      }
    }
    renameWithTransientRetry(tmpPath, resolved);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code !== 'ENOENT') {
        process.stderr.write(`[build-remote] cleanup unlinkSync warning: ${unlinkErr.message || String(unlinkErr)}\n`);
      }
    }
    throw err;
  }
}

function renameWithTransientRetry(tmpPath, resolved) {
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.renameSync(tmpPath, resolved);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || (err.code !== 'EBUSY' && err.code !== 'EPERM' && err.code !== 'EACCES')) {
        throw err;
      }
    }
  }
  if (lastErr) throw lastErr;
}

function syncRemoteDistInPlace(targetDir, fileMap) {
  const safeTargetDir = assertSafeLocalFilePath(targetDir, 'ERR_UNSAFE_OUTPUT_PATH');
  fs.mkdirSync(safeTargetDir, { recursive: true });
  const desiredRelPaths = new Set(Object.keys(fileMap));
  const neededDirs = new Set(['']);
  for (const rel of desiredRelPaths) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      neededDirs.add(parts.slice(0, i).join('/'));
    }
  }

  for (const [rel, content] of Object.entries(fileMap)) {
    const dest = path.join(safeTargetDir, ...rel.split('/'));
    writeFileLf(dest, content);
  }

  function pruneStale(dir, relPrefix) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (readErr) {
      if (readErr && readErr.code === 'ENOENT') return;
      throw readErr;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) {
        throw new Error('ERR_UNSAFE_OUTPUT_PATH:SYMLINK_OR_HARDLINK');
      }
      if (ent.isDirectory()) {
        pruneStale(full, rel);
        if (!neededDirs.has(rel)) {
          try {
            if (fs.readdirSync(full).length === 0) {
              fs.rmdirSync(full);
            }
          } catch (rmdirErr) {
            if (!rmdirErr || rmdirErr.code !== 'ENOENT') throw rmdirErr;
          }
        }
      } else if (!desiredRelPaths.has(rel) && rel !== 'build-manifest.json') {
        const st = lstatSafeNoFollow(full, fs, { bigint: true });
        if (!st) continue;
        if (st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
          throw new Error('ERR_UNSAFE_OUTPUT_PATH:SYMLINK_OR_HARDLINK');
        }
        try {
          fs.unlinkSync(full);
        } catch (unlinkErr) {
          if (!unlinkErr || unlinkErr.code !== 'ENOENT') throw unlinkErr;
        }
      }
    }
  }

  pruneStale(safeTargetDir, '');
}

const DEFAULT_PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');

function readPackageVersion(pkgPath = DEFAULT_PACKAGE_JSON_PATH) {
  if (typeof pkgPath !== 'string' || !pkgPath.trim() || isUnsafePlatformPath(pkgPath)) {
    throw new Error('ERR_UNSAFE_PACKAGE_JSON_PATH');
  }
  const st = lstatSafeNoFollow(pkgPath, fs, { bigint: true });
  if (!st && pkgPath === DEFAULT_PACKAGE_JSON_PATH) {
    return HOST_VERSION;
  }
  if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
    throw new Error('ERR_UNSAFE_PACKAGE_JSON_PATH');
  }
  const readRes = readFileBoundedNoFollowSync(pkgPath, { maxBytes: 1024 * 1024, encoding: 'utf8' });
  if (!readRes.ok || typeof readRes.text !== 'string') {
    throw new Error(`ERR_PACKAGE_JSON_READ_FAILED:${readRes.kind || 'UNREADABLE'}`);
  }
  const pkg = JSON.parse(readRes.text);
  if (!pkg || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error('ERR_INVALID_PACKAGE_VERSION');
  }
  return pkg.version.trim();
}

function serializePackedAddonLiteral(addon, { verifiedRegisterModulesShas = null } = {}) {
  const pluginId = addon && addon.pluginMeta && addon.pluginMeta.pluginId ? addon.pluginMeta.pluginId : 'addon';
  const snapshot = addon && addon.bundleSnapshot ? addon.bundleSnapshot : null;
  if (!snapshot || !snapshot.files || !snapshot.entryKey) {
    throw new Error(`ERR_PACKED_ADDON_BUNDLE_INVALID:${pluginId}:missing-snapshot`);
  }
  const graphRes = analyzeModuleGraph(snapshot.files, snapshot.entryKey, {
    wrapperParams: REMOTE_WRAPPER_PARAMS,
    acorn,
  });
  if (!graphRes.ok) {
    throw new Error(`PACKED_ADDON_AST_VIOLATIONS:${pluginId}:${JSON.stringify(graphRes.violations)}`);
  }
  const registerModulesSrc = emitRegisterModulesFunctionSource(snapshot, {
    surface: EMITTER_SURFACES.REMOTE,
  });
  if (verifiedRegisterModulesShas instanceof Set) {
    verifiedRegisterModulesShas.add(sha256Hex(toLf(registerModulesSrc)));
  }
  const metaJson = serializeSafeInlineJson(addon.pluginMeta);
  const settingsSpecJson = serializeSafeInlineJson(addon.settingsSpec || null);
  const initSnapJson = serializeSafeInlineJson(addon.initialSettingsSnapshot || null);
  const shaJson = serializeSafeInlineJson(addon.rendererBundleSha256 || snapshot.bundleSha256 || null);
  const entryKeyJson = serializeSafeInlineJson(addon.entryKey || snapshot.entryKey);
  return `{
    pluginMeta: ${metaJson},
    settingsSpec: ${settingsSpecJson},
    initialSettingsSnapshot: ${initSnapJson},
    rendererBundleSha256: ${shaJson},
    entryKey: ${entryKeyJson},
    registerModules: ${registerModulesSrc}
  }`;
}

function buildRemoteRuntimeBundleSource({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  packedAddons = [],
  drawerShadowMode = SHADOW_MODES.CLOSED,
  allowLoopbackHttp = false,
  verifiedRegisterModulesShas = null,
} = {}) {
  const browserProfile = toBrowserRemoteWebProfile(profile);
  const kernelSrc = toLf(buildRendererKernelBundleSource({ includeHostSettingsUi: false }));
  const remoteAdapterDir = path.join(REPO_ROOT, 'src', 'adapters', 'remote-web');
  const coreDir = path.join(REPO_ROOT, 'src', 'core');
  const domainEnumsAbs = path.join(coreDir, 'domain-enums.js');
  const diagAllowlistAbs = path.join(coreDir, 'diagnostic-code-allowlist.js');
  const netPolicyAbs = path.join(coreDir, 'net-policy.js');
  const secretsPolicyAbs = path.join(coreDir, 'secrets-policy.js');
  const diagnosticNormalizerAbs = path.join(coreDir, 'diagnostic-normalizer.js');
  const textRedactorAbs = path.join(coreDir, 'text-redactor.js');
  const primordialsAbs = path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'primordials.js');
  const promiseSafeAbs = path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'promise-safe.js');

  const moduleEntries = [
    `  ${JSON.stringify('../../core/domain-enums.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(domainEnumsAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('../../core/diagnostic-code-allowlist.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(diagAllowlistAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('./domain-enums.js')}: function(module, exports, require) {\n    module.exports = require('../../core/domain-enums.js');\n  }`,
    `  ${JSON.stringify('./diagnostic-code-allowlist.js')}: function(module, exports, require) {\n    module.exports = require('../../core/diagnostic-code-allowlist.js');\n  }`,
    `  ${JSON.stringify('../../core/net-policy.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(netPolicyAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('../../core/secrets-policy.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(secretsPolicyAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('../../core/diagnostic-normalizer.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(diagnosticNormalizerAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('../../core/text-redactor.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(textRedactorAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('../../runtime/renderer/primordials.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(primordialsAbs, 'utf8'))}\n  }`,
    `  ${JSON.stringify('./primordials.js')}: function(module, exports, require) {\n    module.exports = require('../../runtime/renderer/primordials.js');\n  }`,
    `  ${JSON.stringify('../../runtime/renderer/promise-safe.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(promiseSafeAbs, 'utf8'))}\n  }`,
    ...REMOTE_BROWSER_MODULES.map((relId) => {
      const abs = path.join(remoteAdapterDir, relId.slice(2));
      const src = toLf(fs.readFileSync(abs, 'utf8'));
      return `  ${JSON.stringify(relId)}: function(module, exports, require) {\n${src}\n  }`;
    }),
  ];

  const addonLiterals = (packedAddons || []).map((addon) =>
    serializePackedAddonLiteral(addon, { verifiedRegisterModulesShas })
  );

  return `'use strict';
// Auto-generated Remote Web Addon Host Runtime Bundle (zero external dependencies, zero HTML sinks).
(function(root, __packedAddons) {
  // Capture GM_* APIs into private closure bindings before any addon executes,
  // then mask them on globalThis/window and prototype chains to prevent ambient token access.
  const __gmMaskResult = (function captureAndMaskGm(g) {
    const _hasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
    const _getProto = Object.getPrototypeOf;
    const _defineProp = Object.defineProperty;
    const _getOwnDesc = Object.getOwnPropertyDescriptor;
    const _freeze = Object.freeze;
    const _create = Object.create;
    const _str = String;
    const bag = _create(null);
    const maskFailures = [];
    const probeDiagnostics = [];
    const names = ${JSON.stringify(GM_SHADOW_PARAMS)};
    const recordDiag = function(stage, key, err) {
      probeDiagnostics.push(stage + ':' + key + ':' + (err && err.message ? err.message : _str(err)));
    };
    const readLexical = function(name) {
      if (name === 'GM') return typeof GM !== 'undefined' ? GM : undefined;
      if (name === 'GM_xmlhttpRequest') return typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest : undefined;
      if (name === 'GM_getValue') return typeof GM_getValue === 'function' ? GM_getValue : undefined;
      if (name === 'GM_setValue') return typeof GM_setValue === 'function' ? GM_setValue : undefined;
      if (name === 'GM_deleteValue') return typeof GM_deleteValue === 'function' ? GM_deleteValue : undefined;
      return undefined;
    };
    const targets = [];
    const addChain = (obj) => {
      let cur = obj;
      let depth = 0;
      while (cur && typeof cur === 'object' && cur !== Object.prototype && depth < 12) {
        if (targets.indexOf(cur) === -1) targets.push(cur);
        try {
          cur = _getProto(cur);
        } catch (protoErr) {
          recordDiag('proto', 'chain', protoErr);
          break;
        }
        depth += 1;
      }
    };
    addChain(g);
    try {
      if (g && g.window && typeof g.window === 'object' && g.window !== g) addChain(g.window);
    } catch (winErr) {
      recordDiag('window_probe', 'window', winErr);
    }
    for (let i = 0; i < names.length; i += 1) {
      const k = names[i];
      let val = undefined;
      try {
        val = readLexical(k);
      } catch (lexErr) {
        recordDiag('lexical_read', k, lexErr);
      }
      if (val === undefined && g && typeof g === 'object') {
        try {
          val = g[k];
        } catch (propErr) {
          recordDiag('global_read', k, propErr);
        }
      }
      if (val !== undefined) bag[k] = val;
      for (let t = 0; t < targets.length; t += 1) {
        const tgt = targets[t];
        let maskErrDetail = null;
        try {
          const isPrimary = tgt === g || (g && tgt === g.window);
          if (isPrimary || _hasOwn(tgt, k)) {
            try {
              _defineProp(tgt, k, { value: undefined, writable: false, configurable: false, enumerable: false });
            } catch (defErr) {
              maskErrDetail = defErr && defErr.message ? defErr.message : _str(defErr);
              try {
                delete tgt[k];
              } catch (delErr) {
                maskErrDetail = maskErrDetail + ';del:' + (delErr && delErr.message ? delErr.message : _str(delErr));
              }
              try {
                tgt[k] = undefined;
              } catch (setErr) {
                maskErrDetail = maskErrDetail + ';set:' + (setErr && setErr.message ? setErr.message : _str(setErr));
              }
            }
            let residualExposed = false;
            try {
              const ownDesc = _getOwnDesc(tgt, k);
              if (ownDesc) {
                residualExposed = Boolean(ownDesc.get || ownDesc.value !== undefined);
              } else if (isPrimary) {
                residualExposed = tgt[k] !== undefined;
              }
            } catch (chkErr) {
              residualExposed = true;
              maskErrDetail = (maskErrDetail ? maskErrDetail + ';' : '') + 'verify:' + (chkErr && chkErr.message ? chkErr.message : _str(chkErr));
            }
            if (residualExposed) {
              maskFailures.push(_freeze({ key: k, reason: 'ERR_GM_MASK_FAILED', detail: maskErrDetail || 'residual_non_undefined' }));
            }
          }
        } catch (inErr) {
          const detail = inErr && inErr.message ? inErr.message : _str(inErr);
          recordDiag('mask_target', k, inErr);
          maskFailures.push(_freeze({ key: k, reason: 'ERR_GM_MASK_FAILED', detail }));
        }
      }
    }
    return _freeze({
      bag: _freeze(bag),
      maskFailures: _freeze(maskFailures),
      probeDiagnostics: _freeze(probeDiagnostics),
    });
  })(root);
  const __capturedGm = __gmMaskResult.bag;
  const __gmMaskFailures = __gmMaskResult.maskFailures;

${kernelSrc}

  const _Error = Error;
  const _Boolean = Boolean;
  const _ArrayIsArray = Array.isArray;
  const _ObjectCreate = Object.create;
  const _ObjectFreeze = Object.freeze;
  const _ObjectDefineProperty = Object.defineProperty;
  const _StrEndsWith = Function.prototype.call.bind(String.prototype.endsWith);

  const __remoteMods = {
${moduleEntries.join(',\n')}
  };
  const __remoteCache = _ObjectCreate(null);
  function __remoteReq(id) {
    const key = _StrEndsWith(id, '.js') ? id : id + '.js';
    if (__remoteCache[key]) return __remoteCache[key].exports;
    const fn = __remoteMods[key];
    if (!fn) throw new _Error('ERR_REMOTE_BUNDLE_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __remoteCache[key] = mod;
    fn(mod, mod.exports, __remoteReq);
    return mod.exports;
  }

  const REMOTE_WEB_PROFILE = _ObjectFreeze(${serializeSafeInlineJson(browserProfile)});

  const promiseSafeMod = __remoteReq('../../runtime/renderer/promise-safe.js');
  const bootstrapMod = __remoteReq('./remote-bootstrap.js');
  const originMod = __remoteReq('./origin-guard.js');
  const ttMod = __remoteReq('./trusted-types-guard.js');
  const transportMod = __remoteReq('./remote-host-transport.js');
  const bridgeMod = __remoteReq('./remote-host-bridge.js');

  const DEFAULT_DRAWER_SHADOW_MODE = ${JSON.stringify(drawerShadowMode === SHADOW_MODES.OPEN ? SHADOW_MODES.OPEN : SHADOW_MODES.CLOSED)};
  const DEFAULT_ALLOW_LOOPBACK_HTTP = ${JSON.stringify(Boolean(allowLoopbackHttp))};

  function bootRemoteWebHost(overrides) {
    if (__gmMaskFailures.length > 0) {
      return promiseSafeMod.makeResolvedPromise({
        ok: false,
        reason: 'ERR_GM_MASK_FAILED',
        failedKeys: __gmMaskFailures,
      });
    }
    const opts = overrides && typeof overrides === 'object' ? overrides : {};
    return bootstrapMod.bootRemoteWebHost({
      profile: opts.profile || REMOTE_WEB_PROFILE,
      packedAddons: _ArrayIsArray(opts.packedAddons) ? opts.packedAddons : __packedAddons,
      doc: opts.doc,
      win: opts.win,
      kernel: opts.kernel,
      docGenId: opts.docGenId,
      storage: opts.storage,
      remoteTransport: opts.remoteTransport,
      capturedGm: opts.capturedGm || __capturedGm,
      configScopeSnapshots: opts.configScopeSnapshots,
      allowedOrigins: opts.allowedOrigins,
      allowLoopbackHttp: opts.allowLoopbackHttp !== undefined ? opts.allowLoopbackHttp : DEFAULT_ALLOW_LOOPBACK_HTTP,
      mountDrawer: opts.mountDrawer,
      drawerShadowMode: opts.drawerShadowMode || DEFAULT_DRAWER_SHADOW_MODE,
      mountFallbackDock: opts.mountFallbackDock,
    });
  }

  // Public browser facade never accepts untrusted overrides or exposes the privileged controller handle,
  // and is sealed to a single boot execution per runtime instance.
  let __publicBootPromise = null;
  let __publicBootDone = false;
  function bootPublicRemoteWebHost() {
    if (__gmMaskFailures.length > 0) {
      return promiseSafeMod.makeResolvedPromise({
        ok: false,
        alreadyBooted: false,
        crossWorld: false,
        reason: 'ERR_GM_MASK_FAILED',
        error: 'Ambient GM masking failed closed',
        failedKeys: __gmMaskFailures,
        profileId: REMOTE_WEB_PROFILE.id,
        controller: null,
      });
    }
    if (__publicBootDone) {
      return promiseSafeMod.makeResolvedPromise({ ok: true, alreadyBooted: true, controller: null });
    }
    if (__publicBootPromise) {
      return promiseSafeMod.safeResolveAndThen(__publicBootPromise, function () {
        return { ok: true, alreadyBooted: true, controller: null };
      });
    }
    const p = promiseSafeMod.invokePromiseSafe(
      function () {
        return bootstrapMod.bootRemoteWebHost({
          profile: REMOTE_WEB_PROFILE,
          packedAddons: __packedAddons,
          doc: root && root.document ? root.document : undefined,
          win: root,
          docGenId: 1,
          capturedGm: __capturedGm,
          allowLoopbackHttp: DEFAULT_ALLOW_LOOPBACK_HTTP,
          drawerShadowMode: DEFAULT_DRAWER_SHADOW_MODE,
        });
      },
      function (res) {
        if (res && res.ok) {
          __publicBootDone = true;
        } else {
          __publicBootPromise = null;
        }
        return {
          ok: _Boolean(res && res.ok),
          alreadyBooted: _Boolean(res && res.alreadyBooted),
          crossWorld: _Boolean(res && res.crossWorld),
          reason: (res && res.reason) || null,
          error: (res && res.error) || null,
          profileId: REMOTE_WEB_PROFILE.id,
          controller: null,
        };
      },
      function (err) {
        __publicBootPromise = null;
        throw err;
      }
    );
    __publicBootPromise = p;
    return p;
  }

  function registerAddon(descriptor, opts) {
    if (__gmMaskFailures.length > 0) {
      return {
        ok: false,
        queued: false,
        mounted: false,
        reason: 'ERR_GM_MASK_FAILED',
        failedKeys: __gmMaskFailures,
      };
    }
    return bootstrapMod.registerAddon(descriptor, opts);
  }

  function getRegisteredAddons(win) {
    return bootstrapMod.getRegisteredAddons(win);
  }

  function getGmMaskStatus() {
    return _ObjectFreeze({
      ok: __gmMaskFailures.length === 0,
      failedKeys: __gmMaskFailures,
    });
  }

  const exported = _ObjectFreeze({
    REMOTE_WEB_PROFILE,
    PACKED_ADDONS: __packedAddons,
    bootRemoteWebHost,
    registerAddon,
    getRegisteredAddons,
    getGmMaskStatus,
    originGuard: originMod,
    trustedTypesGuard: ttMod,
    remoteHostTransport: transportMod,
    remoteHostBridge: bridgeMod,
  });

  const publicFacade = _ObjectFreeze({
    REMOTE_WEB_PROFILE,
    bootRemoteWebHost: bootPublicRemoteWebHost,
    registerAddon,
    getRegisteredAddons,
    getGmMaskStatus,
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else if (root && typeof root === 'object') {
    const facadeDesc = _ObjectCreate(null);
    facadeDesc.value = publicFacade;
    facadeDesc.writable = false;
    facadeDesc.configurable = false;
    facadeDesc.enumerable = false;
    _ObjectDefineProperty(root, '__addonHostRemoteRuntime', facadeDesc);
  }
})(
  typeof globalThis !== 'undefined' ? globalThis : this,
  Object.freeze([
${addonLiterals.join(',\n')}
  ])
);
`;
}

function buildAutoBootSnippet() {
  return `
(function() {
  'use strict';
  if (typeof globalThis !== 'undefined' && globalThis.__addonHostRemoteRuntime) {
    Promise.resolve(globalThis.__addonHostRemoteRuntime.bootRemoteWebHost())
      .then(function(res) {
        if (res && res.ok === false && typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[addon-host-remote] boot skipped:', res.reason || 'UNKNOWN', res.error || '');
        }
      })
      .catch(function(err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[addon-host-remote] boot failed:', err && err.message ? err.message : String(err));
        }
      });
  }
})();
`;
}

function stripTrailingSlashes(str) {
  let end = str.length;
  while (end > 0 && str.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === str.length ? str : str.slice(0, end);
}

const RAW_URL_CTRL_RE = /[\x00-\x1f\x7f]/;

function normalizeUpdateBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  if (RAW_URL_CTRL_RE.test(rawUrl)) {
    throw new Error(`ERR_UPDATE_BASE_URL_UNSAFE:${rawUrl}`);
  }
  const parsed = URL.parse(rawUrl.trim());
  if (!parsed) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`ERR_UPDATE_BASE_URL_MUST_BE_HTTPS:${rawUrl}`);
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`ERR_UPDATE_BASE_URL_UNSAFE:${rawUrl}`);
  }
  return stripTrailingSlashes(parsed.href);
}

const SRI_SHA256_HASH_RE = /^#sha256=([a-f0-9]{64})$/i;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/i;

function parseHostLibUrlAndHash(rawUrl, profile) {
  if (typeof rawUrl === 'string' && RAW_URL_CTRL_RE.test(rawUrl)) {
    throw new Error(`ERR_HOST_LIB_URL_UNSAFE:${rawUrl}`);
  }
  const effective =
    typeof rawUrl === 'string' && rawUrl.trim()
      ? rawUrl.trim()
      : `${normalizeUpdateBaseUrl(profile.defaultUpdateBaseUrl)}/antigravity-remote-host.lib.js`;
  if (RAW_URL_CTRL_RE.test(effective)) {
    throw new Error(`ERR_HOST_LIB_URL_UNSAFE:${effective}`);
  }
  const parsed = URL.parse(effective);
  if (!parsed) throw new Error(`ERR_INVALID_HOST_LIB_URL:${rawUrl}`);
  if (parsed.protocol !== 'https:') throw new Error(`ERR_HOST_LIB_URL_MUST_BE_HTTPS:${rawUrl}`);
  if (parsed.username || parsed.password || parsed.search) throw new Error(`ERR_HOST_LIB_URL_UNSAFE:${rawUrl}`);
  let urlSha = null;
  if (parsed.hash) {
    const m = parsed.hash.match(SRI_SHA256_HASH_RE);
    if (!m) throw new Error(`ERR_HOST_LIB_URL_UNSAFE:${rawUrl}`);
    urlSha = m[1].toLowerCase();
  }
  const hashIdx = parsed.href.indexOf('#');
  return { baseHref: hashIdx === -1 ? parsed.href : parsed.href.slice(0, hashIdx), urlSha };
}

function resolveExpectedHostLibSha(hostLibSha256, hostLibFile) {
  let computedSha = null;
  if (typeof hostLibSha256 === 'string' && hostLibSha256.trim()) {
    const cleaned = hostLibSha256.trim().toLowerCase();
    if (!HEX_SHA256_RE.test(cleaned)) throw new Error(`ERR_INVALID_HOST_LIB_SHA256:${hostLibSha256}`);
    computedSha = cleaned;
  }
  if (typeof hostLibFile === 'string' && hostLibFile.trim()) {
    const absLib = assertSafeLocalFilePath(hostLibFile, 'ERR_HOST_LIB_FILE_UNSAFE');
    const readRes = readFileBoundedNoFollowSync(absLib, { maxBytes: 16 * 1024 * 1024, encoding: null });
    if (!readRes.ok || !readRes.buffer) throw new Error(`ERR_HOST_LIB_FILE_NOT_FOUND:${absLib}`);
    const fileSha = sha256Hex(readRes.buffer);
    if (computedSha && computedSha !== fileSha) {
      throw new Error(`ERR_HOST_LIB_SHA256_MISMATCH:${computedSha}:${fileSha}`);
    }
    computedSha = fileSha;
  }
  return computedSha;
}

function normalizeHostLibUrl(
  rawUrl,
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  { hostLibSha256 = null, hostLibFile = null } = {}
) {
  const { baseHref, urlSha } = parseHostLibUrlAndHash(rawUrl, profile);
  const computedSha = resolveExpectedHostLibSha(hostLibSha256, hostLibFile);
  if (urlSha && computedSha && urlSha !== computedSha) {
    throw new Error(`ERR_HOST_LIB_SHA256_MISMATCH:${urlSha}:${computedSha}`);
  }
  const finalSha = computedSha || urlSha;
  return finalSha ? `${baseHref}#sha256=${finalSha}` : baseHref;
}

// Public DNS FQDN only (strictly bans localhost, raw IPv4/IPv6 literals, and wildcards).
const CONNECT_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MAX_CONNECT_HOST_LEN = 253;
const FORBIDDEN_CONNECT_HOSTS = Object.freeze([
  'localhost',
  'antigravity.google.com',
  'accounts.google.com',
  'oauth2.googleapis.com',
  'myaccount.google.com',
]);
const FORBIDDEN_CONNECT_SUFFIXES = Object.freeze([
  '.local',
  '.internal',
  '.localhost',
  '.localdomain',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.arpa',
  '.home.arpa',
]);

function isForbiddenConnectHost(host) {
  for (let i = 0; i < FORBIDDEN_CONNECT_HOSTS.length; i += 1) {
    const f = FORBIDDEN_CONNECT_HOSTS[i];
    if (host === f || host.endsWith(`.${f}`)) return true;
  }
  return FORBIDDEN_CONNECT_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function normalizeConnectHosts(rawHosts) {
  if (!Array.isArray(rawHosts) || rawHosts.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawHosts.length; i += 1) {
    const h = String(rawHosts[i] || '').trim().toLowerCase();
    if (!h) continue;
    if (h.length > MAX_CONNECT_HOST_LEN || !CONNECT_HOST_RE.test(h)) {
      throw new Error(`ERR_INVALID_CONNECT_HOST:${rawHosts[i]}`);
    }
    if (isForbiddenConnectHost(h)) {
      throw new Error(`ERR_FORBIDDEN_CONNECT_HOST:${rawHosts[i]}`);
    }
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
    }
  }
  return out;
}

function buildModularAddonUserscriptMetaHeader({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  manifest,
  hostLibUrl,
  updateBaseUrl = null,
  connectHosts = [],
  grantXhr = false,
  namespace = 'https://github.com/jaeseongs95/extenra',
} = {}) {
  const browserProfile = toBrowserRemoteWebProfile(profile);
  const safeProfileName = sanitizeUserscriptHeaderValue(browserProfile.displayName || 'Remote Web', 'profileDisplayName');
  const matchLines = (browserProfile.allowedOrigins || []).map(
    (origin) => `// @match        ${sanitizeUserscriptHeaderValue(origin, 'matchOrigin')}/*`
  );
  const safeHostLibUrl = normalizeHostLibUrl(hostLibUrl, profile);
  const safeBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl);
  const safeConnects = normalizeConnectHosts(connectHosts);
  const safeNamespace = normalizeUserscriptNamespace(namespace);
  const grants = grantXhr ? [...USERSCRIPT_GRANTS, 'GM_xmlhttpRequest'] : USERSCRIPT_GRANTS.slice();
  const pluginId = sanitizeUserscriptHeaderValue(manifest.pluginId, 'pluginId', { maxLen: 64 });
  const displayName = sanitizeUserscriptHeaderValue(String(manifest.displayName || pluginId), 'displayName');
  const version = sanitizeUserscriptHeaderValue(String(manifest.version || '1.0.0'), 'version', { maxLen: 128 });
  const userscriptFileName = `${pluginId}.user.js`;
  const metaFileName = `${pluginId}.meta.js`;

  const manifestSchemaVer = manifest.schemaVersion === 4 ? 4 : null;
  if (manifestSchemaVer !== 4) {
    throw new Error(`ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION:${String(manifest.schemaVersion)}`);
  }
  const lines = [
    '// ==UserScript==',
    `// @name         ${displayName} (${safeProfileName})`,
    `// @namespace    ${safeNamespace}`,
    `// @version      ${version}`,
    `// @description  Modular AddonManifest.v${manifestSchemaVer} Remote Web Userscript for ${displayName}`,
    ...matchLines,
    '// @run-at       document-idle',
    '// @inject-into  content',
    `// @require      ${safeHostLibUrl}`,
    ...grants.map((grant) => `// @grant        ${grant}`),
    ...safeConnects.map((host) => `// @connect      ${host}`),
  ];
  if (safeBaseUrl) {
    lines.push(`// @updateURL    ${safeBaseUrl}/${metaFileName}`);
    lines.push(`// @downloadURL  ${safeBaseUrl}/${userscriptFileName}`);
  }
  lines.push('// ==/UserScript==', '');
  return lines.join('\n');
}

function readVerifiedModularAddonBundle(absManifest, pluginDir, manifest, trustPolicyPath, allowUnpinnedTrusted) {
  const bundleSpec = manifest.entry && manifest.entry.rendererBundle;
  if (!bundleSpec || typeof bundleSpec !== 'object') {
    throw new Error(`ERR_MISSING_RENDERER_ENTRY:${manifest.pluginId}`);
  }
  const resolvedPluginDir = pluginDir
    ? assertSafeLocalFilePath(pluginDir, 'ERR_UNSAFE_PLUGIN_DIR')
    : path.dirname(absManifest);
  const declaredTrust = manifest.trustLevel === TRUST_LEVEL.TRUSTED ? TRUST_LEVEL.TRUSTED : TRUST_LEVEL.RESTRICTED;
  const hasPolicyPath = typeof trustPolicyPath === 'string' && trustPolicyPath.trim().length > 0;

  if (declaredTrust === TRUST_LEVEL.TRUSTED && hasPolicyPath) {
    const loaded = loadTrustPolicyFile(trustPolicyPath.trim());
    if (!loaded || !loaded.ok || !loaded.policy) {
      throw new Error(`ERR_ADDON_TRUST_NOT_APPROVED:${manifest.pluginId}:${loaded?.reason || 'POLICY_INVALID'}`);
    }
    const verified = readVerifiedRendererBundle(resolvedPluginDir, manifest, loaded.policy, {
      strictTrustPolicy: true,
      mainHookScript: manifest.entry?.mainHookScript || null,
    });
    if (!verified.ok || !verified.snapshot) {
      throw new Error(`ERR_ADDON_TRUST_NOT_APPROVED:${manifest.pluginId}:${verified.reason || 'SHA_MISMATCH_OR_UNPINNED'}`);
    }
    return {
      snapshot: verified.snapshot,
      rendererBundleSha256: verified.bundleSha256,
      trustPinned: true,
      finalTrustLevel: TRUST_LEVEL.TRUSTED,
    };
  }

  const snapshot = snapshotRendererBundleInMemory(resolvedPluginDir, bundleSpec, {
    mainHookScript: manifest.entry?.mainHookScript || null,
  });
  const declaredIntegritySha =
    manifest.integrity && typeof manifest.integrity.rendererBundleSha256 === 'string'
      ? manifest.integrity.rendererBundleSha256.trim().toLowerCase()
      : null;
  if (declaredIntegritySha && declaredIntegritySha !== snapshot.bundleSha256.toLowerCase()) {
    throw new Error(`ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH:${manifest.pluginId}`);
  }
  const trustPinned = declaredTrust === TRUST_LEVEL.TRUSTED && allowUnpinnedTrusted === true;
  const finalTrustLevel = trustPinned ? TRUST_LEVEL.TRUSTED : TRUST_LEVEL.RESTRICTED;
  return {
    snapshot,
    rendererBundleSha256: snapshot.bundleSha256,
    trustPinned,
    finalTrustLevel,
  };
}

function sanitizeModularNetAndDomPerms(rawPerms, finalTrustLevel, out) {
  if (rawPerms.net && typeof rawPerms.net === 'object') {
    const loopbackAllowed = finalTrustLevel === TRUST_LEVEL.TRUSTED && Array.isArray(rawPerms.net.localLoopback);
    out.net = {
      httpsHosts: Array.isArray(rawPerms.net.httpsHosts) ? rawPerms.net.httpsHosts.slice() : [],
      localLoopback: loopbackAllowed ? rawPerms.net.localLoopback.slice() : [],
      ...(rawPerms.net.userApprovedHttps === true ? { userApprovedHttps: true } : {}),
    };
  }
  if (rawPerms.dom && typeof rawPerms.dom === 'object') {
    out.dom = {
      anchors: Array.isArray(rawPerms.dom.anchors) ? rawPerms.dom.anchors.slice() : [],
      documentTransform: Boolean(rawPerms.dom.documentTransform && finalTrustLevel === TRUST_LEVEL.TRUSTED),
    };
  }
}

function sanitizeModularRemotePermissions(rawPerms, finalTrustLevel) {
  if (!rawPerms || typeof rawPerms !== 'object') return null;
  const out = {};
  for (const key of ['ui', 'storage', 'events', 'services']) {
    if (rawPerms[key] && typeof rawPerms[key] === 'object') out[key] = rawPerms[key];
  }
  sanitizeModularNetAndDomPerms(rawPerms, finalTrustLevel, out);
  return out;
}

function buildModularAddonMetaAndSpec(manifest, validation, finalTrustLevel, skippedCapabilities, remotePermissions) {
  const isTrusted = finalTrustLevel === TRUST_LEVEL.TRUSTED;
  const pluginMeta = {
    schemaVersion: 4,
    apiVersion: 3,
    sourceSchemaVersion: 4,
    pluginId: manifest.pluginId,
    displayName: manifest.displayName || manifest.pluginId,
    version: manifest.version || '1.0.0',
    trustLevel: finalTrustLevel,
    capabilities: [CAPABILITIES.RENDERER],
    skippedCapabilities,
    hasDocumentTransformSlot: Boolean(validation.hasDocumentTransformSlot && isTrusted),
    hasSettingsBridge: Boolean(validation.hasSettingsBridge && isTrusted),
    hasConfigBridge: false,
    configScopes: [],
    uiSlots: Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [],
    isolation: manifest.isolation || {},
    ...(remotePermissions ? { permissions: remotePermissions } : {}),
  };
  const settingsSpec =
    pluginMeta.hasSettingsBridge && manifest.settingsBridge?.fileName
      ? {
          fileName: manifest.settingsBridge.fileName,
          maxBytes: manifest.settingsBridge.maxBytes,
          rejectSecrets: manifest.settingsBridge.rejectSecrets !== false,
        }
      : null;
  return { pluginMeta, settingsSpec };
}

function writeModularUserscriptArtifacts(targetDir, outputFiles, manifestMeta) {
  syncRemoteDistInPlace(targetDir, outputFiles);
  const fileNames = Object.keys(outputFiles).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const fileHashes = {};
  const rootHasher = crypto.createHash('sha256');
  for (const name of fileNames) {
    const h = sha256Hex(fs.readFileSync(path.join(targetDir, name)));
    fileHashes[name] = h;
    rootHasher.update(name + '\0' + h + '\n', 'utf8');
  }
  const buildSha256 = rootHasher.digest('hex');
  const buildManifest = {
    schemaVersion: 1,
    mode: 'modular-addon-userscript',
    ...manifestMeta,
    buildSha8: buildSha256.slice(0, 8),
    buildSha256,
    files: fileHashes,
  };
  writeFileLf(path.join(targetDir, 'build-manifest.json'), JSON.stringify(buildManifest, null, 2) + '\n');
  return buildManifest;
}

function buildModularAddonBodySource(pluginId, addonLiteral) {
  return `'use strict';
(function(__desc) {
  const rt = typeof globalThis !== 'undefined' ? globalThis.__addonHostRemoteRuntime : null;
  if (!rt || typeof rt.registerAddon !== 'function' || typeof rt.bootRemoteWebHost !== 'function') {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[addon-host-remote] @require host library missing for ${pluginId}');
    }
    return;
  }
  rt.registerAddon(__desc);
  Promise.resolve(rt.bootRemoteWebHost())
    .then(function(res) {
      if (res && res.ok === false && typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[addon-host-remote] boot skipped (${pluginId}):', res.reason || 'UNKNOWN', res.error || '');
      }
    })
    .catch(function(err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[addon-host-remote] boot failed (${pluginId}):', err && err.message ? err.message : String(err));
      }
    });
})(${addonLiteral});
`;
}

function loadValidatedModularManifest(manifestPath, targetDir, profile) {
  if (typeof manifestPath !== 'string' || !manifestPath.trim()) throw new Error('ERR_MANIFEST_PATH_REQUIRED');
  if (typeof targetDir !== 'string' || !targetDir.trim()) throw new Error('ERR_TARGET_DIR_REQUIRED');
  const absManifest = assertSafeLocalFilePath(manifestPath, 'ERR_UNSAFE_MANIFEST_PATH');
  assertSafeLocalFilePath(targetDir, 'ERR_UNSAFE_TARGET_DIR');
  const manifestRead = readFileBoundedNoFollowSync(absManifest, { maxBytes: 1024 * 1024, encoding: 'utf8' });
  if (!manifestRead.ok || typeof manifestRead.text !== 'string') {
    throw new Error(`ERR_MANIFEST_READ_FAILED:${manifestRead.kind || 'UNREADABLE'}`);
  }
  const validation = validateAddonManifest(JSON.parse(manifestRead.text), {
    hostProfileId: profile.id,
    hostSurface: profile.surface || null,
    compatibleHostProfiles: profile.compatibleHostProfiles,
    supportedCapabilities: profile.supportedCapabilities,
    forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [],
    checkFilesExist: false,
  });
  if (!validation.ok) {
    throw new Error(`ERR_INVALID_ADDON_MANIFEST:${validation.reason || 'INVALID'}:${JSON.stringify(validation.errors || [])}`);
  }
  const manifest = validation.manifest;
  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  if (!caps.includes(CAPABILITIES.RENDERER)) {
    throw new Error(`ERR_UNSUPPORTED_HOST_CAPABILITY:${manifest.pluginId}:renderer_required`);
  }
  return { absManifest, validation, manifest, caps };
}

/**
 * Builds a standalone modular `@require` Userscript and `.meta.js` pair for a single addon.
 *
 * @param {{ manifestPath: string, pluginDir?: string | null, targetDir: string, profile?: Record<string, unknown>, hostLibUrl?: string | null, hostLibSha256?: string | null, hostLibFile?: string | null, updateBaseUrl?: string | null, connectHosts?: string[], grantXhr?: boolean, trustPolicyPath?: string | null, allowUnpinnedTrusted?: boolean, namespace?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function buildAddonUserscript({
  manifestPath,
  pluginDir = null,
  targetDir,
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  hostLibUrl = null,
  hostLibSha256 = null,
  hostLibFile = null,
  updateBaseUrl = null,
  connectHosts = [],
  grantXhr = false,
  trustPolicyPath = null,
  allowUnpinnedTrusted = false,
  namespace = 'https://github.com/jaeseongs95/extenra',
} = {}) {
  const { absManifest, validation, manifest, caps } = loadValidatedModularManifest(manifestPath, targetDir, profile);
  const { snapshot, rendererBundleSha256, trustPinned, finalTrustLevel } = readVerifiedModularAddonBundle(
    absManifest,
    pluginDir,
    manifest,
    trustPolicyPath,
    allowUnpinnedTrusted
  );
  const safeHostLibUrl = normalizeHostLibUrl(hostLibUrl, profile, { hostLibSha256, hostLibFile });
  const safeBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl);
  const safeConnects = normalizeConnectHosts(connectHosts);
  const skippedCapabilities = Array.isArray(validation.skippedCapabilities)
    ? validation.skippedCapabilities.slice()
    : caps.filter((c) => c !== CAPABILITIES.RENDERER);
  const remotePermissions = sanitizeModularRemotePermissions(manifest.permissions, finalTrustLevel);
  const { pluginMeta, settingsSpec } = buildModularAddonMetaAndSpec(
    manifest,
    validation,
    finalTrustLevel,
    skippedCapabilities,
    remotePermissions
  );
  const metaSource = buildModularAddonUserscriptMetaHeader({
    profile,
    manifest,
    hostLibUrl: safeHostLibUrl,
    updateBaseUrl: safeBaseUrl,
    connectHosts: safeConnects,
    grantXhr: Boolean(grantXhr),
    namespace,
  });
  const verifiedRegisterModulesShas = new Set();
  const addonLiteral = serializePackedAddonLiteral(
    {
      pluginMeta,
      settingsSpec,
      initialSettingsSnapshot: null,
      rendererBundleSha256,
      entryKey: snapshot.entryKey,
      bundleSnapshot: snapshot,
    },
    { verifiedRegisterModulesShas }
  );
  const userscriptSource = `${metaSource}${buildModularAddonBodySource(manifest.pluginId, addonLiteral)}`;
  const astCheck = verifyRemoteBundleAst(userscriptSource, {
    requireCanonicalWrapper: true,
    preVerifiedRegisterModulesShas: verifiedRegisterModulesShas,
  });
  if (!astCheck.ok) throw new Error(`MODULAR_ADDON_USERSCRIPT_AST_VIOLATIONS:${JSON.stringify(astCheck.violations)}`);

  const userscriptFile = `${manifest.pluginId}.user.js`;
  const metaFile = `${manifest.pluginId}.meta.js`;
  const buildManifest = writeModularUserscriptArtifacts(
    targetDir,
    { [userscriptFile]: userscriptSource, [metaFile]: metaSource },
    {
      profileId: profile.id,
      pluginId: manifest.pluginId,
      version: manifest.version,
      rendererBundleSha256,
      trustPinned,
      hasSettingsBridge: pluginMeta.hasSettingsBridge,
      hostLibUrl: safeHostLibUrl,
      updateBaseUrl: safeBaseUrl,
      connectHosts: safeConnects,
      grantXhr: Boolean(grantXhr),
      userscriptFile,
      metaFile,
    }
  );
  return { ok: true, buildManifest, userscriptPath: path.join(targetDir, userscriptFile), metaPath: path.join(targetDir, metaFile) };
}

const USERSCRIPT_GRANTS = Object.freeze(['GM_getValue', 'GM_setValue', 'GM_deleteValue']);

function buildUserscriptMetaHeader({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  version,
  updateBaseUrl = null,
  userscriptFileName = 'antigravity-remote.user.js',
  metaFileName = 'antigravity-remote.meta.js',
  namespace = 'https://github.com/jaeseongs95/extenra',
} = {}) {
  const browserProfile = toBrowserRemoteWebProfile(profile);
  const safeProfileName = sanitizeUserscriptHeaderValue(browserProfile.displayName || 'Remote Web', 'profileDisplayName');
  const resolvedVersion = version === undefined ? readPackageVersion() : typeof version === 'string' ? version.trim() : '';
  if (!resolvedVersion) {
    throw new Error('ERR_INVALID_PACKAGE_VERSION');
  }
  const safeVersion = sanitizeUserscriptHeaderValue(resolvedVersion, 'version', { maxLen: 128 });
  const safeNamespace = normalizeUserscriptNamespace(namespace);
  const safeUserscriptFile = sanitizeUserscriptHeaderValue(userscriptFileName, 'userscriptFileName', { maxLen: 128 });
  const safeMetaFile = sanitizeUserscriptHeaderValue(metaFileName, 'metaFileName', { maxLen: 128 });
  const matchLines = (browserProfile.allowedOrigins || []).map(
    (origin) => `// @match        ${sanitizeUserscriptHeaderValue(origin, 'matchOrigin')}/*`
  );
  const safeBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl);
  const lines = [
    '// ==UserScript==',
    `// @name         ${safeProfileName} Addon Host`,
    `// @namespace    ${safeNamespace}`,
    `// @version      ${safeVersion}`,
    `// @description  Unified AddonManifest.v4 renderer addon host for ${safeProfileName}`,
    ...matchLines,
    '// @run-at       document-idle',
    '// @inject-into  content',
    ...USERSCRIPT_GRANTS.map((grant) => `// @grant        ${grant}`),
  ];
  if (safeBaseUrl) {
    lines.push(`// @updateURL    ${safeBaseUrl}/${safeMetaFile}`);
    lines.push(`// @downloadURL  ${safeBaseUrl}/${safeUserscriptFile}`);
  }
  lines.push('// ==/UserScript==', '');
  return lines.join('\n');
}

function buildUserscriptSource(
  runtimeSource,
  {
    profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
    version,
    updateBaseUrl = null,
    userscriptFileName = 'antigravity-remote.user.js',
    metaFileName = 'antigravity-remote.meta.js',
    namespace = 'https://github.com/jaeseongs95/extenra',
  } = {}
) {
  const header = buildUserscriptMetaHeader({
    profile,
    version,
    updateBaseUrl,
    userscriptFileName,
    metaFileName,
    namespace,
  });
  return `${header}${toLf(runtimeSource)}\n${buildAutoBootSnippet()}`;
}

/**
 * Builds the host-only `antigravity-remote-host.lib.js` library source consumed by modular Userscripts.
 *
 * @param {{ profile?: Record<string, unknown>, drawerShadowMode?: 'closed' | 'open', allowLoopbackHttp?: boolean }} [options]
 * @returns {string}
 */
function buildHostLibrarySource({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  drawerShadowMode = SHADOW_MODES.CLOSED,
  allowLoopbackHttp = false,
} = {}) {
  return buildRemoteRuntimeBundleSource({
    profile,
    packedAddons: [],
    drawerShadowMode,
    allowLoopbackHttp,
  });
}

function buildExtensionContentScriptSource(runtimeSource) {
  return `${toLf(runtimeSource)}\n${buildAutoBootSnippet()}`;
}

const AST_TAG = Object.freeze({
  GLOBAL: 'GLOBAL',
  DOCUMENT: 'DOCUMENT',
  REFLECT: 'REFLECT',
  OBJECT: 'OBJECT',
  FUNCTION: 'FUNCTION',
  EVAL: 'EVAL',
  CONSTRUCTOR: 'CONSTRUCTOR',
  PROXY: 'PROXY',
  WORKER: 'WORKER',
  TIMER_FN: 'TIMER_FN',
  IMPORT_SCRIPTS: 'IMPORT_SCRIPTS',
  HTML_SINK_DESCRIPTOR: 'HTML_SINK_DESCRIPTOR',
  HTML_SINK_SETTER: 'HTML_SINK_SETTER',
  GET_OWN_PROP_DESC: 'GET_OWN_PROP_DESC',
  OBJECT_ASSIGN: 'OBJECT_ASSIGN',
  DEFINE_PROPERTY: 'DEFINE_PROPERTY',
  DEFINE_PROPERTIES: 'DEFINE_PROPERTIES',
  REFLECT_SET: 'REFLECT_SET',
  REFLECT_CONSTRUCT: 'REFLECT_CONSTRUCT',
  REFLECT_APPLY: 'REFLECT_APPLY',
});

const GLOBAL_SCOPE_IDENTIFIERS = new Set(['window', 'globalThis', 'self', 'top', 'parent', 'frames']);
const MAX_STATIC_FOLD_DEPTH = 20;
const MAX_STATIC_STR_LEN = 4096;
const MAX_STATIC_ARR_LEN = 256;

function lookupLexicalBinding(name, ctx) {
  if (!ctx || !Array.isArray(ctx.lexicalScopeStack)) return null;
  for (let i = ctx.lexicalScopeStack.length - 1; i >= 0; i -= 1) {
    const scope = ctx.lexicalScopeStack[i];
    if (scope && scope.has(name)) {
      return scope.get(name);
    }
  }
  return null;
}

function getOrCreateCurrentScopeBinding(name, ctx) {
  if (!ctx || !Array.isArray(ctx.lexicalScopeStack) || ctx.lexicalScopeStack.length === 0) return null;
  const top = ctx.lexicalScopeStack[ctx.lexicalScopeStack.length - 1];
  let entry = top.get(name);
  if (!entry) {
    entry = { isImmutableObj: false, node: null, strVal: null, arrVal: null, tags: new Set() };
    top.set(name, entry);
  } else if (!entry.tags) {
    entry.tags = new Set();
  }
  return entry;
}

function evalStaticNumber(node, depth = 0) {
  if (!node || depth > MAX_STATIC_FOLD_DEPTH) return null;
  if (node.type === 'Literal' && typeof node.value === 'number' && Number.isFinite(node.value)) {
    return node.value;
  }
  if (node.type === 'UnaryExpression' && (node.operator === '-' || node.operator === '+')) {
    const inner = evalStaticNumber(node.argument, depth + 1);
    if (inner === null) return null;
    return node.operator === '-' ? -inner : inner;
  }
  return null;
}

function evalStaticArray(node, ctx, depth = 0) {
  if (!node || depth > MAX_STATIC_FOLD_DEPTH) return null;
  if (node.type === 'Identifier') {
    const binding = lookupLexicalBinding(node.name, ctx);
    return binding && Array.isArray(binding.arrVal) ? binding.arrVal.slice() : null;
  }
  if (node.type === 'ArrayExpression') {
    if (!Array.isArray(node.elements) || node.elements.length > MAX_STATIC_ARR_LEN) return null;
    const out = [];
    for (let i = 0; i < node.elements.length; i += 1) {
      const el = node.elements[i];
      if (!el || el.type === 'SpreadElement') return null;
      const s = evalStaticString(el, ctx, depth + 1);
      if (typeof s !== 'string') return null;
      out.push(s);
    }
    return out;
  }
  if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression') {
    const method = getStaticMemberName(node.callee, ctx, depth + 1);
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (method === 'split') {
      const baseStr = evalStaticString(node.callee.object, ctx, depth + 1);
      const sep = args.length > 0 ? evalStaticString(args[0], ctx, depth + 1) : null;
      if (typeof baseStr === 'string' && typeof sep === 'string') {
        const parts = baseStr.split(sep);
        return parts.length <= MAX_STATIC_ARR_LEN ? parts : null;
      }
      return null;
    }
    const baseArr = evalStaticArray(node.callee.object, ctx, depth + 1);
    if (!baseArr) return null;
    if (method === 'reverse' && args.length === 0) {
      return baseArr.slice().reverse();
    }
    if (method === 'slice') {
      const start = args.length > 0 ? evalStaticNumber(args[0], depth + 1) : 0;
      const end = args.length > 1 ? evalStaticNumber(args[1], depth + 1) : undefined;
      if (args.length > 0 && start === null) return null;
      if (args.length > 1 && end === null) return null;
      return baseArr.slice(start ?? 0, end);
    }
    if (method === 'concat') {
      const merged = baseArr.slice();
      for (let i = 0; i < args.length; i += 1) {
        const subArr = evalStaticArray(args[i], ctx, depth + 1);
        if (subArr) {
          for (let j = 0; j < subArr.length; j += 1) merged.push(subArr[j]);
        } else {
          const subStr = evalStaticString(args[i], ctx, depth + 1);
          if (typeof subStr !== 'string') return null;
          merged.push(subStr);
        }
        if (merged.length > MAX_STATIC_ARR_LEN) return null;
      }
      return merged;
    }
  }
  return null;
}

function evalStaticCallString(node, ctx, depth) {
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  if (node.callee?.type === 'Identifier' && node.callee.name === 'atob' && args.length === 1) {
    const b64 = evalStaticString(args[0], ctx, depth + 1);
    if (typeof b64 === 'string' && b64.length <= MAX_STATIC_STR_LEN) {
      try {
        return Buffer.from(b64, 'base64').toString('latin1');
      } catch (_b64Err) {
        return null;
      }
    }
    return null;
  }
  if (node.callee?.type !== 'MemberExpression') return null;
  const method = getStaticMemberName(node.callee, ctx, depth + 1);
  if (!method) return null;
  if (
    (method === 'fromCharCode' || method === 'fromCodePoint') &&
    node.callee.object?.type === 'Identifier' &&
    node.callee.object.name === 'String' &&
    args.length > 0 &&
    args.length <= MAX_STATIC_ARR_LEN
  ) {
    const codes = [];
    for (let i = 0; i < args.length; i += 1) {
      const n = evalStaticNumber(args[i], depth + 1);
      if (n === null || !Number.isInteger(n) || n < 0 || n > 0x10ffff) return null;
      codes.push(n);
    }
    return method === 'fromCharCode' ? String.fromCharCode(...codes) : String.fromCodePoint(...codes);
  }
  if (method === 'join') {
    const arr = evalStaticArray(node.callee.object, ctx, depth + 1);
    if (!arr) return null;
    const sep = args.length === 0 ? ',' : evalStaticString(args[0], ctx, depth + 1);
    if (typeof sep !== 'string') return null;
    const joined = arr.join(sep);
    return joined.length <= MAX_STATIC_STR_LEN ? joined : null;
  }
  const recv = evalStaticString(node.callee.object, ctx, depth + 1);
  if (typeof recv !== 'string') return null;
  if (method === 'toLowerCase' && args.length === 0) return recv.toLowerCase();
  if (method === 'toUpperCase' && args.length === 0) return recv.toUpperCase();
  if (method === 'trim' && args.length === 0) return recv.trim();
  if (method === 'concat') {
    let acc = recv;
    for (let i = 0; i < args.length; i += 1) {
      const part = evalStaticString(args[i], ctx, depth + 1);
      if (typeof part !== 'string') return null;
      acc += part;
      if (acc.length > MAX_STATIC_STR_LEN) return null;
    }
    return acc;
  }
  if (method === 'slice' || method === 'substring') {
    const s = args.length > 0 ? evalStaticNumber(args[0], depth + 1) : 0;
    const e = args.length > 1 ? evalStaticNumber(args[1], depth + 1) : undefined;
    if (args.length > 0 && s === null) return null;
    if (args.length > 1 && e === null) return null;
    return method === 'slice' ? recv.slice(s ?? 0, e) : recv.substring(s ?? 0, e);
  }
  if ((method === 'replace' || method === 'replaceAll') && args.length >= 2) {
    const find = evalStaticString(args[0], ctx, depth + 1);
    const repl = evalStaticString(args[1], ctx, depth + 1);
    if (typeof find !== 'string' || typeof repl !== 'string') return null;
    if (method === 'replaceAll') {
      if (find === '') {
        if (recv.length + (recv.length + 1) * repl.length > MAX_STATIC_STR_LEN) return null;
      } else if (repl.length > find.length) {
        let count = 0;
        let idx = 0;
        while ((idx = recv.indexOf(find, idx)) !== -1) {
          count += 1;
          idx += find.length;
          if (recv.length + count * (repl.length - find.length) > MAX_STATIC_STR_LEN) return null;
        }
      }
    } else if (repl.length > find.length && recv.includes(find)) {
      if (recv.length + (repl.length - find.length) > MAX_STATIC_STR_LEN) return null;
    }
    const res = method === 'replaceAll' ? recv.replaceAll(find, repl) : recv.replace(find, repl);
    return res.length <= MAX_STATIC_STR_LEN ? res : null;
  }
  return null;
}

function evalStaticString(node, ctx, depth = 0) {
  if (!node || depth > MAX_STATIC_FOLD_DEPTH) return null;
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return node.value;
    return null;
  }
  if (node.type === 'TemplateLiteral') {
    let acc = '';
    for (let i = 0; i < node.quasis.length; i += 1) {
      const q = node.quasis[i]?.value?.cooked;
      if (typeof q !== 'string') return null;
      acc += q;
      if (i < node.expressions.length) {
        const exprStr = evalStaticString(node.expressions[i], ctx, depth + 1);
        if (typeof exprStr !== 'string') return null;
        acc += exprStr;
      }
      if (acc.length > MAX_STATIC_STR_LEN) return null;
    }
    return acc;
  }
  if (node.type === 'Identifier') {
    const binding = lookupLexicalBinding(node.name, ctx);
    if (binding && typeof binding.strVal === 'string') return binding.strVal;
    if (ctx && ctx.constStrings && ctx.constStrings.has(node.name)) {
      return ctx.constStrings.get(node.name);
    }
    return null;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticString(node.left, ctx, depth + 1);
    const right = evalStaticString(node.right, ctx, depth + 1);
    if (typeof left === 'string' && typeof right === 'string') {
      const out = left + right;
      return out.length <= MAX_STATIC_STR_LEN ? out : null;
    }
    return null;
  }
  if (node.type === 'TaggedTemplateExpression') {
    const tag = node.tag;
    const isStringRaw =
      tag &&
      tag.type === 'MemberExpression' &&
      tag.object?.type === 'Identifier' &&
      tag.object.name === 'String' &&
      getStaticMemberName(tag, ctx, depth + 1) === 'raw';
    if (isStringRaw && node.quasi && Array.isArray(node.quasi.quasis)) {
      let out = String(node.quasi.quasis[0]?.value?.raw || '');
      const exprs = Array.isArray(node.quasi.expressions) ? node.quasi.expressions : [];
      for (let i = 0; i < exprs.length; i += 1) {
        const part = evalStaticString(exprs[i], ctx, depth + 1);
        if (part === null) return null;
        out += part + String(node.quasi.quasis[i + 1]?.value?.raw || '');
        if (out.length > MAX_STATIC_STR_LEN) return null;
      }
      return out;
    }
    return null;
  }
  if (node.type === 'CallExpression') {
    return evalStaticCallString(node, ctx, depth);
  }
  if (node.type === 'MemberExpression' && node.computed) {
    const idx = evalStaticNumber(node.property, depth + 1);
    if (idx !== null && Number.isInteger(idx) && idx >= 0) {
      const arr = evalStaticArray(node.object, ctx, depth + 1);
      if (arr && idx < arr.length) return arr[idx];
      const str = evalStaticString(node.object, ctx, depth + 1);
      if (typeof str === 'string' && idx < str.length) return str[idx];
    }
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return evalStaticString(node.expressions[node.expressions.length - 1], ctx, depth + 1);
  }
  return null;
}

function getStaticMemberName(memberExpr, ctx = null, depth = 0) {
  if (!memberExpr || memberExpr.type !== 'MemberExpression' || !memberExpr.property) return null;
  if (!memberExpr.computed && memberExpr.property.type === 'Identifier') {
    return memberExpr.property.name;
  }
  if (memberExpr.computed) {
    return evalStaticString(memberExpr.property, ctx, depth + 1);
  }
  return null;
}

function addGlobalMemberTag(prop, out) {
  if (!prop) return;
  if (GLOBAL_SCOPE_IDENTIFIERS.has(prop)) out.add(AST_TAG.GLOBAL);
  else if (prop === 'document') out.add(AST_TAG.DOCUMENT);
  else if (prop === 'Reflect') out.add(AST_TAG.REFLECT);
  else if (prop === 'Object') out.add(AST_TAG.OBJECT);
  else if (prop === 'Function') out.add(AST_TAG.FUNCTION);
  else if (prop === 'eval') out.add(AST_TAG.EVAL);
  else if (prop === 'Proxy') out.add(AST_TAG.PROXY);
  else if (prop === 'Worker' || prop === 'SharedWorker') out.add(AST_TAG.WORKER);
  else if (prop === 'setTimeout' || prop === 'setInterval') out.add(AST_TAG.TIMER_FN);
  else if (prop === 'importScripts') out.add(AST_TAG.IMPORT_SCRIPTS);
}

function inferMemberExprTags(node, ctx, depth, out) {
  const prop = getStaticMemberName(node, ctx, depth + 1);
  if (!prop) return;
  const objTags = inferExprTags(node.object, ctx, depth + 1);
  if (prop === 'constructor') out.add(AST_TAG.CONSTRUCTOR);
  if (prop === 'Function') out.add(AST_TAG.FUNCTION);
  if (objTags.has(AST_TAG.GLOBAL)) addGlobalMemberTag(prop, out);
  if (objTags.has(AST_TAG.OBJECT)) {
    if (prop === 'getOwnPropertyDescriptor') out.add(AST_TAG.GET_OWN_PROP_DESC);
    else if (prop === 'assign') out.add(AST_TAG.OBJECT_ASSIGN);
    else if (prop === 'defineProperty') out.add(AST_TAG.DEFINE_PROPERTY);
    else if (prop === 'defineProperties') out.add(AST_TAG.DEFINE_PROPERTIES);
  }
  if (objTags.has(AST_TAG.REFLECT)) {
    if (prop === 'getOwnPropertyDescriptor') out.add(AST_TAG.GET_OWN_PROP_DESC);
    else if (prop === 'set') out.add(AST_TAG.REFLECT_SET);
    else if (prop === 'defineProperty') out.add(AST_TAG.DEFINE_PROPERTY);
    else if (prop === 'construct') out.add(AST_TAG.REFLECT_CONSTRUCT);
    else if (prop === 'apply') out.add(AST_TAG.REFLECT_APPLY);
  }
  if (objTags.has(AST_TAG.HTML_SINK_DESCRIPTOR) && prop === 'set') {
    out.add(AST_TAG.HTML_SINK_SETTER);
  }
}

function inferExprTags(node, ctx, depth = 0) {
  const out = new Set();
  if (!node || depth > MAX_STATIC_FOLD_DEPTH) return out;
  if (node.type === 'ChainExpression') return inferExprTags(node.expression, ctx, depth + 1);
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return inferExprTags(node.expressions[node.expressions.length - 1], ctx, depth + 1);
  }
  if (node.type === 'ConditionalExpression') {
    for (const t of inferExprTags(node.consequent, ctx, depth + 1)) out.add(t);
    for (const t of inferExprTags(node.alternate, ctx, depth + 1)) out.add(t);
    return out;
  }
  if (node.type === 'LogicalExpression') {
    for (const t of inferExprTags(node.left, ctx, depth + 1)) out.add(t);
    for (const t of inferExprTags(node.right, ctx, depth + 1)) out.add(t);
    return out;
  }
  if (node.type === 'Identifier') {
    const binding = lookupLexicalBinding(node.name, ctx);
    if (binding) {
      if (binding.tags) {
        for (const t of binding.tags) out.add(t);
      }
      if (ctx && ctx.evalAliases && ctx.evalAliases.has(node.name)) out.add(AST_TAG.EVAL);
      return out;
    }
    addGlobalMemberTag(node.name, out);
    if (ctx && ctx.evalAliases && ctx.evalAliases.has(node.name)) out.add(AST_TAG.EVAL);
    return out;
  }
  if (node.type === 'MemberExpression') {
    inferMemberExprTags(node, ctx, depth, out);
    return out;
  }
  if (node.type === 'CallExpression') {
    const calleeTags = inferExprTags(node.callee, ctx, depth + 1);
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (calleeTags.has(AST_TAG.GET_OWN_PROP_DESC) && args.length >= 2) {
      const propName = evalStaticString(args[1], ctx, depth + 1);
      if (propName && (FORBIDDEN_HTML_SINK_PROPERTIES.has(propName) || propName === 'domain')) {
        out.add(AST_TAG.HTML_SINK_DESCRIPTOR);
      }
    }
    if (node.callee?.type === 'MemberExpression' && getStaticMemberName(node.callee, ctx, depth + 1) === 'bind') {
      const boundTags = inferExprTags(node.callee.object, ctx, depth + 1);
      for (const t of boundTags) {
        if (
          t === AST_TAG.FUNCTION ||
          t === AST_TAG.EVAL ||
          t === AST_TAG.CONSTRUCTOR ||
          t === AST_TAG.IMPORT_SCRIPTS ||
          t === AST_TAG.HTML_SINK_SETTER
        ) {
          out.add(t);
        }
      }
    }
    return out;
  }
  if (node.type === 'NewExpression') {
    const calleeTags = inferExprTags(node.callee, ctx, depth + 1);
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (calleeTags.has(AST_TAG.PROXY) && args.length >= 1) {
      const wrappedTags = inferExprTags(args[0], ctx, depth + 1);
      for (const t of wrappedTags) {
        if (
          t === AST_TAG.FUNCTION ||
          t === AST_TAG.EVAL ||
          t === AST_TAG.CONSTRUCTOR ||
          t === AST_TAG.IMPORT_SCRIPTS ||
          t === AST_TAG.HTML_SINK_SETTER
        ) {
          out.add(t);
        }
      }
    }
    return out;
  }
  return out;
}

function isCodeExecTagSet(tags) {
  return (
    tags.has(AST_TAG.FUNCTION) ||
    tags.has(AST_TAG.EVAL) ||
    tags.has(AST_TAG.CONSTRUCTOR) ||
    tags.has(AST_TAG.IMPORT_SCRIPTS) ||
    tags.has(AST_TAG.HTML_SINK_SETTER)
  );
}

function isGlobalScopeObject(node, ctx = null) {
  return inferExprTags(node, ctx).has(AST_TAG.GLOBAL);
}

function isReflectObject(node, ctx = null) {
  return inferExprTags(node, ctx).has(AST_TAG.REFLECT);
}

function isDocumentObject(node, ctx = null) {
  return inferExprTags(node, ctx).has(AST_TAG.DOCUMENT);
}

function getStaticStringLiteral(node, ctx = null) {
  return evalStaticString(node, ctx);
}

function isStringOrTemplateNode(node, ctx = null) {
  if (!node) return false;
  if ((node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral') {
    return true;
  }
  if (evalStaticString(node, ctx) !== null) return true;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return isStringOrTemplateNode(node.left, ctx) || isStringOrTemplateNode(node.right, ctx);
  }
  return false;
}

function getWorkerConstructorName(node, ctx = null) {
  if (!node) return null;
  if (node.type === 'Identifier' && FORBIDDEN_WORKER_CONSTRUCTORS.has(node.name)) {
    return node.name;
  }
  if (node.type === 'MemberExpression' && isGlobalScopeObject(node.object, ctx)) {
    const prop = getStaticMemberName(node, ctx);
    if (prop && FORBIDDEN_WORKER_CONSTRUCTORS.has(prop)) {
      return prop;
    }
  }
  return null;
}

const ALLOWED_DESCRIPTOR_KEYS = new Set([
  'pluginMeta',
  'settingsSpec',
  'initialSettingsSnapshot',
  'rendererBundleSha256',
  'entryKey',
  'registerModules',
]);

function readStaticPropKey(prop) {
  if (!prop || prop.type !== 'Property' || prop.computed || !prop.key) return null;
  if (prop.key.type === 'Identifier') return prop.key.name;
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
  return null;
}

const FORBIDDEN_STATIC_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPureStaticJsonLiteralAst(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > MAX_JSON_MODULE_DEPTH) return false;
  if (node.type === 'Literal') return !node.regex && !node.bigint;
  if (node.type === 'UnaryExpression') {
    return node.operator === '-' && node.argument && node.argument.type === 'Literal' && typeof node.argument.value === 'number';
  }
  if (node.type === 'ArrayExpression') {
    if (!Array.isArray(node.elements)) return false;
    for (let i = 0; i < node.elements.length; i += 1) {
      const el = node.elements[i];
      if (!el || el.type === 'SpreadElement' || !isPureStaticJsonLiteralAst(el, depth + 1)) return false;
    }
    return true;
  }
  if (node.type === 'ObjectExpression') {
    if (!Array.isArray(node.properties)) return false;
    const seen = new Set();
    for (let i = 0; i < node.properties.length; i += 1) {
      const prop = node.properties[i];
      if (!prop || prop.type !== 'Property' || prop.kind !== 'init' || prop.computed) return false;
      const keyName = readStaticPropKey(prop);
      if (keyName === null || FORBIDDEN_STATIC_JSON_KEYS.has(keyName) || seen.has(keyName)) return false;
      seen.add(keyName);
      if (!isPureStaticJsonLiteralAst(prop.value, depth + 1)) return false;
    }
    return true;
  }
  return false;
}

function isStrictUseStrictDirective(stmt) {
  return Boolean(
    stmt &&
      stmt.type === 'ExpressionStatement' &&
      stmt.expression &&
      stmt.expression.type === 'Literal' &&
      stmt.expression.value === 'use strict'
  );
}

function matchesRemoteWrapperParams(fnNode) {
  if (!fnNode || fnNode.type !== 'FunctionExpression' || fnNode.async || fnNode.generator) return false;
  if (!Array.isArray(fnNode.params) || fnNode.params.length !== REMOTE_WRAPPER_PARAMS.length) return false;
  for (let i = 0; i < REMOTE_WRAPPER_PARAMS.length; i += 1) {
    const p = fnNode.params[i];
    if (!p || p.type !== 'Identifier' || p.name !== REMOTE_WRAPPER_PARAMS[i]) return false;
  }
  return true;
}

function parseRegisterModulesAst(regFn, violations) {
  if (!regFn || regFn.type !== 'FunctionExpression' || regFn.async || regFn.generator) {
    violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-fn');
    return null;
  }
  const params = Array.isArray(regFn.params) ? regFn.params : [];
  if (
    params.length !== 2 ||
    params[0]?.type !== 'Identifier' ||
    params[1]?.type !== 'Identifier' ||
    params[0].name === params[1].name
  ) {
    violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-params');
    return null;
  }
  const [p0Name, p1Name] = [params[0].name, params[1].name];
  const bodyStmts = regFn.body && regFn.body.type === 'BlockStatement' ? regFn.body.body : null;
  if (!Array.isArray(bodyStmts)) {
    violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:missing-block');
    return null;
  }

  const preParsedJsAsts = new Map();
  const jsonFilesMap = new Map();
  const seenKeys = new Set();

  for (let i = 0; i < bodyStmts.length; i += 1) {
    const stmt = bodyStmts[i];
    if (isStrictUseStrictDirective(stmt)) continue;
    if (stmt.type !== 'ExpressionStatement' || stmt.expression?.type !== 'CallExpression') {
      violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:non-call-stmt');
      return null;
    }
    const call = stmt.expression;
    const args = Array.isArray(call.arguments) ? call.arguments : [];
    if (
      call.callee?.type !== 'Identifier' ||
      args.length !== 2 ||
      args.some((a) => !a || a.type === 'SpreadElement') ||
      args[0].type !== 'Literal' ||
      typeof args[0].value !== 'string'
    ) {
      violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-call-shape');
      return null;
    }
    const modKey = args[0].value;
    if (seenKeys.has(modKey)) {
      violations.push(`ERR_BUNDLE_DUPLICATE_MODULE:${modKey}`);
      return null;
    }
    seenKeys.add(modKey);

    if (call.callee.name === p0Name) {
      if (!matchesRemoteWrapperParams(args[1])) {
        violations.push(`FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-module-wrapper:${modKey}`);
        return null;
      }
      preParsedJsAsts.set(modKey, args[1]);
    } else if (call.callee.name === p1Name) {
      if (args[1].type !== 'Literal' || typeof args[1].value !== 'string') {
        violations.push(`FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-json-literal:${modKey}`);
        return null;
      }
      try {
        const parsedJson = parseSafeJson(args[1].value);
        assertJsonDepthBounded(parsedJson, MAX_JSON_MODULE_DEPTH);
      } catch (jsonErr) {
        violations.push(`FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-json:${modKey}:${jsonErr && jsonErr.message ? jsonErr.message : String(jsonErr)}`);
        return null;
      }
      jsonFilesMap.set(modKey, args[1].value);
    } else {
      violations.push(`FORBIDDEN_REGISTER_MODULES_STATEMENT:unknown-callee:${call.callee.name}`);
      return null;
    }
  }
  return { preParsedJsAsts, jsonFilesMap };
}

function inspectPackedAddonObjectNode(objNode, ctx) {
  if (!objNode || objNode.type !== 'ObjectExpression') {
    ctx.violations.push('FORBIDDEN_UNRESOLVED_ADDON_DESCRIPTOR');
    return null;
  }
  if (ctx.inspectedDescriptors.has(objNode)) return null;
  ctx.inspectedDescriptors.add(objNode);

  const seenKeys = new Set();
  let entryKey = null;
  let regFn = null;
  let structuralFailed = false;

  for (let i = 0; i < objNode.properties.length; i += 1) {
    const prop = objNode.properties[i];
    if (!prop || prop.type !== 'Property' || prop.kind !== 'init' || prop.computed) {
      ctx.violations.push('FORBIDDEN_DESCRIPTOR_KEY:non-static-property');
      structuralFailed = true;
      continue;
    }
    const keyName = readStaticPropKey(prop);
    if (keyName === null || !ALLOWED_DESCRIPTOR_KEYS.has(keyName) || seenKeys.has(keyName)) {
      ctx.violations.push(`FORBIDDEN_DESCRIPTOR_KEY:${String(keyName)}`);
      structuralFailed = true;
      continue;
    }
    seenKeys.add(keyName);
    if (keyName === 'registerModules') {
      regFn = prop.value;
    } else {
      if (!isPureStaticJsonLiteralAst(prop.value)) {
        ctx.violations.push(`FORBIDDEN_NON_STATIC_DESCRIPTOR_METADATA:${keyName}`);
        structuralFailed = true;
      }
      if (keyName === 'entryKey') {
        if (prop.value?.type === 'Literal' && typeof prop.value.value === 'string') {
          entryKey = prop.value.value;
        } else {
          ctx.violations.push('FORBIDDEN_NON_STATIC_DESCRIPTOR_METADATA:entryKey');
          structuralFailed = true;
        }
      }
    }
  }

  if (!entryKey || !regFn) {
    ctx.violations.push('FORBIDDEN_REGISTER_MODULES_STATEMENT:missing-entry-or-registerModules');
    return null;
  }
  const parsedMods = parseRegisterModulesAst(regFn, ctx.violations);
  if (!parsedMods) return null;

  const extracted = {
    descriptorNode: objNode,
    registerModulesNode: regFn,
    entryKey,
    preParsedJsAsts: parsedMods.preParsedJsAsts,
    jsonFilesMap: parsedMods.jsonFilesMap,
  };
  ctx.extractedDescriptors.push(extracted);
  if (structuralFailed) return null;
  return extracted;
}

const ALLOWED_REMOTE_REQUIRE_RE =
  /^(?:\.\/[\w-]+(?:\.js)?|\.\.\/shared\/constants(?:\.js)?|\.\.\/\.\.\/core\/[\w-]+(?:\.js)?|\.\.\/\.\.\/runtime\/renderer\/(?:primordials|promise-safe)(?:\.js)?)$/i;

function parseRemoteBundleAst(code) {
  try {
    return {
      ok: true,
      ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, locations: true }),
    };
  } catch (scriptErr) {
    try {
      return { ok: true, ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) };
    } catch (_modErr) {
      return {
        ok: false,
        violation: `AST_PARSE_ERROR:${scriptErr && scriptErr.message ? scriptErr.message : String(scriptErr)}`,
      };
    }
  }
}

function isObjectExpressionWithKey(node, keyName, ctx = null) {
  if (!node || node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return false;
  for (let i = 0; i < node.properties.length; i += 1) {
    const p = node.properties[i];
    if (!p || p.type !== 'Property') continue;
    if (readStaticPropKey(p) === keyName) return true;
    if (p.computed && evalStaticString(p.key, ctx) === keyName) return true;
  }
  return false;
}

function isSuspectedComputedAddonDescriptor(node, ctx) {
  if (!node || node.type !== 'ObjectExpression' || !Array.isArray(node.properties)) return false;
  let hasDescriptorHint = false;
  let hasComputedFnProp = false;
  for (let i = 0; i < node.properties.length; i += 1) {
    const p = node.properties[i];
    if (!p || p.type !== 'Property') continue;
    const key = p.computed ? evalStaticString(p.key, ctx) : readStaticPropKey(p);
    if (key === 'pluginMeta' || key === 'entryKey') hasDescriptorHint = true;
    if (
      p.computed &&
      (p.value?.type === 'FunctionExpression' || p.value?.type === 'ArrowFunctionExpression')
    ) {
      hasComputedFnProp = true;
    }
  }
  return hasDescriptorHint && hasComputedFnProp;
}

function isHostFacadeRegisterAddonDelegation(callNode, ctx) {
  if (!ctx.isHostBundle || ctx.inVerifiedSubtreeDepth > 0 || ctx.fnStack.length === 0) return false;
  const enclosingFn = ctx.fnStack[ctx.fnStack.length - 1];
  if (
    enclosingFn.type !== 'FunctionDeclaration' ||
    enclosingFn.id?.name !== 'registerAddon' ||
    !Array.isArray(enclosingFn.params) ||
    enclosingFn.params.length < 1 ||
    enclosingFn.params[0]?.type !== 'Identifier'
  ) {
    return false;
  }
  const callee = callNode.callee;
  if (
    callee?.type !== 'MemberExpression' ||
    callee.computed ||
    callee.object?.type !== 'Identifier' ||
    callee.object.name !== 'bootstrapMod' ||
    callee.property?.type !== 'Identifier' ||
    callee.property.name !== 'registerAddon'
  ) {
    return false;
  }
  return callNode.arguments[0]?.type === 'Identifier' && callNode.arguments[0].name === enclosingFn.params[0].name;
}

function resolveStaticDescriptorArg(argNode, ctx) {
  if (!argNode) return null;
  if (argNode.type === 'ObjectExpression') return argNode;
  if (argNode.type === 'Identifier') {
    for (let i = ctx.lexicalScopeStack.length - 1; i >= 0; i -= 1) {
      const scope = ctx.lexicalScopeStack[i];
      if (scope.has(argNode.name)) {
        const entry = scope.get(argNode.name);
        return entry && entry.isImmutableObj ? entry.node : null;
      }
    }
  }
  return null;
}

function inspectHostIifePackedAddonsArg(callNode, ctx) {
  if (!ctx.isHostBundle || ctx.fnStack.length !== 0 || callNode.callee?.type !== 'FunctionExpression') return;
  if (!Array.isArray(callNode.arguments) || callNode.arguments.length < 2) return;
  const secondArg = callNode.arguments[1];
  const isFrozenArray =
    secondArg?.type === 'CallExpression' &&
    secondArg.callee?.type === 'MemberExpression' &&
    !secondArg.callee.computed &&
    secondArg.callee.object?.name === 'Object' &&
    secondArg.callee.property?.name === 'freeze' &&
    secondArg.arguments.length === 1 &&
    secondArg.arguments[0]?.type === 'ArrayExpression';
  if (isFrozenArray) {
    for (const el of secondArg.arguments[0].elements) {
      if (el) inspectPackedAddonObjectNode(el, ctx);
    }
    return;
  }
  ctx.violations.push('FORBIDDEN_HOST_PACKED_ADDONS_ARG');
  if (secondArg?.type === 'ArrayExpression') {
    for (const el of secondArg.elements) {
      if (el) inspectPackedAddonObjectNode(el, ctx);
    }
  }
}

function bindPatternWithTags(pat, tags, ctx) {
  if (!pat || !tags || tags.size === 0) return;
  if (pat.type === 'Identifier') {
    const entry = getOrCreateCurrentScopeBinding(pat.name, ctx);
    if (entry) {
      for (const t of tags) entry.tags.add(t);
    }
    if (tags.has(AST_TAG.EVAL)) {
      ctx.evalAliases.add(pat.name);
      ctx.violations.push(`FORBIDDEN_EVAL_ALIAS:${pat.name}`);
    }
    return;
  }
  if (pat.type === 'AssignmentPattern') {
    bindPatternWithTags(pat.left, tags, ctx);
  }
}

function inspectRemoteObjectPatternDestructure(pat, initNode, ctx) {
  const initTags = inferExprTags(initNode, ctx);
  for (const prop of pat.properties || []) {
    if (!prop || prop.type !== 'Property') continue;
    const keyName = prop.computed ? evalStaticString(prop.key, ctx) : readStaticPropKey(prop);
    if (!keyName) continue;
    if (FORBIDDEN_HTML_SINK_PROPERTIES.has(keyName)) {
      ctx.violations.push(`FORBIDDEN_HTML_SINK:${keyName}`);
    }
    const derived = new Set();
    if (initTags.has(AST_TAG.GLOBAL)) addGlobalMemberTag(keyName, derived);
    if (keyName === 'constructor') derived.add(AST_TAG.CONSTRUCTOR);
    if (initTags.has(AST_TAG.HTML_SINK_DESCRIPTOR) && keyName === 'set') {
      derived.add(AST_TAG.HTML_SINK_SETTER);
    }
    if (initTags.has(AST_TAG.OBJECT)) {
      if (keyName === 'getOwnPropertyDescriptor') derived.add(AST_TAG.GET_OWN_PROP_DESC);
      else if (keyName === 'assign') derived.add(AST_TAG.OBJECT_ASSIGN);
      else if (keyName === 'defineProperty') derived.add(AST_TAG.DEFINE_PROPERTY);
      else if (keyName === 'defineProperties') derived.add(AST_TAG.DEFINE_PROPERTIES);
    }
    if (initTags.has(AST_TAG.REFLECT)) {
      if (keyName === 'getOwnPropertyDescriptor') derived.add(AST_TAG.GET_OWN_PROP_DESC);
      else if (keyName === 'set') derived.add(AST_TAG.REFLECT_SET);
      else if (keyName === 'defineProperty') derived.add(AST_TAG.DEFINE_PROPERTY);
      else if (keyName === 'construct') derived.add(AST_TAG.REFLECT_CONSTRUCT);
      else if (keyName === 'apply') derived.add(AST_TAG.REFLECT_APPLY);
    }
    bindPatternWithTags(prop.value, derived, ctx);
  }
}

function inspectRemoteVarDeclarator(node, ctx) {
  if (!node.id || !node.init) return;
  if (node.id.type === 'ObjectPattern') {
    inspectRemoteObjectPatternDestructure(node.id, node.init, ctx);
    return;
  }
  if (node.id.type === 'ArrayPattern' && node.init.type === 'ArrayExpression') {
    const els = node.id.elements || [];
    const initEls = node.init.elements || [];
    for (let i = 0; i < els.length && i < initEls.length; i += 1) {
      if (els[i]?.type === 'Identifier' && initEls[i]) {
        const entry = getOrCreateCurrentScopeBinding(els[i].name, ctx);
        const s = evalStaticString(initEls[i], ctx);
        const a = evalStaticArray(initEls[i], ctx);
        const t = inferExprTags(initEls[i], ctx);
        if (entry) {
          if (typeof s === 'string') entry.strVal = s;
          if (a) entry.arrVal = a;
          for (const tag of t) entry.tags.add(tag);
        }
        if (t.has(AST_TAG.EVAL)) {
          ctx.evalAliases.add(els[i].name);
          ctx.violations.push(`FORBIDDEN_EVAL_ALIAS:${els[i].name}`);
        }
      }
    }
    return;
  }
  if (node.id.type !== 'Identifier') return;
  const entry = getOrCreateCurrentScopeBinding(node.id.name, ctx);
  const strVal = evalStaticString(node.init, ctx);
  if (typeof strVal === 'string') {
    if (entry) entry.strVal = strVal;
    ctx.constStrings.set(node.id.name, strVal);
  }
  const arrVal = evalStaticArray(node.init, ctx);
  if (arrVal && entry) entry.arrVal = arrVal;
  const tags = inferExprTags(node.init, ctx);
  if (entry) {
    for (const t of tags) entry.tags.add(t);
  }
  if (tags.has(AST_TAG.EVAL)) {
    ctx.evalAliases.add(node.id.name);
    ctx.violations.push(`FORBIDDEN_EVAL_ALIAS:${node.id.name}`);
  }
  if (ctx.isHostBundle && node.id.name === 'PACKED_ADDONS') {
    if (ctx.fnStack.length > 0) {
      ctx.violations.push('FORBIDDEN_HOST_CLOSURE_ADDON_DESCRIPTOR:PACKED_ADDONS');
    }
    if (
      node.init.type === 'CallExpression' &&
      node.init.callee?.type === 'MemberExpression' &&
      node.init.callee.object?.name === 'Object' &&
      node.init.callee.property?.name === 'freeze' &&
      node.init.arguments[0]?.type === 'ArrayExpression'
    ) {
      for (const el of node.init.arguments[0].elements) {
        if (el) inspectPackedAddonObjectNode(el, ctx);
      }
    }
  }
}

function inspectRemoteNewExpr(node, ctx) {
  const calleeTags = inferExprTags(node.callee, ctx);
  if (calleeTags.has(AST_TAG.FUNCTION)) ctx.violations.push('FORBIDDEN_NEW_FUNCTION');
  if (calleeTags.has(AST_TAG.CONSTRUCTOR)) ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
  if (calleeTags.has(AST_TAG.PROXY)) {
    const arg0Tags = inferExprTags(node.arguments[0], ctx);
    if (isCodeExecTagSet(arg0Tags)) {
      ctx.violations.push('FORBIDDEN_PROXY_CODE_EXEC');
    }
  }
  if (calleeTags.has(AST_TAG.WORKER)) {
    ctx.violations.push('FORBIDDEN_WORKER_CONSTRUCTOR:Worker');
  }
  const workerName = getWorkerConstructorName(node.callee, ctx);
  if (workerName) ctx.violations.push(`FORBIDDEN_WORKER_CONSTRUCTOR:${workerName}`);
}

function inspectRemoteTaggedTemplate(node, ctx) {
  const tagTags = inferExprTags(node.tag, ctx);
  if (isCodeExecTagSet(tagTags)) {
    ctx.violations.push('FORBIDDEN_TAGGED_TEMPLATE_CODE_EXEC');
  }
}

function isFunctionOrProtoTargetNode(node, ctx) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return true;
  if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression') {
    const method = getStaticMemberName(node.callee, ctx);
    if (method === 'getPrototypeOf') {
      const objTags = inferExprTags(node.callee.object, ctx);
      if (objTags.has(AST_TAG.OBJECT) || objTags.has(AST_TAG.REFLECT)) {
        return true;
      }
    }
  }
  return false;
}

function inspectRemoteMemberExpr(node, ctx) {
  const prop = getStaticMemberName(node, ctx);
  if (!prop) return;
  if (prop === '__addonHostRemoteRuntime' || prop === 'registerAddon' || prop === 'registerModules') {
    ctx.sawAddonHostRuntimeRef = true;
  }
  if (FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) ctx.violations.push(`FORBIDDEN_HTML_SINK:${prop}`);
  if (prop === 'createRequire' || prop === 'dlopen' || prop === 'getBuiltinModule') {
    ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
  }
  if (prop === 'constructor' && isFunctionOrProtoTargetNode(node.object, ctx)) {
    ctx.violations.push('FORBIDDEN_CONSTRUCTOR_ESCAPE');
  }
}

function inspectRemoteIdentCall(node, ctx) {
  const fnName = node.callee.name;
  if (FORBIDDEN_GLOBAL_CALLS.has(fnName) || ctx.evalAliases.has(fnName)) ctx.violations.push(`FORBIDDEN_GLOBAL_CALL:${fnName}`);
  if (fnName === 'Function') ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
  if (fnName === 'importScripts') ctx.violations.push('FORBIDDEN_IMPORT_SCRIPTS');
  if (FORBIDDEN_STRING_TIMER_CALLS.has(fnName) && isStringOrTemplateNode(node.arguments[0], ctx)) {
    ctx.violations.push(`FORBIDDEN_STRING_TIMER:${fnName}`);
  }
  if (fnName !== 'require') return;
  if (ctx.deferRequireCheck || ctx.inVerifiedSubtreeDepth > 0) return;
  const arg = node.arguments[0];
  if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string') {
    ctx.violations.push('FORBIDDEN_DYNAMIC_REQUIRE');
  } else if (!ctx.isHostBundle || !ALLOWED_REMOTE_REQUIRE_RE.test(arg.value)) {
    ctx.violations.push(`FORBIDDEN_EXTERNAL_REQUIRE:${arg.value}`);
  }
}

function checkRemoteElementCreateCall(tagNode, ctx) {
  const tagLit = getStaticStringLiteral(tagNode, ctx);
  const normTag = typeof tagLit === 'string' ? tagLit.trim().toLowerCase() : '';
  if (normTag && FORBIDDEN_CREATE_ELEMENT_TAGS.has(normTag)) {
    ctx.violations.push(normTag === 'script' ? 'FORBIDDEN_SCRIPT_ELEMENT_CREATE' : `FORBIDDEN_ELEMENT_CREATE:${normTag}`);
  }
}

function checkRemoteSetAttrCall(attrNode, ctx) {
  const attrLit = getStaticStringLiteral(attrNode, ctx);
  if (typeof attrLit !== 'string') return;
  const trimmed = attrLit.trim();
  if (/^on/i.test(trimmed) || trimmed.toLowerCase() === 'srcdoc') {
    ctx.violations.push('FORBIDDEN_INLINE_EVENT_ATTR');
  }
}

function inspectRemoteDomAttrOrTagCall(methodName, args, ctx) {
  if (methodName === 'createElement') return checkRemoteElementCreateCall(args[0], ctx);
  if (methodName === 'createElementNS') return checkRemoteElementCreateCall(args[1], ctx);
  if (methodName === 'setAttribute') return checkRemoteSetAttrCall(args[0], ctx);
  if (methodName === 'setAttributeNS') return checkRemoteSetAttrCall(args[1], ctx);
  if (methodName === 'createPolicy' && args[0]) {
    const polName = getStaticStringLiteral(args[0], ctx);
    if (typeof polName === 'string' && polName.toLowerCase() === 'default') {
      ctx.violations.push('FORBIDDEN_DEFAULT_TRUSTED_TYPES_POLICY');
    }
  }
}

function checkRemoteGlobalScopeCall(methodName, args, ctx) {
  if (FORBIDDEN_GLOBAL_CALLS.has(methodName)) ctx.violations.push(`FORBIDDEN_GLOBAL_CALL:${methodName}`);
  if (FORBIDDEN_STRING_TIMER_CALLS.has(methodName) && isStringOrTemplateNode(args[0], ctx)) {
    ctx.violations.push(`FORBIDDEN_STRING_TIMER:${methodName}`);
  }
  if (methodName === 'Function') ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
  if (methodName === 'importScripts') ctx.violations.push('FORBIDDEN_IMPORT_SCRIPTS');
}

function inspectObjectSinkKeys(objNode, targetNode, violationPrefix, ctx) {
  if (!objNode || objNode.type !== 'ObjectExpression' || !Array.isArray(objNode.properties)) return;
  const isDocTarget = isDocumentObject(targetNode, ctx);
  for (let i = 0; i < objNode.properties.length; i += 1) {
    const p = objNode.properties[i];
    if (!p || p.type !== 'Property') continue;
    const k = p.computed ? evalStaticString(p.key, ctx) : readStaticPropKey(p);
    if (!k) continue;
    if (FORBIDDEN_HTML_SINK_PROPERTIES.has(k)) {
      ctx.violations.push(`${violationPrefix}:${k}`);
    } else if (k === 'domain' && isDocTarget) {
      ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_ASSIGN');
    } else if (k === 'registerModules') {
      ctx.violations.push('FORBIDDEN_DYNAMIC_REGISTER_MODULES_ASSIGN');
    }
  }
}

function inspectPropertySinkCall(targetNode, propNode, violationPrefix, ctx) {
  const prop = evalStaticString(propNode, ctx);
  if (!prop) return;
  if (FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) {
    ctx.violations.push(`${violationPrefix}:${prop}`);
  } else if (prop === 'domain' && isDocumentObject(targetNode, ctx)) {
    ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_ASSIGN');
  } else if (prop === 'registerModules') {
    ctx.violations.push('FORBIDDEN_DYNAMIC_REGISTER_MODULES_ASSIGN');
  }
}

function checkRemoteReflectCall(methodName, args, ctx) {
  if (methodName === 'construct') {
    const arg0Tags = inferExprTags(args[0], ctx);
    if (arg0Tags.has(AST_TAG.FUNCTION) || arg0Tags.has(AST_TAG.CONSTRUCTOR)) {
      ctx.violations.push('FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION');
    }
    if (arg0Tags.has(AST_TAG.WORKER)) {
      ctx.violations.push('FORBIDDEN_WORKER_CONSTRUCTOR:Worker');
    }
    if (arg0Tags.has(AST_TAG.PROXY) && args[1]?.type === 'ArrayExpression' && isCodeExecTagSet(inferExprTags(args[1].elements[0], ctx))) {
      ctx.violations.push('FORBIDDEN_PROXY_CODE_EXEC');
    }
  }
  if (methodName === 'apply') {
    const arg0Tags = inferExprTags(args[0], ctx);
    if (isCodeExecTagSet(arg0Tags)) ctx.violations.push('FORBIDDEN_REFLECT_APPLY_EVAL');
    if (arg0Tags.has(AST_TAG.TIMER_FN)) ctx.violations.push('FORBIDDEN_TIMER_STRING_EVAL');
  }
  if (methodName === 'set' || methodName === 'defineProperty') {
    inspectPropertySinkCall(args[0], args[1], methodName === 'set' ? 'FORBIDDEN_REFLECT_SET_SINK' : 'FORBIDDEN_DEFINE_PROPERTY_SINK', ctx);
  }
  if (methodName === 'get') {
    const prop = evalStaticString(args[1], ctx);
    if (prop === 'createRequire' || prop === 'dlopen' || prop === 'getBuiltinModule') {
      ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
    }
  }
  if (methodName === 'getOwnPropertyDescriptor') {
    const prop = evalStaticString(args[1], ctx);
    if (prop && FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) {
      ctx.violations.push(`FORBIDDEN_HTML_SINK_DESCRIPTOR:${prop}`);
    } else if (prop === 'domain') {
      ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR');
    } else if (prop === 'createRequire' || prop === 'dlopen' || prop === 'getBuiltinModule') {
      ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
    }
  }
}

function checkRemoteObjectCall(methodName, args, ctx) {
  if (methodName === 'assign') {
    for (let i = 1; i < args.length; i += 1) {
      inspectObjectSinkKeys(args[i], args[0], 'FORBIDDEN_OBJECT_ASSIGN_SINK', ctx);
    }
  } else if (methodName === 'defineProperty') {
    inspectPropertySinkCall(args[0], args[1], 'FORBIDDEN_DEFINE_PROPERTY_SINK', ctx);
  } else if (methodName === 'defineProperties') {
    inspectObjectSinkKeys(args[1], args[0], 'FORBIDDEN_DEFINE_PROPERTY_SINK', ctx);
  } else if (methodName === 'getOwnPropertyDescriptor') {
    const prop = evalStaticString(args[1], ctx);
    if (prop && FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) {
      ctx.violations.push(`FORBIDDEN_HTML_SINK_DESCRIPTOR:${prop}`);
    } else if (prop === 'domain') {
      ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR');
    } else if (prop === 'createRequire' || prop === 'dlopen' || prop === 'getBuiltinModule') {
      ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
    }
  }
}

function inspectRemoteReflectOrGlobalMemberCall(methodName, calleeObj, args, ctx) {
  if (FORBIDDEN_DOC_METHODS.has(methodName) && isDocumentObject(calleeObj, ctx)) {
    ctx.violations.push(`FORBIDDEN_DOCUMENT_SINK:document.${methodName}`);
  }
  if (FORBIDDEN_DOM_PARSER_METHODS.has(methodName)) ctx.violations.push(`FORBIDDEN_DOM_PARSER_SINK:${methodName}`);
  if (isGlobalScopeObject(calleeObj, ctx)) checkRemoteGlobalScopeCall(methodName, args, ctx);
  if (isReflectObject(calleeObj, ctx)) checkRemoteReflectCall(methodName, args, ctx);
  if (inferExprTags(calleeObj, ctx).has(AST_TAG.OBJECT)) checkRemoteObjectCall(methodName, args, ctx);
}

function inspectRemoteCalleeTagCall(calleeTags, args, ctx) {
  if (calleeTags.has(AST_TAG.EVAL)) ctx.violations.push('FORBIDDEN_GLOBAL_CALL:eval');
  if (calleeTags.has(AST_TAG.FUNCTION)) ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
  if (calleeTags.has(AST_TAG.CONSTRUCTOR)) ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
  if (calleeTags.has(AST_TAG.IMPORT_SCRIPTS)) ctx.violations.push('FORBIDDEN_IMPORT_SCRIPTS');
  if (calleeTags.has(AST_TAG.HTML_SINK_SETTER)) ctx.violations.push('FORBIDDEN_HTML_SINK_DESCRIPTOR_CALL');
  if (calleeTags.has(AST_TAG.TIMER_FN) && args[0] && args[0].type !== 'ArrowFunctionExpression' && args[0].type !== 'FunctionExpression') {
    ctx.violations.push('FORBIDDEN_TIMER_STRING_EVAL');
  }
  if (calleeTags.has(AST_TAG.OBJECT_ASSIGN)) {
    for (let i = 1; i < args.length; i += 1) {
      inspectObjectSinkKeys(args[i], args[0], 'FORBIDDEN_OBJECT_ASSIGN_SINK', ctx);
    }
  }
  if (calleeTags.has(AST_TAG.DEFINE_PROPERTY)) {
    inspectPropertySinkCall(args[0], args[1], 'FORBIDDEN_DEFINE_PROPERTY_SINK', ctx);
  }
  if (calleeTags.has(AST_TAG.DEFINE_PROPERTIES)) {
    inspectObjectSinkKeys(args[1], args[0], 'FORBIDDEN_DEFINE_PROPERTY_SINK', ctx);
  }
  if (calleeTags.has(AST_TAG.REFLECT_SET)) {
    inspectPropertySinkCall(args[0], args[1], 'FORBIDDEN_REFLECT_SET_SINK', ctx);
  }
  if (calleeTags.has(AST_TAG.REFLECT_CONSTRUCT)) {
    checkRemoteReflectCall('construct', args, ctx);
  }
  if (calleeTags.has(AST_TAG.REFLECT_APPLY)) {
    checkRemoteReflectCall('apply', args, ctx);
  }
  if (calleeTags.has(AST_TAG.GET_OWN_PROP_DESC)) {
    const prop = evalStaticString(args[1], ctx);
    if (prop && FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) {
      ctx.violations.push(`FORBIDDEN_HTML_SINK_DESCRIPTOR:${prop}`);
    } else if (prop === 'domain') {
      ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR');
    } else if (prop === 'createRequire' || prop === 'dlopen' || prop === 'getBuiltinModule') {
      ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
    }
  }
}

function inspectRemoteCallExpr(node, ctx) {
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  if (node.callee?.type === 'SequenceExpression') {
    const lastExpr = node.callee.expressions[node.callee.expressions.length - 1];
    if (isCodeExecTagSet(inferExprTags(lastExpr, ctx))) {
      ctx.violations.push('FORBIDDEN_INDIRECT_EVAL');
    }
  }
  inspectHostIifePackedAddonsArg(node, ctx);
  const calleeTags = inferExprTags(node.callee, ctx);
  inspectRemoteCalleeTagCall(calleeTags, args, ctx);
  if (node.callee?.type === 'Identifier') inspectRemoteIdentCall(node, ctx);
  if (node.callee?.type !== 'MemberExpression') return;
  const methodName = getStaticMemberName(node.callee, ctx);
  if (methodName === 'call' || methodName === 'apply' || methodName === 'bind') {
    const recvTags = inferExprTags(node.callee.object, ctx);
    if (recvTags.has(AST_TAG.HTML_SINK_SETTER)) ctx.violations.push('FORBIDDEN_HTML_SINK_DESCRIPTOR_CALL');
    else if (recvTags.has(AST_TAG.EVAL)) ctx.violations.push('FORBIDDEN_GLOBAL_CALL:eval');
    else if (recvTags.has(AST_TAG.FUNCTION)) ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
    else if (recvTags.has(AST_TAG.CONSTRUCTOR)) ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
    else if (recvTags.has(AST_TAG.IMPORT_SCRIPTS)) ctx.violations.push('FORBIDDEN_IMPORT_SCRIPTS');
    else if (recvTags.has(AST_TAG.TIMER_FN)) ctx.violations.push('FORBIDDEN_TIMER_STRING_EVAL');
  }
  if (methodName === 'registerAddon' && !isHostFacadeRegisterAddonDelegation(node, ctx)) {
    if (ctx.isHostBundle && ctx.fnStack.length > 0) {
      ctx.violations.push('FORBIDDEN_HOST_CLOSURE_ADDON_DESCRIPTOR');
    }
    const resolvedDesc = resolveStaticDescriptorArg(args[0], ctx);
    if (!resolvedDesc) {
      ctx.violations.push('FORBIDDEN_UNRESOLVED_ADDON_DESCRIPTOR');
    } else {
      inspectPackedAddonObjectNode(resolvedDesc, ctx);
    }
  }
  if (methodName === 'constructor') ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
  if (!methodName) return;
  inspectRemoteReflectOrGlobalMemberCall(methodName, node.callee.object, args, ctx);
  inspectRemoteDomAttrOrTagCall(methodName, args, ctx);
}

function isHostBootstrapSanitizerObject(objNode, ctx) {
  if (!ctx.isHostBundle || ctx.fnStack.length === 0) return false;
  const topFn = ctx.fnStack[ctx.fnStack.length - 1];
  if (topFn.type !== 'FunctionDeclaration' || topFn.id?.name !== 'sanitizeExternalAddonDescriptor') return false;
  if (!objNode || objNode.type !== 'ObjectExpression' || !Array.isArray(objNode.properties)) return false;
  let foundRegProp = false;
  for (let i = 0; i < objNode.properties.length; i += 1) {
    const prop = objNode.properties[i];
    if (!prop || prop.type !== 'Property' || prop.computed) return false;
    const key = readStaticPropKey(prop);
    if (key !== 'registerModules') continue;
    foundRegProp = true;
    // Allow only non-function pass-through (`typeof rawRegister === 'function' ? rawRegister : null`), never inline function bodies.
    const val = prop.value;
    const isSafePassThrough =
      val &&
      val.type === 'ConditionalExpression' &&
      val.test?.type === 'BinaryExpression' &&
      val.test.operator === '===' &&
      val.test.left?.type === 'UnaryExpression' &&
      val.test.left.operator === 'typeof' &&
      val.test.left.argument?.type === 'Identifier' &&
      val.test.right?.type === 'Literal' &&
      val.test.right.value === 'function' &&
      val.consequent?.type === 'Identifier' &&
      val.consequent.name === val.test.left.argument.name &&
      val.alternate?.type === 'Literal' &&
      val.alternate.value === null;
    if (!isSafePassThrough) return false;
  }
  return foundRegProp;
}

function inspectRemoteAssignExpr(node, ctx) {
  if (node.left?.type === 'Identifier') {
    const rightTags = inferExprTags(node.right, ctx);
    const binding = lookupLexicalBinding(node.left.name, ctx) || getOrCreateCurrentScopeBinding(node.left.name, ctx);
    if (binding) {
      if (!binding.tags) binding.tags = new Set();
      for (const t of rightTags) binding.tags.add(t);
      const s = evalStaticString(node.right, ctx);
      binding.strVal = typeof s === 'string' ? s : null;
      const a = evalStaticArray(node.right, ctx);
      binding.arrVal = a || null;
    }
    if (rightTags.has(AST_TAG.EVAL)) {
      ctx.evalAliases.add(node.left.name);
      ctx.violations.push(`FORBIDDEN_EVAL_ALIAS:${node.left.name}`);
    }
    return;
  }
  if (node.left?.type !== 'MemberExpression') return;
  const prop = getStaticMemberName(node.left, ctx);
  if (prop === 'registerModules') {
    ctx.violations.push('FORBIDDEN_DYNAMIC_REGISTER_MODULES_ASSIGN');
  } else if (prop === 'domain' && isDocumentObject(node.left.object, ctx)) {
    ctx.violations.push('FORBIDDEN_DOCUMENT_DOMAIN_ASSIGN');
  } else if (prop && FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) {
    ctx.violations.push(`FORBIDDEN_HTML_SINK:${prop}`);
  }
}

function inspectRemoteAstNode(node, parent, ctx) {
  if (node.type === 'VariableDeclarator') inspectRemoteVarDeclarator(node, ctx);
  else if (node.type === 'AssignmentExpression') inspectRemoteAssignExpr(node, ctx);
  else if (node.type === 'TaggedTemplateExpression') inspectRemoteTaggedTemplate(node, ctx);
  else if (
    node.type === 'ObjectExpression' &&
    (isObjectExpressionWithKey(node, 'registerModules', ctx) || isSuspectedComputedAddonDescriptor(node, ctx)) &&
    !isHostBootstrapSanitizerObject(node, ctx)
  ) {
    if (ctx.isHostBundle && ctx.fnStack.length > 0) {
      ctx.violations.push('FORBIDDEN_HOST_CLOSURE_ADDON_DESCRIPTOR');
    }
    inspectPackedAddonObjectNode(node, ctx);
  } else if (node.type === 'ImportExpression') ctx.violations.push('FORBIDDEN_DYNAMIC_IMPORT');
  else if (node.type === 'ImportDeclaration') ctx.violations.push('FORBIDDEN_STATIC_IMPORT');
  else if (node.type === 'WithStatement') ctx.violations.push('FORBIDDEN_WITH_STATEMENT');
  else if (node.type === 'NewExpression') inspectRemoteNewExpr(node, ctx);
  else if (node.type === 'MemberExpression') inspectRemoteMemberExpr(node, ctx);
  else if (node.type === 'CallExpression') inspectRemoteCallExpr(node, ctx);
  else if (
    node.type === 'Identifier' &&
    node.name === 'eval' &&
    !(parent?.type === 'MemberExpression' && !parent.computed && parent.property === node) &&
    !(parent?.type === 'Property' && !parent.computed && parent.key === node)
  ) {
    ctx.violations.push('FORBIDDEN_GLOBAL_CALL:eval');
  }
}

function recordScopeConstBindings(blockStmts, scopeMap) {
  for (let i = 0; i < blockStmts.length; i += 1) {
    const s = blockStmts[i];
    if (s && s.type === 'VariableDeclaration') {
      for (const d of s.declarations || []) {
        if (d?.id?.type === 'Identifier') {
          scopeMap.set(d.id.name, {
            isImmutableObj: s.kind === 'const' && d.init?.type === 'ObjectExpression',
            node: d.init || null,
            strVal: null,
            arrVal: null,
            tags: new Set(),
          });
        }
      }
    }
  }
}

function recordFunctionParamBindings(fnNode, scopeMap) {
  const params = Array.isArray(fnNode?.params) ? fnNode.params : [];
  const names = new Set();
  for (let i = 0; i < params.length; i += 1) {
    collectPatternBindingIdentifiers(params[i], names);
  }
  for (const name of names) {
    if (!scopeMap.has(name)) {
      scopeMap.set(name, { isImmutableObj: false, node: null, strVal: null, arrVal: null, tags: new Set() });
    }
  }
}

function walkRemoteBundleAst(node, parent, ctx) {
  if (!node || typeof node !== 'object') return;
  const isVerifiedSubtree = ctx.verifiedBundleSubtrees.has(node);
  if (isVerifiedSubtree) ctx.inVerifiedSubtreeDepth += 1;

  const isFn = node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';
  if (isFn) ctx.fnStack.push(node);

  let pushedScope = false;
  if (node.type === 'Program' || node.type === 'BlockStatement') {
    const scopeMap = new Map();
    if (Array.isArray(node.body)) recordScopeConstBindings(node.body, scopeMap);
    ctx.lexicalScopeStack.push(scopeMap);
    pushedScope = true;
  } else if (isFn && !(parent?.type === 'CallExpression' && parent.callee === node)) {
    const fnScope = new Map();
    recordFunctionParamBindings(node, fnScope);
    ctx.lexicalScopeStack.push(fnScope);
    pushedScope = true;
  } else if (
    node.type === 'CallExpression' &&
    (node.callee?.type === 'FunctionExpression' || node.callee?.type === 'ArrowFunctionExpression')
  ) {
    const iifeScope = new Map();
    const params = Array.isArray(node.callee.params) ? node.callee.params : [];
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    for (let i = 0; i < params.length; i += 1) {
      if (params[i]?.type === 'Identifier' && args[i]) {
        iifeScope.set(params[i].name, {
          isImmutableObj: args[i].type === 'ObjectExpression',
          node: args[i],
          strVal: evalStaticString(args[i], ctx),
          arrVal: evalStaticArray(args[i], ctx),
          tags: inferExprTags(args[i], ctx),
        });
      }
    }
    ctx.lexicalScopeStack.push(iifeScope);
    pushedScope = true;
  }

  inspectRemoteAstNode(node, parent, ctx);
  const keys = Object.keys(node);
  for (let i = 0; i < keys.length; i += 1) {
    const val = node[keys[i]];
    if (Array.isArray(val)) {
      for (let j = 0; j < val.length; j += 1) walkRemoteBundleAst(val[j], node, ctx);
    } else if (val && typeof val.type === 'string') {
      walkRemoteBundleAst(val, node, ctx);
    }
  }

  if (pushedScope) ctx.lexicalScopeStack.pop();
  if (isFn) ctx.fnStack.pop();
  if (isVerifiedSubtree) ctx.inVerifiedSubtreeDepth -= 1;
}

function isConsoleWarnGuardCondition(testNode) {
  if (!testNode || testNode.type !== 'LogicalExpression' || testNode.operator !== '&&') return false;
  const isTypeofConsole = (n) =>
    n?.type === 'BinaryExpression' &&
    n.operator === '!==' &&
    n.left?.type === 'UnaryExpression' &&
    n.left.operator === 'typeof' &&
    n.left.argument?.type === 'Identifier' &&
    n.left.argument.name === 'console' &&
    n.right?.type === 'Literal' &&
    n.right.value === 'undefined';
  const isTypeofWarn = (n) =>
    n?.type === 'BinaryExpression' &&
    n.operator === '===' &&
    n.left?.type === 'UnaryExpression' &&
    n.left.operator === 'typeof' &&
    n.left.argument?.type === 'MemberExpression' &&
    !n.left.argument.computed &&
    n.left.argument.object?.name === 'console' &&
    n.left.argument.property?.name === 'warn' &&
    n.right?.type === 'Literal' &&
    n.right.value === 'function';
  return isTypeofConsole(testNode.left) && isTypeofWarn(testNode.right);
}

function isAllowedBootWarnArg(argNode, paramName) {
  if (!argNode) return false;
  if (argNode.type === 'Literal' && typeof argNode.value === 'string') return true;
  if (
    argNode.type === 'LogicalExpression' &&
    argNode.operator === '||' &&
    argNode.left?.type === 'MemberExpression' &&
    !argNode.left.computed &&
    argNode.left.object?.name === paramName &&
    (argNode.left.property?.name === 'reason' || argNode.left.property?.name === 'error') &&
    argNode.right?.type === 'Literal' &&
    typeof argNode.right.value === 'string'
  ) {
    return true;
  }
  const altArgs = argNode.alternate?.['arguments'];
  return Boolean(
    argNode.type === 'ConditionalExpression' &&
      argNode.test?.type === 'LogicalExpression' &&
      argNode.test.operator === '&&' &&
      argNode.test.left?.name === paramName &&
      argNode.test.right?.type === 'MemberExpression' &&
      !argNode.test.right.computed &&
      argNode.test.right.object?.name === paramName &&
      argNode.test.right.property?.name === 'message' &&
      argNode.consequent?.type === 'MemberExpression' &&
      !argNode.consequent.computed &&
      argNode.consequent.object?.name === paramName &&
      argNode.consequent.property?.name === 'message' &&
      argNode.alternate?.type === 'CallExpression' &&
      argNode.alternate.callee?.name === 'String' &&
      Array.isArray(altArgs) &&
      altArgs.length === 1 &&
      altArgs[0]?.name === paramName
  );
}

function flattenLogicalAnd(expr, out = []) {
  if (!expr) return out;
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    flattenLogicalAnd(expr.left, out);
    flattenLogicalAnd(expr.right, out);
  } else {
    out.push(expr);
  }
  return out;
}

function isAllowedConsoleWarnStmt(stmt, paramName = null) {
  if (!stmt || stmt.type !== 'IfStatement' || stmt.alternate) return false;
  let condOk = isConsoleWarnGuardCondition(stmt.test);
  if (!condOk && paramName && stmt.test?.type === 'LogicalExpression' && stmt.test.operator === '&&') {
    const terms = flattenLogicalAnd(stmt.test);
    if (terms.length === 4) {
      const isResOkFalse =
        terms[0]?.type === 'Identifier' &&
        terms[0].name === paramName &&
        terms[1]?.type === 'BinaryExpression' &&
        terms[1].operator === '===' &&
        terms[1].left?.type === 'MemberExpression' &&
        !terms[1].left.computed &&
        terms[1].left.object?.name === paramName &&
        terms[1].left.property?.name === 'ok' &&
        terms[1].right?.type === 'Literal' &&
        terms[1].right.value === false;
      const tailAnd = { type: 'LogicalExpression', operator: '&&', left: terms[2], right: terms[3] };
      condOk = Boolean(isResOkFalse && isConsoleWarnGuardCondition(tailAnd));
    }
  }
  if (!condOk) return false;
  const body = stmt.consequent?.type === 'BlockStatement' ? stmt.consequent.body : [];
  if (body.length !== 1 || body[0].type !== 'ExpressionStatement' || body[0].expression?.type !== 'CallExpression') {
    return false;
  }
  const call = body[0].expression;
  if (
    call.callee?.type !== 'MemberExpression' ||
    call.callee.computed ||
    call.callee.object?.name !== 'console' ||
    call.callee.property?.name !== 'warn'
  ) {
    return false;
  }
  return call.arguments.every((a) => isAllowedBootWarnArg(a, paramName));
}

function isAllowedBootPromiseCallback(fnNode) {
  if (!fnNode || fnNode.type !== 'FunctionExpression' || fnNode.async || fnNode.generator) return false;
  if (fnNode.params.length !== 1 || fnNode.params[0]?.type !== 'Identifier') return false;
  const body = fnNode.body?.type === 'BlockStatement' ? fnNode.body.body : [];
  return body.length === 1 && isAllowedConsoleWarnStmt(body[0], fnNode.params[0].name);
}

function isAllowedRtMissingGuard(stmt, rtName) {
  if (!stmt || stmt.type !== 'IfStatement' || stmt.alternate) return false;
  const body = stmt.consequent?.type === 'BlockStatement' ? stmt.consequent.body : [];
  if (body.length === 1 && body[0].type === 'ReturnStatement' && !body[0].argument) {
    return Boolean(stmt.test && isRtGuardExpr(stmt.test, rtName));
  }
  if (
    body.length === 2 &&
    isAllowedConsoleWarnStmt(body[0], null) &&
    body[1].type === 'ReturnStatement' &&
    !body[1].argument
  ) {
    return Boolean(stmt.test && isRtGuardExpr(stmt.test, rtName));
  }
  return false;
}

function isRtGuardExpr(expr, rtName) {
  if (!expr) return false;
  if (expr.type === 'UnaryExpression' && expr.operator === '!' && expr.argument?.name === rtName) return true;
  if (
    expr.type === 'BinaryExpression' &&
    expr.operator === '!==' &&
    expr.left?.type === 'UnaryExpression' &&
    expr.left.operator === 'typeof' &&
    expr.left.argument?.type === 'MemberExpression' &&
    !expr.left.argument.computed &&
    expr.left.argument.object?.name === rtName &&
    (expr.left.argument.property?.name === 'registerAddon' || expr.left.argument.property?.name === 'bootRemoteWebHost') &&
    expr.right?.type === 'Literal' &&
    expr.right.value === 'function'
  ) {
    return true;
  }
  if (expr.type === 'LogicalExpression' && expr.operator === '||') {
    return isRtGuardExpr(expr.left, rtName) && isRtGuardExpr(expr.right, rtName);
  }
  return false;
}

function isAllowedBootCallStmt(stmt, rtName) {
  if (!stmt || stmt.type !== 'ExpressionStatement') return false;
  const expr = stmt.expression;
  const isBootInvoke = (n) =>
    n?.type === 'CallExpression' &&
    n.callee?.type === 'MemberExpression' &&
    !n.callee.computed &&
    n.callee.object?.name === rtName &&
    n.callee.property?.name === 'bootRemoteWebHost' &&
    n.arguments.length === 0;
  const isPromiseResolveBoot = (n) =>
    n?.type === 'CallExpression' &&
    n.callee?.type === 'MemberExpression' &&
    !n.callee.computed &&
    n.callee.object?.name === 'Promise' &&
    n.callee.property?.name === 'resolve' &&
    n.arguments.length === 1 &&
    isBootInvoke(n.arguments[0]);

  if (isBootInvoke(expr) || isPromiseResolveBoot(expr)) return true;
  if (expr?.type === 'CallExpression' && expr.callee?.type === 'MemberExpression' && !expr.callee.computed) {
    if (expr.callee.property?.name === 'catch' && expr.arguments.length === 1 && isAllowedBootPromiseCallback(expr.arguments[0])) {
      const inner = expr.callee.object;
      if (
        inner?.type === 'CallExpression' &&
        inner.callee?.type === 'MemberExpression' &&
        !inner.callee.computed &&
        inner.callee.property?.name === 'then' &&
        inner.arguments.length === 1 &&
        isAllowedBootPromiseCallback(inner.arguments[0])
      ) {
        return isPromiseResolveBoot(inner.callee.object);
      }
      return isPromiseResolveBoot(inner);
    }
    if (expr.callee.property?.name === 'then' && expr.arguments.length === 1 && isAllowedBootPromiseCallback(expr.arguments[0])) {
      return isPromiseResolveBoot(expr.callee.object);
    }
  }
  return false;
}

function isAllowedRtConstDecl(stmt) {
  if (!stmt || stmt.type !== 'VariableDeclaration' || stmt.kind !== 'const' || stmt.declarations.length !== 1) return null;
  const decl = stmt.declarations[0];
  if (decl?.id?.type !== 'Identifier' || !decl.init) return null;
  const isGlobalHostProp = (n) =>
    n?.type === 'MemberExpression' &&
    !n.computed &&
    n.object?.name === 'globalThis' &&
    n.property?.name === '__addonHostRemoteRuntime';
  if (isGlobalHostProp(decl.init)) return decl.id.name;
  if (
    decl.init.type === 'ConditionalExpression' &&
    decl.init.test?.type === 'BinaryExpression' &&
    decl.init.test.operator === '!==' &&
    decl.init.test.left?.type === 'UnaryExpression' &&
    decl.init.test.left.operator === 'typeof' &&
    decl.init.test.left.argument?.name === 'globalThis' &&
    decl.init.test.right?.type === 'Literal' &&
    decl.init.test.right.value === 'undefined' &&
    isGlobalHostProp(decl.init.consequent) &&
    decl.init.alternate?.type === 'Literal' &&
    decl.init.alternate.value === null
  ) {
    return decl.id.name;
  }
  return null;
}

function validateCanonicalWrapperBody(stmts, descParamName, descriptorSet, violations) {
  let rtName = null;
  let localDescName = descParamName;
  let sawRegisterCall = false;

  for (let i = 0; i < stmts.length; i += 1) {
    const s = stmts[i];
    if (isStrictUseStrictDirective(s)) continue;
    if (!localDescName && s.type === 'VariableDeclaration' && s.kind === 'const' && s.declarations.length === 1) {
      const d = s.declarations[0];
      if (d?.id?.type === 'Identifier' && d.init && descriptorSet.has(d.init)) {
        localDescName = d.id.name;
        continue;
      }
    }
    const maybeRt = isAllowedRtConstDecl(s);
    if (maybeRt && !rtName) {
      rtName = maybeRt;
      continue;
    }
    if (rtName && isAllowedRtMissingGuard(s, rtName)) continue;
    if (
      rtName &&
      s.type === 'ExpressionStatement' &&
      s.expression?.type === 'CallExpression' &&
      s.expression.callee?.type === 'MemberExpression' &&
      !s.expression.callee.computed &&
      s.expression.callee.object?.name === rtName &&
      s.expression.callee.property?.name === 'registerAddon' &&
      s.expression.arguments.length === 1
    ) {
      const arg = s.expression.arguments[0];
      const argOk = descriptorSet.has(arg) || (localDescName && arg?.type === 'Identifier' && arg.name === localDescName);
      if (argOk) {
        sawRegisterCall = true;
        continue;
      }
    }
    if (rtName && isAllowedBootCallStmt(s, rtName)) continue;
    violations.push('FORBIDDEN_BUNDLE_WRAPPER_STATEMENT');
    return;
  }
  if (!sawRegisterCall) {
    violations.push('FORBIDDEN_BUNDLE_WRAPPER_STATEMENT');
  }
}

function validateNonHostOuterWrapper(programAst, extractedDescriptors, violations) {
  const descriptorSet = new Set(extractedDescriptors.map((d) => d.descriptorNode));
  const stmts = (programAst.body || []).filter((s) => !isStrictUseStrictDirective(s));
  if (
    stmts.length === 1 &&
    stmts[0].type === 'ExpressionStatement' &&
    stmts[0].expression?.type === 'CallExpression' &&
    stmts[0].expression.callee?.type === 'FunctionExpression' &&
    !stmts[0].expression.callee.async &&
    !stmts[0].expression.callee.generator
  ) {
    const iife = stmts[0].expression;
    const params = iife.callee.params || [];
    const args = iife.arguments || [];
    if (params.length === 1 && params[0]?.type === 'Identifier' && args.length === 1 && descriptorSet.has(args[0])) {
      validateCanonicalWrapperBody(iife.callee.body?.body || [], params[0].name, descriptorSet, violations);
      return;
    }
    if (params.length === 0 && args.length === 0) {
      validateCanonicalWrapperBody(iife.callee.body?.body || [], null, descriptorSet, violations);
      return;
    }
  }
  validateCanonicalWrapperBody(stmts, null, descriptorSet, violations);
}

function collectPatternBindingIdentifiers(pat, targetSet) {
  if (!pat || typeof pat !== 'object') return;
  if (pat.type === 'Identifier') targetSet.add(pat.name);
  else if (pat.type === 'AssignmentPattern') collectPatternBindingIdentifiers(pat.left, targetSet);
  else if (pat.type === 'RestElement') collectPatternBindingIdentifiers(pat.argument, targetSet);
  else if (pat.type === 'ArrayPattern') {
    for (const el of pat.elements || []) collectPatternBindingIdentifiers(el, targetSet);
  } else if (pat.type === 'ObjectPattern') {
    for (const p of pat.properties || []) {
      collectPatternBindingIdentifiers(p?.type === 'RestElement' ? p.argument : p?.value, targetSet);
    }
  }
}

function collectOuterDeclaredNames(programAst, prunedSubtrees) {
  const names = new Set();
  function walk(node) {
    if (!node || typeof node !== 'object' || prunedSubtrees.has(node)) return;
    if (Array.isArray(node)) {
      for (const it of node) walk(it);
      return;
    }
    if (node.type === 'VariableDeclarator') collectPatternBindingIdentifiers(node.id, names);
    else if (node.type === 'CatchClause' && node.param) collectPatternBindingIdentifiers(node.param, names);
    else if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      if (node.id?.type === 'Identifier') names.add(node.id.name);
      for (const p of node.params || []) collectPatternBindingIdentifiers(p, names);
    } else if ((node.type === 'ClassDeclaration' || node.type === 'ClassExpression') && node.id?.type === 'Identifier') {
      names.add(node.id.name);
    }
    for (const k of Object.keys(node)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc' && k !== 'type') walk(node[k]);
    }
  }
  walk(programAst);
  return names;
}

function checkModuleFreeOuterLexicalCapture(fnNode, outerDeclaredNames, violations) {
  if (!fnNode || outerDeclaredNames.size === 0) return;
  const localStack = [new Set(REMOTE_WRAPPER_PARAMS)];
  function isBoundLocally(name) {
    for (let i = localStack.length - 1; i >= 0; i -= 1) {
      if (localStack[i].has(name)) return true;
    }
    return false;
  }
  function collectDeclNames(pat, targetSet) {
    if (!pat || typeof pat !== 'object') return;
    if (pat.type === 'Identifier') targetSet.add(pat.name);
    else if (pat.type === 'AssignmentPattern') collectDeclNames(pat.left, targetSet);
    else if (pat.type === 'RestElement') collectDeclNames(pat.argument, targetSet);
    else if (pat.type === 'ArrayPattern') {
      for (const el of pat.elements || []) collectDeclNames(el, targetSet);
    } else if (pat.type === 'ObjectPattern') {
      for (const p of pat.properties || []) collectDeclNames(p?.type === 'RestElement' ? p.argument : p?.value, targetSet);
    }
  }
  function walk(node, parent, parentKey) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const it of node) walk(it, parent, parentKey);
      return;
    }
    const isScope =
      node.type === 'BlockStatement' ||
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'CatchClause';
    let pushed = false;
    if (isScope) {
      const s = new Set();
      if (node.id?.type === 'Identifier') s.add(node.id.name);
      if (Array.isArray(node.params)) {
        for (const p of node.params) collectDeclNames(p, s);
      }
      if (node.type === 'CatchClause' && node.param) collectDeclNames(node.param, s);
      if (node.type === 'BlockStatement' && Array.isArray(node.body)) {
        for (const st of node.body) {
          if (st?.type === 'VariableDeclaration') {
            for (const d of st.declarations || []) collectDeclNames(d?.id, s);
          } else if ((st?.type === 'FunctionDeclaration' || st?.type === 'ClassDeclaration') && st.id?.type === 'Identifier') {
            s.add(st.id.name);
          }
        }
      }
      localStack.push(s);
      pushed = true;
    }
    if (node.type === 'Identifier') {
      const nonVal =
        (parent?.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) ||
        (parent?.type === 'Property' && parentKey === 'key' && !parent.computed && !parent.shorthand) ||
        ((parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && parentKey === 'key' && !parent.computed) ||
        (parent?.type === 'VariableDeclarator' && parentKey === 'id') ||
        ((parent?.type === 'FunctionDeclaration' || parent?.type === 'FunctionExpression' || parent?.type === 'ClassDeclaration' || parent?.type === 'ClassExpression') && parentKey === 'id') ||
        (parent?.type === 'LabeledStatement' && parentKey === 'label');
      if (!nonVal && outerDeclaredNames.has(node.name) && !isBoundLocally(node.name)) {
        violations.push(`FORBIDDEN_OUTER_LEXICAL_CAPTURE:${node.name}`);
      }
    }
    for (const k of Object.keys(node)) {
      if (k !== 'start' && k !== 'end' && k !== 'loc' && k !== 'type') walk(node[k], node, k);
    }
    if (pushed) localStack.pop();
  }
  if (fnNode.body) walk(fnNode.body, fnNode, 'body');
}

const HOST_MODULE_AST_CACHE = new Map();
const MAX_HOST_MODULE_AST_CACHE_ENTRIES = 128;
const HOST_AST_VERIFIED_HASHES_REL = 'renderer/host-ast-verified-hashes.json';
const ANALYZER_SCRIPT_REL = 'packages/sdk/src/js-sink-analyzer.js';
let cachedPreverifiedHostModuleShas = undefined;

function readSelfAnalyzerSha256() {
  const analyzerPath = path.resolve(__dirname, '..', 'packages', 'sdk', 'src', 'js-sink-analyzer.js');
  if (isUnsafePlatformPath(analyzerPath) || hasUnsafeAncestorDirectory(analyzerPath)) return null;
  const readRes = readFileBoundedNoFollowSync(analyzerPath, { maxBytes: 16 * 1024 * 1024, encoding: null });
  if (!readRes.ok || !readRes.buffer) return null;
  return sha256Hex(readRes.buffer);
}

function tryLoadVerifiedHostHashesFromRoot(runtimeRoot, actualAnalyzerSha256) {
  if (!runtimeRoot || !actualAnalyzerSha256 || isUnsafePlatformPath(runtimeRoot)) return null;
  const manifestPath = path.join(runtimeRoot, 'build-manifest.json');
  const hashesPath = path.join(runtimeRoot, ...HOST_AST_VERIFIED_HASHES_REL.split('/'));
  if (hasUnsafeAncestorDirectory(manifestPath) || hasUnsafeAncestorDirectory(hashesPath)) return null;
  const manifestRead = readFileBoundedNoFollowSync(manifestPath, { maxBytes: 1024 * 1024, encoding: 'utf8' });
  const hashesRead = readFileBoundedNoFollowSync(hashesPath, { maxBytes: 512 * 1024, encoding: null });
  if (!manifestRead.ok || typeof manifestRead.text !== 'string' || !hashesRead.ok || !hashesRead.buffer) return null;
  try {
    const manifest = parseSafeJson(manifestRead.text);
    const files = manifest && manifest.files && typeof manifest.files === 'object' ? manifest.files : null;
    if (!files || typeof manifest.buildSha256 !== 'string' || !HEX_SHA256_RE.test(manifest.buildSha256)) return null;
    if (!Object.prototype.hasOwnProperty.call(files, ANALYZER_SCRIPT_REL)) return null;
    if (!Object.prototype.hasOwnProperty.call(files, HOST_AST_VERIFIED_HASHES_REL)) return null;
    const sortedKeys = Object.keys(files).sort((a, b) => (a < b ? -1 : Number(a > b)));
    const rootHasher = crypto.createHash('sha256');
    for (let i = 0; i < sortedKeys.length; i += 1) {
      const k = sortedKeys[i];
      const v = files[k];
      if (typeof v !== 'string' || !HEX_SHA256_RE.test(v)) return null;
      rootHasher.update(`${k}\0${v}\n`, 'utf8');
    }
    if (rootHasher.digest('hex') !== manifest.buildSha256.toLowerCase()) return null;
    if (files[ANALYZER_SCRIPT_REL] !== actualAnalyzerSha256) return null;
    if (files[HOST_AST_VERIFIED_HASHES_REL] !== sha256Hex(hashesRead.buffer)) return null;
    const parsed = parseSafeJson(hashesRead.buffer.toString('utf8'));
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== 1 ||
      parsed.policyVersion !== POLICY_VERSION ||
      parsed.policyRevision !== POLICY_REVISION ||
      parsed.analyzerSha256 !== actualAnalyzerSha256 ||
      !Array.isArray(parsed.moduleSha256s) ||
      parsed.moduleSha256s.length === 0
    ) {
      return null;
    }
    const shaSet = new Set();
    for (let i = 0; i < parsed.moduleSha256s.length; i += 1) {
      const h = parsed.moduleSha256s[i];
      if (typeof h !== 'string' || !HEX_SHA256_RE.test(h)) return null;
      shaSet.add(h.toLowerCase());
    }
    return shaSet;
  } catch (_err) {
    return null;
  }
}

/**
 * Loads the manifest-sealed pre-verified host CJS module SHA-256 set when all 5 integrity invariants hold.
 * Returns `null` (fail-closed fallback to full cold AST analysis) on any mismatch or tampering.
 *
 * @param {{ forceReload?: boolean }} [options]
 * @returns {Set<string> | null}
 */
function loadVerifiedHostModuleShaSet({ forceReload = false } = {}) {
  if (!forceReload && cachedPreverifiedHostModuleShas !== undefined) {
    return cachedPreverifiedHostModuleShas;
  }
  const actualAnalyzerSha256 = readSelfAnalyzerSha256();
  const candidates = [
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '..', 'dist', 'runtime'),
  ];
  let resolved = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const loaded = tryLoadVerifiedHostHashesFromRoot(candidates[i], actualAnalyzerSha256);
    if (loaded) {
      resolved = loaded;
      break;
    }
  }
  cachedPreverifiedHostModuleShas = resolved;
  return resolved;
}

/**
 * Performs full cold AST verification on every host CJS module inside `hostLibSource` and emits
 * the deterministic hash record sealed into `dist/runtime/renderer/host-ast-verified-hashes.json`.
 *
 * @param {string} hostLibSource
 * @returns {{ schemaVersion: number, policyVersion: number, policyRevision: string, analyzerSha256: string, moduleSha256s: string[] }}
 */
function computeHostBundleVerifiedModuleHashes(hostLibSource) {
  const actualAnalyzerSha256 = readSelfAnalyzerSha256();
  if (!actualAnalyzerSha256) {
    throw new Error('ERR_ANALYZER_SHA256_UNAVAILABLE');
  }
  const parsed = parseRemoteBundleAst(hostLibSource);
  if (!parsed.ok) {
    throw new Error(`HOST_LIB_AST_PARSE_FAILED:${parsed.violation}`);
  }
  const hostModuleFns = collectHostCjsModuleFunctions(parsed.ast);
  const shaSet = new Set();
  for (let i = 0; i < hostModuleFns.length; i += 1) {
    const modFn = hostModuleFns[i];
    const modViolations = analyzeHostModuleFunctionCached(hostLibSource, modFn, null);
    if (modViolations.length > 0) {
      throw new Error(`HOST_LIB_MODULE_AST_VIOLATIONS:${JSON.stringify(modViolations)}`);
    }
    if (typeof modFn.start === 'number' && typeof modFn.end === 'number') {
      shaSet.add(sha256Hex(hostLibSource.slice(modFn.start, modFn.end)));
    }
  }
  return {
    schemaVersion: 1,
    policyVersion: POLICY_VERSION,
    policyRevision: POLICY_REVISION,
    analyzerSha256: actualAnalyzerSha256,
    moduleSha256s: Array.from(shaSet).sort((a, b) => (a < b ? -1 : Number(a > b))),
  };
}

function isHostCjsModuleFn(node) {
  if (!node || node.type !== 'FunctionExpression' || !node.body || node.body.type !== 'BlockStatement') {
    return false;
  }
  const params = Array.isArray(node.params) ? node.params : [];
  if (params.length !== 3) return false;
  return (
    params[0]?.type === 'Identifier' &&
    params[0].name === 'module' &&
    params[1]?.type === 'Identifier' &&
    params[1].name === 'exports' &&
    params[2]?.type === 'Identifier' &&
    params[2].name === 'require'
  );
}

function collectHostCjsModuleFunctions(programAst) {
  const out = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 18) return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) walk(node[i], depth);
      return;
    }
    if (
      node.type === 'VariableDeclarator' &&
      node.id?.type === 'Identifier' &&
      (node.id.name === '__mods' || node.id.name === '__remoteMods' || node.id.name === '__modules') &&
      node.init?.type === 'ObjectExpression' &&
      Array.isArray(node.init.properties)
    ) {
      for (let i = 0; i < node.init.properties.length; i += 1) {
        const prop = node.init.properties[i];
        if (prop && prop.type === 'Property' && isHostCjsModuleFn(prop.value)) {
          out.push(prop.value);
        }
      }
      return;
    }
    for (const k of Object.keys(node)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'range') continue;
      const v = node[k];
      if (v && typeof v === 'object') walk(v, depth + 1);
    }
  };
  walk(programAst, 0);
  return out;
}

function analyzeHostModuleFunctionCached(fullCode, modFn, preVerifiedHostModuleShas = null) {
  const rawSrc =
    typeof fullCode === 'string' && typeof modFn.start === 'number' && typeof modFn.end === 'number'
      ? fullCode.slice(modFn.start, modFn.end)
      : null;
  const cacheKey = rawSrc ? sha256Hex(rawSrc) : null;
  if (cacheKey && preVerifiedHostModuleShas instanceof Set && preVerifiedHostModuleShas.has(cacheKey)) {
    return [];
  }
  if (cacheKey && HOST_MODULE_AST_CACHE.has(cacheKey)) {
    return HOST_MODULE_AST_CACHE.get(cacheKey);
  }
  const modProgAst = {
    type: 'Program',
    start: modFn.body.start,
    end: modFn.body.end,
    body: Array.isArray(modFn.body.body) ? modFn.body.body : [],
    sourceType: 'script',
  };
  const res = analyzeEstreeProgram(modProgAst, { hostBundleMode: true });
  const modViolations = res && Array.isArray(res.violations) ? res.violations.slice() : [];
  if (cacheKey) {
    if (HOST_MODULE_AST_CACHE.size >= MAX_HOST_MODULE_AST_CACHE_ENTRIES) {
      HOST_MODULE_AST_CACHE.clear();
    }
    HOST_MODULE_AST_CACHE.set(cacheKey, modViolations);
  }
  return modViolations;
}

/**
 * Runs Acorn AST security verification over a generated Remote Web bundle, blocking HTML sinks,
 * indirect eval/constructor escapes, dynamic code execution, unmodeled DOM sinks, and cross-module smuggling.
 *
 * @param {string} code
 * @param {{ isHostBundle?: boolean, requireCanonicalWrapper?: boolean, preVerifiedRegisterModulesShas?: Set<string> | null, bypassPreverifiedHostCache?: boolean }} [options]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function verifyRemoteBundleAst(
  code,
  {
    isHostBundle = false,
    requireCanonicalWrapper = false,
    preVerifiedRegisterModulesShas = null,
    bypassPreverifiedHostCache = false,
  } = {}
) {
  const parsed = parseRemoteBundleAst(code);
  if (!parsed.ok) return { ok: false, violations: [parsed.violation] };
  const violations = [];
  const ctx = {
    isHostBundle: Boolean(isHostBundle),
    deferRequireCheck: true,
    sawAddonHostRuntimeRef: false,
    violations,
    constStrings: new Map(),
    evalAliases: new Set(),
    inspectedDescriptors: new Set(),
    extractedDescriptors: [],
    verifiedBundleSubtrees: new WeakSet(),
    inVerifiedSubtreeDepth: 0,
    lexicalScopeStack: [],
    fnStack: [],
  };

  // Pass 1: Walk AST to discover all bundle descriptors and structural violations (deferring require checks until Pass 3).
  walkRemoteBundleAst(parsed.ast, null, ctx);

  // Pass 2: Analyze extracted modular bundles via unified `analyzeModuleGraph`.
  const prunedSubtrees = new WeakSet();
  for (const ext of ctx.extractedDescriptors) {
    prunedSubtrees.add(ext.registerModulesNode);
  }

  const addRegFnOuterNames = (ext, baseSet) => {
    const extOuterNames = new Set(baseSet);
    if (ext.registerModulesNode.id?.type === 'Identifier') extOuterNames.add(ext.registerModulesNode.id.name);
    for (const p of ext.registerModulesNode.params || []) {
      collectPatternBindingIdentifiers(p, extOuterNames);
    }
    return extOuterNames;
  };

  const isPreVerifiedAddonSubtree = (ext, outerDeclaredNames) => {
    if (
      !(preVerifiedRegisterModulesShas instanceof Set) ||
      preVerifiedRegisterModulesShas.size === 0 ||
      outerDeclaredNames.size > 0 ||
      !ext ||
      !ext.registerModulesNode ||
      typeof ext.registerModulesNode.start !== 'number' ||
      typeof ext.registerModulesNode.end !== 'number'
    ) {
      return false;
    }
    const rawFnSrc = toLf(code.slice(ext.registerModulesNode.start, ext.registerModulesNode.end));
    return preVerifiedRegisterModulesShas.has(sha256Hex(rawFnSrc));
  };

  if (!isHostBundle && ctx.extractedDescriptors.length > 0) {
    validateNonHostOuterWrapper(parsed.ast, ctx.extractedDescriptors, violations);
    const outerDeclaredNames = collectOuterDeclaredNames(parsed.ast, prunedSubtrees);
    for (const ext of ctx.extractedDescriptors) {
      const extOuterNames = addRegFnOuterNames(ext, outerDeclaredNames);
      for (const fnNode of ext.preParsedJsAsts.values()) {
        checkModuleFreeOuterLexicalCapture(fnNode, extOuterNames, violations);
      }
      if (isPreVerifiedAddonSubtree(ext, outerDeclaredNames)) {
        ctx.verifiedBundleSubtrees.add(ext.registerModulesNode);
        continue;
      }
      const graphRes = analyzeModuleGraph(ext.jsonFilesMap, ext.entryKey, {
        preParsedJsAsts: ext.preParsedJsAsts,
        outerProgramAst: parsed.ast,
        prunedSubtrees,
        wrapperParams: REMOTE_WRAPPER_PARAMS,
        acorn,
      });
      if (!graphRes.ok) {
        violations.push(...graphRes.violations);
      } else {
        ctx.verifiedBundleSubtrees.add(ext.registerModulesNode);
      }
    }
  } else if (isHostBundle) {
    const hostPrunedForOuter = new WeakSet();
    for (const stmt of parsed.ast.body || []) {
      const expr = stmt && stmt.type === 'ExpressionStatement' ? stmt.expression : null;
      if (expr && expr.type === 'CallExpression' && expr.callee?.type === 'FunctionExpression') {
        hostPrunedForOuter.add(expr.callee);
      }
    }
    for (const ext of ctx.extractedDescriptors) {
      hostPrunedForOuter.add(ext.registerModulesNode);
    }
    const hostOuterDeclaredNames = collectOuterDeclaredNames(parsed.ast, hostPrunedForOuter);
    for (const ext of ctx.extractedDescriptors) {
      const extOuterNames = addRegFnOuterNames(ext, hostOuterDeclaredNames);
      for (const fnNode of ext.preParsedJsAsts.values()) {
        checkModuleFreeOuterLexicalCapture(fnNode, extOuterNames, violations);
      }
      if (isPreVerifiedAddonSubtree(ext, hostOuterDeclaredNames)) {
        ctx.verifiedBundleSubtrees.add(ext.registerModulesNode);
        continue;
      }
      const graphRes = analyzeModuleGraph(ext.jsonFilesMap, ext.entryKey, {
        preParsedJsAsts: ext.preParsedJsAsts,
        outerProgramAst: parsed.ast,
        prunedSubtrees: hostPrunedForOuter,
        wrapperParams: REMOTE_WRAPPER_PARAMS,
        acorn,
      });
      if (!graphRes.ok) {
        violations.push(...graphRes.violations);
      } else {
        ctx.verifiedBundleSubtrees.add(ext.registerModulesNode);
      }
    }
    // Unified static sink analysis over host bundle code via js-sink-analyzer.js (hostBundleMode: true),
    // eliminating split-brain drift between isHostBundle: true and isHostBundle: false.
    const hostAnalyzerPruned = new WeakSet();
    for (const ext of ctx.extractedDescriptors) {
      hostAnalyzerPruned.add(ext.registerModulesNode);
    }
    const preVerifiedHostModuleShas = bypassPreverifiedHostCache ? null : loadVerifiedHostModuleShaSet();
    const hostModuleFns = collectHostCjsModuleFunctions(parsed.ast);
    for (let i = 0; i < hostModuleFns.length; i += 1) {
      const modFn = hostModuleFns[i];
      hostAnalyzerPruned.add(modFn);
      const modViolations = analyzeHostModuleFunctionCached(code, modFn, preVerifiedHostModuleShas);
      if (modViolations.length > 0) violations.push(...modViolations);
    }
    const hostOuterRes = analyzeEstreeProgram(parsed.ast, {
      hostBundleMode: true,
      prunedSubtrees: hostAnalyzerPruned,
    });
    if (hostOuterRes && Array.isArray(hostOuterRes.violations) && hostOuterRes.violations.length > 0) {
      violations.push(...hostOuterRes.violations);
    }
  } else {
    if (requireCanonicalWrapper || ctx.sawAddonHostRuntimeRef) {
      violations.push('FORBIDDEN_MISSING_CANONICAL_ADDON_DESCRIPTOR');
    }
    const unified = analyzeEstreeProgram(parsed.ast);
    if (unified && Array.isArray(unified.violations) && unified.violations.length > 0) {
      violations.push(...unified.violations);
    }
  }

  // Pass 3: Enforce `require(...)` boundary strictly outside verified bundle subtrees.
  const reqViolations = [];
  const reqCtx = {
    ...ctx,
    deferRequireCheck: false,
    violations: reqViolations,
    inspectedDescriptors: new Set(ctx.inspectedDescriptors),
    inVerifiedSubtreeDepth: 0,
    lexicalScopeStack: [],
    fnStack: [],
  };
  walkRemoteBundleAst(parsed.ast, null, reqCtx);
  for (const v of reqViolations) {
    if (v.startsWith('FORBIDDEN_EXTERNAL_REQUIRE') || v.startsWith('FORBIDDEN_DYNAMIC_REQUIRE')) {
      violations.push(v);
    }
  }

  const finalViolations = [];
  const seen = new Set();
  for (let i = 0; i < violations.length; i += 1) {
    const v = violations[i];
    if (!seen.has(v)) {
      seen.add(v);
      finalViolations.push(v);
    }
  }
  return { ok: finalViolations.length === 0, violations: finalViolations };
}

/**
 * Builds the Remote Web Userscript, host library, metadata, and MV3 extension tree into `targetDir`.
 *
 * @param {{ targetDir?: string, profile?: Record<string, unknown>, noAddons?: boolean, addonsDir?: string, pluginsRootDir?: string, configJsonPath?: string, trustPolicyPath?: string, remotePrefsPath?: string, settingsDataDir?: string, strictTrustPolicy?: boolean, includeSettingsSnapshots?: boolean, includeOfflineConfigBridge?: boolean, updateBaseUrl?: string | null, hostVersion?: string | null, isEnabled?: Function | null, drawerShadowMode?: 'closed' | 'open', allowLoopbackHttp?: boolean, bypassPreverifiedHostCache?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
function buildDistRemote({
  targetDir = DEFAULT_DIST_REMOTE_DIR,
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  noAddons = false,
  addonsDir = undefined,
  pluginsRootDir = undefined,
  configJsonPath = undefined,
  trustPolicyPath = undefined,
  remotePrefsPath = undefined,
  settingsDataDir = undefined,
  strictTrustPolicy = true,
  includeSettingsSnapshots = false,
  includeOfflineConfigBridge = false,
  updateBaseUrl = null,
  hostVersion = null,
  isEnabled = null,
  drawerShadowMode = SHADOW_MODES.CLOSED,
  allowLoopbackHttp = false,
  bypassPreverifiedHostCache = false,
} = {}) {
  const safeTargetDir = assertSafeLocalFilePath(targetDir, 'ERR_UNSAFE_OUT_DIR');
  const effectiveVersion = hostVersion || readPackageVersion();
  const safeUpdateBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl);
  let collection = {
    ok: true,
    profileId: profile.id,
    addons: [],
    disabled: [],
    rejected: [],
    skippedMainHookPlugins: [],
    stats: {
      discoveredCount: 0,
      packedCount: 0,
      disabledCount: 0,
      rejectedCount: 0,
      skippedMainHookCount: 0,
    },
  };

  if (!noAddons) {
    collection = collectRemoteWebAddons({
      profile,
      addonsDir,
      pluginsRootDir,
      configJsonPath,
      trustPolicyPath,
      remotePrefsPath,
      settingsDataDir,
      hostVersion: effectiveVersion,
      strictTrustPolicy,
      includeSettingsSnapshots,
      includeOfflineConfigBridge,
      isEnabled,
    });
  }

  const verifiedRegisterModulesShas = new Set();
  const runtimeSource = buildRemoteRuntimeBundleSource({
    profile,
    packedAddons: collection.addons,
    drawerShadowMode,
    allowLoopbackHttp,
    verifiedRegisterModulesShas,
  });
  const hostLibSource = buildHostLibrarySource({
    profile,
    drawerShadowMode,
    allowLoopbackHttp,
  });
  const userscriptMetaSource = buildUserscriptMetaHeader({
    profile,
    version: effectiveVersion,
    updateBaseUrl: safeUpdateBaseUrl,
  });
  const userscriptSource = buildUserscriptSource(runtimeSource, {
    profile,
    version: effectiveVersion,
    updateBaseUrl: safeUpdateBaseUrl,
  });
  const extensionContentScriptSource = buildExtensionContentScriptSource(runtimeSource);

  const hostLibAst = verifyRemoteBundleAst(hostLibSource, {
    isHostBundle: true,
    bypassPreverifiedHostCache,
  });
  if (!hostLibAst.ok) {
    throw new Error(`REMOTE_HOST_LIB_AST_VIOLATIONS:${JSON.stringify(hostLibAst.violations)}`);
  }
  const extensionAst = verifyRemoteBundleAst(extensionContentScriptSource, {
    isHostBundle: true,
    preVerifiedRegisterModulesShas: verifiedRegisterModulesShas,
    bypassPreverifiedHostCache,
  });
  if (!extensionAst.ok) {
    throw new Error(`REMOTE_EXTENSION_AST_VIOLATIONS:${JSON.stringify(extensionAst.violations)}`);
  }
  const lfRuntime = toLf(runtimeSource);
  const runtimeCoveredByExtension =
    extensionContentScriptSource.startsWith(`${lfRuntime}\n`) && parseRemoteBundleAst(runtimeSource).ok;
  if (!runtimeCoveredByExtension) {
    const runtimeAst = verifyRemoteBundleAst(runtimeSource, { isHostBundle: true });
    if (!runtimeAst.ok) {
      throw new Error(`REMOTE_RUNTIME_AST_VIOLATIONS:${JSON.stringify(runtimeAst.violations)}`);
    }
  }
  const userscriptPrefix = userscriptSource.endsWith(extensionContentScriptSource)
    ? userscriptSource.slice(0, userscriptSource.length - extensionContentScriptSource.length)
    : null;
  const userscriptHeaderIsCommentOnly =
    userscriptPrefix !== null &&
    userscriptPrefix
      .split(/\r\n|\r|\n|\u2028|\u2029/)
      .every((line) => line.trim() === '' || line.trim().startsWith('//'));
  const userscriptCoveredByExtension =
    userscriptHeaderIsCommentOnly && parseRemoteBundleAst(userscriptSource).ok;
  if (!userscriptCoveredByExtension) {
    const userscriptAst = verifyRemoteBundleAst(userscriptSource, { isHostBundle: true });
    if (!userscriptAst.ok) {
      throw new Error(`REMOTE_USERSCRIPT_AST_VIOLATIONS:${JSON.stringify(userscriptAst.violations)}`);
    }
  }
  const hygieneViolations = [
    ...scanPublicHygiene(hostLibSource, 'antigravity-remote-host.lib.js'),
    ...scanPublicHygiene(userscriptMetaSource, 'antigravity-remote.meta.js'),
    ...(collection.addons.length === 0
      ? [
          ...scanPublicHygiene(runtimeSource, 'remote-runtime.cjs'),
          ...scanPublicHygiene(userscriptSource, 'antigravity-remote.user.js'),
        ]
      : []),
  ];
  if (hygieneViolations.length > 0) {
    throw new Error(`REMOTE_PUBLIC_HYGIENE_VIOLATIONS:${JSON.stringify(hygieneViolations)}`);
  }

  const contentSha8 = sha256Hex(toLf(extensionContentScriptSource)).slice(0, 8);
  const extensionManifestObj = buildMv3ExtensionManifest({
    profile: toBrowserRemoteWebProfile(profile),
    version: effectiveVersion,
    contentSha8,
    contentScriptFile: EXTENSION_CONTENT_SCRIPT_FILENAME,
  });
  const extensionManifestJson = JSON.stringify(extensionManifestObj, null, 2) + '\n';

  const extensionManifestRel = 'extension/manifest.json';
  const extensionContentScriptRel = `extension/${EXTENSION_CONTENT_SCRIPT_FILENAME}`;

  const outputFiles = {
    'antigravity-remote-host.lib.js': hostLibSource,
    'antigravity-remote.meta.js': userscriptMetaSource,
    'antigravity-remote.user.js': userscriptSource,
    [extensionContentScriptRel]: extensionContentScriptSource,
    [extensionManifestRel]: extensionManifestJson,
    'remote-runtime.cjs': runtimeSource,
  };

  syncRemoteDistInPlace(safeTargetDir, outputFiles);

  const fileNames = Object.keys(outputFiles).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const fileHashes = {};
  const rootHasher = crypto.createHash('sha256');
  for (const name of fileNames) {
    const h = sha256Hex(fs.readFileSync(path.join(safeTargetDir, ...name.split('/'))));
    fileHashes[name] = h;
    rootHasher.update(name + '\0' + h + '\n', 'utf8');
  }

  const buildSha256 = rootHasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);

  const buildManifest = {
    schemaVersion: 1,
    profileId: profile.id,
    mode: noAddons ? 'host-only' : 'packed',
    buildSha8,
    buildSha256,
    addonCount: collection.addons.length,
    addons: collection.addons.map((a) => ({
      pluginId: a.pluginMeta.pluginId,
      version: a.pluginMeta.version,
      trustLevel: a.pluginMeta.trustLevel,
      rendererBundleSha256: a.rendererBundleSha256,
      skippedCapabilities: a.pluginMeta.skippedCapabilities,
    })),
    skippedMainHookPlugins: collection.skippedMainHookPlugins,
    rejectedCount: collection.rejected.length,
    rejected: collection.rejected.map((r) => ({
      pluginId: r.pluginId,
      reason: r.reason,
    })),
    userscript: {
      file: 'antigravity-remote.user.js',
      metaFile: 'antigravity-remote.meta.js',
      hostLibFile: 'antigravity-remote-host.lib.js',
      injectInto: 'content',
      grants: USERSCRIPT_GRANTS.slice(),
      updateBaseUrl: safeUpdateBaseUrl,
    },
    extension: {
      dir: 'extension',
      manifestVersion: extensionManifestObj.manifest_version,
      manifestFile: extensionManifestRel,
      contentScriptFile: extensionContentScriptRel,
      world: extensionManifestObj.content_scripts[0].world,
      version: extensionManifestObj.version,
      versionName: extensionManifestObj.version_name,
      matches: extensionManifestObj.content_scripts[0].matches,
    },
    files: fileHashes,
  };

  writeFileLf(path.join(safeTargetDir, 'build-manifest.json'), JSON.stringify(buildManifest, null, 2) + '\n');
  return {
    ok: true,
    buildManifest,
    collection,
  };
}

const CLI_BOOL_FLAGS = Object.freeze({
  '--build-remote': ['buildRemoteMode', true],
  '--build-addon-userscript': ['buildAddonUserscript', true],
  '--allow-unpinned-trusted': ['allowUnpinnedTrusted', true],
  '--grant-xhr': ['grantXhr', true],
  '--check': ['check', true],
  '--no-addons': ['noAddons', true],
  '--include-settings-snapshots': ['includeSettingsSnapshots', true],
  '--include-offline-config-bridge': ['includeOfflineConfigBridge', true],
  '--allow-untrusted-dev': ['strictTrustPolicy', false],
});
const CLI_PATH_FLAGS = Object.freeze({
  '--manifest': 'manifestPath',
  '--plugin-dir': 'pluginDir',
  '--host-lib-file': 'hostLibFile',
  '--out-dir': 'outDir',
  '--addons-dir': 'addonsDir',
  '--plugins-root': 'pluginsRootDir',
  '--config-json': 'configJsonPath',
  '--trust-policy': 'trustPolicyPath',
  '--remote-prefs': 'remotePrefsPath',
});
const CLI_VALUE_FLAGS = Object.freeze({
  '--host-lib-url': 'hostLibUrl',
  '--host-lib-sha256': 'hostLibSha256',
  '--namespace': 'namespace',
  '--update-base-url': 'updateBaseUrl',
});

function parseCliArgs(argv) {
  const opts = {
    buildAddonUserscript: false,
    manifestPath: null,
    pluginDir: null,
    hostLibUrl: null,
    hostLibSha256: null,
    hostLibFile: null,
    connectHosts: [],
    grantXhr: false,
    allowUnpinnedTrusted: false,
    namespace: 'https://github.com/jaeseongs95/extenra',
    check: false,
    noAddons: false,
    includeSettingsSnapshots: false,
    includeOfflineConfigBridge: false,
    strictTrustPolicy: true,
    updateBaseUrl: null,
    outDir: DEFAULT_DIST_REMOTE_DIR,
    addonsDir: undefined,
    pluginsRootDir: undefined,
    configJsonPath: undefined,
    trustPolicyPath: undefined,
    remotePrefsPath: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (Object.hasOwn(CLI_BOOL_FLAGS, a)) {
      const [key, val] = CLI_BOOL_FLAGS[a];
      opts[key] = val;
    } else if (a === '--connect' && argv[i + 1] && !argv[i + 1].startsWith('-')) {
      opts.connectHosts.push(argv[++i]);
    } else if (Object.hasOwn(CLI_PATH_FLAGS, a) && argv[i + 1] && !argv[i + 1].startsWith('-')) {
      opts[CLI_PATH_FLAGS[a]] = path.resolve(argv[++i]);
    } else if (Object.hasOwn(CLI_VALUE_FLAGS, a) && argv[i + 1] && !argv[i + 1].startsWith('-')) {
      opts[CLI_VALUE_FLAGS[a]] = argv[++i];
    } else if (
      a === '--connect' ||
      Object.hasOwn(CLI_PATH_FLAGS, a) ||
      Object.hasOwn(CLI_VALUE_FLAGS, a)
    ) {
      const err = new Error(`ERR_MISSING_CLI_FLAG_VALUE:${a}`);
      err.code = 'ERR_MISSING_CLI_FLAG_VALUE';
      throw err;
    } else {
      const err = new Error(`ERR_UNKNOWN_CLI_FLAG:${String(a)}`);
      err.code = 'ERR_UNKNOWN_CLI_FLAG';
      throw err;
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.buildAddonUserscript) {
    if (opts.check) {
      const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-addon-us-a-'));
      const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-addon-us-b-'));
      try {
        const resA = buildAddonUserscript({ ...opts, targetDir: tmpA });
        const resB = buildAddonUserscript({ ...opts, targetDir: tmpB });
        if (resA.buildManifest.buildSha256 !== resB.buildManifest.buildSha256) {
          process.stderr.write(
            `ADDON_USERSCRIPT_NONDETERMINISTIC: ${resA.buildManifest.buildSha256} !== ${resB.buildManifest.buildSha256}\n`
          );
          process.exitCode = 1;
          return;
        }
        process.stdout.write(
          JSON.stringify({
            ok: true,
            mode: BUILD_MODE.CHECK,
            bundleMode: resA.buildManifest.mode,
            pluginId: resA.buildManifest.pluginId,
            buildSha8: resA.buildManifest.buildSha8,
            buildSha256: resA.buildManifest.buildSha256,
            astViolations: 0,
          }) + '\n'
        );
      } finally {
        for (const tmpDir of [tmpA, tmpB]) {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch (rmErr) {
            if (rmErr && rmErr.code !== 'ENOENT') {
              process.stderr.write(`[build-remote] cleanup rmSync warning: ${rmErr.message || String(rmErr)}\n`);
            }
          }
        }
      }
      return;
    }
    const built = buildAddonUserscript({ ...opts, targetDir: opts.outDir });
    process.stdout.write(
      JSON.stringify({
        ok: true,
        mode: BUILD_MODE.BUILD,
        bundleMode: built.buildManifest.mode,
        pluginId: built.buildManifest.pluginId,
        version: built.buildManifest.version,
        outDir: opts.outDir,
        userscriptPath: built.userscriptPath,
        metaPath: built.metaPath,
        hostLibUrl: built.buildManifest.hostLibUrl,
        updateBaseUrl: built.buildManifest.updateBaseUrl,
        buildSha8: built.buildManifest.buildSha8,
        astViolations: 0,
      }) + '\n'
    );
    return;
  }

  if (opts.check) {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-build-remote-a-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-build-remote-b-'));
    try {
      const resA = buildDistRemote({ ...opts, targetDir: tmpA, bypassPreverifiedHostCache: true });
      const resB = buildDistRemote({ ...opts, targetDir: tmpB });
      if (resA.buildManifest.buildSha256 !== resB.buildManifest.buildSha256) {
        process.stderr.write(
          `REMOTE_BUILD_NONDETERMINISTIC: ${resA.buildManifest.buildSha256} !== ${resB.buildManifest.buildSha256}\n`
        );
        process.exitCode = 1;
        return;
      }

      const committedManifestPath = path.join(opts.outDir, 'build-manifest.json');
      let comparedCommittedManifest = false;
      const committedStat = lstatSafeNoFollow(committedManifestPath);
      if (committedStat && !committedStat.isSymbolicLink() && committedStat.isFile()) {
        const committed = JSON.parse(fs.readFileSync(committedManifestPath, 'utf8'));
        if (committed && committed.mode === resA.buildManifest.mode) {
          comparedCommittedManifest = true;
          if (committed.buildSha256 !== resA.buildManifest.buildSha256) {
            process.stderr.write(
              `REMOTE_BUILD_DRIFT_DETECTED: expected=${resA.buildManifest.buildSha256} actual=${committed.buildSha256}\n`
            );
            process.exitCode = 1;
            return;
          }
          const expectedFiles = resA.buildManifest.files || {};
          for (const [rel, expectedSha] of Object.entries(expectedFiles)) {
            const outFile = path.join(opts.outDir, ...rel.split('/'));
            const outStat = lstatSafeNoFollow(outFile, fs, { bigint: true });
            if (!outStat || outStat.isSymbolicLink() || !outStat.isFile()) {
              process.stderr.write(`REMOTE_BUILD_DRIFT_DETECTED: missing or unsafe output file ${rel}\n`);
              process.exitCode = 1;
              return;
            }
            const actualSha = sha256Hex(fs.readFileSync(outFile));
            if (actualSha !== expectedSha) {
              process.stderr.write(`REMOTE_BUILD_DRIFT_DETECTED: file=${rel} expected=${expectedSha} actual=${actualSha}\n`);
              process.exitCode = 1;
              return;
            }
          }
        }
      }

      process.stdout.write(
        JSON.stringify({
          ok: true,
          mode: BUILD_MODE.CHECK,
          bundleMode: resA.buildManifest.mode,
          buildSha8: resA.buildManifest.buildSha8,
          buildSha256: resA.buildManifest.buildSha256,
          addonCount: resA.buildManifest.addonCount,
          comparedCommittedManifest,
          astViolations: 0,
        }) + '\n'
      );
    } finally {
      for (const dir of [tmpA, tmpB]) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (cleanupErr) {
          if (cleanupErr && cleanupErr.code !== 'ENOENT') {
            process.stderr.write(`[build-remote] temporary cleanup warning: ${cleanupErr.message || String(cleanupErr)}\n`);
          }
        }
      }
    }
    return;
  }

  const res = buildDistRemote({ ...opts, targetDir: opts.outDir });
  process.stdout.write(
    JSON.stringify({
      ok: true,
      mode: BUILD_MODE.BUILD,
      outDir: opts.outDir,
      userscriptPath: path.join(opts.outDir, 'antigravity-remote.user.js'),
      hostLibPath: path.join(opts.outDir, 'antigravity-remote-host.lib.js'),
      metaPath: path.join(opts.outDir, 'antigravity-remote.meta.js'),
      extensionDir: path.join(opts.outDir, 'extension'),
      bundleMode: res.buildManifest.mode,
      buildSha8: res.buildManifest.buildSha8,
      addonCount: res.buildManifest.addonCount,
      skippedMainHookPlugins: res.buildManifest.skippedMainHookPlugins,
      rejectedCount: res.buildManifest.rejectedCount,
      rejected: res.buildManifest.rejected,
      astViolations: 0,
    }) + '\n'
  );
}

if (require.main === module) {
  main();
}

module.exports = {
  TRUST_LEVEL,
  BUILD_MODE,
  REMOTE_BROWSER_MODULES,
  USERSCRIPT_GRANTS,
  sanitizeUserscriptHeaderValue,
  normalizeUserscriptNamespace,
  verifyAddonRendererAst,
  normalizeUpdateBaseUrl,
  normalizeHostLibUrl,
  normalizeConnectHosts,
  buildRemoteRuntimeBundleSource,
  buildAutoBootSnippet,
  buildHostLibrarySource,
  buildUserscriptMetaHeader,
  buildModularAddonUserscriptMetaHeader,
  buildUserscriptSource,
  buildExtensionContentScriptSource,
  verifyRemoteBundleAst,
  computeHostBundleVerifiedModuleHashes,
  loadVerifiedHostModuleShaSet,
  tryLoadVerifiedHostHashesFromRoot,
  syncRemoteDistInPlace,
  buildDistRemote,
  buildAddonUserscript,
  readPackageVersion,
  parseCliArgs,
  main,
};
