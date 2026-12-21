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
const moduleBuiltin = require('node:module');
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

const NODE_BUILTINS = new Set(
  moduleBuiltin.builtinModules.flatMap((m) => {
    const bare = m.replace(/^node:/, '');
    return m.startsWith('node:') ? [m] : [bare, `node:${bare}`];
  })
);

const PUBLIC_HYGIENE_FORBIDDEN_RE =
  /\b(?:(?:SEC|sec)-(?:\d+|REG)|SEC-(?!FETCH\b|CH\b|WEBSOCKET\b|GPC\b|PURPOSE\b)[A-Z][A-Z0-9]*|[Ww][Aa][Vv][Ee]\s*\d+(?=\b|[A-Z_]|$)|R\d+(?:-(?:BLK|SEC|NB|F)\d+)?|W\d+-\d+|BLK-\d+|NB-\d+|D-R\d+-\d+|D-\d{4}|TC-D\d{4}|I-\d{4}|i0\d{3}|P[1-5]-F\d+|S-\d{4}|T-\d{4})\b|\b(?:[Ss][Oo][Nn][Aa][Rr]|[Ss][Oo][Nn][Aa][Rr][Qq][Uu][Bb][Ee])\.[a-zA-Z0-9-]+\.(?:dev|internal|local|lan)\b/;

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
  for (let i = 0; i < lines.length; i += 1) {
    const m = PUBLIC_HYGIENE_FORBIDDEN_RE.exec(lines[i]);
    if (m) {
      violations.push({ label, line: i + 1, match: m[0] });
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
    '  for (let i = 0; i < lines.length; i += 1) {',
    '    const m = PUBLIC_HYGIENE_FORBIDDEN_RE.exec(lines[i]);',
    '    if (m) violations.push({ label, line: i + 1, match: m[0] });',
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

function extractStaticMemberPropertyName(node) {
  if (!node || !node.property) return null;
  if (!node.computed && node.property.type === 'Identifier') return node.property.name;
  if (node.computed && node.property.type === 'Literal' && typeof node.property.value === 'string') {
    return node.property.value;
  }
  if (
    node.computed &&
    node.property.type === 'TemplateLiteral' &&
    node.property.expressions.length === 0 &&
    node.property.quasis.length === 1
  ) {
    return node.property.quasis[0].value.cooked;
  }
  return null;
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
  const isRel = spec.startsWith('./') || spec.startsWith('../');
  if (isRel) {
    inspectRelativeRequireSpec(spec, ctx, violations);
    return;
  }
  if (!NODE_BUILTINS.has(spec) && spec !== 'electron') {
    violations.push(`FORBIDDEN_EXTERNAL_REQUIRE:${spec}`);
  }
}

function inspectZeroDepAstNode(node, ctx, violations) {
  if (node.type === 'ImportExpression') {
    violations.push('FORBIDDEN_DYNAMIC_IMPORT');
    return;
  }
  if (node.type === 'MemberExpression') {
    const propName = extractStaticMemberPropertyName(node);
    if (propName === 'dlopen') {
      violations.push(`FORBIDDEN_MEMBER:${propName}`);
    } else if (propName === 'createRequire') {
      // Permit createRequire strictly in the main-process trust verifier to load
      // SHA-256-verified hook modules from an isolated temp dir without dynamic evaluation.
      const relPosix = ctx.rootDir
        ? path.relative(path.resolve(ctx.rootDir), path.resolve(ctx.filePath)).replace(/\\/g, '/')
        : '';
      if (relPosix !== 'src/runtime/main/trust-verifier.js') {
        violations.push(`FORBIDDEN_MEMBER:${propName}`);
      }
    }
    return;
  }
  if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'require') {
    inspectRequireCallNode(node, ctx, violations);
  }
}

function walkZeroDepAst(node, ctx, violations) {
  if (!node || typeof node !== 'object') return;
  inspectZeroDepAstNode(node, ctx, violations);
  for (const key of Object.keys(node)) {
    const val = node[key];
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) walkZeroDepAst(val[i], ctx, violations);
    } else if (val && typeof val.type === 'string') {
      walkZeroDepAst(val, ctx, violations);
    }
  }
}

/**
 * Parses a single runtime JS/CJS file with Acorn and reports any disallowed external dependency,
 * dynamic loader usage, or broken relative `require()` target outside/missing from `rootDir`.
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
  };
  walkZeroDepAst(ast, ctx, violations);
  return violations;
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

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && (ent.name.endsWith('.js') || ent.name.endsWith('.cjs'))) {
        checkedCount++;
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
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
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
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
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && /\.(?:js|cjs|json|html|md|txt)$/.test(ent.name)) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        const hits = scanPublicHygiene(fs.readFileSync(full, 'utf8'), rel);
        if (hits.length > 0) violations.push(...hits);
      }
    }
  }
  walk(rootDir);
  return { ok: violations.length === 0, violations };
}

function main() {
  const checkOnly = process.argv.includes('--check');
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
    let backedUp = false;
    try {
      copyTreeFiltered(tmpDistDir, siblingStageDir);
      const existingStat = lstatOrNull(DIST_RUNTIME_DIR);
      if (existingStat) {
        if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
          throw new Error('ERR_DIST_RUNTIME_UNSAFE_TARGET');
        }
        fs.renameSync(DIST_RUNTIME_DIR, backupDir);
        backedUp = true;
      }
      fs.renameSync(siblingStageDir, DIST_RUNTIME_DIR);
    } catch (swapErr) {
      if (backedUp && !lstatOrNull(DIST_RUNTIME_DIR) && lstatOrNull(backupDir)) {
        fs.renameSync(backupDir, DIST_RUNTIME_DIR);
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

if (require.main === module) {
  main();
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
