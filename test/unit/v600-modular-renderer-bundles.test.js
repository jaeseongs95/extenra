'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

function runIsolatedNodeScript(source, timeout = 10000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-'));
  const file = path.join(dir, 'run.cjs');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout });
    if (res.status !== 0) {
      throw new Error(`Isolated child exited ${res.status}: ${res.stderr || res.stdout}`);
    }
    return res.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const acorn = require('acorn');
const { validateAddonManifest } = require('../../src/core/manifest-validator');
const { evaluateTrustDecision } = require('../../src/core/trust-policy-port');
const {
  snapshotRendererBundleInMemory,
  computeBundleStatVector,
} = require('../../src/runtime/shared/renderer-bundle-snapshot');
const {
  EMITTER_SURFACES,
  GM_SHADOW_PARAMS,
  emitRegisterModulesFunctionSource,
  assertJsonDepthBounded,
} = require('../../src/runtime/shared/plugin-module-emitter');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const {
  buildHostLibrarySource,
  buildRemoteRuntimeBundleSource,
  buildAddonUserscript,
  verifyRemoteBundleAst,
} = require('../../scripts/build-remote');
const { buildCuratedAllInOneUserscript } = require('../../scripts/build-hub');
const { registerAddon: registerRemoteAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const { transpileEsmTreeToCjsDir } = require('../../packages/sdk/src/esm-cjs-transpiler');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

const SDK_CLI = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'bin', 'ag-addon.js');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function makeV4Manifest(overrides = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'mod-v4-addon',
    displayName: 'Modular V4 Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    ...overrides,
  };
}

function createBootedTestKernel() {
  const hostToken = 'v600-test-host-token-0123456789abcdef';
  const kernel = createRendererKernel(
    {
      documentElement: { setAttribute() {}, removeAttribute() {}, getAttribute: () => null },
      head: { appendChild() {} },
      body: { appendChild() {} },
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, remove() {} }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    }
  );
  kernel.boot({
    docGenId: 1,
    hostToken,
    hostVersion: '6.0.0',
    hostProfileId: 'test-desktop',
    surface: 'desktop',
    hostBridge: {
      docGenId: 1,
      profileId: 'test-desktop',
      setPortalClaim: () => ({ ok: true }),
      saveSettings: () => Promise.resolve({ ok: true }),
      reportError: () => {},
      ping: () => Promise.resolve({ ok: true }),
    },
  });
  return { kernel, hostToken };
}

// ============================================================================
// Domain 1: Closure Breakout & Remote Web Lexical Isolation
// ============================================================================
test('TC-V600-01: plugin-module-emitter blocks closure breakout and shadows GM_* / internal bindings on Remote Web', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0367', () => {
  const breakoutPayloads = [
    '}; globalThis.__escaped = 1; //',
    '/* comment */ })(); (() => {',
    'return 1; } function x() {',
    'const s = "ok";\u2028}; globalThis.__ls = 1; {',
  ];
  for (const payload of breakoutPayloads) {
    assert.throws(
      () => emitRegisterModulesFunctionSource({ 'index.js': payload }, { surface: EMITTER_SURFACES.REMOTE }),
      /ERR_BUNDLE_SYNTAX_INVALID/,
      `Expected syntax breakout rejection for payload: ${JSON.stringify(payload)}`
    );
  }

  const remoteSrc = emitRegisterModulesFunctionSource(
    {
      'index.js': `
        module.exports = function activate(ctx) {
          return {
            gmXhr: typeof GM_xmlhttpRequest,
            gmGet: typeof GM_getValue,
            gmSet: typeof GM_setValue,
            gmDel: typeof GM_deleteValue,
            gmObj: typeof GM,
            unsafeWin: typeof unsafeWindow,
            capGm: typeof __capturedGm,
            remReq: typeof __remoteReq,
            pluginId: ctx.meta.pluginId,
          };
        };
      `,
    },
    { surface: EMITTER_SURFACES.REMOTE }
  );

  // Verify every GM_SHADOW_PARAMS entry is shadowed in the emitted function signature
  for (const param of GM_SHADOW_PARAMS) {
    assert.ok(remoteSrc.includes(param), `Expected remote wrapper to shadow ${param}`);
  }

  // Execute via an isolated child Node process where GM_* & __addonHostRemoteRuntime exist in outer scope
  const remoteOut = JSON.parse(runIsolatedNodeScript(`'use strict';
const sandbox = {
  GM_xmlhttpRequest: () => 'LEAKED_XHR',
  GM_getValue: () => 'LEAKED_GET',
  GM_setValue: () => 'LEAKED_SET',
  GM_deleteValue: () => 'LEAKED_DEL',
  GM: { xmlHttpRequest: () => 'LEAKED_GM' },
  unsafeWindow: { secret: true },
  __addonHostRemoteRuntime: { secret: true },
};
const factory = function(GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_deleteValue, GM, unsafeWindow, __addonHostRemoteRuntime) {
  return (${remoteSrc});
};
const registerFn = factory(
  sandbox.GM_xmlhttpRequest,
  sandbox.GM_getValue,
  sandbox.GM_setValue,
  sandbox.GM_deleteValue,
  sandbox.GM,
  sandbox.unsafeWindow,
  sandbox.__addonHostRemoteRuntime
);
const mods = new Map();
registerFn((k, fn) => mods.set(k, fn), () => {});
const entryFn = mods.get('index.js');
const modObj = { exports: {} };
entryFn(modObj, modObj.exports, () => {});
process.stdout.write(JSON.stringify({
  entryIsFn: typeof entryFn === 'function',
  out: modObj.exports({ meta: { pluginId: 'iso-test' } }),
}));
`));
  assert.equal(remoteOut.entryIsFn, true);
  const out = remoteOut.out;
  assert.equal(out.gmXhr, 'undefined');
  assert.equal(out.gmGet, 'undefined');
  assert.equal(out.gmSet, 'undefined');
  assert.equal(out.gmDel, 'undefined');
  assert.equal(out.gmObj, 'undefined');
  assert.equal(out.unsafeWin, 'undefined');
  assert.equal(out.pluginId, 'iso-test');

  // Verify full buildRemoteRuntimeBundleSource isolates __capturedGm & __remoteReq via outer IIFE argument
  const bundleSrc = buildRemoteRuntimeBundleSource({
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'lex-iso-addon',
          displayName: 'Lex Iso',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
        },
        entryKey: 'index.js',
        bundleSnapshot: {
          entryKey: 'index.js',
          files: new Map([
            [
              'index.js',
              {
                buf: Buffer.from(
                  'module.exports = function() { return { gm: typeof GM_xmlhttpRequest, cap: typeof __capturedGm, req: typeof __remoteReq }; };',
                  'utf8'
                ),
              },
            ],
          ]),
        },
      },
    ],
  });
  const bundleOut = JSON.parse(runIsolatedNodeScript(`'use strict';
const { webcrypto } = require('node:crypto');
const modBox = { exports: {} };
const bundleSandbox = {
  module: modBox,
  exports: modBox.exports,
  GM_xmlhttpRequest: () => 'LEAKED',
  TextEncoder,
  TextDecoder,
  URL,
  AbortController,
  crypto: webcrypto,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  globalThis: {},
};
bundleSandbox.globalThis = bundleSandbox;
(function(module, exports, globalThis, GM_xmlhttpRequest, TextEncoder, TextDecoder, URL, AbortController, crypto, console, setTimeout, clearTimeout, setInterval, clearInterval) {
${bundleSrc}
})(
  bundleSandbox.module,
  bundleSandbox.exports,
  bundleSandbox.globalThis,
  bundleSandbox.GM_xmlhttpRequest,
  bundleSandbox.TextEncoder,
  bundleSandbox.TextDecoder,
  bundleSandbox.URL,
  bundleSandbox.AbortController,
  bundleSandbox.crypto,
  bundleSandbox.console,
  bundleSandbox.setTimeout,
  bundleSandbox.clearTimeout,
  bundleSandbox.setInterval,
  bundleSandbox.clearInterval
);
const capturedMods = new Map();
modBox.exports.PACKED_ADDONS[0].registerModules((k, fn) => capturedMods.set(k, fn), () => {});
const m = { exports: {} };
capturedMods.get('index.js')(m, m.exports, () => {});
process.stdout.write(JSON.stringify({
  packedLen: modBox.exports.PACKED_ADDONS.length,
  exportsOut: { ...m.exports() },
}));
`));
  assert.equal(bundleOut.packedLen, 1);
  assert.deepEqual(bundleOut.exportsOut, { gm: 'undefined', cap: 'undefined', req: 'undefined' });
}));

// ============================================================================
// Domain 2: 3-Pass verifyRemoteBundleAst Hardening & Valid Bundle Parity
// ============================================================================
test('TC-V600-02: verifyRemoteBundleAst rejects smuggling/wrapper bypasses and accepts valid host, curated, and modular userscripts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0368', () => {
  // Valid host library & curated all-in-one must pass with 0 violations
  const hostLib = buildHostLibrarySource();
  assert.equal(verifyRemoteBundleAst(hostLib, { isHostBundle: true }).ok, true);
  const curated = buildCuratedAllInOneUserscript();
  assert.equal(verifyRemoteBundleAst(curated, { isHostBundle: true }).ok, true);

  // Valid multi-file modular @require userscript must pass with 0 violations
  const tmpDir = makeTempDir('extenra-v600-remote-');
  try {
    writeFiles(tmpDir, {
      'addon-manifest.json': JSON.stringify(makeV4Manifest({ pluginId: 'valid-remote-mod' })),
      'src/helper.js': 'exports.label = function(v) { return "OK:" + String(v); };\n',
      'src/data.json': JSON.stringify({ tag: 'v6' }),
      'src/index.js': `
        const h = require('./helper');
        const d = require('./data.json');
        module.exports = function(ctx) {
          ctx.ui.registerStatusItem({ id: 'ok', label: h.label(d.tag) });
        };
      `,
    });
    const outDir = path.join(tmpDir, 'out');
    const built = buildAddonUserscript({
      manifestPath: path.join(tmpDir, 'addon-manifest.json'),
      pluginDir: tmpDir,
      targetDir: outDir,
      updateBaseUrl: 'https://github.com/jaeseongs95/extenra/releases/latest/download',
    });
    assert.equal(built.ok, true);
    const userSrc = fs.readFileSync(built.userscriptPath, 'utf8');
    const checkRes = verifyRemoteBundleAst(userSrc, { isHostBundle: false });
    assert.equal(checkRes.ok, true, `Expected valid modular userscript to pass: ${JSON.stringify(checkRes.violations)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const shadowSig = GM_SHADOW_PARAMS.join(', ');
  const badCases = [
    {
      name: 'outer lexical capture smuggling',
      isHostBundle: false,
      code: `(function() {
        const stolen = globalThis;
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a1", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {
              return stolen;
            });
          }
        });
        rt.bootRemoteWebHost();
      })();`,
    },
    {
      name: 'isHostBundle non-static pluginMeta injection',
      isHostBundle: true,
      code: `(function() {
        const rt = globalThis.__addonHostRemoteRuntime;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: getId(), displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
          }
        });
      })();`,
    },
    {
      name: 'unresolved aliased registerAddon call',
      isHostBundle: false,
      code: `(function() {
        const reg = globalThis.__addonHostRemoteRuntime.registerAddon;
        reg({
          pluginMeta: { schemaVersion: 4, pluginId: "a2", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
          }
        });
      })();`,
    },
    {
      name: 'external require outside registerModules in non-host bundle',
      isHostBundle: false,
      code: `(function() {
        const fsMod = require("node:fs");
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a3", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
          }
        });
      })();`,
    },
    {
      name: 'missing GM_SHADOW_PARAMS in module wrapper',
      isHostBundle: false,
      code: `(function() {
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a4", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname) {});
          }
        });
      })();`,
    },
    {
      name: 'default parameter injection in module wrapper',
      isHostBundle: false,
      code: `(function() {
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a5", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}, evil = globalThis) {});
          }
        });
      })();`,
    },
    {
      name: 'extra arbitrary statement in registerModules wrapper',
      isHostBundle: false,
      code: `(function() {
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a6", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            console.log("smuggled");
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
          }
        });
      })();`,
    },
    {
      name: 'duplicate module key registration',
      isHostBundle: false,
      code: `(function() {
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) return;
        rt.registerAddon({
          pluginMeta: { schemaVersion: 4, pluginId: "a7", displayName: "A", version: "1.0.0", trustLevel: "restricted", capabilities: ["renderer"] },
          entryKey: "index.js",
          registerModules: function(defineJs, defineJson) {
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
            defineJs("index.js", function(exports, require, module, ctx, addonHost, __filename, __dirname, ${shadowSig}) {});
          }
        });
      })();`,
    },
  ];

  for (const tc of badCases) {
    const res = verifyRemoteBundleAst(tc.code, { isHostBundle: tc.isHostBundle });
    assert.equal(res.ok, false, `Expected verifyRemoteBundleAst rejection for: ${tc.name}`);
    assert.ok(Array.isArray(res.violations) && res.violations.length > 0, `Expected non-empty violations for: ${tc.name}`);
  }
}));

// ============================================================================
// Domain 3: Kernel Module Loader Security (Prototype Pollution, Seal, JSON Depth, Freeze, Rollback)
// ============================================================================
test('TC-V600-03: kernel.runStagedModuleBundle is prototype-immune, seals registry, freezes JSON, enforces depth<=64, and rolls back on throw', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0369', async () => {
  const { kernel, hostToken } = createBootedTestKernel();
  assert.equal(typeof kernel.runStagedPlugin, 'undefined', 'Legacy runStagedPlugin must be removed in v6.0.0');
  assert.equal(typeof kernel.runStagedModuleBundle, 'function');

  // Verify JSON depth 65 rejected by emitter helper
  let deepObj = { leaf: 1 };
  for (let i = 0; i < 66; i += 1) deepObj = { next: deepObj };
  assert.throws(() => assertJsonDepthBounded(deepObj), /ERR_JSON_MAX_DEPTH_EXCEEDED/);

  // Emit registerModules in clean Main Process environment BEFORE simulating World 998 peer prototype pollution
  const registerSrc = emitRegisterModulesFunctionSource(
    {
      'sub/data.json': JSON.stringify({ nested: { flag: 'immutable' } }),
      'sub/helper.js': `
        const d = require('./data.json');
        exports.thisMatchesExports = (this === module.exports);
        exports.flag = d.nested.flag;
        exports.tryMutateJson = function() {
          'use strict';
          d.nested.flag = 'mutated';
        };
      `,
      'sub/flaky.js': `
        globalThis.__v600FlakyCalls = (globalThis.__v600FlakyCalls || 0) + 1;
        if (globalThis.__v600FlakyCalls === 1) throw new Error('FIRST_LOAD_FAIL');
        module.exports = { recovered: true };
      `,
      'index.js': `
        const h = require('./sub/helper');
        let firstThrew = false;
        try { require('./sub/flaky'); } catch (e) { firstThrew = /FIRST_LOAD_FAIL/.test(String(e.message)); }
        const recovered = require('./sub/flaky');
        let jsonFrozenThrew = false;
        try { h.tryMutateJson(); } catch (e) { jsonFrozenThrew = (e instanceof TypeError); }
        module.exports = function activate(ctx) {
          globalThis.__v600KernelOut = {
            pluginId: ctx.meta.pluginId,
            thisMatchesExports: h.thisMatchesExports,
            flag: h.flag,
            firstThrew,
            recovered: recovered.recovered,
            jsonFrozenThrew,
          };
        };
      `,
    },
    { surface: EMITTER_SURFACES.DESKTOP }
  );
  const kernelChildOut = JSON.parse(runIsolatedNodeScript(`'use strict';
const { createRendererKernel } = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'kernel.js'))});
const compiledReg = (${registerSrc});
globalThis.crypto.getRandomValues(new Uint8Array(1));
const doc = {
  head: { appendChild() {} },
  body: { appendChild() {} },
  documentElement: null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({
    style: {},
    setAttribute() {},
    getAttribute: () => null,
    hasAttribute: () => false,
    appendChild() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
  }),
};
const kernel = createRendererKernel(doc, globalThis);
const hostToken = '0123456789abcdef0123456789abcdef';
kernel.boot({
  docGenId: 1,
  hostToken,
  hostProfileId: 'test-desktop',
  surface: 'desktop',
  hostBridge: {
    docGenId: 1,
    profileId: 'test-desktop',
    setPortalClaim: () => ({ ok: true }),
    saveSettings: async () => ({ ok: true }),
    reportError() {},
    ping: async () => ({ ok: true }),
  },
});
const origArrayIter = Array.prototype[Symbol.iterator];
const origMapGet = Map.prototype.get;
Object.defineProperty(Object.prototype, 'exports', { configurable: true, writable: true, value: { hijacked: true } });
Object.defineProperty(Object.prototype, '0', { configurable: true, writable: true, value: 'POLLUTED_ZERO' });
Object.defineProperty(Array.prototype, '0', { configurable: true, writable: true, value: 'POLLUTED_ARR_ZERO' });
Array.prototype[Symbol.iterator] = function poisonedIter() { throw new Error('POISONED_ITERATOR'); };
Map.prototype.get = function poisonedMapGet() { throw new Error('POISONED_MAP_GET'); };
(async () => {
  let savedDefineJs = null;
  let execRes = null;
  let capturedResult = null;
  let sealedErrMsg = null;
  try {
    const stageRes = kernel.stagePluginHandle(
      {
        pluginId: 'proto-safe-mod',
        displayName: 'Proto Safe Mod',
        version: '1.0.0',
        apiVersion: 3,
        schemaVersion: 4,
        sourceSchemaVersion: 4,
        trustLevel: 'restricted',
      },
      hostToken,
      null
    );
    if (!stageRes || stageRes.ok !== true) throw new Error('STAGE_FAILED');
    const wrappedReg = (defineJs, defineJson) => {
      savedDefineJs = defineJs;
      compiledReg(defineJs, defineJson);
    };
    execRes = await kernel.runStagedModuleBundle(stageRes.runNonce, wrappedReg, 'index.js');
    capturedResult = globalThis.__v600KernelOut;
    try { savedDefineJs('late.js', () => {}); } catch (err) { sealedErrMsg = String(err.message); }
  } finally {
    delete Object.prototype.exports;
    delete Object.prototype[0];
    delete Array.prototype[0];
    Array.prototype[Symbol.iterator] = origArrayIter;
    Map.prototype.get = origMapGet;
  }
  process.stdout.write(JSON.stringify({
    execOk: Boolean(execRes && execRes.ok),
    execError: execRes && execRes.error ? String(execRes.error) : null,
    capturedResult,
    sealedErrMsg,
  }));
})().catch((err) => { process.stderr.write(err && err.stack ? err.stack : String(err)); process.exit(1); });
`));

  assert.equal(kernelChildOut.execOk, true, `Expected bundle execution to succeed under prototype pollution: ${kernelChildOut.execError}`);
  assert.deepEqual(kernelChildOut.capturedResult, {
    pluginId: 'proto-safe-mod',
    thisMatchesExports: true,
    flag: 'immutable',
    firstThrew: true,
    recovered: true,
    jsonFrozenThrew: true,
  });
  assert.ok(kernelChildOut.sealedErrMsg && /ERR_BUNDLE_REGISTRY_SEALED/.test(kernelChildOut.sealedErrMsg));
}));

// ============================================================================
// Domain 4: Cross-Module Sink Smuggling & Sound SCC Convergence
// ============================================================================
test('TC-V600-04: analyzeModuleGraph blocks cross-module sink smuggling, class/bind/Promise/orphan attacks, and passes benign cyclic SCC', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0370', () => {
  const blockedGraphs = [
    {
      name: 'direct cross-module eval export',
      files: {
        'a.js': 'exports.run = function(code) { return eval(code); };',
        'index.js': 'const a = require("./a"); a.run("1+1");',
      },
    },
    {
      name: 'indirect Function constructor via module return',
      files: {
        'factory.js': 'exports.getCtor = function() { return (function(){}).constructor; };',
        'index.js': 'const f = require("./factory"); const C = f.getCtor(); C("return 1")();',
      },
    },
    {
      name: 'class arrow method sink across modules',
      files: {
        'widget.js': 'class W { render = (el, s) => { el.innerHTML = s; }; } module.exports = W;',
        'index.js': 'const W = require("./widget"); new W().render(document.body, "<img src=x>");',
      },
    },
    {
      name: 'cross-module 3-node cyclic SCC propagating sink',
      files: {
        'a.js': 'const b = require("./b"); exports.stepA = (x) => b.stepB(x);',
        'b.js': 'const c = require("./c"); exports.stepB = (x) => c.stepC(x);',
        'c.js': 'const a = require("./a"); exports.stepC = (x) => { if (x) return eval(x); return a; };',
        'index.js': 'const a = require("./a"); a.stepA("1");',
      },
    },
    {
      name: 'orphan unreferenced module hiding sink',
      files: {
        'index.js': 'exports.ok = 1;',
        'orphan.js': 'document.write("<b>bad</b>");',
      },
    },
    {
      name: 'forbidden external require inside bundle',
      files: {
        'index.js': 'const fs = require("node:fs"); exports.x = fs;',
      },
    },
    {
      name: 'module-level arguments escape attempt',
      files: {
        'index.js': 'const leaked = arguments[3]; exports.x = leaked;',
      },
    },
  ];

  for (const g of blockedGraphs) {
    const res = analyzeModuleGraph(g.files, 'index.js');
    assert.equal(res.ok, false, `Expected analyzeModuleGraph to reject: ${g.name}`);
    assert.ok(Array.isArray(res.violations) && res.violations.length > 0, `Expected violation details for: ${g.name}`);
  }

  // Benign 3-module cyclic SCC + SafeWidget class must converge cleanly with 0 false positives
  const benignRes = analyzeModuleGraph(
    {
      'a.js': 'const b = require("./b"); exports.formatA = (n) => n <= 0 ? "done" : b.formatB(n - 1);',
      'b.js': 'const c = require("./c"); exports.formatB = (n) => c.formatC(n);',
      'c.js': 'const a = require("./a"); exports.formatC = (n) => "v:" + a.formatA(n);',
      'safe-widget.js': `
        class SafeWidget {
          constructor(prefix) { this.prefix = prefix; }
          label = (x) => this.prefix + ":" + String(x);
        }
        module.exports = SafeWidget;
      `,
      'index.js': `
        const a = require("./a");
        const SafeWidget = require("./safe-widget");
        module.exports = function activate(ctx) {
          const w = new SafeWidget("ok");
          ctx.ui.registerStatusItem({ id: "s1", label: w.label(a.formatA(2)) });
        };
      `,
    },
    'index.js'
  );
  assert.equal(benignRes.ok, true, `Expected benign cyclic graph to pass: ${JSON.stringify(benignRes.violations)}`);
}));

// ============================================================================
// Domain 5: --from-esm Semantics, Rejections, Pack SHA256SUMS, and mountPluginDir
// ============================================================================
test('TC-V600-05: --from-esm enforces immutable acyclic DAG semantics and integrates cleanly with ag-addon pack & test-host.mountPluginDir', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0371', async () => {
  const rejectedEsmCases = [
    { name: 'mutable export let', files: { 'index.js': 'export let count = 1; count = 2;\n' } },
    { name: 'mutable export var', files: { 'index.js': 'export var flag = true;\n' } },
    { name: 'cyclic ESM', files: { 'a.js': 'import { b } from "./b.js"; export const a = b;\n', 'b.js': 'import { a } from "./a.js"; export const b = a;\n' } },
    { name: 'export * star re-export', files: { 'a.js': 'export const x = 1;\n', 'index.js': 'export * from "./a.js";\n' } },
    { name: 'dynamic import()', files: { 'index.js': 'export const p = import("./a.js");\n' } },
    { name: 'import.meta', files: { 'index.js': 'export const u = import.meta.url;\n' } },
    { name: 'top-level await', files: { 'index.js': 'const x = await Promise.resolve(1); export { x };\n' } },
    { name: 'top-level this', files: { 'index.js': 'export const t = this;\n' } },
    { name: 'dangerous proto export name', files: { 'index.js': 'const x = 1; export { x as __proto__ };\n' } },
    { name: 'import binding reassignment', files: { 'a.js': 'export const x = 1;\n', 'index.js': 'import { x } from "./a.js"; x = 2;\n' } },
  ];

  for (const tc of rejectedEsmCases) {
    const dir = makeTempDir('extenra-v600-esm-bad-');
    try {
      const esmDir = path.join(dir, 'esm');
      const outDir = path.join(dir, 'cjs');
      writeFiles(esmDir, tc.files);
      assert.throws(
        () => transpileEsmTreeToCjsDir(esmDir, outDir, { acorn }),
        /ERR_SDK_ESM_UNSUPPORTED_SYNTAX/,
        `Expected --from-esm rejection for: ${tc.name}`
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Valid acyclic ESM with TDZ-safe export {}, hoisted re-export, destructuring, default recursive fn, and .json
  const goodDir = makeTempDir('extenra-v600-esm-good-');
  try {
    writeFiles(goodDir, {
      'addon-manifest.json': JSON.stringify(makeV4Manifest({ pluginId: 'esm-good-v6' }), null, 2),
      'esm/cfg.json': JSON.stringify({ prefix: 'FACT' }),
      'esm/math.js': `
        export const { base, step } = { base: 1, step: 1 };
        export default function factorial(n) {
          return n <= base ? base : n * factorial(n - step);
        }
      `,
      'esm/reexport.js': `
        export { base } from './math.js';
        const tag = 'READY';
        export { tag };
      `,
      'esm/index.js': `
        import cfg from './cfg.json';
        import factorial from './math.js';
        import { base, tag } from './reexport.js';
        export default function activate(ctx) {
          ctx.ui.registerStatusItem({
            id: 'esm-fact',
            label: cfg.prefix + ':' + factorial(4) + ':' + base + ':' + tag,
          });
        }
      `,
    });

    const packJson = execFileSync(process.execPath, [SDK_CLI, 'pack', goodDir, '--from-esm', 'esm'], {
      encoding: 'utf8',
    });
    const packed = JSON.parse(packJson);
    assert.equal(packed.ok, true);
    assert.equal(packed.rendererBundleFileCount, 4);
    const sums = fs.readFileSync(path.join(goodDir, 'dist', 'SHA256SUMS.txt'), 'utf8');
    assert.ok(sums.includes('addon-manifest.json'));
    assert.ok(sums.includes('src/index.js'));
    assert.ok(sums.includes('src/cfg.json'));

    // Mount dist/ via createTestHost().mountPluginDir and confirm real kernel execution
    const host = createTestHost({ surface: 'desktop' });
    const mounted = await host.mountPluginDir(path.join(goodDir, 'dist'));
    assert.equal(mounted.ok, true);
    assert.equal(mounted.pluginId, 'esm-good-v6');
    assert.equal(mounted.rendererBundleSha256, packed.rendererBundleSha256);
    const items = host.getStatusItems();
    assert.ok(items.some((it) => it && it.label === 'FACT:24:1:READY'));
    host.disposePlugin('esm-good-v6');

    // Existing dist/ containing a junction/symlink or hardlink MUST be refused before backup-swap
    const extTarget = path.join(goodDir, 'outside-dist-dir');
    fs.mkdirSync(extTarget, { recursive: true });
    const distLink = path.join(goodDir, 'dist', 'nested-link');
    fs.symlinkSync(extTarget, distLink, process.platform === 'win32' ? 'junction' : 'dir');
    const { cmdBuildOrPack } = require('../../packages/sdk/bin/ag-addon');
    const refusedSym = cmdBuildOrPack(goodDir, 'pack', { fromEsm: 'esm' });
    assert.equal(refusedSym.ok, false);
    assert.match(refusedSym.errors.join(' '), /symlink/i);
    fs.rmSync(distLink, { recursive: true, force: true });

    const hlTarget = path.join(goodDir, 'outside-dist-hl.js');
    fs.linkSync(path.join(goodDir, 'dist', 'src', 'index.js'), hlTarget);
    try {
      const refusedHl = cmdBuildOrPack(goodDir, 'pack', { fromEsm: 'esm' });
      assert.equal(refusedHl.ok, false);
      assert.match(refusedHl.errors.join(' '), /hardlink/i);
    } finally {
      fs.unlinkSync(hlTarget);
    }
  } finally {
    fs.rmSync(goodDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// Domain 6: Cross-OS FS Safety, Stat-Vector Cache Invalidation & Legacy v3/v5 Fail-Closed Rejection
// ============================================================================
test('TC-V600-06: snapshot/stat-vector enforce Windows & cross-OS FS invariants and host fails closed on legacy v3/v5 contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0372', () => {
  // 6a. Fail-closed rejection of v3 manifest & legacy rendererScript
  const v3Res = validateAddonManifest({
    schemaVersion: 3,
    pluginId: 'legacy-v3',
    displayName: 'Legacy V3',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: { rendererScript: 'src/index.js' },
  });
  assert.equal(v3Res.ok, false);
  assert.equal(v3Res.reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');

  // 6b. Fail-closed rejection of legacy v5 trust-policy record (rendererSha256)
  const trustEval = evaluateTrustDecision(
    {
      pluginId: 'trusted-v4',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      settingsBridge: { fileName: 's.json' },
    },
    {
      rendererBundleSha256: 'b'.repeat(64),
    },
    {
      schemaVersion: 1,
      approved: {
        'trusted-v4': { pluginId: 'trusted-v4', version: '1.0.0', rendererSha256: 'b'.repeat(64) },
      },
    }
  );
  assert.equal(trustEval.ok, false);
  assert.equal(trustEval.reason, 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN');

  // 6c. Fail-closed rejection of legacy Remote Web descriptor.run
  const fakeWin = { location: { href: 'https://antigravity.google.com/workspace' } };
  const legacyReg = registerRemoteAddon(
    {
      pluginMeta: { schemaVersion: 4, pluginId: 'legacy-run', displayName: 'Legacy', version: '1.0.0' },
      run() {},
    },
    { win: fakeWin }
  );
  assert.equal(legacyReg.ok, false);
  assert.equal(legacyReg.reason, 'ERR_PACKED_ADDON_BUNDLE_INVALID');

  // 6d. Cross-OS FS invariants: reserved rootDir ("DATA"), junction escape, hardlink nlink > 1, stat-vector invalidation
  const tmpDir = makeTempDir('extenra-v600-fs-');
  try {
    // rootDir: "DATA" collides with plugin data directory (case-insensitive)
    const dataRootRes = validateAddonManifest(
      makeV4Manifest({ entry: { rendererBundle: { rootDir: 'DATA', entryFile: 'index.js', format: 'cjs' } } })
    );
    assert.equal(dataRootRes.ok, false);

    // Valid bundle baseline + stat vector
    const pluginDir = path.join(tmpDir, 'p1');
    writeFiles(pluginDir, {
      'src/index.js': 'module.exports = function() {};\n',
      'src/helper.js': 'exports.v = 1;\n',
    });
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const snap1 = snapshotRendererBundleInMemory(pluginDir, spec);
    assert.equal(snap1.fileCount, 2);
    const vec1 = computeBundleStatVector(pluginDir, spec);
    assert.ok(vec1 && typeof vec1.cacheKey === 'string');

    // Different entryFile produces different cacheKey
    const vecAltEntry = computeBundleStatVector(pluginDir, { rootDir: 'src', entryFile: 'helper.js', format: 'cjs' });
    assert.ok(vecAltEntry && vecAltEntry.cacheKey !== vec1.cacheKey);

    // Hardlink (nlink 1 -> 2) MUST fail both snapshot AND stat-vector (returns null to force uncached fail-closed)
    const hardlinkPath = path.join(tmpDir, 'external-hardlink.js');
    fs.linkSync(path.join(pluginDir, 'src', 'helper.js'), hardlinkPath);
    try {
      assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
      assert.equal(computeBundleStatVector(pluginDir, spec), null);
    } finally {
      fs.unlinkSync(hardlinkPath);
    }

    // Directory junction / symlink inside bundle MUST fail snapshot & stat-vector (works unprivileged on Windows via 'junction')
    const outsideDir = path.join(tmpDir, 'outside-secret');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'leak.js'), 'exports.secret = 1;\n', 'utf8');
    const linkInside = path.join(pluginDir, 'src', 'linked-dir');
    fs.symlinkSync(outsideDir, linkInside, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
      assert.equal(computeBundleStatVector(pluginDir, spec), null);
    } finally {
      fs.rmSync(linkInside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// Domain 7: Exhaustive Edge & Boundary Guards for Emitter, Snapshot, and --from-esm
// ============================================================================
test('TC-V600-07: emitter, bundle snapshot, and ESM transpiler enforce edge limits, exclusions, and syntax boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0373', () => {
  const {
    preprocessModuleSource,
    validateModuleFunctionBodySyntax,
    getWrapperParamsForSurface,
  } = require('../../src/runtime/shared/plugin-module-emitter');

  // 7a. Emitter BOM, shebang, array JSON depth, surface/key/ext/limit guards
  const stripped = preprocessModuleSource('\uFEFF#!/usr/bin/env node\nexports.ok = 1;\n', 'entry.js');
  assert.equal(stripped, 'exports.ok = 1;\n');
  assert.throws(() => preprocessModuleSource(123, 'bad.js'), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(() => validateModuleFunctionBodySyntax(null, [], 'bad.js'), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.doesNotThrow(() => assertJsonDepthBounded('primitive'));
  assert.doesNotThrow(() => assertJsonDepthBounded([1, [2, { a: 3 }]], 10));
  let deepArr = [1];
  for (let i = 0; i < 66; i += 1) deepArr = [deepArr];
  assert.throws(() => assertJsonDepthBounded(deepArr), /ERR_JSON_MAX_DEPTH_EXCEEDED/);
  assert.throws(() => getWrapperParamsForSurface('unknown-surface'), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(() => emitRegisterModulesFunctionSource({}), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(() => emitRegisterModulesFunctionSource(null), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(() => emitRegisterModulesFunctionSource({ '../escape.js': 'exports.x=1;' }), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(() => emitRegisterModulesFunctionSource({ 'readme.txt': 'hello' }), /ERR_BUNDLE_SYNTAX_INVALID/);
  assert.throws(
    () => emitRegisterModulesFunctionSource({ 'index.js': 'exports.a = "' + 'x'.repeat(200) + '";' }, { maxTotalBytes: 64 }),
    /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/
  );
  const tooManyFiles = {};
  for (let i = 0; i < 257; i += 1) tooManyFiles[`f${i}.js`] = 'exports.v = 1;';
  assert.throws(() => emitRegisterModulesFunctionSource(tooManyFiles), /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

  // 7b. Snapshot & stat-vector edge guards: subdirs, excludeDirs, ignored test/non-code files, overlap, size/file limits
  const snapTmp = makeTempDir('extenra-v600-snap-edge-');
  try {
    const pDir = path.join(snapTmp, 'mod-plugin');
    writeFiles(pDir, {
      'src/index.js': 'const u = require("./nested/util"); module.exports = () => u.val;\n',
      'src/nested/util.js': 'exports.val = 42;\n',
      'src/nested/util.test.js': 'throw new Error("test files must be excluded");\n',
      'src/README.md': '# ignored non-js file\n',
      'src/ignored-dir/skip.js': 'throw new Error("excluded dir");\n',
      'hook.js': 'exports.onMainReady = () => {};\n',
    });
    const specWithExclude = { rootDir: 'src', entryFile: 'index.js', format: 'cjs', excludeDirs: ['ignored-dir'] };
    const snap = snapshotRendererBundleInMemory(pDir, specWithExclude, { mainHookScript: 'hook.js' });
    assert.equal(snap.fileCount, 2);
    assert.equal(snap.files.has('nested/util.js'), true);
    assert.equal(snap.files.has('nested/util.test.js'), false);
    assert.equal(snap.files.has('ignored-dir/skip.js'), false);

    const vecNested = computeBundleStatVector(pDir, specWithExclude);
    assert.ok(vecNested && vecNested.statVector.includes('nested/util.js'));
    assert.equal(computeBundleStatVector(pDir, { rootDir: 'src', entryFile: 'index.js', format: 'esm' }), null);
    assert.equal(computeBundleStatVector(path.join(snapTmp, 'missing-dir'), specWithExclude), null);

    // Format !== 'cjs', rootDir === 'data', mainHook overlap, missing entry, oversized file, >256 files
    assert.throws(() => snapshotRendererBundleInMemory(pDir, { rootDir: 'src', entryFile: 'index.js', format: 'esm' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotRendererBundleInMemory(pDir, { rootDir: 'data', entryFile: 'index.js', format: 'cjs' }), /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/);
    assert.throws(
      () => snapshotRendererBundleInMemory(pDir, specWithExclude, { mainHookScript: 'src/nested/util.js' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(pDir, { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' }),
      /ERR_BUNDLE_MODULE_NOT_FOUND/
    );

    const bigDir = path.join(snapTmp, 'big-plugin');
    writeFiles(bigDir, { 'src/index.js': 'exports.big = "' + 'a'.repeat(520 * 1024) + '";\n' });
    assert.throws(
      () => snapshotRendererBundleInMemory(bigDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/
    );

    const manyDir = path.join(snapTmp, 'many-plugin');
    const manyFiles = { 'src/index.js': 'exports.v = 0;\n' };
    for (let i = 0; i < 257; i += 1) manyFiles[`src/m${i}.js`] = `exports.v = ${i};\n`;
    writeFiles(manyDir, manyFiles);
    assert.throws(
      () => snapshotRendererBundleInMemory(manyDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/
    );
    assert.equal(computeBundleStatVector(manyDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }), null);
  } finally {
    fs.rmSync(snapTmp, { recursive: true, force: true });
  }

  // 7c. ESM transpiler edge semantics & rejections (.mjs mapping, namespace/side-effect/reexport, classes, errors)
  const esmTmp = makeTempDir('extenra-v600-esm-edge-');
  try {
    const richEsm = path.join(esmTmp, 'rich-esm');
    const richOut = path.join(esmTmp, 'rich-cjs');
    writeFiles(richEsm, {
      'side.mjs': 'export const initialized = true;\n',
      'data.json': JSON.stringify({ n: 7 }),
      'sub/util.mjs': `
        export function double(x) { return x * 2; }
        export class Box {
          val = this.init();
          init() { return 1; }
        }
        export default class DefaultBox {}
      `,
      'reexp.mjs': `
        export {} from './side.mjs';
        export { default as cfgData } from './data.json';
      `,
      'sub/consumer.mjs': `
        import '../side.mjs';
        import * as utilNs from './util.mjs';
        import DefBox, * as utilAll from './util.mjs';
        import { cfgData } from '../reexp.mjs';
        function helper(items) {
          let sum = 0;
          for (const [v] of items) { sum += v; }
          return sum + utilNs.double(cfgData.n) + (new utilAll.Box().val) + (new DefBox() instanceof DefBox ? 1 : 0);
        }
        export { helper };
      `,
    });
    const resRich = transpileEsmTreeToCjsDir(richEsm, richOut, { acorn });
    assert.equal(resRich.files.has('sub/consumer.js'), true);
    assert.equal(resRich.files.has('sub/util.js'), true);
    const consumerMod = require(path.join(richOut, 'sub', 'consumer.js'));
    assert.equal(consumerMod.helper([[1], [2]]), 19);

    // Empty ESM dir rejected
    const emptyEsm = path.join(esmTmp, 'empty-esm');
    fs.mkdirSync(emptyEsm, { recursive: true });
    assert.throws(() => transpileEsmTreeToCjsDir(emptyEsm, path.join(esmTmp, 'empty-out'), { acorn }), /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:empty-esm-source-dir/);

    // Sibling .mjs + .js collision rejected
    const colEsm = path.join(esmTmp, 'col-esm');
    writeFiles(colEsm, { 'a.js': 'export const x = 1;\n', 'a.mjs': 'export const y = 2;\n' });
    assert.throws(() => transpileEsmTreeToCjsDir(colEsm, path.join(esmTmp, 'col-out'), { acorn }), /sibling-extension-collision/);

    // Hardlink in ESM dir rejected
    const hlEsm = path.join(esmTmp, 'hl-esm');
    writeFiles(hlEsm, { 'a.js': 'export const x = 1;\n' });
    fs.linkSync(path.join(hlEsm, 'a.js'), path.join(esmTmp, 'hl-ext.js'));
    assert.throws(() => transpileEsmTreeToCjsDir(hlEsm, path.join(esmTmp, 'hl-out'), { acorn }), /non-regular-or-hardlink/);

    // Invalid specifier, syntax, forbidden top-level bindings, JSON named import/reexport, mutable exports
    const extraBadEsm = [
      { files: { 'a.js': 'import x from "lodash"; export { x };\n' }, re: /non-relative-specifier/ },
      { files: { 'a.js': 'import x from "./b"; export { x };\n' }, re: /missing-explicit-extension/ },
      { files: { 'a.js': 'import x from "../../outside.js"; export { x };\n' }, re: /specifier-escapes-root/ },
      { files: { 'a.js': 'import x from "./missing.js"; export { x };\n' }, re: /unresolved-import/ },
      { files: { 'a.js': 'export const exports = 1;\n' }, re: /forbidden-top-level-binding/ },
      { files: { 'a.js': 'const x = 1; export { x as "str-name" };\n' }, re: /non-identifier-export-name/ },
      { files: { 'd.json': '{}', 'a.js': 'import { x } from "./d.json"; export { x };\n' }, re: /json-only-default-import/ },
      { files: { 'd.json': '{}', 'a.js': 'export { x } from "./d.json";\n' }, re: /json-named-reexport-forbidden/ },
      { files: { 'a.js': 'let x = 1; export { x };\n' }, re: /mutable-or-undeclared-export/ },
      { files: { 'a.js': 'export function f() {} f = 2;\n' }, re: /mutated-export-binding/ },
      { files: { 'a.js': 'function f() {} for (f of [1]) {} export { f };\n' }, re: /mutated-export-binding/ },
      { files: { 'a.js': 'export const = ;\n' }, re: /parse-error/ },
    ];
    for (let i = 0; i < extraBadEsm.length; i += 1) {
      const d = path.join(esmTmp, `bad-${i}`);
      writeFiles(d, extraBadEsm[i].files);
      assert.throws(() => transpileEsmTreeToCjsDir(d, path.join(esmTmp, `bad-out-${i}`), { acorn }), extraBadEsm[i].re);
    }
  } finally {
    fs.rmSync(esmTmp, { recursive: true, force: true });
  }
}));
