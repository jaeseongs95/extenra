'use strict';

/**
 * Deterministic Zero-Dependency Runtime Builder & AST Verifier (v6.0.0 — AddonManifest.v4 only).
 *
 * Uses ONLY `acorn` and Node built-ins:
 * 1. Packages complete 0-dep `dist/runtime/` (core, `addon-manifest.v4.schema.json`,
 *    node-fs-port, config-reader, shared/main runtime, single self-contained
 *    `preload/preload-bridge.cjs`, and single self-contained World 998
 *    `renderer/kernel-bundle.cjs`) with LF line endings and deterministic `build-manifest.json`.
 * 2. Runs full `acorn` AST 0-dep verification across ALL `.js`/`.cjs` files in `dist/runtime/`
 *    (blocking external `node_modules`, absolute paths, dynamic `require(expr)`, `import()`,
 *    `createRequire`, `process.dlopen`; enforcing ONLY `require('electron')` inside `preload-bridge.cjs`).
 * 3. `--check` mode rebuilds into `os.tmpdir()` and verifies byte-exact equality against
 *    committed `dist/runtime/`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { BUILD_MODES } = require('../src/core/domain-enums');

function loadAcorn() {
  const bundledPath = path.join(__dirname, '..', 'packages', 'sdk', 'dist', 'acorn.cjs');
  try {
    const st = fs.lstatSync(bundledPath);
    if (st && !st.isSymbolicLink() && st.isFile()) {
      return require(bundledPath);
    }
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) {
      throw statErr;
    }
  }
  return require('acorn');
}

const acorn = loadAcorn();

const REPO_ROOT = path.resolve(__dirname, '..');
const DIST_RUNTIME_DIR = path.join(REPO_ROOT, 'dist', 'runtime');

const FORBIDDEN_BUILTINS = new Set(['vm', 'node:vm', 'worker_threads', 'node:worker_threads', 'inspector', 'node:inspector', 'repl', 'node:repl', 'process', 'node:process', 'v8', 'node:v8']);

const ALLOWED_RUNTIME_BUILTINS = new Set([
  'electron',
  'fs',
  'os',
  'path',
  'node:child_process',
  'node:crypto',
  'node:dns',
  'node:fs',
  'node:http',
  'node:https',
  'node:net',
  'node:os',
  'node:path',
  'node:util',
  'node:zlib',
]);

const BANNED_CAPABILITY_NAMES = new Set([
  'createRequire',
  'dlopen',
  'getBuiltinModule',
  '_load',
  '_compile',
  'getOwnPropertyDescriptors',
]);
const BANNED_PROCESS_PROPS = new Set(['binding', '_linkedBinding', 'mainModule']);
const BANNED_MODULE_PROPS = new Set(['children', 'parent', 'mainModule']);
const BANNED_DYNAMIC_EVAL_NAMES = new Set(['eval', 'Function']);
const BANNED_PROP_ACCESS_NAMES = new Set([...BANNED_CAPABILITY_NAMES, ...BANNED_DYNAMIC_EVAL_NAMES]);
const BANNED_GLOBAL_THIS_PROPS = new Set([
  'process',
  'globalThis',
  'global',
  'setTimeout',
  'setInterval',
  'Reflect',
  'Function',
  'module',
  'require',
  'eval',
  'getBuiltinModule',
  'constructor',
]);
const BANNED_DESTRUCTURE_NAMES = new Set([...BANNED_PROP_ACCESS_NAMES, ...BANNED_PROCESS_PROPS, 'require', 'constructor']);
const BANNED_GLOBAL_CALL_NAMES = new Set(['getBuiltinModule', 'setTimeout', 'setInterval']);
const PRIVILEGED_ROOT_IDENTIFIERS = new Set(['globalThis', 'global', 'window', 'self', 'process', 'module', 'Reflect', 'Object', 'Function']);
const CAPABILITY_EXTRACTOR_PROPS = new Set(['getOwnPropertyDescriptor', 'getOwnPropertyDescriptors']);
const PROTO_EXTRACTOR_PROPS = new Set(['getPrototypeOf']);
const ALLOWED_FUNCTION_PROTO_PROPS = new Set(['call', 'bind', 'toString']);
const MAX_FOLDED_STRING_RESULTS = 8;
const MAX_FOLDED_STRING_LENGTH = 256;
const MAX_STRING_BINDINGS = 500;

const PUBLIC_HYGIENE_FORBIDDEN_RE =
  /\b(?:(?:SEC|sec)-(?:\d+|REG)|SEC-(?!FETCH\b|CH\b|WEBSOCKET\b|GPC\b|PURPOSE\b)[A-Z][A-Z0-9]*|[Ww][Aa][Vv][Ee]\s*\d+(?=\b|[A-Z_]|$)|[Rr]\d+(?:-(?:[Bb][Ll][Kk]|[Ss][Ee][Cc]|[Nn][Bb]|[Ff])\d+)?|[Ss]\d+[A-Za-z]?-[Ff]\d+|W\d+-\d+|BLK-\d+|NB-\d+|D-R\d+-\d+|D-\d{4}|TC-D\d{4}|[Ii]-\d{4}|i0\d{3}|P[1-5]-F\d+|[Ss]-\d{4}|[Tt]-\d{4}|(?:[Vv][Ee][Rr]|[Tt][Rr])-\d+|[A-Z][A-Z0-9_]{6,}-ADR-\d+)\b|\b(?:[Ss][Oo][Nn][Aa][Rr]|[Ss][Oo][Nn][Aa][Rr][Qq][Uu][Bb][Ee]|[Nn][Ee][Xx][Uu][Ss])\.[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:dev|internal|local|lan|corp|home|arpa)\b/;

/**
 * Scans public release artifact text for forbidden internal audit/ledger identifiers or internal URLs.
 *
 * @param {string} text
 * @param {string} [label='<input>']
 * @returns {Array<{ label: string, line: number, match: string }>}
 */
function scanPublicHygiene(text, label = '<input>') {
  const violations = [];
  const lines = String(text || '').split(/\r?\n/);
  const globalFlags = PUBLIC_HYGIENE_FORBIDDEN_RE.flags.includes('g')
    ? PUBLIC_HYGIENE_FORBIDDEN_RE.flags
    : `${PUBLIC_HYGIENE_FORBIDDEN_RE.flags}g`;
  for (let i = 0; i < lines.length; i += 1) {
    const scanRe = new RegExp(PUBLIC_HYGIENE_FORBIDDEN_RE.source, globalFlags);
    let m;
    while ((m = scanRe.exec(lines[i])) !== null) {
      violations.push({ label, line: i + 1, match: m[0] });
      if (m[0].length === 0) scanRe.lastIndex += 1;
    }
  }
  return violations;
}

function toLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function sha256Hex(bufOrStr) {
  return crypto.hash('sha256', bufOrStr, 'hex');
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
    return null;
  }
}

function writeFileLf(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, toLf(content), 'utf8');
}

/**
 * Bundles modular `src/runtime/renderer/*.js` into a single browser-executable World 998
 * IIFE bundle (`kernel-bundle.cjs`) with zero external dependencies and zero runtime Node require.
 *
 * @param {{ includeHostSettingsUi?: boolean }} [options]
 * @returns {string}
 */
function buildRendererKernelBundleSource({ includeHostSettingsUi = true } = {}) {
  const rendererDir = path.join(REPO_ROOT, 'src', 'runtime', 'renderer');
  const sharedDir = path.join(REPO_ROOT, 'src', 'runtime', 'shared');
  const coreDir = path.join(REPO_ROOT, 'src', 'core');
  const modules = [
    { id: '../shared/constants.js', abs: path.join(sharedDir, 'constants.js') },
    { id: '../../core/domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
    { id: '../../core/diagnostic-code-allowlist.js', abs: path.join(coreDir, 'diagnostic-code-allowlist.js') },
    { id: '../../core/primordial-json.js', abs: path.join(coreDir, 'primordial-json.js') },
    { id: './domain-enums.js', aliasTarget: '../../core/domain-enums.js' },
    { id: './diagnostic-code-allowlist.js', aliasTarget: '../../core/diagnostic-code-allowlist.js' },
    { id: '../../core/ui-schema-validator.js', abs: path.join(coreDir, 'ui-schema-validator.js') },
    { id: '../../core/service-bus-policy.js', abs: path.join(coreDir, 'service-bus-policy.js') },
    { id: '../../core/net-policy.js', abs: path.join(coreDir, 'net-policy.js') },
    { id: '../../core/secrets-policy.js', abs: path.join(coreDir, 'secrets-policy.js') },
    { id: '../../core/diagnostic-normalizer.js', abs: path.join(coreDir, 'diagnostic-normalizer.js') },
    { id: '../../core/text-redactor.js', abs: path.join(coreDir, 'text-redactor.js') },
    { id: './primordials.js', abs: path.join(rendererDir, 'primordials.js') },
    { id: './promise-safe.js', abs: path.join(rendererDir, 'promise-safe.js') },
    { id: './ignore-guard.js', abs: path.join(rendererDir, 'ignore-guard.js') },
    { id: './style-manager.js', abs: path.join(rendererDir, 'style-manager.js') },
    { id: './slot-manager.js', abs: path.join(rendererDir, 'slot-manager.js') },
    { id: './surface-geometry.js', abs: path.join(rendererDir, 'surface-geometry.js') },
    { id: './placement-engine.js', abs: path.join(rendererDir, 'placement-engine.js') },
    { id: './region-observer.js', abs: path.join(rendererDir, 'region-observer.js') },
    { id: './settings-tab-coordinator.js', abs: path.join(rendererDir, 'settings-tab-coordinator.js') },
    { id: './theme-i18n.js', abs: path.join(rendererDir, 'theme-i18n.js') },
    { id: './ui-schema-renderer.js', abs: path.join(rendererDir, 'ui-schema-renderer.js') },
    { id: './toast-manager.js', abs: path.join(rendererDir, 'toast-manager.js') },
    { id: './service-bus.js', abs: path.join(rendererDir, 'service-bus.js') },
    { id: './event-bus.js', abs: path.join(rendererDir, 'event-bus.js') },
    { id: './storage-v3.js', abs: path.join(rendererDir, 'storage-v3.js') },
    { id: './security-redactor.js', abs: path.join(rendererDir, 'security-redactor.js') },
    { id: './browser-io.js', abs: path.join(rendererDir, 'browser-io.js') },
    { id: './status-item-registry.js', abs: path.join(rendererDir, 'status-item-registry.js') },
    { id: './section-action-registry.js', abs: path.join(rendererDir, 'section-action-registry.js') },
    { id: './settings-page-coordinator.js', abs: path.join(rendererDir, 'settings-page-coordinator.js') },
    { id: './context-v3.js', abs: path.join(rendererDir, 'context-v3.js') },
    { id: './host-bridge-port.js', abs: path.join(rendererDir, 'host-bridge-port.js') },
    { id: './host-settings-ui.js', abs: path.join(rendererDir, 'host-settings-ui.js') },
    { id: './kernel.js', abs: path.join(rendererDir, 'kernel.js') },
  ];

  const entries = modules.map((mod) => {
    if (mod.aliasTarget) {
      return `  ${JSON.stringify(mod.id)}: function(module, exports, require) {\n    module.exports = require(${JSON.stringify(mod.aliasTarget)});\n  }`;
    }
    if (mod.id === './host-settings-ui.js' && includeHostSettingsUi === false) {
      return `  ${JSON.stringify(mod.id)}: function(module, exports) {\n    exports.createHostSettingsUi = null;\n  }`;
    }
    const src = toLf(fs.readFileSync(mod.abs, 'utf8'));
    return `  ${JSON.stringify(mod.id)}: function(module, exports, require) {\n${src}\n  }`;
  });

  return `'use strict';
// Auto-generated World 998 Renderer Kernel Bundle (zero external dependencies).
(function() {
  const _Error = Error;
  const _StrEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
  const _ObjectCreate = Object.create;
  const _ObjectDefineProperty = Object.defineProperty;
  const __mods = {
${entries.join(',\n')}
  };
  const __cache = _ObjectCreate(null);
  function __req(id) {
    const key = _StrEndsWith(id, '.js') || _StrEndsWith(id, '.json') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new _Error('ERR_KERNEL_BUNDLE_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  const kernelMod = __req('./kernel.js');
  if (typeof globalThis !== 'undefined' && typeof globalThis.document !== 'undefined') {
    if (!globalThis.__addonHostKernel) {
      const kernelDesc = _ObjectCreate(null);
      kernelDesc.value = kernelMod.createRendererKernel(globalThis.document, globalThis.window || globalThis);
      kernelDesc.writable = false;
      kernelDesc.configurable = false;
      kernelDesc.enumerable = false;
      _ObjectDefineProperty(globalThis, '__addonHostKernel', kernelDesc);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = kernelMod;
  }
})();
`;
}

function copyTreeFiltered(srcDir, dstDir, filterFn = () => true) {
  if (!fs.existsSync(srcDir)) return;
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const s = path.join(srcDir, ent.name);
    const d = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyTreeFiltered(s, d, filterFn);
    } else if (ent.isFile() && filterFn(s, ent.name)) {
      writeFileLf(d, fs.readFileSync(s, 'utf8'));
    }
  }
}

/**
 * Packages the complete zero-dependency `dist/runtime/` tree and deterministic `build-manifest.json`.
 *
 * @param {string} targetDistDir
 * @param {string} sourceGenDir
 * @returns {{ buildSha8: string, buildSha256: string, fileCount: number }}
 */
function buildDistRuntime(targetDistDir, sourceGenDir) {
  fs.rmSync(targetDistDir, { recursive: true, force: true });
  fs.mkdirSync(targetDistDir, { recursive: true });

  // 1. Copy AddonManifest.v4 schema (needed by manifest-validator.js relative require '../../schemas/...')
  writeFileLf(
    path.join(targetDistDir, 'schemas', 'addon-manifest.v4.schema.json'),
    fs.readFileSync(path.join(REPO_ROOT, 'schemas', 'addon-manifest.v4.schema.json'), 'utf8')
  );

  // 2. Copy pure src/core/*.js (including zero-dep json-schema-validator.js)
  copyTreeFiltered(path.join(REPO_ROOT, 'src', 'core'), path.join(targetDistDir, 'src', 'core'), (_p, name) =>
    name.endsWith('.js')
  );
  if (sourceGenDir && fs.existsSync(sourceGenDir)) {
    copyTreeFiltered(sourceGenDir, path.join(targetDistDir, 'src', 'core', 'generated'));
  }

  // 3. Copy runtime-shared adapters (`fs-safety.js`, `fs-lock-atomic.js`, `node-fs-port.js`, `config-reader.js`)
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'fs-safety.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'fs-safety.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'fs-lock-atomic.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'fs-lock-atomic.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'node-fs-port.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'node-fs-port.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'config-reader.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'config-reader.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'manifest-loader.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'manifest-loader.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'src', 'adapters', 'electron', 'config-reader.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'electron', 'config-reader.js'), 'utf8')
  );

  // 4. Copy src/runtime/{shared,main}
  copyTreeFiltered(path.join(REPO_ROOT, 'src', 'runtime', 'shared'), path.join(targetDistDir, 'src', 'runtime', 'shared'));
  copyTreeFiltered(path.join(REPO_ROOT, 'src', 'runtime', 'main'), path.join(targetDistDir, 'src', 'runtime', 'main'));

  // 5. Emit single self-contained sandboxed preload (`dist/runtime/preload/preload-bridge.cjs`)
  const preloadSrc = toLf(
    fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'preload', 'preload-bridge.js'), 'utf8')
  );
  writeFileLf(path.join(targetDistDir, 'preload', 'preload-bridge.cjs'), preloadSrc);

  // 6. Emit single self-contained World 998 renderer kernel (`dist/runtime/renderer/kernel-bundle.cjs`)
  const kernelBundleSrc = buildRendererKernelBundleSource();
  writeFileLf(path.join(targetDistDir, 'renderer', 'kernel-bundle.cjs'), kernelBundleSrc);

  // 6b. Emit zero-dependency in-app Remote Web builder (`dist/runtime/tools/build-remote-cli.cjs`)
  // so in-app host self-updates always execute the exact matching builder version without stale _npx CLI caches.
  const remoteKernelBundleSrc = buildRendererKernelBundleSource({ includeHostSettingsUi: false });
  writeFileLf(path.join(targetDistDir, 'renderer', 'remote-kernel-bundle.cjs'), remoteKernelBundleSrc);
  writeFileLf(
    path.join(targetDistDir, 'packages', 'sdk', 'dist', 'acorn.cjs'),
    fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'acorn.cjs'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'packages', 'sdk', 'dist', 'domain-enums.cjs'),
    fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'domain-enums.cjs'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'packages', 'sdk', 'src', 'analyzer-policy.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'analyzer-policy.js'), 'utf8')
  );
  writeFileLf(
    path.join(targetDistDir, 'packages', 'sdk', 'src', 'js-sink-analyzer.js'),
    fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'js-sink-analyzer.js'), 'utf8')
  );
  for (const relFile of [
    'src/adapters/remote-web/addon-collector.js',
    'src/adapters/remote-web/dom-guard.js',
    'src/adapters/remote-web/extension-manifest.js',
    'src/adapters/remote-web/origin-guard.js',
    'src/adapters/remote-web/remote-bootstrap.js',
    'src/adapters/remote-web/remote-host-bridge.js',
    'src/adapters/remote-web/remote-host-transport.js',
    'src/adapters/remote-web/trusted-types-guard.js',
    'src/profiles/antigravity.js',
    'src/profiles/antigravity-remote-web.js',
    'src/runtime/renderer/primordials.js',
    'src/runtime/renderer/promise-safe.js',
    'scripts/build-remote.js',
  ]) {
    writeFileLf(
      path.join(targetDistDir, ...relFile.split('/')),
      fs.readFileSync(path.join(REPO_ROOT, ...relFile.split('/')), 'utf8')
    );
  }
  const runtimeBuildFacadeSrc = [
    "'use strict';",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    `const PUBLIC_HYGIENE_FORBIDDEN_RE = ${PUBLIC_HYGIENE_FORBIDDEN_RE.toString()};`,
    "function scanPublicHygiene(text, label = '<input>') {",
    '  const violations = [];',
    "  const lines = String(text || '').split(/\\r?\\n/);",
    "  const globalFlags = PUBLIC_HYGIENE_FORBIDDEN_RE.flags.includes('g') ? PUBLIC_HYGIENE_FORBIDDEN_RE.flags : `${PUBLIC_HYGIENE_FORBIDDEN_RE.flags}g`;",
    '  for (let i = 0; i < lines.length; i += 1) {',
    '    const scanRe = new RegExp(PUBLIC_HYGIENE_FORBIDDEN_RE.source, globalFlags);',
    '    let m;',
    '    while ((m = scanRe.exec(lines[i])) !== null) {',
    '      violations.push({ label, line: i + 1, match: m[0] });',
    '      if (m[0].length === 0) scanRe.lastIndex += 1;',
    '    }',
    '  }',
    '  return violations;',
    '}',
    'function buildRendererKernelBundleSource() {',
    "  return fs.readFileSync(path.join(__dirname, '..', 'renderer', 'remote-kernel-bundle.cjs'), 'utf8');",
    '}',
    'module.exports = { PUBLIC_HYGIENE_FORBIDDEN_RE, scanPublicHygiene, buildRendererKernelBundleSource };',
    '',
  ].join('\n');
  writeFileLf(path.join(targetDistDir, 'scripts', 'build-runtime.js'), runtimeBuildFacadeSrc);
  writeFileLf(
    path.join(targetDistDir, 'tools', 'build-remote-cli.cjs'),
    `'use strict';\nconst { main } = require('../scripts/build-remote.js');\nmain();\n`
  );
  const { buildHostLibrarySource, computeHostBundleVerifiedModuleHashes } = require('./build-remote');
  const verifiedHostAst = computeHostBundleVerifiedModuleHashes(buildHostLibrarySource());
  writeFileLf(
    path.join(targetDistDir, 'renderer', 'host-ast-verified-hashes.json'),
    JSON.stringify(verifiedHostAst, null, 2) + '\n'
  );

  // 7. Emit canonical main entry facade (`dist/runtime/main/init-main.js`)
  writeFileLf(
    path.join(targetDistDir, 'main', 'init-main.js'),
    `'use strict';\nmodule.exports = require('../src/runtime/main/init-main.js');\n`
  );

  // 8. Compute deterministic file inventory + buildSha8 manifest
  const fileHashes = {};
  function hashWalk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        hashWalk(full);
      } else if (ent.isFile()) {
        const rel = path.relative(targetDistDir, full).replace(/\\/g, '/');
        if (rel === 'build-manifest.json') continue;
        fileHashes[rel] = sha256Hex(fs.readFileSync(full));
      }
    }
  }
  hashWalk(targetDistDir);

  const sortedKeys = Object.keys(fileHashes).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const rootHasher = crypto.createHash('sha256');
  for (const k of sortedKeys) {
    rootHasher.update(k + '\0' + fileHashes[k] + '\n', 'utf8');
  }
  const buildSha256 = rootHasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);

  const buildManifest = {
    schemaVersion: 1,
    buildSha8,
    buildSha256,
    fileCount: sortedKeys.length,
    files: fileHashes,
  };
  writeFileLf(path.join(targetDistDir, 'build-manifest.json'), JSON.stringify(buildManifest, null, 2) + '\n');
  return buildManifest;
}

function resolveExistingRelativeModule(fromFilePath, spec, rootDir) {
  const baseDir = path.dirname(fromFilePath);
  const rawTarget = path.resolve(baseDir, spec);
  const resolvedRoot = path.resolve(rootDir);
  const candidates = [
    rawTarget,
    `${rawTarget}.js`,
    `${rawTarget}.cjs`,
    `${rawTarget}.json`,
    path.join(rawTarget, 'index.js'),
    path.join(rawTarget, 'index.cjs'),
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    const relFromRoot = path.relative(resolvedRoot, cand);
    if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
      continue;
    }
    try {
      const st = fs.statSync(cand);
      if (st.isFile()) return cand;
    } catch (statErr) {
      if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
    }
  }
  return null;
}

function addModsObjectPropertyKeys(objExpr, keys) {
  for (const prop of objExpr.properties) {
    if (prop && prop.type === 'Property' && prop.key && prop.key.type === 'Literal' && typeof prop.key.value === 'string') {
      keys.add(prop.key.value);
    }
  }
}

function walkBundledModuleKeys(node, keys) {
  if (!node || typeof node !== 'object') return;
  if (
    node.type === 'VariableDeclarator' &&
    node.id?.type === 'Identifier' &&
    node.id.name === '__mods' &&
    node.init?.type === 'ObjectExpression'
  ) {
    addModsObjectPropertyKeys(node.init, keys);
    return;
  }
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) walkBundledModuleKeys(val[i], keys);
    } else if (val && typeof val.type === 'string') {
      walkBundledModuleKeys(val, keys);
    }
  }
}

function collectBundledModuleKeys(ast) {
  const keys = new Set();
  walkBundledModuleKeys(ast, keys);
  return keys;
}

function addUniqueStrings(target, values) {
  for (const val of values) {
    if (target.length >= MAX_FOLDED_STRING_RESULTS) break;
    if (typeof val === 'string' && val.length <= MAX_FOLDED_STRING_LENGTH && !target.includes(val)) {
      target.push(val);
    }
  }
  return target;
}

function foldConcatStrings(leftVals, rightVals) {
  const out = [];
  for (const l of leftVals) {
    for (const r of rightVals) {
      if (out.length >= MAX_FOLDED_STRING_RESULTS) return out;
      const joined = l + r;
      if (joined.length <= MAX_FOLDED_STRING_LENGTH && !out.includes(joined)) {
        out.push(joined);
      }
    }
  }
  return out;
}

function foldArrayJoinCall(node, stringValues) {
  if (
    node.callee?.type !== 'MemberExpression' ||
    node.callee.object?.type !== 'ArrayExpression' ||
    extractStaticMemberPropertyName(node.callee) !== 'join'
  ) {
    return [];
  }
  const sepVals = node.arguments.length === 0 ? [','] : foldStaticStrings(node.arguments[0], stringValues);
  if (sepVals.length === 0) return [];
  let acc = [''];
  for (let i = 0; i < node.callee.object.elements.length; i += 1) {
    const el = node.callee.object.elements[i];
    if (!el || el.type === 'SpreadElement') return [];
    const elVals = foldStaticStrings(el, stringValues);
    if (elVals.length === 0) return [];
    acc = i === 0 ? elVals : foldConcatStrings(foldConcatStrings(acc, sepVals), elVals);
    if (acc.length === 0) return [];
  }
  return acc;
}

function foldStringMethodCall(node, stringValues) {
  if (!node.callee || node.callee.type !== 'MemberExpression') return [];
  const methodName = extractStaticMemberPropertyName(node.callee, stringValues);
  if (methodName === 'concat') {
    let acc = foldStaticStrings(node.callee.object, stringValues);
    if (acc.length === 0) return [];
    for (let i = 0; i < node.arguments.length; i += 1) {
      const argVals = foldStaticStrings(node.arguments[i], stringValues);
      if (argVals.length === 0) return [];
      acc = foldConcatStrings(acc, argVals);
      if (acc.length === 0) return [];
    }
    return acc;
  }
  if (methodName === 'fromCharCode' || methodName === 'fromCodePoint') {
    if (
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'String' &&
      node.arguments.length > 0 &&
      node.arguments.length <= MAX_FOLDED_STRING_LENGTH
    ) {
      const maxCode = methodName === 'fromCodePoint' ? 0x10ffff : 0xffff;
      const chars = [];
      for (let i = 0; i < node.arguments.length; i += 1) {
        const arg = node.arguments[i];
        if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'number' || !Number.isInteger(arg.value) || arg.value < 0 || arg.value > maxCode) {
          return [];
        }
        chars.push(methodName === 'fromCodePoint' ? String.fromCodePoint(arg.value) : String.fromCharCode(arg.value));
      }
      return [chars.join('')];
    }
    return [];
  }
  if (methodName === 'trim' || methodName === 'trimStart' || methodName === 'trimEnd') {
    if (node.arguments.length !== 0) return [];
    const baseVals = foldStaticStrings(node.callee.object, stringValues);
    if (baseVals.length === 0) return [];
    return addUniqueStrings([], baseVals.map((s) => s[methodName]()));
  }
  if (methodName === 'slice' || methodName === 'substring') {
    if (node.arguments.length < 1 || node.arguments.length > 2) return [];
    const baseVals = foldStaticStrings(node.callee.object, stringValues);
    if (baseVals.length === 0) return [];
    const idxArgs = [];
    for (let i = 0; i < node.arguments.length; i += 1) {
      const a = node.arguments[i];
      if (a?.type === 'Literal' && typeof a.value === 'number' && Number.isInteger(a.value)) {
        idxArgs.push(a.value);
      } else if (
        a?.type === 'UnaryExpression' &&
        a.operator === '-' &&
        a.argument?.type === 'Literal' &&
        typeof a.argument.value === 'number' &&
        Number.isInteger(a.argument.value)
      ) {
        idxArgs.push(-a.argument.value);
      } else {
        return [];
      }
    }
    return addUniqueStrings([], baseVals.map((s) => s[methodName](...idxArgs)));
  }
  if (methodName === 'join' && node.callee.object.type === 'CallExpression') {
    const revCall = node.callee.object;
    if (
      revCall.callee?.type === 'MemberExpression' &&
      extractStaticMemberPropertyName(revCall.callee, stringValues) === 'reverse' &&
      revCall.callee.object?.type === 'CallExpression' &&
      revCall.callee.object.callee?.type === 'MemberExpression' &&
      extractStaticMemberPropertyName(revCall.callee.object.callee, stringValues) === 'split'
    ) {
      const splitCall = revCall.callee.object;
      const baseVals = foldStaticStrings(splitCall.callee.object, stringValues);
      const splitSep = splitCall.arguments.length === 1 ? foldStaticStrings(splitCall.arguments[0], stringValues) : [];
      const joinSep = node.arguments.length === 0 ? [','] : foldStaticStrings(node.arguments[0], stringValues);
      if (baseVals.length === 1 && splitSep.length === 1 && splitSep[0] === '' && joinSep.length === 1 && joinSep[0] === '') {
        return [[...baseVals[0]].reverse().join('')];
      }
    }
  }
  return [];
}

function foldStaticStrings(node, stringValues) {
  if (!node || typeof node !== 'object') return [];
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value.length <= MAX_FOLDED_STRING_LENGTH ? [node.value] : [];
  }
  if (node.type === 'Identifier' && stringValues) {
    const known = stringValues.get(node.name);
    return known ? [...known] : [];
  }
  if (node.type === 'TemplateLiteral') {
    let acc = [node.quasis[0]?.value?.cooked ?? ''];
    for (let i = 0; i < node.expressions.length; i += 1) {
      const exprVals = foldStaticStrings(node.expressions[i], stringValues);
      if (exprVals.length === 0) return [];
      const tail = node.quasis[i + 1]?.value?.cooked ?? '';
      acc = foldConcatStrings(foldConcatStrings(acc, exprVals), [tail]);
      if (acc.length === 0) return [];
    }
    return acc;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const leftVals = foldStaticStrings(node.left, stringValues);
    const rightVals = foldStaticStrings(node.right, stringValues);
    if (leftVals.length === 0 || rightVals.length === 0) return [];
    return foldConcatStrings(leftVals, rightVals);
  }
  if (node.type === 'ConditionalExpression') {
    return addUniqueStrings(
      addUniqueStrings([], foldStaticStrings(node.consequent, stringValues)),
      foldStaticStrings(node.alternate, stringValues)
    );
  }
  if (node.type === 'LogicalExpression') {
    if (node.operator === '&&') return foldStaticStrings(node.right, stringValues);
    return addUniqueStrings(
      addUniqueStrings([], foldStaticStrings(node.left, stringValues)),
      foldStaticStrings(node.right, stringValues)
    );
  }
  if (node.type === 'SequenceExpression' && node.expressions.length > 0) {
    return foldStaticStrings(node.expressions[node.expressions.length - 1], stringValues);
  }
  if (node.type === 'TaggedTemplateExpression') {
    const tag = node.tag;
    const isStringRaw =
      tag &&
      tag.type === 'MemberExpression' &&
      tag.object?.type === 'Identifier' &&
      tag.object.name === 'String' &&
      extractStaticMemberPropertyName(tag, stringValues) === 'raw';
    if (isStringRaw && node.quasi && Array.isArray(node.quasi.quasis)) {
      let acc = [node.quasi.quasis[0]?.value?.raw ?? ''];
      for (let i = 0; i < node.quasi.expressions.length; i += 1) {
        const exprVals = foldStaticStrings(node.quasi.expressions[i], stringValues);
        if (exprVals.length === 0) return [];
        const tail = node.quasi.quasis[i + 1]?.value?.raw ?? '';
        acc = foldConcatStrings(foldConcatStrings(acc, exprVals), [tail]);
        if (acc.length === 0) return [];
      }
      return acc;
    }
    return [];
  }
  if (node.type === 'CallExpression') {
    const joined = foldArrayJoinCall(node, stringValues);
    if (joined.length > 0) return joined;
    return foldStringMethodCall(node, stringValues);
  }
  return [];
}

function extractStaticMemberPropertyName(node, stringValues = null) {
  if (!node || !node.property) return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  const vals = foldStaticStrings(node.property, stringValues);
  return vals.length === 1 ? vals[0] : null;
}

function extractMemberPropertyNames(node, stringValues = null) {
  if (!node || !node.property) return [];
  if (!node.computed && node.property.type === 'Identifier') return [node.property.name];
  return foldStaticStrings(node.property, stringValues);
}

function extractObjectPatternKeyNames(prop, stringValues = null) {
  if (!prop || prop.type !== 'Property' || !prop.key) return [];
  if (!prop.computed && prop.key.type === 'Identifier') return [prop.key.name];
  return foldStaticStrings(prop.key, stringValues);
}

function unwrapChain(node) {
  let cur = node;
  while (cur && cur.type === 'ChainExpression') {
    cur = cur.expression;
  }
  return cur;
}

function unwrapGlobalThisMember(node) {
  const cur = unwrapChain(node);
  if (!cur) return cur;
  if (cur.type === 'SequenceExpression' && cur.expressions.length > 0) {
    return unwrapGlobalThisMember(cur.expressions[cur.expressions.length - 1]);
  }
  if (
    cur.type === 'MemberExpression' &&
    cur.object?.type === 'Identifier' &&
    (cur.object.name === 'globalThis' || cur.object.name === 'global' || cur.object.name === 'window' || cur.object.name === 'self')
  ) {
    const prop = extractStaticMemberPropertyName(cur);
    if (prop) return { type: 'Identifier', name: prop };
  }
  return cur;
}

function isObjectOrReflectExpr(node, aliases, targetName) {
  const unwrapped = unwrapGlobalThisMember(node);
  return Boolean(unwrapped && unwrapped.type === 'Identifier' && (unwrapped.name === targetName || aliases.has(unwrapped.name)));
}

function isCapabilityExtractorExpr(node, bindings) {
  const unwrapped = unwrapGlobalThisMember(node);
  if (!unwrapped) return false;
  if (unwrapped.type === 'Identifier') return bindings.extractorAliases.has(unwrapped.name);
  if (unwrapped.type === 'MemberExpression') {
    const names = extractMemberPropertyNames(unwrapped, bindings.stringValues);
    if (isObjectOrReflectExpr(unwrapped.object, bindings.reflectAliases, 'Reflect') && names.includes('get')) {
      return true;
    }
    if (
      isObjectOrReflectExpr(unwrapped.object, bindings.objectAliases, 'Object') &&
      names.some((n) => CAPABILITY_EXTRACTOR_PROPS.has(n))
    ) {
      return true;
    }
    if (names.length === 1 && (names[0] === 'call' || names[0] === 'apply' || names[0] === 'bind')) {
      return isCapabilityExtractorExpr(unwrapped.object, bindings);
    }
  }
  return false;
}

function isProtoExtractorExpr(node, bindings) {
  const unwrapped = unwrapGlobalThisMember(node);
  if (!unwrapped) return false;
  if (unwrapped.type === 'Identifier') return bindings.protoExtractorAliases.has(unwrapped.name);
  if (unwrapped.type === 'MemberExpression') {
    const names = extractMemberPropertyNames(unwrapped, bindings.stringValues);
    if (
      (isObjectOrReflectExpr(unwrapped.object, bindings.objectAliases, 'Object') ||
        isObjectOrReflectExpr(unwrapped.object, bindings.reflectAliases, 'Reflect')) &&
      names.some((n) => PROTO_EXTRACTOR_PROPS.has(n))
    ) {
      return true;
    }
  }
  return false;
}

function fnBodyReturnsBareThis(fnNode) {
  if (!fnNode || (fnNode.type !== 'FunctionExpression' && fnNode.type !== 'FunctionDeclaration')) return false;
  if (!fnNode.body || fnNode.body.type !== 'BlockStatement') return false;
  let found = false;
  function scan(n) {
    if (!n || typeof n !== 'object' || found) return;
    if (n.type === 'ReturnStatement' && n.argument?.type === 'ThisExpression') {
      found = true;
      return;
    }
    if (n !== fnNode && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression')) return;
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i += 1) scan(v[i]);
      } else if (v && typeof v.type === 'string') {
        scan(v);
      }
    }
  }
  scan(fnNode.body);
  return found;
}

function isSloppyThisGlobalCall(node) {
  const cur = unwrapChain(node);
  if (!cur || cur.type !== 'CallExpression') return false;
  const callee = unwrapChain(cur.callee);
  return Boolean(callee && callee.type === 'FunctionExpression' && fnBodyReturnsBareThis(callee));
}

function isUpdateSurvivalHookFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return relPosix === 'src/runtime/main/update-survival-hook.js';
}

function isProcessExpr(node, bindings) {
  if (!node) return false;
  const unwrapped = unwrapGlobalThisMember(node);
  if (unwrapped?.type === 'Identifier') {
    return unwrapped.name === 'process' || bindings.processAliases.has(unwrapped.name);
  }
  if (unwrapped?.type === 'CallExpression' && unwrapped.callee?.type === 'Identifier' && unwrapped.callee.name === 'require') {
    const spec = unwrapped.arguments[0]?.type === 'Literal' ? unwrapped.arguments[0].value : null;
    return spec === 'process' || spec === 'node:process';
  }
  return false;
}

function isSymbolForInit(node) {
  return Boolean(
    node &&
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      !node.callee.computed &&
      node.callee.object?.type === 'Identifier' &&
      node.callee.object.name === 'Symbol' &&
      node.callee.property?.type === 'Identifier' &&
      node.callee.property.name === 'for'
  );
}

function isPrivilegedModuleRoot(node, bindings) {
  if (!node) return false;
  if (node.type === 'Identifier') {
    return (
      PRIVILEGED_ROOT_IDENTIFIERS.has(node.name) ||
      bindings.privilegedAliases.has(node.name) ||
      bindings.reflectAliases.has(node.name) ||
      bindings.objectAliases.has(node.name)
    );
  }
  if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'require') {
    const spec = node.arguments[0]?.type === 'Literal' ? node.arguments[0].value : null;
    return spec === 'module' || spec === 'node:module' || spec === 'process' || spec === 'node:process';
  }
  return false;
}

function recordAliasBinding(targetId, initNode, bindings, operator = '=', isConstDecl = false) {
  let changed = false;
  if (targetId?.type === 'Identifier' && initNode) {
    const name = targetId.name;
    let strVals = [];
    if (operator === '+=') {
      const existing = bindings.stringValues.get(name);
      const rhsVals = foldStaticStrings(initNode, bindings.stringValues);
      if (existing && existing.size > 0 && rhsVals.length > 0) {
        strVals = foldConcatStrings([...existing], rhsVals);
      }
    } else {
      strVals = foldStaticStrings(initNode, bindings.stringValues);
    }
    if (strVals.length > 0 && (bindings.stringValues.has(name) || bindings.stringValues.size < MAX_STRING_BINDINGS)) {
      let set = bindings.stringValues.get(name);
      if (!set) {
        set = new Set();
        bindings.stringValues.set(name, set);
      }
      for (const s of strVals) {
        if (set.size < MAX_FOLDED_STRING_RESULTS && !set.has(s)) {
          set.add(s);
          changed = true;
        }
      }
    }
    if (operator === '=') {
      if (isObjectOrReflectExpr(initNode, bindings.reflectAliases, 'Reflect') && !bindings.reflectAliases.has(name)) {
        bindings.reflectAliases.add(name);
        changed = true;
      }
      if (isObjectOrReflectExpr(initNode, bindings.objectAliases, 'Object') && !bindings.objectAliases.has(name)) {
        bindings.objectAliases.add(name);
        changed = true;
      }
      if (isCapabilityExtractorExpr(initNode, bindings) && !bindings.extractorAliases.has(name)) {
        bindings.extractorAliases.add(name);
        changed = true;
      }
      if (isProtoExtractorExpr(initNode, bindings) && !bindings.protoExtractorAliases.has(name)) {
        bindings.protoExtractorAliases.add(name);
        changed = true;
      }
      if ((isPrivilegedModuleRoot(initNode, bindings) || isSloppyThisGlobalCall(initNode)) && !bindings.privilegedAliases.has(name)) {
        bindings.privilegedAliases.add(name);
        changed = true;
      }
      if (isProcessExpr(initNode, bindings) && !bindings.processAliases.has(name)) {
        bindings.processAliases.add(name);
        changed = true;
      }
      if (isConstDecl && isSymbolForInit(initNode) && !bindings.reassignedNames.has(name) && !bindings.constOnlySymbolNames.has(name)) {
        bindings.constOnlySymbolNames.add(name);
        changed = true;
      }
      if (
        (initNode.type === 'FunctionExpression' || initNode.type === 'ArrowFunctionExpression') &&
        !bindings.fnBindings.has(name)
      ) {
        bindings.fnBindings.add(name);
        changed = true;
      } else if (
        initNode.type !== 'FunctionExpression' &&
        initNode.type !== 'ArrowFunctionExpression' &&
        !bindings.nonFnBindings.has(name)
      ) {
        bindings.nonFnBindings.add(name);
        changed = true;
      }
    }
  } else if (operator === '=' && targetId?.type === 'ObjectPattern' && initNode) {
    const isReflect = isObjectOrReflectExpr(initNode, bindings.reflectAliases, 'Reflect');
    const isObject = isObjectOrReflectExpr(initNode, bindings.objectAliases, 'Object');
    if (isReflect || isObject) {
      for (const prop of targetId.properties) {
        if (!prop || prop.type !== 'Property' || prop.value?.type !== 'Identifier') continue;
        const keys = extractObjectPatternKeyNames(prop, bindings.stringValues);
        const matchesReflectGet = isReflect && keys.includes('get');
        const matchesObjectExtractor = isObject && keys.some((k) => CAPABILITY_EXTRACTOR_PROPS.has(k));
        if ((matchesReflectGet || matchesObjectExtractor) && !bindings.extractorAliases.has(prop.value.name)) {
          bindings.extractorAliases.add(prop.value.name);
          changed = true;
        }
      }
    }
  }
  return changed;
}

function recordPatternAssignedNames(node, outSet) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'Identifier') {
    outSet.add(node.name);
  } else if (node.type === 'ObjectPattern') {
    for (const prop of node.properties) {
      if (prop && prop.value) recordPatternAssignedNames(prop.value, outSet);
      else if (prop && prop.argument) recordPatternAssignedNames(prop.argument, outSet);
    }
  } else if (node.type === 'ArrayPattern') {
    for (const el of node.elements) {
      if (el) recordPatternAssignedNames(el, outSet);
    }
  } else if (node.type === 'AssignmentPattern') {
    recordPatternAssignedNames(node.left, outSet);
  } else if (node.type === 'RestElement') {
    recordPatternAssignedNames(node.argument, outSet);
  }
}

function collectZeroDepBindings(ast) {
  const bindings = {
    stringValues: new Map(),
    reflectAliases: new Set(),
    objectAliases: new Set(),
    extractorAliases: new Set(),
    protoExtractorAliases: new Set(),
    privilegedAliases: new Set(),
    processAliases: new Set(),
    constOnlySymbolNames: new Set(),
    reassignedNames: new Set(),
    fnBindings: new Set(),
    nonFnBindings: new Set(),
    declaredVarNames: new Set(),
  };
  function collectDeclMeta(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration' && node.id?.type === 'Identifier') {
      bindings.fnBindings.add(node.id.name);
    } else if (node.type === 'VariableDeclarator') {
      recordPatternAssignedNames(node.id, bindings.declaredVarNames);
    } else if (node.type === 'AssignmentExpression') {
      recordPatternAssignedNames(node.left, bindings.reassignedNames);
    } else if (node.type === 'UpdateExpression' && node.argument?.type === 'Identifier') {
      bindings.reassignedNames.add(node.argument.name);
    }
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) collectDeclMeta(val[i]);
      } else if (val && typeof val.type === 'string') {
        collectDeclMeta(val);
      }
    }
  }
  collectDeclMeta(ast);
  function walkCollect(node, parent, state) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator') {
      const isConstDecl = parent?.type === 'VariableDeclaration' && parent.kind === 'const';
      if (recordAliasBinding(node.id, node.init, bindings, '=', isConstDecl)) state.changed = true;
    } else if (node.type === 'AssignmentExpression' && (node.operator === '=' || node.operator === '+=')) {
      if (recordAliasBinding(node.left, node.right, bindings, node.operator, false)) state.changed = true;
    }
    for (const key of Object.keys(node)) {
      const val = node[key];
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) walkCollect(val[i], node, state);
      } else if (val && typeof val.type === 'string') {
        walkCollect(val, node, state);
      }
    }
  }
  for (let pass = 0; pass < 32; pass += 1) {
    const state = { changed: false };
    walkCollect(ast, null, state);
    if (!state.changed) break;
  }
  for (const name of bindings.reassignedNames) {
    bindings.constOnlySymbolNames.delete(name);
  }
  return bindings;
}

function isTrustVerifierFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return relPosix === 'src/runtime/main/trust-verifier.js';
}

function isNonReferenceIdentifier(parent, parentKey) {
  if (!parent) return false;
  if (parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) return true;
  if (parent.type === 'Property' && parentKey === 'key' && !parent.computed) return true;
  if (parent.type === 'MethodDefinition' && parentKey === 'key' && !parent.computed) return true;
  if (parent.type === 'PropertyDefinition' && parentKey === 'key' && !parent.computed) return true;
  if (parent.type === 'VariableDeclarator' && parentKey === 'id') return true;
  if ((parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression') && parentKey === 'id') return true;
  if (
    (parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression' ||
      parent.type === 'ArrowFunctionExpression') &&
    parentKey === 'params'
  ) {
    return true;
  }
  if ((parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression') && parentKey === 'id') return true;
  if (parent.type === 'CatchClause' && parentKey === 'param') return true;
  return Boolean((parent.type === 'LabeledStatement' || parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') && parentKey === 'label');
}

function inspectRelativeRequireSpec(spec, ctx, violations) {
  if (ctx.isSelfContainedBundle && ctx.bundleModuleKeys) {
    const normKey = spec.endsWith('.js') || spec.endsWith('.json') ? spec : `${spec}.js`;
    if (!ctx.bundleModuleKeys.has(normKey)) violations.push(`MISSING_BUNDLE_REQUIRE:${spec}`);
    return;
  }
  if (ctx.rootDir && !resolveExistingRelativeModule(ctx.filePath, spec, ctx.rootDir)) {
    violations.push(`MISSING_RELATIVE_REQUIRE:${spec}`);
  }
}

function inspectRequireCallNode(node, ctx, violations) {
  const arg = node.arguments[0];
  if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string') {
    violations.push('FORBIDDEN_DYNAMIC_REQUIRE');
    return;
  }
  const spec = arg.value;
  if (ctx.preloadStrict) {
    if (spec !== 'electron') violations.push(`FORBIDDEN_PRELOAD_REQUIRE:${spec}`);
    return;
  }
  if (FORBIDDEN_BUILTINS.has(spec)) {
    violations.push(`FORBIDDEN_BUILTIN_MODULE:${spec}`);
    return;
  }
  if (
    spec === 'module' ||
    spec === 'node:module'
  ) {
    if (!isTrustVerifierFile(ctx) && !isUpdateSurvivalHookFile(ctx)) {
      violations.push(`FORBIDDEN_BUILTIN_MODULE:${spec}`);
    }
    return;
  }
  const isRel = spec.startsWith('./') || spec.startsWith('../');
  if (isRel) {
    inspectRelativeRequireSpec(spec, ctx, violations);
    return;
  }
  if (!ALLOWED_RUNTIME_BUILTINS.has(spec)) {
    violations.push(`FORBIDDEN_BUILTIN_MODULE:${spec}`);
  }
}

function isFunctionOrPrototypeNode(node, bindings = null) {
  const cur = unwrapChain(node);
  if (!cur) return false;
  if (cur.type === 'ArrowFunctionExpression' || cur.type === 'FunctionExpression' || cur.type === 'ClassExpression') return true;
  if (cur.type === 'Identifier' && bindings && bindings.fnBindings.has(cur.name) && !bindings.nonFnBindings.has(cur.name)) {
    return true;
  }
  if (cur.type === 'CallExpression') {
    const callee = unwrapChain(cur.callee);
    if (bindings && isProtoExtractorExpr(callee, bindings)) return true;
    if (callee?.type === 'MemberExpression') {
      const calleeObj = unwrapChain(callee.object);
      const prop = extractStaticMemberPropertyName(callee);
      if (
        prop === 'getPrototypeOf' &&
        calleeObj?.type === 'Identifier' &&
        (calleeObj.name === 'Object' || calleeObj.name === 'Reflect')
      ) {
        return true;
      }
    }
  }
  if (cur.type === 'MemberExpression') {
    const obj = unwrapChain(cur.object);
    if (
      obj?.type === 'Identifier' &&
      (obj.name === 'Object' ||
        obj.name === 'Function' ||
        obj.name === 'AsyncFunction' ||
        obj.name === 'GeneratorFunction') &&
      extractStaticMemberPropertyName(cur) === 'prototype'
    ) {
      return true;
    }
    if (isFunctionOrPrototypeNode(obj, bindings)) {
      return true;
    }
    if (obj?.type === 'ArrayExpression' && !cur.computed && cur.property?.type === 'Identifier') {
      return true;
    }
  }
  return false;
}

function isGlobalThisIdentifier(node, shadowedParams = null) {
  if (!node || node.type !== 'Identifier') return false;
  if (node.name === 'globalThis') return true;
  if (node.name === 'global' || node.name === 'window' || node.name === 'self') {
    return !(shadowedParams && shadowedParams.has(node.name));
  }
  return false;
}

function isTrustedPrimordialCaptureFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return (
    isPromiseSafeOrKernelBundleFile(ctx) ||
    isPrimordialsOrKernelBundleFile(ctx) ||
    isRemoteWebAdapterFile(ctx) ||
    isVendoredAcornFile(ctx) ||
    relPosix === 'src/adapters/remote-web/dom-guard.js' ||
    relPosix === 'src/adapters/remote-web/origin-guard.js' ||
    relPosix === 'src/core/diagnostic-normalizer.js' ||
    relPosix === 'src/core/service-bus-policy.js'
  );
}

function isSafeGlobalSymbolKey(node, ctx) {
  if (!node.computed || node.property?.type !== 'Identifier') return false;
  const name = node.property.name;
  if (ctx.bindings.constOnlySymbolNames.has(name) && !ctx.bindings.reassignedNames.has(name)) {
    return true;
  }
  return (
    name === 'MAIN_INIT_SYMBOL' &&
    path.relative(path.resolve(ctx.rootDir || ''), path.resolve(ctx.filePath)).replace(/\\/g, '/') ===
      'src/runtime/main/init-main.js'
  );
}

function isPromiseSafeOrKernelBundleFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return (
    relPosix === 'src/runtime/renderer/promise-safe.js' ||
    relPosix === 'renderer/kernel-bundle.cjs' ||
    relPosix === 'renderer/remote-kernel-bundle.cjs'
  );
}

function isRemoteWebAdapterFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return (
    relPosix === 'src/adapters/remote-web/remote-bootstrap.js' ||
    relPosix === 'src/adapters/remote-web/remote-host-bridge.js' ||
    relPosix === 'src/adapters/remote-web/remote-host-transport.js'
  );
}

function isAllowedRequireMetaParent(propName, node, parent, parentKey, ctx) {
  if (propName === 'main') {
    if (parent?.type === 'BinaryExpression' && (parent.operator === '===' || parent.operator === '!==')) return true;
    if (parent?.type === 'UnaryExpression' && (parent.operator === 'typeof' || parent.operator === '!')) return true;
    if (parent?.type === 'LogicalExpression' && parentKey === 'left') return true;
    if (parent?.type === 'ConditionalExpression' && parentKey === 'test') return true;
    if (parent?.type === 'IfStatement' && parentKey === 'test') return true;
    return Boolean(parent?.type === 'MemberExpression' && parentKey === 'object' && !parent.computed && parent.property?.type === 'Identifier' && parent.property.name === 'filename');
  }
  if (propName === 'cache') {
    if (parent?.type === 'UnaryExpression' && (parent.operator === 'typeof' || parent.operator === '!')) return true;
    if (parent?.type === 'LogicalExpression' && parentKey === 'left') return true;
    if (parent?.type === 'ConditionalExpression' && parentKey === 'test') return true;
    if (parent?.type === 'CallExpression' && parentKey === 'arguments' && parent.callee?.type === 'MemberExpression') {
      const mObj = parent.callee.object;
      const mProp = extractStaticMemberPropertyName(parent.callee, ctx.bindings.stringValues);
      if (mObj?.type === 'Identifier' && mObj.name === 'Object' && (mProp === 'keys' || mProp === 'hasOwn')) return true;
      if (mObj?.type === 'Identifier' && mObj.name === 'Reflect' && mProp === 'deleteProperty') return true;
    }
    if (parent?.type === 'MemberExpression' && parentKey === 'object') {
      const relPosix = ctx.rootDir ? path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/') : '';
      if (relPosix === 'src/runtime/main/config-post-write-rpc.js' || relPosix === 'src/runtime/main/trust-verifier.js') {
        return true;
      }
    }
    if (parent?.type === 'ConditionalExpression' && parentKey === 'alternate') {
      const relPosix = ctx.rootDir ? path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/') : '';
      if (relPosix === 'src/runtime/main/config-post-write-rpc.js') return true;
    }
    return false;
  }
  return true;
}

function inspectZeroDepMemberExpr(node, parent, parentKey, ctx, violations, shadowedParams = null, grandParent = null, grandParentKey = null) {
  const propNames = extractMemberPropertyNames(node, ctx.bindings.stringValues);
  const isSafeSymbolKey = isSafeGlobalSymbolKey(node, ctx);
  const isDirectCallCallee =
    (parent?.type === 'CallExpression' && parentKey === 'callee') ||
    (parent?.type === 'ChainExpression' && grandParent?.type === 'CallExpression' && grandParentKey === 'callee');
  if (isCapabilityExtractorExpr(node, ctx.bindings) && !isDirectCallCallee && !isTrustedPrimordialCaptureFile(ctx)) {
    violations.push('FORBIDDEN_REFLECTIVE_EXTRACTOR_ESCAPE');
    return;
  }
  if (
    node.object?.type === 'Identifier' &&
    node.object.name === 'require' &&
    (propNames.includes('main') || propNames.includes('cache'))
  ) {
    for (const rp of propNames) {
      if ((rp === 'main' || rp === 'cache') && !isAllowedRequireMetaParent(rp, node, parent, parentKey, ctx)) {
        violations.push(`FORBIDDEN_REQUIRE_META_ESCAPE:require.${rp}`);
        return;
      }
    }
  }
  if (node.computed && !isSafeSymbolKey && propNames.length === 0 && isFunctionOrPrototypeNode(node.object, ctx.bindings)) {
    violations.push('FORBIDDEN_UNRESOLVED_PROTO_MEMBER');
    return;
  }
  if (node.computed && !isSafeSymbolKey && propNames.length === 0 && isPrivilegedModuleRoot(node.object, ctx.bindings)) {
    violations.push('FORBIDDEN_UNRESOLVED_PRIVILEGED_MEMBER');
    return;
  }
  if (isGlobalThisIdentifier(node.object, shadowedParams)) {
    if (node.computed && !isSafeSymbolKey && propNames.length === 0) {
      violations.push('FORBIDDEN_UNRESOLVED_PRIVILEGED_MEMBER');
      return;
    }
    for (const p of propNames) {
      if (BANNED_GLOBAL_THIS_PROPS.has(p)) {
        if ((p === 'setTimeout' || p === 'setInterval') && isDirectCallCallee && isTrustedPrimordialCaptureFile(ctx)) {
          continue;
        }
        violations.push(`FORBIDDEN_MEMBER:${node.object.name}.${p}`);
      }
    }
  }
  if (
    node.object?.type === 'Identifier' &&
    node.object.name === 'Function' &&
    !node.computed &&
    node.property?.type === 'Identifier' &&
    node.property.name === 'prototype'
  ) {
    const isAllowedPropParent =
      parent?.type === 'MemberExpression' &&
      parentKey === 'object' &&
      !parent.computed &&
      parent.property?.type === 'Identifier' &&
      ALLOWED_FUNCTION_PROTO_PROPS.has(parent.property.name);
    const isAllowedPromiseSafeArg =
      parent?.type === 'CallExpression' &&
      parentKey === 'arguments' &&
      isPromiseSafeOrKernelBundleFile(ctx) &&
      parent.callee?.type === 'Identifier' &&
      (parent.callee.name === '_FunctionToString' || parent.callee.name === 'addBuiltinProtoChain');
    if (!isAllowedPropParent && !isAllowedPromiseSafeArg) {
      violations.push('FORBIDDEN_DYNAMIC_EVAL:Function.prototype_escape');
    }
  }
  const isModuleObj =
    node.object?.type === 'Identifier' &&
    node.object.name === 'module' &&
    !(shadowedParams && shadowedParams.has('module'));
  for (const propName of propNames) {
    if (propName === 'createRequire') {
      const isStaticAccess = !node.computed && node.property?.type === 'Identifier';
      if (!(isTrustVerifierFile(ctx) && isStaticAccess)) {
        violations.push(`FORBIDDEN_MEMBER:${propName}`);
      }
    } else if (propName === '_load') {
      const isStaticAccess = !node.computed && node.property?.type === 'Identifier';
      if (!(isUpdateSurvivalHookFile(ctx) && isStaticAccess)) {
        violations.push(`FORBIDDEN_MEMBER:${propName}`);
      }
    } else if (BANNED_PROCESS_PROPS.has(propName) && isProcessExpr(node.object, ctx.bindings)) {
      violations.push(`FORBIDDEN_MEMBER:process.${propName}`);
    } else if (isModuleObj && BANNED_MODULE_PROPS.has(propName)) {
      violations.push(`FORBIDDEN_MEMBER:module.${propName}`);
    } else if (propName === 'require') {
      violations.push('FORBIDDEN_MEMBER:require');
    } else if (propName === 'constructor') {
      const isDeleteArg = parent?.type === 'UnaryExpression' && parent.operator === 'delete' && parentKey === 'argument';
      if (!isDeleteArg) {
        violations.push('FORBIDDEN_DYNAMIC_EVAL:constructor');
      }
    } else if ((propName === 'call' || propName === 'apply' || propName === 'bind') && isCapabilityExtractorExpr(node.object, ctx.bindings)) {
      violations.push(`FORBIDDEN_REFLECTIVE_EXTRACTOR_METHOD:${propName}`);
    } else if (BANNED_PROP_ACCESS_NAMES.has(propName)) {
      violations.push(`FORBIDDEN_MEMBER:${propName}`);
    } else if (node.computed && CAPABILITY_EXTRACTOR_PROPS.has(propName)) {
      violations.push(`FORBIDDEN_REFLECTIVE_ACCESS:${propName}`);
    }
  }
}

function checkReflectiveKeys(targetNode, keyNode, ctx, violations, allowPromiseSafeCtorRead = false) {
  const keyNames = keyNode ? foldStaticStrings(keyNode, ctx.bindings.stringValues) : [];
  if (keyNames.length === 0) {
    if (!allowPromiseSafeCtorRead) {
      violations.push('FORBIDDEN_REFLECTIVE_ACCESS:unresolved');
    }
    return;
  }
  const targetIsPriv = targetNode && isPrivilegedModuleRoot(targetNode, ctx.bindings);
  for (const k of keyNames) {
    if (k === 'constructor' && allowPromiseSafeCtorRead && !targetIsPriv) {
      continue;
    }
    if (BANNED_PROP_ACCESS_NAMES.has(k) || BANNED_PROCESS_PROPS.has(k) || k === 'require' || k === 'constructor') {
      violations.push(`FORBIDDEN_REFLECTIVE_ACCESS:${k}`);
    }
  }
}

function inspectReflectiveExtractorCall(node, ctx, violations) {
  const callee = unwrapChain(node.callee);
  if (!callee) return false;
  if (callee.type === 'MemberExpression') {
    const method = extractStaticMemberPropertyName(callee, ctx.bindings.stringValues);
    if ((method === 'call' || method === 'apply' || method === 'bind') && isCapabilityExtractorExpr(callee.object, ctx.bindings)) {
      violations.push(`FORBIDDEN_REFLECTIVE_EXTRACTOR_METHOD:${method}`);
      return true;
    }
    const objIsObject = isObjectOrReflectExpr(callee.object, ctx.bindings.objectAliases, 'Object');
    if (objIsObject && method === 'getOwnPropertyDescriptor') {
      const keyArg = node.arguments[1];
      if (!keyArg || keyArg.type !== 'Literal' || typeof keyArg.value !== 'string') {
        violations.push('FORBIDDEN_REFLECTIVE_ACCESS:non_literal_descriptor_key');
        return true;
      }
      checkReflectiveKeys(node.arguments[0], keyArg, ctx, violations);
      return true;
    }
  }
  if (
    callee.type === 'MemberExpression' &&
    isObjectOrReflectExpr(callee.object, ctx.bindings.reflectAliases, 'Reflect') &&
    extractStaticMemberPropertyName(callee, ctx.bindings.stringValues) === 'apply' &&
    isCapabilityExtractorExpr(node.arguments[0], ctx.bindings)
  ) {
    violations.push('FORBIDDEN_REFLECTIVE_EXTRACTOR_METHOD:Reflect.apply');
    return true;
  }
  if (isCapabilityExtractorExpr(callee, ctx.bindings)) {
    const fnName =
      callee.type === 'MemberExpression' ? extractStaticMemberPropertyName(callee, ctx.bindings.stringValues) : null;
    if (fnName === 'getOwnPropertyDescriptors') {
      violations.push('FORBIDDEN_REFLECTIVE_ACCESS:getOwnPropertyDescriptors');
      return true;
    }
    if (node.arguments.length >= 2) {
      const allowPromiseSafeCtorRead =
        isTrustedPrimordialCaptureFile(ctx) &&
        callee.type === 'Identifier' &&
        (callee.name === '_ObjectGetOwnPropertyDescriptor' ||
          callee.name === '_ObjectGetOwnPropDesc' ||
          callee.name === '_ReflectGet' ||
          callee.name === '_getOwnPropDesc');
      checkReflectiveKeys(node.arguments[0], node.arguments[1], ctx, violations, allowPromiseSafeCtorRead);
      return true;
    }
  }
  return false;
}

function isAllowedTimerCallbackArg(argNode, bindings, promiseResolveParams = null, allScopeParams = null) {
  if (!argNode) return false;
  if (argNode.type === 'ArrowFunctionExpression' || argNode.type === 'FunctionExpression') {
    return true;
  }
  if (argNode.type === 'Identifier') {
    if (promiseResolveParams && promiseResolveParams.has(argNode.name)) return true;
    if (allScopeParams && allScopeParams.has(argNode.name)) return false;
    if (bindings.stringValues.has(argNode.name)) return false;
    if (bindings.nonFnBindings.has(argNode.name)) return false;
    return bindings.fnBindings.has(argNode.name);
  }
  return false;
}

function isPrimordialsOrKernelBundleFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return (
    relPosix === 'src/runtime/renderer/primordials.js' ||
    relPosix === 'renderer/kernel-bundle.cjs' ||
    relPosix === 'renderer/remote-kernel-bundle.cjs'
  );
}

function isVendoredAcornFile(ctx) {
  if (!ctx.rootDir) return false;
  const relPosix = path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/');
  return relPosix === 'packages/sdk/dist/acorn.cjs';
}

function isAllowedPrivilegedIdentifierContext(name, parent, parentKey, ctx) {
  if (parent?.type === 'MemberExpression' && parentKey === 'object') return true;
  if (parent?.type === 'UnaryExpression' && parent.operator === 'typeof') return true;
  if (parent?.type === 'BinaryExpression' && (parent.operator === '===' || parent.operator === '!==')) return true;
  if (name === 'globalThis' || name === 'global') {
    return Boolean(isPrimordialsOrKernelBundleFile(ctx) || isPromiseSafeOrKernelBundleFile(ctx) || isRemoteWebAdapterFile(ctx) || isVendoredAcornFile(ctx));
  }
  return false;
}

function exprContainsGlobalThis(node, bindings) {
  if (!node || typeof node !== 'object') return false;
  if (isGlobalThisIdentifier(node)) return true;
  if (node.type === 'Identifier' && bindings.privilegedAliases.has(node.name)) return true;
  if (node.type === 'ConditionalExpression') {
    return exprContainsGlobalThis(node.consequent, bindings) || exprContainsGlobalThis(node.alternate, bindings);
  }
  if (node.type === 'LogicalExpression') {
    return exprContainsGlobalThis(node.left, bindings) || exprContainsGlobalThis(node.right, bindings);
  }
  if (node.type === 'SequenceExpression' && node.expressions.length > 0) {
    return exprContainsGlobalThis(node.expressions[node.expressions.length - 1], bindings);
  }
  return false;
}

function inspectZeroDepAstNode(
  node,
  parent,
  parentKey,
  ctx,
  violations,
  shadowedParams = null,
  fnDepth = 0,
  promiseResolveParams = null,
  allScopeParams = null,
  grandParent = null,
  grandParentKey = null
) {
  if (node.type === 'WithStatement') {
    violations.push('FORBIDDEN_WITH_STATEMENT');
    return;
  }
  if (node.type === 'ImportExpression') {
    violations.push('FORBIDDEN_DYNAMIC_IMPORT');
    return;
  }
  if (node.type === 'MemberExpression') {
    inspectZeroDepMemberExpr(node, parent, parentKey, ctx, violations, shadowedParams, grandParent, grandParentKey);
    return;
  }
  if (node.type === 'ObjectPattern') {
    for (const prop of node.properties) {
      const keys = extractObjectPatternKeyNames(prop, ctx.bindings.stringValues);
      if (prop && prop.type === 'Property' && prop.computed && keys.length === 0) {
        violations.push('FORBIDDEN_UNRESOLVED_DESTRUCTURE');
      }
      for (const k of keys) {
        if (BANNED_DESTRUCTURE_NAMES.has(k)) {
          violations.push(`FORBIDDEN_DESTRUCTURE:${k}`);
        }
      }
    }
    return;
  }
  if (node.type === 'Identifier') {
    if (isNonReferenceIdentifier(parent, parentKey)) return;
    if (node.name === 'arguments' && fnDepth === 0) {
      violations.push('FORBIDDEN_CJS_TOP_LEVEL_ARGUMENTS');
      return;
    }
    if (node.name === 'setTimeout' || node.name === 'setInterval') {
      if (shadowedParams && shadowedParams.has(node.name)) return;
      const isDirectCallee = parent?.type === 'CallExpression' && parentKey === 'callee';
      const isTypeof = parent?.type === 'UnaryExpression' && parent.operator === 'typeof';
      const isPrimordialFile = isPrimordialsOrKernelBundleFile(ctx) || isRemoteWebAdapterFile(ctx);
      if (!isDirectCallee && !isTypeof && !isPrimordialFile) {
        violations.push(`FORBIDDEN_DYNAMIC_EVAL:${node.name}_escape`);
      }
      return;
    }
    if (node.name === 'Reflect') {
      if (shadowedParams && shadowedParams.has('Reflect')) return;
      if (!isAllowedPrivilegedIdentifierContext(node.name, parent, parentKey, ctx)) {
        violations.push('FORBIDDEN_PRIVILEGED_ESCAPE:Reflect');
      }
      return;
    }
    if (node.name === 'require') {
      const isDirectCall = parent?.type === 'CallExpression' && parentKey === 'callee';
      const isTypeofCheck = parent?.type === 'UnaryExpression' && parent.operator === 'typeof';
      const isSafeRequireMember =
        parent?.type === 'MemberExpression' &&
        parentKey === 'object' &&
        !parent.computed &&
        parent.property?.type === 'Identifier' &&
        (parent.property.name === 'main' || parent.property.name === 'cache');
      if (!isDirectCall && !isTypeofCheck && !isSafeRequireMember) {
        violations.push('FORBIDDEN_INDIRECT_REQUIRE');
      }
    } else if (node.name === 'eval') {
      violations.push('FORBIDDEN_DYNAMIC_EVAL:eval');
    } else if (node.name === 'Function') {
      const isProtoMember =
        parent?.type === 'MemberExpression' &&
        parentKey === 'object' &&
        !parent.computed &&
        parent.property?.type === 'Identifier' &&
        parent.property.name === 'prototype';
      if (!isProtoMember) {
        violations.push('FORBIDDEN_DYNAMIC_EVAL:Function');
      }
    } else if (node.name === 'process' || node.name === 'module') {
      if (!isAllowedPrivilegedIdentifierContext(node.name, parent, parentKey, ctx)) {
        violations.push(`FORBIDDEN_PRIVILEGED_ESCAPE:${node.name}`);
      }
    } else if (node.name === 'globalThis' || node.name === 'global') {
      if (node.name === 'global' && shadowedParams && shadowedParams.has('global')) {
        return;
      }
      if (!isAllowedPrivilegedIdentifierContext(node.name, parent, parentKey, ctx)) {
        violations.push(`FORBIDDEN_PRIVILEGED_ESCAPE:${node.name}`);
      }
    }
    return;
  }
  if (node.type === 'CallExpression') {
    if (node.callee?.type === 'Identifier' && node.callee.name === 'require') {
      inspectRequireCallNode(node, ctx, violations);
      return;
    }
    if (node.callee?.type === 'Identifier' && BANNED_GLOBAL_CALL_NAMES.has(node.callee.name)) {
      if (node.callee.name === 'getBuiltinModule') {
        violations.push('FORBIDDEN_CALL:getBuiltinModule');
      } else if (!isAllowedTimerCallbackArg(node.arguments[0], ctx.bindings, promiseResolveParams, allScopeParams)) {
        violations.push(`FORBIDDEN_DYNAMIC_EVAL:${node.callee.name}`);
      }
      return;
    }
    if (
      node.callee?.type === 'MemberExpression' &&
      isObjectOrReflectExpr(node.callee.object, ctx.bindings.objectAliases, 'Object') &&
      extractStaticMemberPropertyName(node.callee, ctx.bindings.stringValues) === 'assign' &&
      node.arguments.some((a) => exprContainsGlobalThis(a, ctx.bindings))
    ) {
      violations.push('FORBIDDEN_PRIVILEGED_ESCAPE:Object.assign(globalThis)');
      return;
    }
    inspectReflectiveExtractorCall(node, ctx, violations);
    if (node.arguments.length >= 2) {
      const hasPrivilegedArg = node.arguments.some(
        (a) =>
          isPrivilegedModuleRoot(a, ctx.bindings) &&
          !(a?.type === 'Identifier' && (a.name === 'Object' || a.name === 'Reflect'))
      );
      if (hasPrivilegedArg) {
        for (let i = 0; i < node.arguments.length; i += 1) {
          const vals = foldStaticStrings(node.arguments[i], ctx.bindings.stringValues);
          for (const k of vals) {
            if (BANNED_DESTRUCTURE_NAMES.has(k)) {
              violations.push(`FORBIDDEN_REFLECTIVE_HELPER_ARG:${k}`);
            }
          }
        }
      }
    }
  }
}

function walkZeroDepAst(
  node,
  parent,
  parentKey,
  ctx,
  violations,
  shadowedParams = null,
  fnDepth = 0,
  promiseResolveParams = null,
  allScopeParams = null,
  grandParent = null,
  grandParentKey = null
) {
  if (!node || typeof node !== 'object') return;
  inspectZeroDepAstNode(
    node,
    parent,
    parentKey,
    ctx,
    violations,
    shadowedParams,
    fnDepth,
    promiseResolveParams,
    allScopeParams,
    grandParent,
    grandParentKey
  );
  let nextShadowed = shadowedParams;
  let nextFnDepth = fnDepth;
  let nextPromiseResolves = promiseResolveParams;
  let nextAllScopeParams = allScopeParams;
  if (
    parent?.type === 'NewExpression' &&
    parentKey === 'arguments' &&
    parent.callee?.type === 'Identifier' &&
    parent.callee.name === 'Promise' &&
    (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') &&
    parent.arguments[0] === node &&
    Array.isArray(node.params) &&
    node.params[0]?.type === 'Identifier'
  ) {
    nextPromiseResolves = new Set(promiseResolveParams || []);
    nextPromiseResolves.add(node.params[0].name);
  }
  if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') {
    nextFnDepth += 1;
  }
  if (
    (node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression') &&
    Array.isArray(node.params)
  ) {
    const paramNames = new Set();
    for (let i = 0; i < node.params.length; i += 1) {
      recordPatternAssignedNames(node.params[i], paramNames);
    }
    if (paramNames.size > 0) {
      nextAllScopeParams = new Set(allScopeParams || []);
      for (const pn of paramNames) nextAllScopeParams.add(pn);
    }
    for (const restricted of ['global', 'window', 'self', 'module', 'Reflect', 'setTimeout', 'setInterval']) {
      if (paramNames.has(restricted)) {
        if (!nextShadowed || nextShadowed === shadowedParams) nextShadowed = new Set(shadowedParams || []);
        nextShadowed.add(restricted);
      }
    }
  }
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        walkZeroDepAst(
          val[i],
          node,
          key,
          ctx,
          violations,
          nextShadowed,
          nextFnDepth,
          nextPromiseResolves,
          nextAllScopeParams,
          parent,
          parentKey
        );
      }
    } else if (val && typeof val.type === 'string') {
      walkZeroDepAst(
        val,
        node,
        key,
        ctx,
        violations,
        nextShadowed,
        nextFnDepth,
        nextPromiseResolves,
        nextAllScopeParams,
        parent,
        parentKey
      );
    }
  }
}

/**
 * Parses a single runtime JS/CJS file with Acorn and reports any disallowed external dependency,
 * dynamic loader/eval usage, or broken relative `require()` target outside/missing from `rootDir`.
 *
 * @param {string} filePath
 * @param {{ preloadStrict?: boolean, rootDir?: string | null, isSelfContainedBundle?: boolean }} [options]
 * @returns {string[]}
 */
function scanAstZeroDepFile(filePath, { preloadStrict = false, rootDir = null, isSelfContainedBundle = false } = {}) {
  const src = fs.readFileSync(filePath, 'utf8');
  const ast = acorn.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowReturnOutsideFunction: true,
  });
  const violations = [];
  const ctx = {
    filePath,
    preloadStrict,
    rootDir,
    isSelfContainedBundle,
    bundleModuleKeys: isSelfContainedBundle ? collectBundledModuleKeys(ast) : null,
    bindings: collectZeroDepBindings(ast),
  };
  walkZeroDepAst(ast, null, null, ctx, violations);
  return violations;
}

function lstatRuntimeOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

/**
 * Recursively verifies that every JS/CJS file under `rootDir` passes zero-dependency AST inspection
 * and that every relative `require()` target exists inside `rootDir`.
 *
 * @param {string} rootDir
 * @returns {{ ok: boolean, checkedCount: number, errors: string[] }}
 */
function verifyZeroDepTree(rootDir) {
  const errors = [];
  let checkedCount = 0;

  const rootStat = lstatRuntimeOrNull(rootDir);
  if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory())) {
    errors.push({ file: '.', violations: ['FORBIDDEN_SYMLINK_IN_RUNTIME_TREE'] });
    return { ok: false, checkedCount, errors };
  }
  if (!rootStat) return { ok: true, checkedCount, errors };

  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (ent.isSymbolicLink()) {
        errors.push({ file: rel, violations: ['FORBIDDEN_SYMLINK_IN_RUNTIME_TREE'] });
      } else if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && (ent.name.endsWith('.js') || ent.name.endsWith('.cjs'))) {
        checkedCount++;
        const preloadStrict = rel === 'preload/preload-bridge.cjs';
        const isSelfContainedBundle =
          rel === 'renderer/kernel-bundle.cjs' || rel === 'renderer/remote-kernel-bundle.cjs';
        const viols = scanAstZeroDepFile(full, { preloadStrict, rootDir, isSelfContainedBundle });
        if (viols.length > 0) {
          errors.push({ file: rel, violations: viols });
        }
      }
    }
  }

  walk(rootDir);
  return { ok: errors.length === 0, checkedCount, errors };
}

function snapshotDirHashes(rootDir) {
  const out = {};
  const rootStat = lstatRuntimeOrNull(rootDir);
  if (!rootStat) return out;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    out['<root-symlink>'] = 'SYMLINK_FORBIDDEN';
    return out;
  }
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (ent.isSymbolicLink()) {
        out[rel] = 'SYMLINK_FORBIDDEN';
      } else if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        out[rel] = sha256Hex(fs.readFileSync(full));
      }
    }
  }
  walk(rootDir);
  return out;
}

function compareTrees(label, expectedDir, actualDir) {
  const exp = snapshotDirHashes(expectedDir);
  const act = snapshotDirHashes(actualDir);
  const expKeys = Object.keys(exp).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const actKeys = Object.keys(act).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const diffs = [];
  for (const k of expKeys) {
    if (!Object.hasOwn(act, k)) diffs.push(`${label}: MISSING ${k}`);
    else if (act[k] !== exp[k]) diffs.push(`${label}: DRIFT ${k}`);
  }
  for (const k of actKeys) {
    if (!Object.hasOwn(exp, k)) diffs.push(`${label}: EXTRA ${k}`);
  }
  return diffs;
}

function verifyPublicHygieneTree(rootDir) {
  const violations = [];
  const rootStat = lstatRuntimeOrNull(rootDir);
  if (!rootStat) return { ok: true, violations };
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    violations.push({ label: '.', line: 0, match: 'SYMLINK_FORBIDDEN' });
    return { ok: false, violations };
  }
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (ent.isSymbolicLink()) {
        violations.push({ label: rel, line: 0, match: 'SYMLINK_FORBIDDEN' });
      } else if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && /\.(?:js|cjs|json|html|md|txt)$/.test(ent.name)) {
        const hits = scanPublicHygiene(fs.readFileSync(full, 'utf8'), rel);
        if (hits.length > 0) violations.push(...hits);
      }
    }
  }
  walk(rootDir);
  return { ok: violations.length === 0, violations };
}

function main() {
  const cliArgs = process.argv.slice(2);
  let checkOnly = false;
  for (const arg of cliArgs) {
    if (arg === '--check') checkOnly = true;
    else throw new Error(`ERR_UNKNOWN_CLI_FLAG:${arg}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-build-runtime-'));
  const tmpDistDir = path.join(tmpDir, 'dist-runtime');

  try {
    const manifest = buildDistRuntime(tmpDistDir);

    const distAst = verifyZeroDepTree(tmpDistDir);
    if (!distAst.ok) {
      throw new Error(`AST 0-dep failure in dist/runtime: ${JSON.stringify(distAst.errors)}`);
    }
    const hygiene = verifyPublicHygieneTree(tmpDistDir);
    if (!hygiene.ok) {
      throw new Error(`PUBLIC_HYGIENE_VIOLATIONS:${JSON.stringify(hygiene.violations)}`);
    }

    if (checkOnly) {
      const distDiffs = compareTrees('dist/runtime', tmpDistDir, DIST_RUNTIME_DIR);
      if (distDiffs.length > 0) {
        process.stderr.write(`BUILD_RUNTIME_DRIFT_DETECTED:\n${distDiffs.join('\n')}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(
        JSON.stringify({
          ok: true,
          mode: BUILD_MODES.CHECK,
          buildSha8: manifest.buildSha8,
          checkedFiles: distAst.checkedCount,
          astViolations: 0,
        }) + '\n'
      );
      return;
    }

    // Commit rebuilt outputs cleanly
    const parentDir = path.dirname(DIST_RUNTIME_DIR);
    fs.mkdirSync(parentDir, { recursive: true });
    const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const siblingStageDir = path.join(parentDir, `.runtime-stage-${suffix}`);
    const backupDir = path.join(parentDir, `.runtime-bak-${suffix}`);
    const assertSafeTargetDir = (st) => {
      if (st.isSymbolicLink() || !st.isDirectory()) {
        throw new Error('ERR_DIST_RUNTIME_UNSAFE_TARGET');
      }
    };
    let backedUp = false;
    try {
      copyTreeFiltered(tmpDistDir, siblingStageDir);
      const existingStat = lstatOrNull(DIST_RUNTIME_DIR);
      if (existingStat) {
        assertSafeTargetDir(existingStat);
        fs.renameSync(DIST_RUNTIME_DIR, backupDir);
        backedUp = true;
      }
      fs.renameSync(siblingStageDir, DIST_RUNTIME_DIR);
    } catch (swapErr) {
      if (backedUp && !lstatOrNull(DIST_RUNTIME_DIR) && lstatOrNull(backupDir)) {
        try {
          fs.renameSync(backupDir, DIST_RUNTIME_DIR);
        } catch (rbErr) {
          process.stderr.write(`[build-runtime] rollback warning: ${rbErr.message || String(rbErr)}\n`);
        }
      }
      try {
        fs.rmSync(siblingStageDir, { recursive: true, force: true });
      } catch (cleanStageErr) {
        if (cleanStageErr && cleanStageErr.code !== 'ENOENT') {
          process.stderr.write(`[build-runtime] stage cleanup warning: ${cleanStageErr.message || String(cleanStageErr)}\n`);
        }
      }
      throw swapErr;
    }
    if (backedUp) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch (rmBakErr) {
        if (rmBakErr && rmBakErr.code !== 'ENOENT') {
          process.stderr.write(`[build-runtime] backup cleanup warning: ${rmBakErr.message || String(rmBakErr)}\n`);
        }
      }
    }

    process.stdout.write(
      JSON.stringify({
        ok: true,
        mode: BUILD_MODES.BUILD,
        buildSha8: manifest.buildSha8,
        fileCount: manifest.fileCount,
        checkedFiles: distAst.checkedCount,
        astViolations: 0,
      }) + '\n'
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (rmErr) {
      if (rmErr && rmErr.code !== 'ENOENT') {
        process.stderr.write(`[build-runtime] temporary cleanup warning: ${rmErr.message || String(rmErr)}\n`);
      }
    }
  }
}

module.exports = {
  PUBLIC_HYGIENE_FORBIDDEN_RE,
  scanPublicHygiene,
  verifyPublicHygieneTree,
  buildRendererKernelBundleSource,
  buildDistRuntime,
  scanAstZeroDepFile,
  verifyZeroDepTree,
};

if (require.main === module) {
  main();
}
