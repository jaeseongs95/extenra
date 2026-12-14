'use strict';

/**
 * Deterministic Remote Web Bundle Builder & Acorn AST Security Verifier (v5.0.1 — AddonManifest.v3 only).
 *
 * Uses ONLY Node built-ins + existing `acorn` + `scripts/build-runtime.js` (ZERO new npm deps):
 * 1. Bundles the shared renderer kernel (`buildRendererKernelBundleSource()`) alongside
 *    the vendor-neutral `src/adapters/remote-web/` browser modules and serialized
 *    `ANTIGRAVITY_REMOTE_WEB_PROFILE`.
 * 2. In `--no-addons` mode (CI / deterministic verification), emits a 0-addon host-only
 *    bundle with zero machine paths and zero personal data.
 * 3. In local packing mode, collects verified `AddonManifest.v3` renderer addons via
 *    `collectRemoteWebAddons` (auto-including `antigravity-desktop` renderer addons,
 *    fail-closed skipping `mainHook`, verifying single-read SHA-256 & trust policy) and
 *    embeds each verified renderer script as a static `'use strict'` closure (ZERO `eval`
 *    or `new Function`).
 * 4. Runs unified sound Acorn AST sink analysis (`packages/sdk/src/js-sink-analyzer.js`)
 *    on every packed third-party addon renderer script and full AST + public hygiene verification
 *    across generated bundles.
 * 5. `--check` builds twice into clean `os.tmpdir()` directories to prove byte-exact
 *    reproducibility, runs full AST & hygiene verification, and compares against `dist/remote/`
 *    when committed outputs exist on disk.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const acorn = require('acorn');

const { buildRendererKernelBundleSource, scanPublicHygiene } = require('./build-runtime');
const { analyzeEstreeProgram } = require('../packages/sdk/src/js-sink-analyzer');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
} = require('../src/adapters/fs-safety');
const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../src/profiles/antigravity-remote-web');
const { validateAddonManifest } = require('../src/core/manifest-validator');
const { CAPABILITIES, TRUST_LEVELS, SHADOW_MODES, BUILD_MODES } = require('../src/core/domain-enums');
const { loadTrustPolicyFile } = require('../src/runtime/main/trust-verifier');
const { collectRemoteWebAddons } = require('../src/adapters/remote-web/addon-collector');
const {
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  buildMv3ExtensionManifest,
} = require('../src/adapters/remote-web/extension-manifest');
const { serializeSafeInlineJson } = require('../src/runtime/shared/safe-json');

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
    });
  } catch (scriptErr) {
    try {
      ast = acorn.parse(code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
      });
    } catch (_modErr) {
      return {
        ok: false,
        violations: [`ADDON_AST_PARSE_ERROR:${pluginId}:${scriptErr && scriptErr.message ? scriptErr.message : String(scriptErr)}`],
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
  const existing = lstatSafeNoFollow(resolved);
  if (
    existing &&
    (existing.isSymbolicLink() || !existing.isFile() || (typeof existing.nlink === 'number' && existing.nlink > 1))
  ) {
    throw new Error('ERR_UNSAFE_OUTPUT_PATH:SYMLINK_OR_HARDLINK');
  }
  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const data = toLf(content);
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(resolved)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  );
  let fd = null;
  try {
    const flags = (fs.constants.O_WRONLY || 0) | (fs.constants.O_CREAT || 0) | (fs.constants.O_EXCL || 0);
    fd = fs.openSync(tmpPath, flags, 0o644);
    fs.writeFileSync(fd, data, 'utf8');
    fs.closeSync(fd);
    fd = null;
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
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_closeErr) {}
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch (_unlinkErr) {}
    throw err;
  }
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

function readPackageVersion(pkgPath = path.join(REPO_ROOT, 'package.json')) {
  const raw = fs.readFileSync(pkgPath, 'utf8');
  const pkg = JSON.parse(raw);
  if (!pkg || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    throw new Error('ERR_INVALID_PACKAGE_VERSION');
  }
  return pkg.version.trim();
}

const GM_SHADOW_PARAMS = [
  'GM',
  'GM_xmlhttpRequest',
  'GM_getValue',
  'GM_setValue',
  'GM_deleteValue',
  'GM_listValues',
  'GM_addStyle',
  'GM_info',
  'GM_openInTab',
  'GM_registerMenuCommand',
  'GM_notification',
  'GM_download',
  'GM_cookie',
  'unsafeWindow',
];

function serializePackedAddonLiteral(addon) {
  const pluginId = addon && addon.pluginMeta && addon.pluginMeta.pluginId ? addon.pluginMeta.pluginId : 'addon';
  const source = toLf((addon && addon.rendererSource) || '');
  const addonAst = verifyAddonRendererAst(source, pluginId);
  if (!addonAst.ok) {
    throw new Error(`PACKED_ADDON_AST_VIOLATIONS:${pluginId}:${JSON.stringify(addonAst.violations)}`);
  }
  const metaJson = serializeSafeInlineJson(addon.pluginMeta);
  const settingsSpecJson = serializeSafeInlineJson(addon.settingsSpec || null);
  const initSnapJson = serializeSafeInlineJson(addon.initialSettingsSnapshot || null);
  const shaJson = serializeSafeInlineJson(addon.rendererSha256 || null);
  // Shadow GM_* / unsafeWindow / __addonHostRemoteRuntime bindings inside every packed addon closure.
  const shadowParams = [...GM_SHADOW_PARAMS, '__addonHostRemoteRuntime'].join(', ');
  const shadowArgs = new Array(GM_SHADOW_PARAMS.length + 1).fill('undefined').join(', ');
  return `{
    pluginMeta: ${metaJson},
    settingsSpec: ${settingsSpecJson},
    initialSettingsSnapshot: ${initSnapJson},
    rendererSha256: ${shaJson},
    run: function(addonHost) {
      'use strict';
      return (function(addonHost, ${shadowParams}) {
        'use strict';
${source}
      })(addonHost, ${shadowArgs});
    }
  }`;
}

function buildRemoteRuntimeBundleSource({
  profile = ANTIGRAVITY_REMOTE_WEB_PROFILE,
  packedAddons = [],
  drawerShadowMode = SHADOW_MODES.CLOSED,
  allowLoopbackHttp = false,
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
    `  ${JSON.stringify('../../runtime/renderer/promise-safe.js')}: function(module, exports, require) {\n${toLf(fs.readFileSync(promiseSafeAbs, 'utf8'))}\n  }`,
    ...REMOTE_BROWSER_MODULES.map((relId) => {
      const abs = path.join(remoteAdapterDir, relId.slice(2));
      const src = toLf(fs.readFileSync(abs, 'utf8'));
      return `  ${JSON.stringify(relId)}: function(module, exports, require) {\n${src}\n  }`;
    }),
  ];

  const addonLiterals = (packedAddons || []).map(serializePackedAddonLiteral);

  return `'use strict';
// Auto-generated Remote Web Addon Host Runtime Bundle (zero external dependencies, zero HTML sinks).
(function(root) {
  // Capture GM_* APIs into private closure bindings before any addon executes,
  // then mask them on globalThis/window to prevent ambient token access.
  const __capturedGm = (function captureAndMaskGm(g) {
    const _hasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
    const bag = {};
    const names = ${JSON.stringify(GM_SHADOW_PARAMS)};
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
        try { cur = Object.getPrototypeOf(cur); } catch (_e) { break; }
        depth += 1;
      }
    };
    addChain(g);
    try {
      if (g && g.window && typeof g.window === 'object' && g.window !== g) addChain(g.window);
    } catch (_e) {}
    for (let i = 0; i < names.length; i += 1) {
      const k = names[i];
      let val = undefined;
      try { val = readLexical(k); } catch (_e) {}
      if (val === undefined && g && typeof g === 'object') {
        try { val = g[k]; } catch (_e) {}
      }
      if (val !== undefined) bag[k] = val;
      for (let t = 0; t < targets.length; t += 1) {
        const tgt = targets[t];
        try {
          const isPrimary = tgt === g || (g && tgt === g.window);
          if (isPrimary || _hasOwn(tgt, k)) {
            try {
              Object.defineProperty(tgt, k, { value: undefined, writable: false, configurable: false, enumerable: false });
            } catch (_defErr) {
              try { delete tgt[k]; } catch (_delErr) {}
              try { tgt[k] = undefined; } catch (_setErr) {}
            }
          }
        } catch (_inErr) {}
      }
    }
    return Object.freeze(bag);
  })(root);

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
  const PACKED_ADDONS = _ObjectFreeze([
${addonLiterals.join(',\n')}
  ]);

  const promiseSafeMod = __remoteReq('../../runtime/renderer/promise-safe.js');
  const bootstrapMod = __remoteReq('./remote-bootstrap.js');
  const originMod = __remoteReq('./origin-guard.js');
  const ttMod = __remoteReq('./trusted-types-guard.js');
  const transportMod = __remoteReq('./remote-host-transport.js');
  const bridgeMod = __remoteReq('./remote-host-bridge.js');

  const DEFAULT_DRAWER_SHADOW_MODE = ${JSON.stringify(drawerShadowMode === SHADOW_MODES.OPEN ? SHADOW_MODES.OPEN : SHADOW_MODES.CLOSED)};
  const DEFAULT_ALLOW_LOOPBACK_HTTP = ${JSON.stringify(Boolean(allowLoopbackHttp))};

  function bootRemoteWebHost(overrides) {
    const opts = overrides && typeof overrides === 'object' ? overrides : {};
    return bootstrapMod.bootRemoteWebHost({
      profile: opts.profile || REMOTE_WEB_PROFILE,
      packedAddons: _ArrayIsArray(opts.packedAddons) ? opts.packedAddons : PACKED_ADDONS,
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
          packedAddons: PACKED_ADDONS,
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
    return bootstrapMod.registerAddon(descriptor, opts);
  }

  function getRegisteredAddons(win) {
    return bootstrapMod.getRegisteredAddons(win);
  }

  const exported = _ObjectFreeze({
    REMOTE_WEB_PROFILE,
    PACKED_ADDONS,
    bootRemoteWebHost,
    registerAddon,
    getRegisteredAddons,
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
})(typeof globalThis !== 'undefined' ? globalThis : this);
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

  const manifestSchemaVer = manifest.schemaVersion === 3 ? 3 : null;
  if (manifestSchemaVer !== 3) {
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

function readContainedAddonRendererScript(absManifest, pluginDir, manifest) {
  const relRenderer = manifest.entry && typeof manifest.entry.rendererScript === 'string' ? manifest.entry.rendererScript : '';
  if (!relRenderer) throw new Error(`ERR_RENDERER_SCRIPT_REQUIRED:${manifest.pluginId}`);
  const resolvedPluginDir = pluginDir
    ? assertSafeLocalFilePath(pluginDir, 'ERR_UNSAFE_PLUGIN_DIR')
    : path.dirname(absManifest);
  const absRenderer = path.resolve(resolvedPluginDir, relRenderer);
  const relCheck = path.relative(resolvedPluginDir, absRenderer);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck) || hasUnsafeAncestorDirectory(absRenderer)) {
    throw new Error(`ERR_RENDERER_SCRIPT_OUTSIDE_PLUGIN_DIR:${relRenderer}`);
  }
  const realRelCheck = path.relative(fs.realpathSync(resolvedPluginDir), fs.realpathSync(absRenderer));
  if (realRelCheck.startsWith('..') || path.isAbsolute(realRelCheck)) {
    throw new Error(`ERR_RENDERER_SCRIPT_OUTSIDE_PLUGIN_DIR:${relRenderer}`);
  }
  const rendererRead = readFileBoundedNoFollowSync(absRenderer, { maxBytes: 8 * 1024 * 1024, encoding: null });
  if (!rendererRead.ok || !rendererRead.buffer) {
    throw new Error(`ERR_RENDERER_SCRIPT_UNSAFE:${rendererRead.kind || relRenderer}`);
  }
  return {
    rendererSha256: sha256Hex(rendererRead.buffer),
    rendererSource: toLf(rendererRead.buffer.toString('utf8')),
  };
}

function verifyModularPinnedTrustSha(trustPolicyPath, pluginId, rendererSha256) {
  const loaded = loadTrustPolicyFile(trustPolicyPath.trim());
  if (!loaded || !loaded.ok || !loaded.policy) {
    throw new Error(`ERR_ADDON_TRUST_NOT_APPROVED:${pluginId}:${loaded?.reason || 'POLICY_INVALID'}`);
  }
  const pin = (loaded.policy.approved || {})[pluginId];
  const expectedSha = typeof pin?.rendererSha256 === 'string' ? pin.rendererSha256.toLowerCase() : null;
  if (!expectedSha || expectedSha !== rendererSha256.toLowerCase()) {
    throw new Error(`ERR_ADDON_TRUST_NOT_APPROVED:${pluginId}:SHA_MISMATCH_OR_UNPINNED`);
  }
}

function resolveModularAddonTrust(effectiveTrustLevel, pluginId, rendererSha256, trustPolicyPath, allowUnpinnedTrusted) {
  let trustPinned = false;
  if (effectiveTrustLevel === TRUST_LEVEL.TRUSTED) {
    if (typeof trustPolicyPath === 'string' && trustPolicyPath.trim()) {
      verifyModularPinnedTrustSha(trustPolicyPath, pluginId, rendererSha256);
      trustPinned = true;
    } else if (allowUnpinnedTrusted === true) {
      trustPinned = true;
    }
  }
  const finalTrustLevel =
    effectiveTrustLevel === TRUST_LEVEL.TRUSTED && trustPinned ? TRUST_LEVEL.TRUSTED : TRUST_LEVEL.RESTRICTED;
  return { trustPinned, finalTrustLevel };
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
    schemaVersion: 3,
    apiVersion: 3,
    sourceSchemaVersion: 3,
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
(function() {
  const rt = typeof globalThis !== 'undefined' ? globalThis.__addonHostRemoteRuntime : null;
  if (!rt || typeof rt.registerAddon !== 'function' || typeof rt.bootRemoteWebHost !== 'function') {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[addon-host-remote] @require host library missing for ${pluginId}');
    }
    return;
  }
  rt.registerAddon(${addonLiteral});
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
})();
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
  const { rendererSha256, rendererSource } = readContainedAddonRendererScript(absManifest, pluginDir, manifest);
  const safeHostLibUrl = normalizeHostLibUrl(hostLibUrl, profile, { hostLibSha256, hostLibFile });
  const safeBaseUrl = normalizeUpdateBaseUrl(updateBaseUrl);
  const safeConnects = normalizeConnectHosts(connectHosts);
  const skippedCapabilities = Array.isArray(validation.skippedCapabilities)
    ? validation.skippedCapabilities.slice()
    : caps.filter((c) => c !== CAPABILITIES.RENDERER);
  const { trustPinned, finalTrustLevel } = resolveModularAddonTrust(
    validation.trustLevel || manifest.trustLevel || TRUST_LEVEL.RESTRICTED,
    manifest.pluginId,
    rendererSha256,
    trustPolicyPath,
    allowUnpinnedTrusted
  );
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
  const addonLiteral = serializePackedAddonLiteral({
    pluginMeta,
    settingsSpec,
    initialSettingsSnapshot: null,
    rendererSha256,
    rendererSource,
  });
  const userscriptSource = `${metaSource}${buildModularAddonBodySource(manifest.pluginId, addonLiteral)}`;
  const astCheck = verifyRemoteBundleAst(userscriptSource);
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
      rendererSha256,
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
    `// @description  Unified AddonManifest.v3 renderer addon host for ${safeProfileName}`,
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

function evalSimpleConstString(node, constStrings, depth = 0) {
  if (!node || depth > 16) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked;
  }
  if (node.type === 'Identifier' && constStrings && constStrings.has(node.name)) {
    return constStrings.get(node.name);
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalSimpleConstString(node.left, constStrings, depth + 1);
    const right = evalSimpleConstString(node.right, constStrings, depth + 1);
    if (typeof left === 'string' && typeof right === 'string') return left + right;
  }
  return null;
}

function getStaticMemberName(memberExpr, constStrings = null) {
  if (!memberExpr || memberExpr.type !== 'MemberExpression' || !memberExpr.property) return null;
  if (!memberExpr.computed && memberExpr.property.type === 'Identifier') {
    return memberExpr.property.name;
  }
  if (memberExpr.computed) {
    return evalSimpleConstString(memberExpr.property, constStrings);
  }
  return null;
}

const GLOBAL_SCOPE_IDENTIFIERS = new Set(['window', 'globalThis', 'self', 'top', 'parent', 'frames']);

function isGlobalScopeObject(node) {
  return Boolean(node && node.type === 'Identifier' && GLOBAL_SCOPE_IDENTIFIERS.has(node.name));
}

function isReflectObject(node, constStrings = null) {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'Reflect') return true;
  if (node.type === 'MemberExpression' && isGlobalScopeObject(node.object) && getStaticMemberName(node, constStrings) === 'Reflect') {
    return true;
  }
  return false;
}

function isDocumentObject(node, constStrings = null) {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'document') return true;
  if (node.type === 'MemberExpression' && isGlobalScopeObject(node.object) && getStaticMemberName(node, constStrings) === 'document') {
    return true;
  }
  return false;
}

function isFunctionConstructorRef(node, constStrings = null) {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'Function') return true;
  if (node.type === 'MemberExpression' && getStaticMemberName(node, constStrings) === 'Function') return true;
  return false;
}

function isEvalRef(node, constStrings = null) {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'eval') return true;
  if (node.type === 'MemberExpression' && isGlobalScopeObject(node.object) && getStaticMemberName(node, constStrings) === 'eval') {
    return true;
  }
  return false;
}

function getStaticStringLiteral(node, constStrings = null) {
  return evalSimpleConstString(node, constStrings);
}

function isStringOrTemplateNode(node, constStrings = null) {
  if (!node) return false;
  if ((node.type === 'Literal' && typeof node.value === 'string') || node.type === 'TemplateLiteral') {
    return true;
  }
  if (evalSimpleConstString(node, constStrings) !== null) return true;
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    return isStringOrTemplateNode(node.left, constStrings) || isStringOrTemplateNode(node.right, constStrings);
  }
  return false;
}

function getWorkerConstructorName(node, constStrings = null) {
  if (!node) return null;
  if (node.type === 'Identifier' && FORBIDDEN_WORKER_CONSTRUCTORS.has(node.name)) {
    return node.name;
  }
  if (node.type === 'MemberExpression' && isGlobalScopeObject(node.object)) {
    const prop = getStaticMemberName(node, constStrings);
    if (prop && FORBIDDEN_WORKER_CONSTRUCTORS.has(prop)) {
      return prop;
    }
  }
  return null;
}

function inspectPackedAddonObjectNode(objNode, violations) {
  if (!objNode || objNode.type !== 'ObjectExpression') return;
  for (let i = 0; i < objNode.properties.length; i += 1) {
    const prop = objNode.properties[i];
    if (!prop || prop.type !== 'Property') continue;
    let keyName = null;
    if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
      keyName = prop.key.name;
    } else if (prop.key && prop.key.type === 'Literal') {
      keyName = String(prop.key.value);
    }
    if (keyName !== 'run') continue;
    if (prop.value && (prop.value.type === 'FunctionExpression' || prop.value.type === 'ArrowFunctionExpression')) {
      const bodyNodes =
        prop.value.body && prop.value.body.type === 'BlockStatement'
          ? prop.value.body.body
          : [{ type: 'ExpressionStatement', expression: prop.value.body }];
      const res = analyzeEstreeProgram({ type: 'Program', body: bodyNodes, sourceType: 'script' });
      if (!res.ok) {
        violations.push(...res.violations);
      }
    }
  }
}

const ALLOWED_REMOTE_REQUIRE_RE =
  /^(?:\.\/[\w-]+(?:\.js)?|\.\.\/shared\/constants(?:\.js)?|\.\.\/\.\.\/core\/[\w-]+(?:\.js)?|\.\.\/\.\.\/runtime\/renderer\/(?:primordials|promise-safe)(?:\.js)?)$/i;

function parseRemoteBundleAst(code) {
  try {
    return {
      ok: true,
      ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true }),
    };
  } catch (scriptErr) {
    try {
      return { ok: true, ast: acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' }) };
    } catch (_modErr) {
      return {
        ok: false,
        violation: `AST_PARSE_ERROR:${scriptErr && scriptErr.message ? scriptErr.message : String(scriptErr)}`,
      };
    }
  }
}

function inspectRemoteVarDeclarator(node, ctx) {
  if (!node.id || node.id.type !== 'Identifier' || !node.init) return;
  const strVal = evalSimpleConstString(node.init, ctx.constStrings);
  if (typeof strVal === 'string') ctx.constStrings.set(node.id.name, strVal);
  if (isEvalRef(node.init, ctx.constStrings) || (node.init.type === 'Identifier' && ctx.evalAliases.has(node.init.name))) {
    ctx.evalAliases.add(node.id.name);
    ctx.violations.push(`FORBIDDEN_EVAL_ALIAS:${node.id.name}`);
  }
  if (
    node.id.name === 'PACKED_ADDONS' &&
    node.init.type === 'CallExpression' &&
    node.init.arguments[0]?.type === 'ArrayExpression'
  ) {
    for (const el of node.init.arguments[0].elements) inspectPackedAddonObjectNode(el, ctx.violations);
  }
}

function inspectRemoteNewExpr(node, ctx) {
  if (isFunctionConstructorRef(node.callee, ctx.constStrings)) ctx.violations.push('FORBIDDEN_NEW_FUNCTION');
  if (node.callee?.type === 'MemberExpression' && getStaticMemberName(node.callee, ctx.constStrings) === 'constructor') {
    ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
  }
  const workerName = getWorkerConstructorName(node.callee, ctx.constStrings);
  if (workerName) ctx.violations.push(`FORBIDDEN_WORKER_CONSTRUCTOR:${workerName}`);
}

function inspectRemoteMemberExpr(node, ctx) {
  const prop = getStaticMemberName(node, ctx.constStrings);
  if (!prop) return;
  if (FORBIDDEN_HTML_SINK_PROPERTIES.has(prop)) ctx.violations.push(`FORBIDDEN_HTML_SINK:${prop}`);
  if (prop === 'createRequire' || prop === 'dlopen') ctx.violations.push(`FORBIDDEN_NODE_CAPABILITY:${prop}`);
}

function inspectRemoteIdentCall(node, ctx) {
  const fnName = node.callee.name;
  if (FORBIDDEN_GLOBAL_CALLS.has(fnName) || ctx.evalAliases.has(fnName)) ctx.violations.push(`FORBIDDEN_GLOBAL_CALL:${fnName}`);
  if (fnName === 'Function') ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
  if (FORBIDDEN_STRING_TIMER_CALLS.has(fnName) && isStringOrTemplateNode(node.arguments[0], ctx.constStrings)) {
    ctx.violations.push(`FORBIDDEN_STRING_TIMER:${fnName}`);
  }
  if (fnName !== 'require') return;
  const arg = node.arguments[0];
  if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string') {
    ctx.violations.push('FORBIDDEN_DYNAMIC_REQUIRE');
  } else if (!ALLOWED_REMOTE_REQUIRE_RE.test(arg.value)) {
    ctx.violations.push(`FORBIDDEN_EXTERNAL_REQUIRE:${arg.value}`);
  }
}

function checkRemoteElementCreateCall(tagNode, ctx) {
  const tagLit = getStaticStringLiteral(tagNode, ctx.constStrings);
  const normTag = typeof tagLit === 'string' ? tagLit.trim().toLowerCase() : '';
  if (normTag && FORBIDDEN_CREATE_ELEMENT_TAGS.has(normTag)) {
    ctx.violations.push(normTag === 'script' ? 'FORBIDDEN_SCRIPT_ELEMENT_CREATE' : `FORBIDDEN_ELEMENT_CREATE:${normTag}`);
  }
}

function checkRemoteSetAttrCall(attrNode, ctx) {
  const attrLit = getStaticStringLiteral(attrNode, ctx.constStrings);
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
    const polName = getStaticStringLiteral(args[0], ctx.constStrings);
    if (typeof polName === 'string' && polName.toLowerCase() === 'default') {
      ctx.violations.push('FORBIDDEN_DEFAULT_TRUSTED_TYPES_POLICY');
    }
  }
}

function checkRemoteGlobalScopeCall(methodName, args, ctx) {
  if (FORBIDDEN_GLOBAL_CALLS.has(methodName)) ctx.violations.push(`FORBIDDEN_GLOBAL_CALL:${methodName}`);
  if (FORBIDDEN_STRING_TIMER_CALLS.has(methodName) && isStringOrTemplateNode(args[0], ctx.constStrings)) {
    ctx.violations.push(`FORBIDDEN_STRING_TIMER:${methodName}`);
  }
  if (methodName === 'Function') ctx.violations.push('FORBIDDEN_FUNCTION_CONSTRUCTOR');
}

function checkRemoteReflectCall(methodName, args, ctx) {
  if (methodName === 'construct' && isFunctionConstructorRef(args[0], ctx.constStrings)) {
    ctx.violations.push('FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION');
  }
  if (methodName === 'apply' && (isEvalRef(args[0], ctx.constStrings) || isFunctionConstructorRef(args[0], ctx.constStrings))) {
    ctx.violations.push('FORBIDDEN_REFLECT_APPLY_EVAL');
  }
}

function inspectRemoteReflectOrGlobalMemberCall(methodName, calleeObj, args, ctx) {
  if (FORBIDDEN_DOC_METHODS.has(methodName) && isDocumentObject(calleeObj, ctx.constStrings)) {
    ctx.violations.push(`FORBIDDEN_DOCUMENT_SINK:document.${methodName}`);
  }
  if (FORBIDDEN_DOM_PARSER_METHODS.has(methodName)) ctx.violations.push(`FORBIDDEN_DOM_PARSER_SINK:${methodName}`);
  if (isGlobalScopeObject(calleeObj)) checkRemoteGlobalScopeCall(methodName, args, ctx);
  if (isReflectObject(calleeObj, ctx.constStrings)) checkRemoteReflectCall(methodName, args, ctx);
}

function inspectRemoteCallExpr(node, ctx) {
  if (node.callee?.type === 'SequenceExpression') {
    const lastExpr = node.callee.expressions[node.callee.expressions.length - 1];
    if (isEvalRef(lastExpr, ctx.constStrings) || isFunctionConstructorRef(lastExpr, ctx.constStrings)) {
      ctx.violations.push('FORBIDDEN_INDIRECT_EVAL');
    }
  }
  if (node.callee?.type === 'Identifier') inspectRemoteIdentCall(node, ctx);
  if (node.callee?.type !== 'MemberExpression') return;
  const methodName = getStaticMemberName(node.callee, ctx.constStrings);
  if (methodName === 'registerAddon' && node.arguments[0]) inspectPackedAddonObjectNode(node.arguments[0], ctx.violations);
  if (methodName === 'constructor') ctx.violations.push('FORBIDDEN_CONSTRUCTOR_CALL');
  if (!methodName) return;
  inspectRemoteReflectOrGlobalMemberCall(methodName, node.callee.object, node.arguments, ctx);
  inspectRemoteDomAttrOrTagCall(methodName, node.arguments, ctx);
}

function inspectRemoteAstNode(node, parent, ctx) {
  if (node.type === 'VariableDeclarator') inspectRemoteVarDeclarator(node, ctx);
  else if (node.type === 'ImportExpression') ctx.violations.push('FORBIDDEN_DYNAMIC_IMPORT');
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

function walkRemoteBundleAst(node, parent, ctx) {
  if (!node || typeof node !== 'object') return;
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
}

/**
 * Runs Acorn AST security verification over a generated Remote Web bundle, blocking HTML sinks,
 * indirect eval/constructor escapes, dynamic code execution, and unmodeled DOM sinks.
 *
 * @param {string} code
 * @param {{ isHostBundle?: boolean }} [options]
 * @returns {{ ok: boolean, violations: string[] }}
 */
function verifyRemoteBundleAst(code, { isHostBundle = false } = {}) {
  const parsed = parseRemoteBundleAst(code);
  if (!parsed.ok) return { ok: false, violations: [parsed.violation] };
  const violations = [];
  if (!isHostBundle) {
    const unified = analyzeEstreeProgram(parsed.ast);
    if (unified && Array.isArray(unified.violations) && unified.violations.length > 0) {
      violations.push(...unified.violations);
    }
  }
  const ctx = { violations, constStrings: new Map(), evalAliases: new Set() };
  walkRemoteBundleAst(parsed.ast, null, ctx);
  return { ok: violations.length === 0, violations };
}

/**
 * Builds the Remote Web Userscript, host library, metadata, and MV3 extension tree into `targetDir`.
 *
 * @param {{ targetDir?: string, profile?: Record<string, unknown>, noAddons?: boolean, addonsDir?: string, pluginsRootDir?: string, configJsonPath?: string, trustPolicyPath?: string, remotePrefsPath?: string, settingsDataDir?: string, strictTrustPolicy?: boolean, includeSettingsSnapshots?: boolean, includeOfflineConfigBridge?: boolean, updateBaseUrl?: string | null, hostVersion?: string | null, isEnabled?: Function | null, drawerShadowMode?: 'closed' | 'open', allowLoopbackHttp?: boolean }} [options]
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

  const runtimeSource = buildRemoteRuntimeBundleSource({
    profile,
    packedAddons: collection.addons,
    drawerShadowMode,
    allowLoopbackHttp,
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

  const runtimeAst = verifyRemoteBundleAst(runtimeSource, { isHostBundle: true });
  if (!runtimeAst.ok) {
    throw new Error(`REMOTE_RUNTIME_AST_VIOLATIONS:${JSON.stringify(runtimeAst.violations)}`);
  }
  const hostLibAst = verifyRemoteBundleAst(hostLibSource, { isHostBundle: true });
  if (!hostLibAst.ok) {
    throw new Error(`REMOTE_HOST_LIB_AST_VIOLATIONS:${JSON.stringify(hostLibAst.violations)}`);
  }
  const userscriptAst = verifyRemoteBundleAst(userscriptSource, { isHostBundle: true });
  if (!userscriptAst.ok) {
    throw new Error(`REMOTE_USERSCRIPT_AST_VIOLATIONS:${JSON.stringify(userscriptAst.violations)}`);
  }
  const extensionAst = verifyRemoteBundleAst(extensionContentScriptSource, { isHostBundle: true });
  if (!extensionAst.ok) {
    throw new Error(`REMOTE_EXTENSION_AST_VIOLATIONS:${JSON.stringify(extensionAst.violations)}`);
  }
  const hygieneViolations = [
    ...scanPublicHygiene(runtimeSource, 'remote-runtime.cjs'),
    ...scanPublicHygiene(hostLibSource, 'antigravity-remote-host.lib.js'),
    ...scanPublicHygiene(userscriptSource, 'antigravity-remote.user.js'),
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
      rendererSha256: a.rendererSha256,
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
    } else if (a === '--connect' && argv[i + 1]) {
      opts.connectHosts.push(argv[++i]);
    } else if (Object.hasOwn(CLI_PATH_FLAGS, a) && argv[i + 1]) {
      opts[CLI_PATH_FLAGS[a]] = path.resolve(argv[++i]);
    } else if (Object.hasOwn(CLI_VALUE_FLAGS, a) && argv[i + 1]) {
      opts[CLI_VALUE_FLAGS[a]] = argv[++i];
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
        try {
          fs.rmSync(tmpA, { recursive: true, force: true });
        } catch (_eA) {}
        try {
          fs.rmSync(tmpB, { recursive: true, force: true });
        } catch (_eB) {}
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
      const resA = buildDistRemote({ ...opts, targetDir: tmpA });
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
      try {
        fs.rmSync(tmpA, { recursive: true, force: true });
      } catch (_cleanupErrA) {
        // Best-effort temporary directory cleanup after check comparison.
      }
      try {
        fs.rmSync(tmpB, { recursive: true, force: true });
      } catch (_cleanupErrB) {
        // Best-effort temporary directory cleanup after check comparison.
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
  syncRemoteDistInPlace,
  buildDistRemote,
  buildAddonUserscript,
  readPackageVersion,
  parseCliArgs,
};
