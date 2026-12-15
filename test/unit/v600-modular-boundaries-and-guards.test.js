'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const vm = require('node:vm');
const acorn = require('acorn');
const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const { verifyRemoteBundleAst, buildRemoteRuntimeBundleSource, buildAddonUserscript } = require('../../scripts/build-remote');
const {
  REMOTE_WRAPPER_PARAMS,
  preprocessModuleSource,
  emitRegisterModulesFunctionSource,
} = require('../../src/runtime/shared/plugin-module-emitter');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const {
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
} = require('../../src/runtime/shared/renderer-bundle-snapshot');
const {
  readVerifiedRendererBundleAsync,
  loadVerifiedMainHookModule,
} = require('../../src/runtime/main/trust-verifier');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { evaluateTrustDecision } = require('../../src/core/trust-policy-port');
const { isStrictDiagnosticCode } = require('../../src/core/diagnostic-normalizer');
const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
const { validateAddonManifest, validateRendererBundleStaticSpec } = require('../../src/core/manifest-validator');
const { normalizeManifest } = require('../../src/core/manifest-normalizer');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');
const { registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { transpileSingleEsmModule, transpileEsmTreeToCjsDir } = require('../../packages/sdk/src/esm-cjs-transpiler');
const agAddonCli = require('../../packages/sdk/bin/ag-addon');
const { createTestHost } = require('../../packages/sdk/src/test-host');

const REMOTE_PARAM_STR = REMOTE_WRAPPER_PARAMS.join(', ');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createV4Manifest(overrides = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'com.example.boundary',
    displayName: 'Boundary Addon',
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
    isolation: {
      noTranslate: true,
      i18nSelfManaged: false,
    },
    ...overrides,
  };
}

function createKernelForTest() {
  const errors = [];
  const kernel = createRendererKernel({
    hostSurface: 'desktop',
    hostBridge: {
      reportPluginError: (pluginId, detail) => errors.push({ pluginId, detail }),
    },
  });
  const token = kernel.boot({ surface: 'desktop' }).hostToken;
  return { kernel, token, errors };
}

test('TC-V600-08: analyzeModuleGraph enforces preprocessing, JSON depth/overflow, require shadowing, and bound-call/fn overflow boundaries', () => {
  // 1. Non-string module source, forbidden raw sequence, BOM + shebang handling, syntax errors, and missing entry
  const nonStrRes = analyzeModuleGraph(new Map([['index.js', 12345]]), 'index.js');
  assert.equal(nonStrRes.ok, false);
  assert.ok(nonStrRes.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));

  const rawSeqRes = analyzeModuleGraph(
    new Map([['index.js', 'module.exports = function() { const x = "</script>"; return x; };']]),
    'index.js'
  );
  assert.equal(rawSeqRes.ok, false);
  assert.ok(rawSeqRes.violations.some((v) => v.includes('forbidden-raw-sequence')));

  const bomShebangRes = analyzeModuleGraph(
    new Map([['index.js', '\uFEFF#!/usr/bin/env node\nmodule.exports = function(ctx) { ctx.log("ok"); };']]),
    'index.js'
  );
  assert.equal(bomShebangRes.ok, true, `Expected BOM+shebang valid: ${JSON.stringify(bomShebangRes.violations)}`);

  const syntaxErrRes = analyzeModuleGraph(new Map([['index.js', 'module.exports = function( {']]), 'index.js');
  assert.equal(syntaxErrRes.ok, false);
  assert.ok(syntaxErrRes.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));

  const missingEntryRes = analyzeModuleGraph(new Map([['index.js', 'module.exports = () => {};']]), 'missing.js');
  assert.equal(missingEntryRes.ok, false);
  assert.ok(missingEntryRes.violations.some((v) => v.includes('ERR_BUNDLE_MODULE_NOT_FOUND')));

  // 2. JSON module depth limit (>64), forbidden __proto__ key, and >48-item array overflow sink detection
  let deepJson = '"leaf"';
  for (let i = 0; i < 66; i += 1) deepJson = `{"n":${deepJson}}`;
  const deepJsonRes = analyzeModuleGraph(
    new Map([
      ['data.json', deepJson],
      ['index.js', 'const d = require("./data.json"); module.exports = () => d;'],
    ]),
    'index.js'
  );
  assert.equal(deepJsonRes.ok, false);
  assert.ok(deepJsonRes.violations.some((v) => v.includes('ERR_JSON_MAX_DEPTH_EXCEEDED')));

  const protoJsonRes = analyzeModuleGraph(
    new Map([
      ['bad.json', '{"__proto__":{"polluted":true}}'],
      ['index.js', 'const b = require("./bad.json"); module.exports = () => b;'],
    ]),
    'index.js'
  );
  assert.equal(protoJsonRes.ok, false);
  assert.ok(protoJsonRes.violations.some((v) => v.includes('ERR_UNSAFE_JSON_PROTO_KEY')));

  const overflowArr = JSON.stringify(Array.from({ length: 55 }, (_, i) => (i === 52 ? 'eval' : `k${i}`)));
  const arrOverflowSinkRes = analyzeModuleGraph(
    new Map([
      ['keys.json', overflowArr],
      ['index.js', 'const ks = require("./keys.json"); module.exports = () => globalThis[ks[52]]("1+1");'],
    ]),
    'index.js'
  );
  assert.equal(arrOverflowSinkRes.ok, false);

  // 3. Require audit: function/catch shadowing, parent directory traversal escape, and nested relative ../ resolution
  const fnShadowRes = analyzeModuleGraph(
    new Map([['index.js', 'function require() { return {}; } module.exports = () => require("./x");']]),
    'index.js'
  );
  assert.equal(fnShadowRes.ok, false);
  assert.ok(fnShadowRes.violations.some((v) => v.includes('require redeclaration')));

  const catchShadowRes = analyzeModuleGraph(
    new Map([['index.js', 'try { throw new Error("x"); } catch (require) { void require; } module.exports = () => {};']]),
    'index.js'
  );
  assert.equal(catchShadowRes.ok, false);
  assert.ok(catchShadowRes.violations.some((v) => v.includes('require catch shadowing')));

  const escapeSpecRes = analyzeModuleGraph(
    new Map([
      ['sub/a.js', 'const x = require("../../outside.js"); module.exports = x;'],
      ['index.js', 'module.exports = require("./sub/a");'],
    ]),
    'index.js'
  );
  assert.equal(escapeSpecRes.ok, false);
  assert.ok(escapeSpecRes.violations.some((v) => v.includes('unresolved module')));

  const validNestedParentRes = analyzeModuleGraph(
    new Map([
      ['shared/util.js', 'exports.msg = "safe";'],
      ['features/panel.js', 'const u = require("../shared/util"); exports.run = (ctx) => ctx.log(u.msg);'],
      ['index.js', 'const p = require("./features/panel"); module.exports = (ctx) => p.run(ctx);'],
    ]),
    'index.js'
  );
  assert.equal(validNestedParentRes.ok, true, `Unexpected violations: ${JSON.stringify(validNestedParentRes.violations)}`);

  // 4. Bound-call and bound-function saturation / merge boundaries fail closed when combined with dynamic sinks
  const manyBoundFns = [
    'const g = globalThis;',
    'function f0(k) { return g[k]; }',
    'function f1(k) { return g[k]; }',
    'function f2(k) { return g[k]; }',
    'function f3(k) { return g[k]; }',
    'function f4(k) { return g[k]; }',
    'function f5(k) { return g[k]; }',
    'function f6(k) { return g[k]; }',
    'function f7(k) { return g[k]; }',
    'function f8(k) { return g[k]; }',
    'let h = f0.bind(null, "a");',
    'if (Math.random() > 0.1) h = f1.bind(null, "b");',
    'if (Math.random() > 0.2) h = f2.bind(null, "c");',
    'if (Math.random() > 0.3) h = f3.bind(null, "d");',
    'if (Math.random() > 0.4) h = f4.bind(null, "e");',
    'if (Math.random() > 0.5) h = f5.bind(null, "f");',
    'if (Math.random() > 0.6) h = f6.bind(null, "g");',
    'if (Math.random() > 0.7) h = f7.bind(null, "h");',
    'if (Math.random() > 0.8) h = f8.bind(null, "eval");',
    'h()("1+1");',
  ].join('\n');
  const boundFnOverflowRes = agAddonCli.scanUnsafeSinksAst(manyBoundFns);
  assert.equal(boundFnOverflowRes.ok, false);

  const sameTagBoundCalls = [
    'const s = "safe";',
    'let fn = s.slice.bind(s, 0);',
    'if (Math.random() > 0.2) fn = s.slice.bind(s, 0);',
    'if (Math.random() > 0.4) fn = s.slice.bind(s, 1);',
    'if (Math.random() > 0.6) fn = s.slice.bind(s, 2);',
    'const out = fn();',
    'void out;',
  ].join('\n');
  const sameTagRes = agAddonCli.scanUnsafeSinksAst(sameTagBoundCalls);
  assert.equal(sameTagRes.ok, true);
});

test('TC-V600-09: verifyRemoteBundleAst rejects malformed registerModules, non-static descriptors, invalid wrappers, and outer lexical captures', () => {
  const wrapDescriptor = (descriptorExpr, extraBody = '') => `
    (function(d) {
      'use strict';
      const rt = typeof globalThis !== 'undefined' ? globalThis.__addonHostRemoteRuntime : null;
      if (!rt || typeof rt.registerAddon !== 'function') { return; }
      rt.registerAddon(d);
      ${extraBody}
    })(${descriptorExpr});
  `;

  const validReg = `function(defineJs, defineJson) {
    'use strict';
    defineJs("index.js", function(${REMOTE_PARAM_STR}) {
      'use strict';
      module.exports = function(ctx) { ctx.log("ok"); };
    });
    defineJson("cfg.json", '{"n":-1,"arr":[1,true,null],"obj":{"a":"b"}}');
  }`;

  // 1. Valid modular userscript with negative literal metadata and JSON module passes
  const validSrc = wrapDescriptor(`{
    pluginMeta: { pluginId: "com.example.mod", displayName: "Mod", version: "1.0.0", loadOrder: -1 },
    entryKey: "index.js",
    registerModules: ${validReg}
  }`);
  const validRes = verifyRemoteBundleAst(validSrc);
  assert.equal(validRes.ok, true, `Expected valid userscript: ${JSON.stringify(validRes.violations)}`);

  // 2. Zero-arg IIFE with const d = {...}; rt.registerAddon(d); passes
  const zeroArgIife = `
    (function() {
      'use strict';
      const d = {
        pluginMeta: { pluginId: "com.example.zeroarg", displayName: "ZeroArg", version: "1.0.0" },
        entryKey: "index.js",
        registerModules: ${validReg}
      };
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt || typeof rt.registerAddon !== 'function') { return; }
      rt.registerAddon(d);
    })();
  `;
  const zeroArgRes = verifyRemoteBundleAst(zeroArgIife);
  assert.equal(zeroArgRes.ok, true, `Expected zero-arg IIFE valid: ${JSON.stringify(zeroArgRes.violations)}`);

  // 3. Invalid registerModules shapes: async, duplicate params, non-call statement, spread arg, duplicate module key, bad json, unknown callee
  const badRegs = [
    ['async function(a, b) {}', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-fn'],
    ['function(a, a) {}', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-params'],
    ['function(a, b) { const sneak = 1; void sneak; }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:non-call-stmt'],
    ['function(a, b) { a("index.js", ...[]); }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-call-shape'],
    [
      `function(a, b) {
        a("index.js", function(${REMOTE_PARAM_STR}) {});
        a("index.js", function(${REMOTE_PARAM_STR}) {});
      }`,
      'ERR_BUNDLE_DUPLICATE_MODULE:index.js',
    ],
    ['function(a, b) { a("index.js", function(module) {}); }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-module-wrapper'],
    ['function(a, b) { b("cfg.json", 123); }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-json-literal'],
    ['function(a, b) { b("cfg.json", "{broken"); }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:invalid-json'],
    ['function(a, b) { other("index.js", "x"); }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:unknown-callee'],
  ];
  for (const [regCode, expectedFrag] of badRegs) {
    const src = wrapDescriptor(`{
      pluginMeta: { pluginId: "com.example.badreg", displayName: "BadReg", version: "1.0.0" },
      entryKey: "index.js",
      registerModules: ${regCode}
    }`);
    const res = verifyRemoteBundleAst(src);
    assert.equal(res.ok, false, `Expected failure for ${expectedFrag}`);
    assert.ok(
      res.violations.some((v) => v.includes(expectedFrag)),
      `Expected violation containing "${expectedFrag}", got ${JSON.stringify(res.violations)}`
    );
  }

  // 4. Descriptor metadata violations: computed property, unknown key, non-string entryKey, regex literal, missing registerModules
  const badDescCases = [
    ['{ ["pluginMeta"]: {}, entryKey: "index.js", registerModules: ' + validReg + ' }', 'FORBIDDEN_DESCRIPTOR_KEY'],
    ['{ pluginMeta: {}, evilKey: 1, entryKey: "index.js", registerModules: ' + validReg + ' }', 'FORBIDDEN_DESCRIPTOR_KEY'],
    ['{ pluginMeta: {}, entryKey: 123, registerModules: ' + validReg + ' }', 'FORBIDDEN_NON_STATIC_DESCRIPTOR_METADATA:entryKey'],
    ['{ pluginMeta: /re/, entryKey: "index.js", registerModules: ' + validReg + ' }', 'FORBIDDEN_NON_STATIC_DESCRIPTOR_METADATA:pluginMeta'],
    ['{ pluginMeta: {}, entryKey: "index.js" }', 'FORBIDDEN_REGISTER_MODULES_STATEMENT:missing-entry-or-registerModules'],
  ];
  for (const [descExpr, expectedFrag] of badDescCases) {
    const res = verifyRemoteBundleAst(wrapDescriptor(descExpr));
    assert.equal(res.ok, false);
    assert.ok(
      res.violations.some((v) => v.includes(expectedFrag)),
      `Expected "${expectedFrag}", got ${JSON.stringify(res.violations)}`
    );
  }

  // 5. Wrapper with smuggled extra statement fails closed
  const extraStmtRes = verifyRemoteBundleAst(
    wrapDescriptor(
      `{ pluginMeta: { pluginId: "com.example.extra" }, entryKey: "index.js", registerModules: ${validReg} }`,
      'globalThis.__smuggled = 1;'
    )
  );
  assert.equal(extraStmtRes.ok, false);
  assert.ok(extraStmtRes.violations.some((v) => v.includes('FORBIDDEN_BUNDLE_WRAPPER_STATEMENT')));

  // 6. Outer lexical capture inside module wrapper is rejected, while locally shadowed destructuring/catch/fn is allowed
  const outerCaptureSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt || typeof rt.registerAddon !== 'function') { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: { pluginId: "com.example.capture" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return rt; };
        });
      }
    });
  `;
  const captureRes = verifyRemoteBundleAst(outerCaptureSrc);
  assert.equal(captureRes.ok, false);
  assert.ok(captureRes.violations.some((v) => v.includes('FORBIDDEN_OUTER_LEXICAL_CAPTURE:rt')));

  const localShadowSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt || typeof rt.registerAddon !== 'function') { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: { pluginId: "com.example.shadow" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          function helper({ a: rt = 1 }, [d, ...rest]) {
            class LocalC {}
            try { return [rt, d, rest, LocalC]; } catch (e) { return e; }
          }
          module.exports = function() { return helper({ a: 2 }, [3, 4]); };
        });
      }
    });
  `;
  const shadowRes = verifyRemoteBundleAst(localShadowSrc);
  assert.equal(shadowRes.ok, true, `Expected local shadow allowed: ${JSON.stringify(shadowRes.violations)}`);
});

test('TC-V600-10: kernel.runStagedModuleBundle enforces key validation, entry activation forms, JSON depth, module limits, and error rollback', async () => {
  const { kernel, token, errors } = createKernelForTest();
  const stagePlugin = (pluginId) => {
    const staged = kernel.stagePluginHandle(
      { pluginId, displayName: pluginId, trustLevel: 'restricted', capabilities: ['renderer'] },
      token,
      null
    );
    assert.equal(staged.ok, true);
    return staged.runNonce;
  };

  // 1. Non-function registerModulesFn and invalid entry keys
  const badFnRes = await kernel.runStagedModuleBundle(stagePlugin('com.ex.badfn'), null, 'index.js');
  assert.equal(badFnRes.ok, false);
  assert.match(badFnRes.error, /ERR_PLUGIN_RUNNER_REQUIRED/);

  for (const badKey of ['', 'a'.repeat(513), '/abs.js', 'C:drive.js', 'bad\x01.js', 'a\\b.js', '../escape.js', 'index.json']) {
    const res = await kernel.runStagedModuleBundle(stagePlugin(`com.ex.key.${badKey.length}`), () => {}, badKey);
    assert.equal(res.ok, false);
    assert.match(res.error, /ERR_BUNDLE_MODULE_NOT_FOUND/);
  }

  // 2. Registry mutation guards: invalid key, duplicate key, >256 modules, wrong defineJs/defineJson types, missing entry
  const invalidRegKey = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.invkey'),
    (defineJs) => defineJs('../bad.js', () => {}),
    'index.js'
  );
  assert.equal(invalidRegKey.ok, false);
  assert.match(invalidRegKey.error, /ERR_BUNDLE_SYNTAX_INVALID/);

  const dupReg = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.dup'),
    (defineJs) => {
      defineJs('index.js', () => {});
      defineJs('index.js', () => {});
    },
    'index.js'
  );
  assert.equal(dupReg.ok, false);
  assert.match(dupReg.error, /ERR_BUNDLE_DUPLICATE_MODULE/);

  const overLimit = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.limit'),
    (defineJs) => {
      for (let i = 0; i < 257; i += 1) {
        defineJs(`m${i}.js`, () => {});
      }
    },
    'm0.js'
  );
  assert.equal(overLimit.ok, false);
  assert.match(overLimit.error, /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

  const badJsExt = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.badjsext'),
    (defineJs) => defineJs('data.json', () => {}),
    'index.js'
  );
  assert.equal(badJsExt.ok, false);
  assert.match(badJsExt.error, /ERR_BUNDLE_SYNTAX_INVALID/);

  const badJsonExt = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.badjsonext'),
    (_defineJs, defineJson) => defineJson('index.js', '{}'),
    'index.js'
  );
  assert.equal(badJsonExt.ok, false);
  assert.match(badJsonExt.error, /ERR_BUNDLE_SYNTAX_INVALID/);

  const missingEntry = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.missingentry'),
    (defineJs) => defineJs('other.js', () => {}),
    'index.js'
  );
  assert.equal(missingEntry.ok, false);
  assert.match(missingEntry.error, /ERR_BUNDLE_MODULE_NOT_FOUND/);

  // 3. Relative require boundaries: non-relative, control char, escape root, empty stack, missing target, valid ../sibling
  const reqErrors = [
    ['sub/index.js', 'fs'],
    ['sub/index.js', './bad\x01'],
    ['sub/index.js', '../../escape'],
    ['index.js', './'],
    ['sub/index.js', './nope'],
  ];
  for (let i = 0; i < reqErrors.length; i += 1) {
    const [modPath, spec] = reqErrors[i];
    const res = await kernel.runStagedModuleBundle(
      stagePlugin(`com.ex.reqerr${i}`),
      (defineJs) => {
        defineJs(modPath, (_m, _e, req) => {
          req(spec);
        });
      },
      modPath
    );
    assert.equal(res.ok, false);
    assert.match(res.error, /ERR_BUNDLE_MODULE_NOT_FOUND/);
  }

  let parentResolvedVal = null;
  const parentOk = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.parentok'),
    (defineJs) => {
      defineJs('shared/val.js', (m) => {
        m.exports = { answer: 42 };
      });
      defineJs('sub/deep/index.js', (m, _e, req) => {
        const v = req('../../shared/val');
        m.exports = () => {
          parentResolvedVal = v.answer;
        };
      });
    },
    'sub/deep/index.js'
  );
  assert.equal(parentOk.ok, true);
  assert.equal(parentResolvedVal, 42);

  // 4. Deeply nested JSON (>64) fails closed with ERR_JSON_MAX_DEPTH_EXCEEDED
  let deepJson = '1';
  for (let i = 0; i < 66; i += 1) deepJson = `{"a":${deepJson}}`;
  const deepJsonRes = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.deepjson'),
    (defineJs, defineJson) => {
      defineJson('deep.json', deepJson);
      defineJs('index.js', (m, _e, req) => {
        req('./deep.json');
        m.exports = () => {};
      });
    },
    'index.js'
  );
  assert.equal(deepJsonRes.ok, false);
  assert.match(deepJsonRes.error, /ERR_JSON_MAX_DEPTH_EXCEEDED/);

  // 5. All activation export forms: {setup}, {activate}, {default:fn}, {default:{setup}}, {default:{activate}}, invalid non-callable, async reject
  const called = [];
  const forms = [
    ['setup', (m) => { m.exports = { tag: 'setup', setup() { called.push(this.tag); } }; }],
    ['activate', (m) => { m.exports = { tag: 'activate', activate() { called.push(this.tag); } }; }],
    ['defFn', (m) => { m.exports = { default() { called.push('defFn'); } }; }],
    ['defSetup', (m) => { m.exports = { default: { tag: 'defSetup', setup() { called.push(this.tag); } } }; }],
    ['defAct', (m) => { m.exports = { default: { tag: 'defAct', activate() { called.push(this.tag); } } }; }],
  ];
  for (const [label, factory] of forms) {
    const res = await kernel.runStagedModuleBundle(
      stagePlugin(`com.ex.form.${label}`),
      (defineJs) => defineJs('index.js', factory),
      'index.js'
    );
    assert.equal(res.ok, true);
  }
  assert.deepEqual(called, ['setup', 'activate', 'defFn', 'defSetup', 'defAct']);

  for (const badExport of [42, { foo: 1 }, { default: { nope: true } }]) {
    const res = await kernel.runStagedModuleBundle(
      stagePlugin(`com.ex.badexp.${typeof badExport}`),
      (defineJs) => defineJs('index.js', (m) => { m.exports = badExport; }),
      'index.js'
    );
    assert.equal(res.ok, false);
    assert.match(res.error, /ERR_PLUGIN_RUNNER_REQUIRED/);
  }

  const asyncFail = await kernel.runStagedModuleBundle(
    stagePlugin('com.ex.asyncfail'),
    (defineJs) => {
      defineJs('index.js', (m) => {
        m.exports = async () => {
          throw new Error('async-boom');
        };
      });
    },
    'index.js'
  );
  assert.equal(asyncFail.ok, false);
  assert.match(asyncFail.error, /async-boom/);
  const recorded = kernel.getErrors();
  assert.ok(recorded.some((e) => e.pluginId === 'com.ex.asyncfail' && String(e.error || e.message || e.detail || '').includes('async-boom')));
});

test('TC-V600-11: renderer-bundle-snapshot and computeBundleStatVector enforce size/count/path/overlap limits and cache invalidation', () => {
  const tmpDir = makeTempDir('extenra-v6-snap-');
  try {
    const pluginDir = path.join(tmpDir, 'plugin');
    const srcDir = path.join(pluginDir, 'src');
    fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'sub', 'helper.cjs'), 'exports.v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'README.md'), '# ignored\n', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'helper.test.js'), '/* ignored */\n', 'utf8');

    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const snap = snapshotRendererBundleInMemory(pluginDir, spec);
    assert.equal(snap.fileCount, 2);
    assert.equal(snap.files.has('README.md'), false);
    assert.equal(snap.files.has('helper.test.js'), false);

    // computeBundleStatVector produces deterministic stat vector and invalidates when file content changes
    const sv1 = computeBundleStatVector(pluginDir, spec);
    assert.ok(sv1 && typeof sv1.cacheKey === 'string' && typeof sv1.statVector === 'string');
    fs.writeFileSync(path.join(srcDir, 'sub', 'helper.cjs'), 'exports.v = 222;\n', 'utf8');
    const sv2 = computeBundleStatVector(pluginDir, spec);
    assert.ok(sv2 && sv2.statVector !== sv1.statVector);

    // Hardlink inside bundle causes computeBundleStatVector to fail closed (null) and snapshot to throw
    const hlTarget = path.join(tmpDir, 'hl-helper.cjs');
    fs.linkSync(path.join(srcDir, 'sub', 'helper.cjs'), hlTarget);
    assert.equal(computeBundleStatVector(pluginDir, spec), null);
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(hlTarget);

    // Missing root / missing pluginDir / data overlap / mainHook overlap / missing entry
    assert.throws(() => snapshotRendererBundleInMemory(path.join(tmpDir, 'nope'), spec), /ERR_BUNDLE_ROOT_NOT_FOUND/);
    assert.equal(computeBundleStatVector(path.join(tmpDir, 'nope'), spec), null);

    fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'data', 'index.js'), 'module.exports = () => {};', 'utf8');
    assert.throws(
      () => snapshotRendererBundleInMemory(pluginDir, { rootDir: 'data', entryFile: 'index.js', format: 'cjs' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );

    assert.throws(
      () => snapshotRendererBundleInMemory(pluginDir, spec, { mainHookScript: 'src/index.js' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(pluginDir, { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' }),
      /ERR_BUNDLE_MODULE_NOT_FOUND/
    );

    // Single file exceeding 512 KiB fails closed
    const bigDir = path.join(tmpDir, 'big-plugin');
    fs.mkdirSync(path.join(bigDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(bigDir, 'src', 'index.js'), 'a'.repeat(512 * 1024 + 8), 'utf8');
    assert.throws(() => snapshotRendererBundleInMemory(bigDir, spec), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    // Exceeding 256 files fails closed in both snapshot and statVector
    const manyDir = path.join(tmpDir, 'many-plugin');
    fs.mkdirSync(path.join(manyDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(manyDir, 'src', 'index.js'), 'module.exports = () => {};', 'utf8');
    for (let i = 0; i < 257; i += 1) {
      fs.writeFileSync(path.join(manyDir, 'src', `m${i}.js`), 'exports.x = 1;', 'utf8');
    }
    assert.throws(() => snapshotRendererBundleInMemory(manyDir, spec), /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);
    assert.equal(computeBundleStatVector(manyDir, spec), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-12: manifest-validator enforces AddonManifest.v4 rendererBundle static & on-disk confinement rules', () => {
  const tmpDir = makeTempDir('extenra-v6-mv-');
  try {
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'com.example.boundary');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'main'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');

    // Static schema & semantic rejections
    const badSpecs = [
      [{ entry: { rendererBundle: null } }, /ERR_MANIFEST_SCHEMA_INVALID|ERR_MISSING_RENDERER_ENTRY/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'esm' } } }, /ERR_MANIFEST_SCHEMA_INVALID/],
      [{ entry: { rendererBundle: { rootDir: 'data', entryFile: 'index.js', format: 'cjs' } } }, /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/],
      [{ entry: { rendererBundle: { rootDir: 'node_modules', entryFile: 'index.js', format: 'cjs' } } }, /ERR_BUNDLE_UNSAFE_PATH/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: '../escape.js', format: 'cjs' } } }, /ERR_RENDERER_BUNDLE_ENTRY_ESCAPE/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.ts', format: 'cjs' } } }, /ERR_BUNDLE_UNSAFE_PATH/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.test.js', format: 'cjs' } } }, /ERR_BUNDLE_UNSAFE_PATH/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs', excludeDirs: ['*'] } } }, /ERR_BUNDLE_UNSAFE_PATH/],
      [{ entry: { rendererBundle: { rootDir: 'src', entryFile: 'sub/index.js', format: 'cjs', excludeDirs: ['sub'] } } }, /ERR_BUNDLE_UNSAFE_PATH/],
      [
        {
          entry: {
            rendererBundle: {
              rootDir: 'src',
              entryFile: 'index.js',
              format: 'cjs',
              excludeDirs: Array.from({ length: 17 }, (_, i) => `d${i}`),
            },
          },
        },
        /ERR_MANIFEST_SCHEMA_INVALID/,
      ],
      [
        {
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          entry: {
            rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
            mainHookScript: 'src/hook.js',
          },
        },
        /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/,
      ],
    ];
    for (const [override, expectedRe] of badSpecs) {
      const res = validateAddonManifest(createV4Manifest(override), { checkFilesExist: false });
      assert.equal(res.ok, false, `Expected failure for ${JSON.stringify(override)}`);
      assert.match(res.reason, expectedRe);
    }

    // On-disk confinement checks
    const fsPort = createNodeFileSystemPort();
    const validRes = validateAddonManifest(createV4Manifest(), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort,
    });
    assert.equal(validRes.ok, true);

    // Symlink/junction plugin directory escaping pluginsRootDir fails closed
    const escapedLink = path.join(pluginsRoot, 'com.example.escaped');
    fs.mkdirSync(path.join(outsideDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.symlinkSync(outsideDir, escapedLink, process.platform === 'win32' ? 'junction' : 'dir');
    const escapeRootRes = validateAddonManifest(createV4Manifest({ pluginId: 'com.example.escaped' }), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort,
    });
    assert.equal(escapeRootRes.ok, false);
    assert.equal(escapeRootRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    // Bundle root junction escaping plugin directory fails closed
    const bundleEscDir = path.join(pluginsRoot, 'com.example.bundleesc');
    fs.mkdirSync(bundleEscDir, { recursive: true });
    fs.symlinkSync(path.join(outsideDir, 'src'), path.join(bundleEscDir, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
    const bundleEscRes = validateAddonManifest(createV4Manifest({ pluginId: 'com.example.bundleesc' }), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort,
    });
    assert.equal(bundleEscRes.ok, false);
    assert.equal(bundleEscRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const missingBundleRootRes = validateAddonManifest(
      createV4Manifest({ entry: { rendererBundle: { rootDir: 'missing-src', entryFile: 'index.js', format: 'cjs' } } }),
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort }
    );
    assert.equal(missingBundleRootRes.ok, false);
    assert.equal(missingBundleRootRes.reason, 'ERR_BUNDLE_ROOT_NOT_FOUND');

    const missingEntryFileRes = validateAddonManifest(
      createV4Manifest({ entry: { rendererBundle: { rootDir: 'src', entryFile: 'absent.js', format: 'cjs' } } }),
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort }
    );
    assert.equal(missingEntryFileRes.ok, false);
    assert.equal(missingEntryFileRes.reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-13: esm-cjs-transpiler, ag-addon CLI options, and test-host mountPlugin/mountPluginDir enforce modular v4 boundaries', async () => {
  const tmpDir = makeTempDir('extenra-v6-sdk-');
  try {
    // 1. ESM transpiler edge cases: export default expression, export default named class/fn, export { a as b }, mutable/mutated export rejections
    const emptyFiles = new Map();
    const exprDef = transpileSingleEsmModule('export default ({ ok: true });', 'a.mjs', emptyFiles, acorn);
    assert.match(exprDef.cjsSource, /exports\.default = \(\{ ok: true \}\);/);

    const namedDef = transpileSingleEsmModule('export default function activate() { return 1; }', 'b.mjs', emptyFiles, acorn);
    assert.match(namedDef.cjsSource, /exports\.default = activate;/);

    const namedList = transpileSingleEsmModule('const alpha = 1;\nexport { alpha as beta };', 'c.mjs', emptyFiles, acorn);
    assert.match(namedList.cjsSource, /exports\.beta = alpha;/);

    assert.throws(
      () => transpileSingleEsmModule('let x = 1; export { x };', 'mut.mjs', emptyFiles, acorn),
      /mutable-or-undeclared-export/
    );
    assert.throws(
      () => transpileSingleEsmModule('function fn() {} fn = 2; export { fn };', 'mut2.mjs', emptyFiles, acorn),
      /mutated-export-binding/
    );

    const cycEsmDir = path.join(tmpDir, 'cyc-esm');
    const cycOutDir = path.join(tmpDir, 'cyc-out');
    fs.mkdirSync(cycEsmDir, { recursive: true });
    fs.writeFileSync(path.join(cycEsmDir, 'a.mjs'), 'import { b } from "./b.mjs"; export const a = b;', 'utf8');
    fs.writeFileSync(path.join(cycEsmDir, 'b.mjs'), 'import { a } from "./a.mjs"; export const b = a;', 'utf8');
    assert.throws(() => transpileEsmTreeToCjsDir(cycEsmDir, cycOutDir, { acorn }), /cyclic-dependency/);

    // 2. ag-addon CLI option validation & --from-esm + mainHookScript packaging
    const projDir = path.join(tmpDir, 'esm-proj');
    fs.mkdirSync(path.join(projDir, 'esm'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'esm', 'helper.mjs'), 'export const LABEL = "from-esm";\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'esm', 'index.mjs'),
      'import { LABEL } from "./helper.mjs";\nexport default function setup(ctx) { ctx.events.emit("esm:ready", { label: LABEL }); }\n',
      'utf8'
    );
    fs.writeFileSync(path.join(projDir, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.example.esmproj',
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          entry: {
            rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
            mainHookScript: 'main/hook.js',
          },
        }),
        null,
        2
      ),
      'utf8'
    );

    // Disallowed --from-esm on check, duplicate --from-esm, overlapping --from-esm=dist or --from-esm=src, double-dash positional
    assert.equal(agAddonCli.runSdkCli(['check', '--from-esm', 'esm', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm', 'esm', '--from-esm', 'esm', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm', 'src', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm=dist', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['init', '--manifest', 'addon-manifest.json', path.join(tmpDir, 'x')]).ok, false);

    const esmPackRes = agAddonCli.runSdkCli(['pack', '--from-esm', 'esm', '--', projDir]);
    assert.equal(esmPackRes.ok, true, `Expected --from-esm pack ok: ${JSON.stringify(esmPackRes.errors)}`);
    assert.ok(esmPackRes.rendererBundleSha256);
    assert.ok(esmPackRes.mainHookBundleSha256);
    assert.equal(fs.existsSync(path.join(projDir, 'dist', 'SHA256SUMS.txt')), true);

    // 3. test-host mountPlugin (object & {files, entryKey}, desktop + remote-web) and mountPluginDir error paths
    const desktopHost = createTestHost({ surface: 'desktop' });
    const mountedObj = await desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.obj' }), {
      'helper.js': 'exports.msg = "hello-obj";',
      'index.js': 'const h = require("./helper"); module.exports = (ctx) => { ctx.events.emit("obj:ready", { msg: h.msg }); };',
    });
    assert.equal(mountedObj.ok, true);

    const remoteHost = createTestHost({ surface: 'remote-web' });
    const mountedRemote = await remoteHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.remobj' }), {
      entryKey: 'main.js',
      files: {
        'main.js': 'module.exports = (ctx) => { ctx.events.emit("rem:ready", { ok: true }); };',
      },
    });
    assert.equal(mountedRemote.ok, true);

    // Execution throw propagates cleanly
    await assert.rejects(
      () =>
        desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.boom' }), {
          'index.js': 'module.exports = () => { throw new Error("mount-boom"); };',
        }),
      /mount-boom/
    );

    // mountPluginDir: explicit manifest path, missing manifest, ambiguous manifest, invalid manifest
    const packedDist = path.join(projDir, 'dist');
    const dirMounted = await desktopHost.mountPluginDir(packedDist, { manifest: 'addon-manifest.json' });
    assert.equal(dirMounted.ok, true);
    assert.equal(dirMounted.rendererBundleSha256, esmPackRes.rendererBundleSha256);

    const emptyDir = path.join(tmpDir, 'empty-dir');
    fs.mkdirSync(emptyDir, { recursive: true });
    await assert.rejects(() => desktopHost.mountPluginDir(emptyDir), /ERR_MANIFEST_FILE_NOT_FOUND/);

    const ambigDir = path.join(tmpDir, 'ambig-dir');
    fs.mkdirSync(ambigDir, { recursive: true });
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.json'), JSON.stringify(createV4Manifest()), 'utf8');
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.v4.json'), JSON.stringify(createV4Manifest()), 'utf8');
    await assert.rejects(() => desktopHost.mountPluginDir(ambigDir), /ERR_AMBIGUOUS_MANIFEST/);

    const badManDir = path.join(tmpDir, 'bad-man-dir');
    fs.mkdirSync(badManDir, { recursive: true });
    fs.writeFileSync(path.join(badManDir, 'addon-manifest.json'), JSON.stringify({ schemaVersion: 3 }), 'utf8');
    await assert.rejects(() => desktopHost.mountPluginDir(badManDir), /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-14: analyzeModuleGraph catches cross-module array/global mutation, bound Promise settlers, class arrow/boundCalls, and coercion sinks', () => {
  // 1. Cross-module array index & >48 overflow slot mutation smuggles sink string
  const arrMutRes = analyzeModuleGraph(
    new Map([
      ['store.js', 'exports.list = ["safe"];'],
      ['mutator.js', 'const s = require("./store"); s.list[0] = "eval"; s.list[52] = "Function"; exports.done = true;'],
      ['index.js', 'const s = require("./store"); require("./mutator"); module.exports = () => globalThis[s.list[0]]("1+1");'],
    ]),
    'index.js'
  );
  assert.equal(arrMutRes.ok, false);

  const arrOverflowMutRes = analyzeModuleGraph(
    new Map([
      ['store.js', 'exports.list = ["safe"];'],
      ['mutator.js', 'const s = require("./store"); s.list[52] = "eval"; exports.done = true;'],
      ['index.js', 'const s = require("./store"); require("./mutator"); module.exports = () => globalThis[s.list[52]]("1+1");'],
    ]),
    'index.js'
  );
  assert.equal(arrOverflowMutRes.ok, false);

  // 2. Cross-module globalThis dynamic-key & overflow pollution fails closed
  const dynGlobalRes = analyzeModuleGraph(
    new Map([
      ['pollute.js', 'const k = Math.random() > 0.5 ? "a" : "b"; globalThis[k] = "eval"; exports.ok = 1;'],
      ['index.js', 'require("./pollute"); module.exports = () => globalThis[globalThis.a]("1");'],
    ]),
    'index.js'
  );
  assert.equal(dynGlobalRes.ok, false);

  const manyGlobalKeys = Array.from({ length: 40 }, (_, i) => `globalThis.k${i} = ${i === 38 ? '"eval"' : '"safe"'};`).join('\n');
  const overflowGlobalRes = analyzeModuleGraph(
    new Map([
      ['pollute.js', `${manyGlobalKeys}\nexports.ok = 1;`],
      ['index.js', 'require("./pollute"); module.exports = () => globalThis[globalThis.k38]("1");'],
    ]),
    'index.js'
  );
  assert.equal(overflowGlobalRes.ok, false);

  // 3. Bound Promise executor & bound settler forwarding helpers
  const boundExecRes = agAddonCli.scanUnsafeSinksAst(`
    function execHelper(prefix, resolve) { resolve(prefix + 'val'); }
    new Promise(execHelper.bind(null, 'e')).then((k) => globalThis[k]('1'));
  `);
  assert.equal(boundExecRes.ok, false);

  const boundForwardRes = agAddonCli.scanUnsafeSinksAst(`
    function fwd(prefix, res) { res(prefix + 'al'); }
    new Promise((resolve) => {
      const f = fwd.bind(null, 'ev');
      f(resolve);
    }).then((k) => globalThis[k]('1'));
  `);
  assert.equal(boundForwardRes.ok, false);

  // 4. Class pre-bound arrow & boundCalls property promotion
  const classArrowRes = agAddonCli.scanUnsafeSinksAst(`
    class Smuggler {
      k = 'innerHTML';
      make = ((val) => () => { document.body[this.k] = val; }).bind(null, '<b>x</b>');
      getKey = 'ev'.concat.bind('ev', 'al');
    }
    const inst = new Smuggler();
    inst.make()();
  `);
  assert.equal(classArrowRes.ok, false);

  // 5. Bound toString / valueOf coercion feeding dynamic global sink
  const boundCoerceRes = agAddonCli.scanUnsafeSinksAst(`
    function ret(v) { return v; }
    const trick = { toString: ret.bind(null, 'eval') };
    globalThis[trick + '']('1');
  `);
  assert.equal(boundCoerceRes.ok, false);

  // 6. Saturating boundCalls across multiple distinct tags forces FOLD_OVERFLOW fail-closed
  const manyBoundCalls = [
    'const s = "eval";',
    'let f = s.slice.bind(s, 0);',
    'if (Math.random() > 0.1) f = s.substring.bind(s, 0);',
    'if (Math.random() > 0.2) f = s.substr.bind(s, 0);',
    'if (Math.random() > 0.3) f = s.trim.bind(s);',
    'if (Math.random() > 0.4) f = s.trimStart.bind(s);',
    'if (Math.random() > 0.5) f = s.trimEnd.bind(s);',
    'if (Math.random() > 0.6) f = s.toLowerCase.bind(s);',
    'if (Math.random() > 0.7) f = s.toUpperCase.bind(s);',
    'if (Math.random() > 0.8) f = s.concat.bind(s, "");',
    'if (Math.random() > 0.9) f = s.repeat.bind(s, 1);',
    'globalThis[f()]("1");',
  ].join('\n');
  const boundCallOverflowRes = agAddonCli.scanUnsafeSinksAst(manyBoundCalls);
  assert.equal(boundCallOverflowRes.ok, false);

  // 7. Deep cyclic SCC relay propagates sink string across 20 hops and fails closed
  const cycMods = new Map();
  for (let i = 0; i < 20; i += 1) {
    const next = (i + 1) % 20;
    if (i === 19) {
      cycMods.set(`c${i}.js`, 'const n = require("./c0"); exports.v = n.seed ? "eval" : "safe";');
    } else if (i === 0) {
      cycMods.set(`c${i}.js`, 'const n = require("./c1"); exports.seed = "go"; exports.v = n.v;');
    } else {
      cycMods.set(`c${i}.js`, `const n = require("./c${next}"); exports.v = n.v;`);
    }
  }
  cycMods.set('index.js', 'const c0 = require("./c0"); module.exports = () => globalThis[c0.v]("1");');
  const cyclicGrowingRes = analyzeModuleGraph(cycMods, 'index.js');
  assert.equal(cyclicGrowingRes.ok, false);
});

test('TC-V600-15: verifyRemoteBundleAst validates Promise boot chains, top-level canonical wrappers, and console.warn guards', () => {
  const validReg = `function(defineJs, defineJson) {
    'use strict';
    defineJs("index.js", function(${REMOTE_PARAM_STR}) {
      'use strict';
      module.exports = function(ctx) { ctx.events.emit("ok", {}); };
    });
  }`;

  // 1. Canonical Promise.resolve(rt.bootRemoteWebHost()) variants (.then/.catch) + console.warn missing guard
  const warnThenCb = 'function(res) { if (res && res.ok === false && typeof console !== "undefined" && typeof console.warn === "function") { console.warn("[extenra]", res.reason || "boot failed"); } }';
  const warnCatchCb = 'function(err) { if (typeof console !== "undefined" && typeof console.warn === "function") { console.warn("[extenra]", err && err.message ? err.message : String(err)); } }';
  const promiseBootVariants = [
    `Promise.resolve(rt.bootRemoteWebHost()).then(${warnThenCb}).catch(${warnCatchCb});`,
    `Promise.resolve(rt.bootRemoteWebHost()).catch(${warnCatchCb});`,
    `Promise.resolve(rt.bootRemoteWebHost()).then(${warnThenCb});`,
  ];
  for (const bootStmt of promiseBootVariants) {
    const promiseBootSrc = `
      (function(d) {
        'use strict';
        const rt = typeof globalThis !== 'undefined' ? globalThis.__addonHostRemoteRuntime : null;
        if (!rt || typeof rt.registerAddon !== 'function') {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') { console.warn('[extenra] missing runtime'); }
          return;
        }
        rt.registerAddon(d);
        ${bootStmt}
      })({
        pluginMeta: { pluginId: "com.example.pboot" },
        entryKey: "index.js",
        registerModules: ${validReg}
      });
    `;
    const pBootRes = verifyRemoteBundleAst(promiseBootSrc);
    assert.equal(pBootRes.ok, true, `Expected Promise boot valid (${bootStmt}): ${JSON.stringify(pBootRes.violations)}`);
  }

  // 2. Top-level canonical wrapper without outer IIFE passes when strictly shaped
  const topLevelSrc = `
    'use strict';
    const d = {
      pluginMeta: { pluginId: "com.example.toplvl" },
      entryKey: "index.js",
      registerModules: ${validReg}
    };
    const rt = globalThis.__addonHostRemoteRuntime;
    if (!rt) { return; }
    rt.registerAddon(d);
  `;
  const topRes = verifyRemoteBundleAst(topLevelSrc);
  assert.equal(topRes.ok, true, `Expected top-level canonical wrapper valid: ${JSON.stringify(topRes.violations)}`);

  // 3. Disallowed Promise.then callback fails closed
  const badThenSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
      Promise.resolve().then(function() { globalThis.__bad = 1; });
    })({
      pluginMeta: { pluginId: "com.example.badthen" },
      entryKey: "index.js",
      registerModules: ${validReg}
    });
  `;
  const badThenRes = verifyRemoteBundleAst(badThenSrc);
  assert.equal(badThenRes.ok, false);
  assert.ok(badThenRes.violations.some((v) => v.includes('FORBIDDEN_BUNDLE_WRAPPER_STATEMENT')));
});

test('TC-V600-16: ag-addon --from-esm error branches, snapshot excludeDirs/JSON errors, and node-fs-port boundaries fail closed', () => {
  const tmpDir = makeTempDir('extenra-v6-edge-');
  try {
    // 1. node-fs-port non-existent path returns false cleanly
    const fsPort = createNodeFileSystemPort();
    const missingPath = path.join(tmpDir, 'does-not-exist');
    assert.equal(fsPort.existsSync(missingPath), false);
    assert.equal(fsPort.isFileSync(missingPath), false);
    assert.equal(fsPort.isDirectorySync(missingPath), false);
    assert.equal(fsPort.isSymbolicLinkSync(missingPath), false);

    // 2. renderer-bundle-snapshot: excludeDirs respected in both snapshot and statVector; malformed JSON fails closed
    const pluginDir = path.join(tmpDir, 'snap-ex');
    fs.mkdirSync(path.join(pluginDir, 'src', 'ignored-dir'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'src', 'ignored-dir', 'broken.json'), '{not-json', 'utf8');
    const exSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs', excludeDirs: ['ignored-dir'] };
    const snapEx = snapshotRendererBundleInMemory(pluginDir, exSpec);
    assert.equal(snapEx.fileCount, 1);
    const svEx = computeBundleStatVector(pluginDir, exSpec);
    assert.ok(svEx && typeof svEx.cacheKey === 'string');

    // Without excludeDirs, malformed JSON fails closed
    assert.throws(
      () => snapshotRendererBundleInMemory(pluginDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /JSON|Unexpected|Expected/
    );

    // 3. ag-addon --from-esm failures: missing esm dir, syntax error in esm, sink violation in esm
    const projDir = path.join(tmpDir, 'esm-err');
    fs.mkdirSync(path.join(projDir, 'esm-bad-syntax'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'esm-bad-sink'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'esm-bad-syntax', 'index.mjs'), 'export const = ;', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'esm-bad-sink', 'index.mjs'),
      'export default function() { document.body.innerHTML = "<b>x</b>"; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(projDir, 'addon-manifest.json'),
      JSON.stringify(createV4Manifest({ pluginId: 'com.example.esmerr' }), null, 2),
      'utf8'
    );

    const missingEsmRes = agAddonCli.runSdkCli(['build', '--from-esm', 'no-such-esm', projDir]);
    assert.equal(missingEsmRes.ok, false);

    const badSyntaxRes = agAddonCli.runSdkCli(['build', '--from-esm', 'esm-bad-syntax', projDir]);
    assert.equal(badSyntaxRes.ok, false);
    assert.equal(badSyntaxRes.reason, 'ERR_SDK_ESM_UNSUPPORTED_SYNTAX');

    const badSinkRes = agAddonCli.runSdkCli(['build', '--from-esm', 'esm-bad-sink', projDir]);
    assert.equal(badSinkRes.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-17: stubbed cross-OS FS invariants enforce case collision, non-regular entries, TOCTOU inode swap, manifest realpath guards, and atomic dist rollback', () => {
  const tmpDir = makeTempDir('extenra-v6-stubfs-');
  const origReaddir = fs.readdirSync;
  const origLstat = fs.lstatSync;
  const origRename = fs.renameSync;
  try {
    const pluginDir = path.join(tmpDir, 'p1');
    const srcDir = path.join(pluginDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const realSrc = fs.realpathSync(srcDir);
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

    // 1. Simulated POSIX case collision (INDEX.js & index.js) fails closed in both snapshot and statVector
    const realIndexPath = fs.realpathSync(path.join(srcDir, 'index.js'));
    const origRealpath = fs.realpathSync;
    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realSrc.toLowerCase()) {
        return [
          { name: 'index.js', isSymbolicLink: () => false },
          { name: 'INDEX.js', isSymbolicLink: () => false },
        ];
      }
      return origReaddir.call(fs, dir, opts);
    };
    fs.lstatSync = (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.js') return origLstat.call(fs, realIndexPath, opts);
      return origLstat.call(fs, p, opts);
    };
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.js') return realIndexPath;
      return origRealpath.call(fs, p, opts);
    };
    try {
      assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_RENDERER_BUNDLE_CASE_COLLISION/);
      assert.equal(computeBundleStatVector(pluginDir, spec), null);
    } finally {
      fs.lstatSync = origLstat;
      fs.realpathSync = origRealpath;
    }

    // 2. Simulated unsafe segment name (trailing dot) fails closed in both snapshot and statVector
    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realSrc.toLowerCase()) {
        return [{ name: 'bad.', isSymbolicLink: () => false }];
      }
      return origReaddir.call(fs, dir, opts);
    };
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.equal(computeBundleStatVector(pluginDir, spec), null);

    // 3. Simulated EACCES readdirSync failure makes computeBundleStatVector return null
    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realSrc.toLowerCase()) {
        const err = new Error('EACCES');
        err.code = 'EACCES';
        throw err;
      }
      return origReaddir.call(fs, dir, opts);
    };
    assert.equal(computeBundleStatVector(pluginDir, spec), null);
    fs.readdirSync = origReaddir;

    // 4. Simulated non-regular FIFO/socket entry fails closed in both snapshot and statVector
    const realIndex = fs.realpathSync(path.join(srcDir, 'index.js'));
    fs.lstatSync = (p, opts) => {
      if (path.resolve(String(p)).toLowerCase() === realIndex.toLowerCase()) {
        return {
          dev: 1n,
          ino: 99n,
          nlink: 1n,
          size: 0n,
          mtimeNs: 1n,
          ctimeNs: 1n,
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
        };
      }
      return origLstat.call(fs, p, opts);
    };
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    assert.equal(computeBundleStatVector(pluginDir, spec), null);

    // 5. Simulated TOCTOU inode swap between initial lstat and verifyEntryConfinement lstat fails closed
    let idxStatCalls = 0;
    fs.lstatSync = (p, opts) => {
      const st = origLstat.call(fs, p, opts);
      if (path.resolve(String(p)).toLowerCase() === realIndex.toLowerCase()) {
        idxStatCalls += 1;
        if (idxStatCalls >= 2) {
          return {
            ...st,
            dev: st.dev,
            ino: (typeof st.ino === 'bigint' ? st.ino + 777n : st.ino + 777),
            nlink: st.nlink,
            size: st.size,
            isSymbolicLink: () => false,
            isDirectory: () => false,
            isFile: () => true,
          };
        }
      }
      return st;
    };
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.lstatSync = origLstat;

    // 6. manifest-validator fsPort DI stubs: realpath failure, entry escape, data overlap, mainHook overlap
    const basePort = createNodeFileSystemPort();
    const pluginsRoot = path.join(tmpDir, 'mv-plugins');
    const mvPlug = path.join(pluginsRoot, 'com.example.boundary');
    fs.mkdirSync(path.join(mvPlug, 'src'), { recursive: true });
    fs.mkdirSync(path.join(mvPlug, 'main'), { recursive: true });
    fs.writeFileSync(path.join(mvPlug, 'src', 'index.js'), 'module.exports = () => {};', 'utf8');
    fs.writeFileSync(path.join(mvPlug, 'main', 'hook.js'), 'module.exports = () => {};', 'utf8');

    const realpathFailPort = Object.freeze({
      ...basePort,
      realpathSync: () => {
        throw new Error('EACCES');
      },
    });
    const rpFailRes = validateAddonManifest(createV4Manifest(), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: realpathFailPort,
    });
    assert.equal(rpFailRes.ok, false);
    assert.equal(rpFailRes.reason, 'ERR_ENTRY_REALPATH_FAILED');

    const entryEscapePort = Object.freeze({
      ...basePort,
      realpathSync: (p) => {
        if (String(p).endsWith('index.js')) return path.join(tmpDir, 'escaped-entry.js');
        return basePort.realpathSync(p);
      },
    });
    const entryEscRes = validateAddonManifest(createV4Manifest(), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: entryEscapePort,
    });
    assert.equal(entryEscRes.ok, false);
    assert.equal(entryEscRes.reason, 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE');

    const dataOverlapPort = Object.freeze({
      ...basePort,
      realpathSync: (p) => {
        if (path.resolve(String(p)).toLowerCase() === path.resolve(mvPlug, 'src').toLowerCase()) {
          return path.join(basePort.realpathSync(mvPlug), 'data');
        }
        return basePort.realpathSync(p);
      },
    });
    const dataOvRes = validateAddonManifest(createV4Manifest(), {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: dataOverlapPort,
    });
    assert.equal(dataOvRes.ok, false);
    assert.equal(dataOvRes.reason, 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');

    const mhOverlapPort = Object.freeze({
      ...basePort,
      realpathSync: (p) => {
        if (String(p).endsWith('hook.js')) {
          return path.join(basePort.realpathSync(path.join(mvPlug, 'src')), 'hook.js');
        }
        return basePort.realpathSync(p);
      },
    });
    const mhOvRes = validateAddonManifest(
      createV4Manifest({
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: {
          rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
          mainHookScript: 'main/hook.js',
        },
      }),
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: mhOverlapPort }
    );
    assert.equal(mhOvRes.ok, false);
    assert.equal(mhOvRes.reason, 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');

    // 7. ag-addon swap rollback restores existing dist/ when second rename fails, and rejects non-regular entry in dist/
    const swapProj = path.join(tmpDir, 'swap-proj');
    fs.mkdirSync(path.join(swapProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(swapProj, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(swapProj, 'addon-manifest.json'), JSON.stringify(createV4Manifest(), null, 2), 'utf8');
    assert.equal(agAddonCli.cmdBuildOrPack(swapProj, 'build').ok, true);
    const prevDistContent = fs.readFileSync(path.join(swapProj, 'dist', 'src', 'index.js'), 'utf8');

    let renameCount = 0;
    fs.renameSync = (from, to) => {
      renameCount += 1;
      if (renameCount === 2) {
        const err = new Error('EXDEV simulated swap failure');
        err.code = 'EXDEV';
        throw err;
      }
      return origRename.call(fs, from, to);
    };
    const failedSwap = agAddonCli.cmdBuildOrPack(swapProj, 'build');
    fs.renameSync = origRename;
    assert.equal(failedSwap.ok, false);
    assert.equal(fs.readFileSync(path.join(swapProj, 'dist', 'src', 'index.js'), 'utf8'), prevDistContent);

    const distIdx = fs.realpathSync(path.join(swapProj, 'dist', 'src', 'index.js'));
    fs.lstatSync = (p, opts) => {
      if (path.resolve(String(p)).toLowerCase() === distIdx.toLowerCase()) {
        return {
          nlink: 1n,
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
        };
      }
      return origLstat.call(fs, p, opts);
    };
    const nonRegDist = agAddonCli.cmdBuildOrPack(swapProj, 'build');
    fs.lstatSync = origLstat;
    assert.equal(nonRegDist.ok, false);
    assert.ok(nonRegDist.errors.some((e) => /non-regular/i.test(e)));
  } finally {
    fs.readdirSync = origReaddir;
    fs.lstatSync = origLstat;
    fs.renameSync = origRename;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-18: manifest-normalizer excludeDirs dedupe, remote-bootstrap entryKey guards, test-host mainHook-only guard, and ESM import/re-export forms', async () => {
  const tmpDir = makeTempDir('extenra-v6-misc-');
  try {
    // 1. manifest-normalizer deduplicates excludeDirs case-insensitively and ignores blanks
    const norm = normalizeManifest(
      createV4Manifest({
        entry: {
          rendererBundle: {
            rootDir: './src/',
            entryFile: './index.js',
            format: 'cjs',
            excludeDirs: ['Tests', 'tests', '', 'Fixtures/Sub'],
          },
        },
      })
    );
    assert.deepEqual(norm.entry.rendererBundle.excludeDirs, ['Tests', 'Fixtures/Sub']);

    // 2. remote-bootstrap registerAddon rejects malformed entryKeys, non-v4 schemaVersion, and legacy run
    const fakeWin = {};
    for (const badKey of ['', 'x'.repeat(513), '/abs.js', 'C:drive.js', 'a\x01.js', 'a\\b.js', '../esc.js', 'cfg.json']) {
      const res = registerAddon(
        {
          pluginMeta: { schemaVersion: 4, pluginId: 'com.ex.rb' },
          entryKey: badKey,
          registerModules: () => {},
        },
        fakeWin
      );
      assert.equal(res.ok, false, `Expected entryKey rejection for ${JSON.stringify(badKey)}`);
    }
    const v3Reg = registerAddon({ pluginMeta: { schemaVersion: 3, pluginId: 'com.ex.v3' }, entryKey: 'index.js', registerModules: () => {} }, fakeWin);
    assert.equal(v3Reg.ok, false);
    const legacyRunReg = registerAddon(
      { pluginMeta: { schemaVersion: 4, pluginId: 'com.ex.leg' }, entryKey: 'index.js', run: () => {}, registerModules: () => {} },
      fakeWin
    );
    assert.equal(legacyRunReg.ok, false);

    // 3. test-host mountPluginDir rejects mainHook-only manifest lacking rendererBundle
    const mhDir = path.join(tmpDir, 'mh-only');
    fs.mkdirSync(path.join(mhDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(mhDir, 'main', 'hook.js'), 'module.exports = () => {};', 'utf8');
    fs.writeFileSync(
      path.join(mhDir, 'addon-manifest.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'com.example.mhonly',
        displayName: 'MH Only',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'main/hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    const host = createTestHost({ surface: 'desktop' });
    await assert.rejects(() => host.mountPluginDir(mhDir), /ERR_MISSING_RENDERER_ENTRY/);

    // 4. esm-cjs-transpiler: side-effect import, JSON default import, namespace import, and re-export
    const esmDir = path.join(tmpDir, 'esm-rich');
    const cjsOut = path.join(tmpDir, 'cjs-rich');
    fs.mkdirSync(esmDir, { recursive: true });
    fs.writeFileSync(path.join(esmDir, 'side.mjs'), 'export const s = 1;\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'cfg.json'), '{"ver":6}\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'ns.mjs'), 'export const A = "a";\nexport const B = "b";\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'reexp.mjs'), 'export { A as RENAMED } from "./ns.mjs";\n', 'utf8');
    fs.writeFileSync(
      path.join(esmDir, 'index.mjs'),
      'import "./side.mjs";\nimport cfg from "./cfg.json";\nimport * as ns from "./ns.mjs";\nimport { RENAMED } from "./reexp.mjs";\nexport default function setup(ctx) { ctx.events.emit("ok", { v: cfg.ver, a: ns.A, r: RENAMED }); }\n',
      'utf8'
    );
    const tr = transpileEsmTreeToCjsDir(esmDir, cjsOut, { acorn });
    assert.ok(tr && fs.existsSync(path.join(cjsOut, 'index.js')));
    assert.ok(fs.existsSync(path.join(cjsOut, 'cfg.json')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-19: js-sink-analyzer catches bound map/reduce/filter callbacks, lexical module-this arrows, and multi-branch boundCall/boundFn merges', () => {
  // 1. Bound callbacks passed to Array.prototype.map, reduce, reduceRight, and filter (including truthy-identifier filter)
  const boundMapRes = agAddonCli.scanUnsafeSinksAst(`
    function prefix(p, s) { return p + s; }
    const k = ['val'].map(prefix.bind(null, 'e'))[0];
    globalThis[k]('1');
  `);
  assert.equal(boundMapRes.ok, false);

  const boundReduceRes = agAddonCli.scanUnsafeSinksAst(`
    function joinWith(sep, acc, cur) { return acc + sep + cur; }
    const k = ['e', 'v', 'a', 'l'].reduce(joinWith.bind(null, ''), '');
    globalThis[k]('1');
  `);
  assert.equal(boundReduceRes.ok, false);

  const boundFilterRes = agAddonCli.scanUnsafeSinksAst(`
    const keepTruthy = (x) => x;
    const picked = ['', 'eval'].filter(keepTruthy)[0];
    globalThis[picked]('1');
  `);
  assert.equal(boundFilterRes.ok, false);

  // 2. Module top-level arrow capturing lexical module `this` (exports) across modules
  const modLexThisRes = analyzeModuleGraph(
    new Map([
      ['a.js', 'exports.k = "eval"; exports.get = () => this.k;'],
      ['index.js', 'const a = require("./a"); module.exports = () => globalThis[a.get()]("1");'],
    ]),
    'index.js'
  );
  assert.equal(modLexThisRes.ok, false);

  // 3. Multi-branch boundCall & boundFn merges (0-arg with different thisArg, 3+ same-tag/same-fn joins)
  const multiBoundCallMerge = agAddonCli.scanUnsafeSinksAst(`
    const s1 = '  safe  ';
    const s2 = '  eval  ';
    let fn0 = s1.trim.bind(s1);
    if (Math.random() > 0.5) fn0 = s2.trim.bind(s2);
    globalThis[fn0()]('1');
  `);
  assert.equal(multiBoundCallMerge.ok, false);

  const sameTagThreeArgs = agAddonCli.scanUnsafeSinksAst(`
    const base = 'e';
    let f = base.concat.bind(base, 'x');
    if (Math.random() > 0.2) f = base.concat.bind(base, 'y');
    if (Math.random() > 0.4) f = base.concat.bind(base, 'val');
    if (Math.random() > 0.6) f = base.concat.bind(base, 'z');
    globalThis[f()]('1');
  `);
  assert.equal(sameTagThreeArgs.ok, false);

  const multiBoundFnZeroArg = agAddonCli.scanUnsafeSinksAst(`
    function readK() { return this.k; }
    const o1 = { k: 'safe' };
    const o2 = { k: 'eval' };
    let g = readK.bind(o1);
    if (Math.random() > 0.5) g = readK.bind(o2);
    globalThis[g()]('1');
  `);
  assert.equal(multiBoundFnZeroArg.ok, false);

  const multiBoundFnSameFnThreeArgs = agAddonCli.scanUnsafeSinksAst(`
    function pick(a, b) { return a + b; }
    let g = pick.bind(null, 'a', 'b');
    if (Math.random() > 0.2) g = pick.bind(null, 'c', 'd');
    if (Math.random() > 0.4) g = pick.bind(null, 'ev', 'al');
    if (Math.random() > 0.6) g = pick.bind(null, 'e', 'f');
    globalThis[g()]('1');
  `);
  assert.equal(multiBoundFnSameFnThreeArgs.ok, false);

  // 4. Object overflow (>64 keys) lookupDirectObjProp merges objOverflow into existing key and blocks sink
  const objOverflowLookup = [
    'const bag = { target: "safe" };',
    ...Array.from({ length: 70 }, (_, i) => `bag.k${i} = ${i === 68 ? '"eval"' : '"ok"'};`),
    'globalThis[bag.target]("1");',
  ].join('\n');
  const objOvRes = agAddonCli.scanUnsafeSinksAst(objOverflowLookup);
  assert.equal(objOvRes.ok, false);
});

test('TC-V600-20: ag-addon malformed/array/invalid-schema manifests and esm-cjs-transpiler forbidden syntax & stubbed unsafe filenames fail closed', () => {
  const tmpDir = makeTempDir('extenra-v6-cli2-');
  const origReaddir = fs.readdirSync;
  try {
    // 1. ag-addon cmdBuildOrPack rejects malformed JSON, array JSON, and schema-invalid --from-esm manifests
    const badJsonDir = path.join(tmpDir, 'bad-json');
    fs.mkdirSync(badJsonDir, { recursive: true });
    fs.writeFileSync(path.join(badJsonDir, 'addon-manifest.json'), '{broken', 'utf8');
    const badJsonRes = agAddonCli.cmdBuildOrPack(badJsonDir, 'build');
    assert.equal(badJsonRes.ok, false);
    assert.ok(badJsonRes.errors.some((e) => /Invalid JSON/i.test(e)));

    const arrJsonDir = path.join(tmpDir, 'arr-json');
    fs.mkdirSync(arrJsonDir, { recursive: true });
    fs.writeFileSync(path.join(arrJsonDir, 'addon-manifest.json'), '[]', 'utf8');
    const arrJsonRes = agAddonCli.cmdBuildOrPack(arrJsonDir, 'build');
    assert.equal(arrJsonRes.ok, false);
    assert.ok(arrJsonRes.errors.some((e) => /must be an object/i.test(e)));

    const badEsmSchemaDir = path.join(tmpDir, 'bad-esm-schema');
    fs.mkdirSync(path.join(badEsmSchemaDir, 'esm'), { recursive: true });
    fs.writeFileSync(path.join(badEsmSchemaDir, 'esm', 'index.mjs'), 'export default function() {}\n', 'utf8');
    fs.writeFileSync(
      path.join(badEsmSchemaDir, 'addon-manifest.json'),
      JSON.stringify({ schemaVersion: 3, pluginId: 'bad id!' }),
      'utf8'
    );
    const badEsmSchemaRes = agAddonCli.cmdBuildOrPack(badEsmSchemaDir, 'build', { fromEsm: 'esm' });
    assert.equal(badEsmSchemaRes.ok, false);

    // 2. esm-cjs-transpiler rejects unsupported syntax: dynamic import(), import.meta, top-level await, export * from, non-default JSON import
    const filesMap = new Map([
      ['b.mjs', 'export const x = 1;'],
      ['data.json', '{"k":1}'],
    ]);
    for (const badSrc of [
      'import("./b.mjs");',
      'const u = import.meta.url; void u;',
      'await Promise.resolve(1);',
      'export * from "./b.mjs";',
      'import { k } from "./data.json"; void k;',
      'export var a = 1;',
      'export let a = 1;',
    ]) {
      assert.throws(() => transpileSingleEsmModule(badSrc, 'index.mjs', filesMap, acorn));
    }

    // 3. esm-cjs-transpiler stubbed readdirSync rejects Windows reserved names and POSIX case collisions
    const stubEsmDir = path.join(tmpDir, 'stub-esm');
    const stubOutDir = path.join(tmpDir, 'stub-out');
    fs.mkdirSync(stubEsmDir, { recursive: true });
    fs.writeFileSync(path.join(stubEsmDir, 'index.mjs'), 'export default function() {}\n', 'utf8');
    const realStubEsm = fs.realpathSync(stubEsmDir);

    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realStubEsm.toLowerCase()) {
        return [{ name: 'CON.mjs', isSymbolicLink: () => false }];
      }
      return origReaddir.call(fs, dir, opts);
    };
    assert.throws(() => transpileEsmTreeToCjsDir(stubEsmDir, stubOutDir, { acorn }), /unsafe-entry-name/);

    const realStubIndex = fs.realpathSync(path.join(stubEsmDir, 'index.mjs'));
    const origLstatEsm = fs.lstatSync;
    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realStubEsm.toLowerCase()) {
        return [
          { name: 'index.mjs', isSymbolicLink: () => false },
          { name: 'INDEX.mjs', isSymbolicLink: () => false },
        ];
      }
      return origReaddir.call(fs, dir, opts);
    };
    fs.lstatSync = (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.mjs') return origLstatEsm.call(fs, realStubIndex, opts);
      return origLstatEsm.call(fs, p, opts);
    };
    try {
      assert.throws(() => transpileEsmTreeToCjsDir(stubEsmDir, stubOutDir, { acorn }), /case-collision/);
    } finally {
      fs.lstatSync = origLstatEsm;
      fs.readdirSync = origReaddir;
    }
  } finally {
    fs.readdirSync = origReaddir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-21: js-sink-analyzer enforces unconverged 40-module SCC widening, ctor defineProperty bound getter, dynamic export-origin overflow, and boundFn/boundCall saturation', () => {
  // 1. 40-module reverse-relay cycle exceeds MAX_BUNDLE_FP_ROUNDS (6x6=36) and triggers bundleUnconverged widening fail-closed
  const bigRing = new Map();
  for (let i = 0; i < 40; i += 1) {
    const next = (i + 1) % 40;
    if (i === 39) {
      bigRing.set(`c${i}.js`, 'const n = require("./c0"); exports.v = n.seed ? "eval" : "safe";');
    } else if (i === 0) {
      bigRing.set(`c${i}.js`, 'const n = require("./c1"); exports.seed = "go"; exports.v = n.v;');
    } else {
      bigRing.set(`c${i}.js`, `const n = require("./c${next}"); exports.v = n.v;`);
    }
  }
  bigRing.set('index.js', 'const c0 = require("./c0"); module.exports = () => globalThis[c0.v]("1");');
  const ringRes = analyzeModuleGraph(bigRing, 'index.js');
  assert.equal(ringRes.ok, false);

  // 2. Constructor Object.defineProperty(this, key, { get: fn.bind(...) }) catches bound getter sink
  const ctorBoundGetter = agAddonCli.scanUnsafeSinksAst(`
    function retVal(v) { return v; }
    class Hidden {
      constructor() {
        Object.defineProperty(this, 'sink', { get: retVal.bind(null, 'eval') });
      }
    }
    const h = new Hidden();
    globalThis[h.sink]('1');
  `);
  assert.equal(ctorBoundGetter.ok, false);

  // 3. Cross-module dynamic property traversal on exported object widens export origin to FOLD_OVERFLOW
  const dynOriginRes = analyzeModuleGraph(
    new Map([
      ['store.js', 'exports.box = { inner: "safe" }; exports.arr = ["ok"];'],
      ['mut.js', 'const s = require("./store"); const k = Math.random() > 0.5 ? "box" : "other"; const sub = s[k]; sub.inner = "eval"; const a = s.arr; a[0] = "eval"; a[55] = "Function"; exports.done = 1;'],
      ['index.js', 'const s = require("./store"); require("./mut"); module.exports = () => globalThis[s.box.inner]("1");'],
    ]),
    'index.js'
  );
  assert.equal(dynOriginRes.ok, false);

  // 4. Cross-module globalThis >64 keys (objOverflow) + dynamic computed key (HAS_DYNAMIC_KEY) fails closed
  const bigGlobalLines = [
    ...Array.from({ length: 68 }, (_, i) => `globalThis.gk${i} = ${i === 66 ? '"eval"' : '"ok"'};`),
    'const dk = globalThis.__unknown || "x";',
    'globalThis[dk] = "eval";',
    'exports.ok = 1;',
  ].join('\n');
  const bigGlobalRes = analyzeModuleGraph(
    new Map([
      ['g.js', bigGlobalLines],
      ['index.js', 'require("./g"); module.exports = () => globalThis[globalThis.gk66]("1");'],
    ]),
    'index.js'
  );
  assert.equal(bigGlobalRes.ok, false);

  // 5. Bound predicate passed to Array.prototype.filter propagates sink element
  const boundFilterPred = agAddonCli.scanUnsafeSinksAst(`
    function eqTarget(target, item) { return item === target; }
    const kept = ['safe', 'eval'].filter(eqTarget.bind(null, 'eval'));
    globalThis[kept[0]]('1');
  `);
  assert.equal(boundFilterPred.ok, false);

  // 6. Saturating >MAX_FN_NODES (14 distinct bound functions) triggers mergeSingleBoundFn overflow fail-closed
  const fnDecls = Array.from({ length: 14 }, (_, i) => `function f${i}(v) { return v; }`).join('\n');
  const fnBranches = Array.from(
    { length: 14 },
    (_, i) => `if (Math.random() > ${(i * 0.05).toFixed(2)}) h = f${i}.bind(null, ${i === 13 ? '"eval"' : `"k${i}"`});`
  ).join('\n');
  const satBoundFnRes = agAddonCli.scanUnsafeSinksAst(`${fnDecls}\nlet h = f0.bind(null, "k0");\n${fnBranches}\nglobalThis[h()]("1");`);
  assert.equal(satBoundFnRes.ok, false);
});

test('TC-V600-22: js-sink-analyzer exercises boundCall/boundFn same-args/cyclic/saturation merges, overflow coercion/reduce/filter, and outerProgramAst widening', () => {
  // 1. Same-args different-thisArg boundCall & boundFn merges + cyclic self-bound object
  const sameArgsBoundCall = agAddonCli.scanUnsafeSinksAst(`
    const s1 = 'safe';
    const s2 = 'eval';
    const b1 = s1.slice.bind(s1, 0);
    const b2 = s2.slice.bind(s2, 0);
    let b = b1;
    if (Math.random() > 0.5) b = b2;
    globalThis[b()]('1');
  `);
  assert.equal(sameArgsBoundCall.ok, false);

  const sameArgsBoundFn = agAddonCli.scanUnsafeSinksAst(`
    function getPref(suffix) { return this.p + suffix; }
    const o1 = { p: 'sa' };
    const o2 = { p: 'ev' };
    const g1 = getPref.bind(o1, 'al');
    const g2 = getPref.bind(o2, 'al');
    let g = g1;
    if (Math.random() > 0.5) g = g2;
    globalThis[g()]('1');
  `);
  assert.equal(sameArgsBoundFn.ok, false);

  const cyclicBoundObj = agAddonCli.scanUnsafeSinksAst(`
    function readSelf() { return this.k; }
    const o1 = { k: 'safe' };
    const o2 = { k: 'eval' };
    o1.fn = readSelf.bind(o1);
    o2.fn = readSelf.bind(o2);
    let cur = o1;
    if (Math.random() > 0.5) cur = o2;
    globalThis[cur.fn()]('1');
  `);
  assert.equal(cyclicBoundObj.ok, false);

  // 2. Saturating >MAX_BOUND_CALLS (26 distinct tags/arities) triggers mergeSingleBoundCall overflow fail-closed
  const bcBranches = [
    'const s = "eval";',
    'let f = s.slice.bind(s, 0);',
    ...Array.from({ length: 13 }, (_, i) => `if (Math.random() > 0.1) f = s.concat.bind(s, ${Array(i + 1).fill('""').join(',')});`),
    ...Array.from({ length: 13 }, (_, i) => `if (Math.random() > 0.2) f = s.padEnd.bind(s, ${4 + i}, "");`),
    'globalThis[f()]("1");',
  ].join('\n');
  assert.equal(agAddonCli.scanUnsafeSinksAst(bcBranches).ok, false);

  // 3. Overflow callback feeding toString coercion, Array.prototype.reduce, and Array.prototype.filter fails closed
  const ovDecls = Array.from({ length: 14 }, (_, i) => `function c${i}(a, b) { return a || b || "ok"; }`).join('\n');
  const ovPick = Array.from({ length: 14 }, (_, i) => `if (Math.random() > 0.1) cb = c${i}.bind(null, "k${i}");`).join('\n');
  const ovCoerce = `${ovDecls}\nlet cb = c0.bind(null, "k0");\n${ovPick}\nconst t = { toString: cb };\nglobalThis[t + ""]("1");`;
  assert.equal(agAddonCli.scanUnsafeSinksAst(ovCoerce).ok, false);

  const ovReduce = `${ovDecls}\nlet cb = c0.bind(null, "k0");\n${ovPick}\nconst r = ["a", "b"].reduce(cb, "x");\nglobalThis[r]("1");`;
  assert.equal(agAddonCli.scanUnsafeSinksAst(ovReduce).ok, false);

  const ovFilter = `${ovDecls}\nlet cb = c0.bind(null, "k0");\n${ovPick}\nconst kept = ["safe", "eval"].filter(cb);\nglobalThis[kept[0]]("1");`;
  assert.equal(agAddonCli.scanUnsafeSinksAst(ovFilter).ok, false);

  // 4. outerProgramAst + 40-module unconverged ring exercises outerBuilder widening & propagation
  const outerAst = acorn.parse('const outerSafe = "ok";', { ecmaVersion: 'latest', sourceType: 'script' });
  const ring = new Map();
  for (let i = 0; i < 40; i += 1) {
    const next = (i + 1) % 40;
    if (i === 39) ring.set(`c${i}.js`, 'const n = require("./c0"); exports.v = n.seed ? "eval" : "safe";');
    else if (i === 0) ring.set(`c${i}.js`, 'const n = require("./c1"); exports.seed = "go"; exports.v = n.v;');
    else ring.set(`c${i}.js`, `const n = require("./c${next}"); exports.v = n.v;`);
  }
  ring.set('index.js', 'const c0 = require("./c0"); module.exports = () => globalThis[c0.v]("1");');
  const outerRingRes = analyzeModuleGraph(ring, 'index.js', { outerProgramAst: outerAst });
  assert.equal(outerRingRes.ok, false);

  // 5. Malformed custom Acorn parser returning broken wrapper AST fails closed with wrapper-ast-invariant-failed
  const brokenAcornRes = analyzeModuleGraph(new Map([['index.js', 'module.exports = () => {};']]), 'index.js', {
    acorn: { parse: () => ({ type: 'Program', body: [] }) },
  });
  assert.equal(brokenAcornRes.ok, false);
  assert.ok(brokenAcornRes.violations.some((v) => v.includes('wrapper-ast-invariant-failed')));
});

test('TC-V600-23: ag-addon oversized dist guard & --from-esm edges, snapshot unsafe roots/ino=0 fallback, and ESM class/scope/mutation guards', () => {
  const tmpDir = makeTempDir('extenra-v6-final-');
  const origReaddir = fs.readdirSync;
  const origLstat = fs.lstatSync;
  try {
    // 1. ag-addon assertSafeExistingDistTree rejects >4096 entries in existing dist/
    const projDir = path.join(tmpDir, 'oversize-proj');
    fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          entry: { rendererBundle: { rootDir: './src///', entryFile: 'index.js', format: 'cjs' } },
        }),
        null,
        2
      ),
      'utf8'
    );
    const firstBuild = agAddonCli.cmdBuildOrPack(projDir, 'build');
    assert.equal(firstBuild.ok, true, `Expected trailing-slash rootDir build ok: ${JSON.stringify(firstBuild.errors)}`);

    const realDist = fs.realpathSync(path.join(projDir, 'dist'));
    const fake4097 = Array.from({ length: 4097 }, (_, i) => `f${i}.js`);
    fs.readdirSync = (dir, opts) => {
      if (path.resolve(String(dir)).toLowerCase() === realDist.toLowerCase()) return fake4097;
      return origReaddir.call(fs, dir, opts);
    };
    fs.lstatSync = (p, opts) => {
      if (/^f\d+\.js$/.test(path.basename(String(p)))) {
        return { nlink: 1n, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true };
      }
      return origLstat.call(fs, p, opts);
    };
    const oversizeRes = agAddonCli.cmdBuildOrPack(projDir, 'build');
    fs.readdirSync = origReaddir;
    fs.lstatSync = origLstat;
    assert.equal(oversizeRes.ok, false);
    assert.ok(oversizeRes.errors.some((e) => /oversized/i.test(e)));

    // 2. ag-addon --from-esm rejects missing mainHookScript and empty esm/ missing entryFile
    const esmProj = path.join(tmpDir, 'esm-missing');
    fs.mkdirSync(path.join(esmProj, 'esm'), { recursive: true });
    fs.writeFileSync(path.join(esmProj, 'esm', 'other.mjs'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(
      path.join(esmProj, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.example.esmmiss',
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          entry: {
            rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
            mainHookScript: 'main/missing-hook.js',
          },
        }),
        null,
        2
      ),
      'utf8'
    );
    assert.equal(agAddonCli.cmdBuildOrPack(esmProj, 'build', { fromEsm: 'esm' }).ok, false);

    fs.writeFileSync(
      path.join(esmProj, 'addon-manifest.json'),
      JSON.stringify(createV4Manifest({ pluginId: 'com.example.esmmiss2' }), null, 2),
      'utf8'
    );
    assert.equal(agAddonCli.cmdBuildOrPack(esmProj, 'build', { fromEsm: 'esm' }).ok, false);

    // 3. renderer-bundle-snapshot: unsafe pluginRootDir/format/rootDir, nested excludeDirs, and ino===0n cycle-key fallback
    assert.throws(() => snapshotRendererBundleInMemory('', { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotRendererBundleInMemory(projDir, { rootDir: 'src', entryFile: 'index.js', format: 'esm' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotRendererBundleInMemory(projDir, { rootDir: '/abs', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotRendererBundleInMemory(projDir, { rootDir: 'a\\b', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_UNSAFE_PATH/);

    const exPlug = path.join(tmpDir, 'ex-nested');
    fs.mkdirSync(path.join(exPlug, 'src', 'skip', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(exPlug, 'src', 'index.js'), 'module.exports = () => {};', 'utf8');
    fs.writeFileSync(path.join(exPlug, 'src', 'skip', 'deep', 'bad.json'), '{broken', 'utf8');
    const realExSrc = fs.realpathSync(path.join(exPlug, 'src'));
    fs.lstatSync = (p, opts) => {
      const st = origLstat.call(fs, p, opts);
      if (path.resolve(String(p)).toLowerCase() === realExSrc.toLowerCase()) {
        return {
          dev: st.dev,
          ino: 0n,
          nlink: st.nlink,
          size: st.size,
          mtimeNs: st.mtimeNs,
          ctimeNs: st.ctimeNs,
          isSymbolicLink: () => false,
          isDirectory: () => true,
          isFile: () => false,
        };
      }
      return st;
    };
    const snapIno0 = snapshotRendererBundleInMemory(exPlug, {
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: ['skip'],
    });
    fs.lstatSync = origLstat;
    assert.equal(snapIno0.fileCount, 1);

    // 4. esm-cjs-transpiler: class decl, block-scoped fn/class/catch/for shadowing, class field `this`, top-level `this` & Update/ForOf export mutation rejections
    const richClassSrc = [
      'class Helper { val = this.init(); static { const s = 1; void s; } init() { return 1; } }',
      'function run(arr) {',
      '  { function inner() {} class InnerC {} void inner; void InnerC; }',
      '  for (let i = 0; i < arr.length; i += 1) { void i; }',
      '  for (const x of arr) { void x; }',
      '  try { return new Helper(); } catch (err) { return err; }',
      '}',
      'export { Helper, run };',
    ].join('\n');
    const richOut = transpileSingleEsmModule(richClassSrc, 'rich.mjs', new Map(), acorn);
    assert.match(richOut.cjsSource, /exports\.Helper = Helper;/);
    assert.match(richOut.cjsSource, /exports\.run = run;/);

    assert.throws(() => transpileSingleEsmModule('const x = this; export { x };', 't1.mjs', new Map(), acorn), /top-level-this-forbidden/);
    assert.throws(() => transpileSingleEsmModule('function f() {} f++; export { f };', 't2.mjs', new Map(), acorn), /mutated-export-binding/);
    assert.throws(() => transpileSingleEsmModule('function f() {} for (f of [1]) {} export { f };', 't3.mjs', new Map(), acorn), /mutated-export-binding/);
  } finally {
    fs.readdirSync = origReaddir;
    fs.lstatSync = origLstat;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-24: build-remote rejects missing snapshots, integrity mismatches, unresolved descriptors, and malformed guard/boot/outer AST shapes', () => {
  const tmpDir = makeTempDir('extenra-v6-br-');
  try {
    // 1. buildRemoteRuntimeBundleSource rejects packedAddon without bundleSnapshot
    assert.throws(
      () => buildRemoteRuntimeBundleSource({ packedAddons: [{ pluginMeta: { pluginId: 'com.ex.nosnap' } }] }),
      /ERR_PACKED_ADDON_BUNDLE_INVALID/
    );

    // 2. buildAddonUserscript rejects manifest integrity SHA-256 mismatch and missing rendererBundle
    const badShaPlug = path.join(tmpDir, 'bad-sha');
    fs.mkdirSync(path.join(badShaPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badShaPlug, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const badShaManPath = path.join(badShaPlug, 'addon-manifest.json');
    fs.writeFileSync(
      badShaManPath,
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.ex.badsha',
          integrity: { rendererBundleSha256: '0'.repeat(64) },
        }),
        null,
        2
      ),
      'utf8'
    );
    assert.throws(
      () =>
        buildAddonUserscript({
          manifestPath: badShaManPath,
          pluginDir: badShaPlug,
          targetDir: path.join(tmpDir, 'out1'),
          hostLibUrl: 'https://example.invalid/host.js',
          hostLibSha256: 'a'.repeat(64),
        }),
      /ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH/
    );

    const mhOnlyPlug = path.join(tmpDir, 'mh-only-remote');
    fs.mkdirSync(path.join(mhOnlyPlug, 'main'), { recursive: true });
    fs.writeFileSync(path.join(mhOnlyPlug, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    const mhManPath = path.join(mhOnlyPlug, 'addon-manifest.json');
    fs.writeFileSync(
      mhManPath,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'com.ex.mhrem',
        displayName: 'MH',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'main/hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    assert.throws(
      () =>
        buildAddonUserscript({
          manifestPath: mhManPath,
          pluginDir: mhOnlyPlug,
          targetDir: path.join(tmpDir, 'out2'),
          hostLibUrl: 'https://example.invalid/host.js',
          hostLibSha256: 'a'.repeat(64),
        }),
      /ERR_UNSUPPORTED_HOST_CAPABILITY/
    );

    // 3. verifyRemoteBundleAst negative guards: unresolved identifier arg, bad missing guard, bad typeof guard, bad rt ternary, bad warn args/callee, outer fn/class capture
    const validReg = `function(defineJs, defineJson) {
      'use strict';
      defineJs("index.js", function(${REMOTE_PARAM_STR}) {
        'use strict';
        module.exports = function() {};
      });
    }`;
    const validDesc = `{ pluginMeta: { pluginId: "com.ex.g" }, entryKey: "index.js", registerModules: ${validReg} }`;

    const badWrappers = [
      // Unresolved descriptor identifier
      `(function() { const rt = globalThis.__addonHostRemoteRuntime; rt.registerAddon(undeclaredDesc); })();`,
      // Missing guard with non-warn statement before return
      `(function(d) { const rt = globalThis.__addonHostRemoteRuntime; if (!rt) { void 0; return; } rt.registerAddon(d); })(${validDesc});`,
      // Invalid typeof guard property name
      `(function(d) { const rt = globalThis.__addonHostRemoteRuntime; if (!rt || typeof rt.notAllowed !== 'function') { return; } rt.registerAddon(d); })(${validDesc});`,
      // Invalid rt ternary alternate (not null)
      `(function(d) { const rt = typeof globalThis !== 'undefined' ? globalThis.__addonHostRemoteRuntime : {}; if (!rt) { return; } rt.registerAddon(d); })(${validDesc});`,
      // Invalid boot warn argument (raw param object instead of literal/reason/error)
      `(function(d) { const rt = globalThis.__addonHostRemoteRuntime; if (!rt) { return; } rt.registerAddon(d); Promise.resolve(rt.bootRemoteWebHost()).then(function(res) { if (typeof console !== 'undefined' && typeof console.warn === 'function') { console.warn(res); } }); })(${validDesc});`,
      // Invalid boot callback callee (console.log instead of console.warn)
      `(function(d) { const rt = globalThis.__addonHostRemoteRuntime; if (!rt) { return; } rt.registerAddon(d); Promise.resolve(rt.bootRemoteWebHost()).then(function(res) { if (typeof console !== 'undefined' && typeof console.warn === 'function') { console.log('[x]'); } }); })(${validDesc});`,
      // Invalid boot callback statement (variable declaration instead of call)
      `(function(d) { const rt = globalThis.__addonHostRemoteRuntime; if (!rt) { return; } rt.registerAddon(d); Promise.resolve(rt.bootRemoteWebHost()).then(function(res) { if (typeof console !== 'undefined' && typeof console.warn === 'function') { const k = 1; } }); })(${validDesc});`,
      // Outer FunctionDeclaration / ClassDeclaration lexical capture
      `(function(d) { function outerLeak() {} class OuterCls {} const rt = globalThis.__addonHostRemoteRuntime; if (!rt) { return; } rt.registerAddon(d); })({
        pluginMeta: { pluginId: "com.ex.leak" },
        entryKey: "index.js",
        registerModules: function(defineJs, defineJson) {
          defineJs("index.js", function(${REMOTE_PARAM_STR}) {
            module.exports = function() { return [outerLeak, OuterCls]; };
          });
        }
      });`,
    ];
    for (const src of badWrappers) {
      const res = verifyRemoteBundleAst(src);
      assert.equal(res.ok, false, `Expected AST rejection for wrapper: ${src.slice(0, 90)}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-25: renderer-bundle-snapshot enforces realpath confinement escape, mainHook realpath overlap, mid-read size growth, and statVector realpath errors', () => {
  const tmpDir = makeTempDir('extenra-v6-snap2-');
  const origRealpath = fs.realpathSync;
  const origRead = fs.readSync;
  try {
    const pluginDir = path.join(tmpDir, 'p2');
    fs.mkdirSync(path.join(pluginDir, 'src', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'src', 'sub', 'helper.js'), 'exports.x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const realIndex = origRealpath.call(fs, path.join(pluginDir, 'src', 'index.js'));
    const realSub = origRealpath.call(fs, path.join(pluginDir, 'src', 'sub'));
    const realHook = origRealpath.call(fs, path.join(pluginDir, 'main', 'hook.js'));

    // 1. mainHookScript resolving via realpath into rendererBundleRoot fails closed
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'hook.js') {
        return realIndex;
      }
      return origRealpath.call(fs, p, opts);
    };
    assert.throws(
      () => snapshotRendererBundleInMemory(pluginDir, spec, { mainHookScript: 'main/hook.js' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );
    fs.realpathSync = origRealpath;

    // 2. Entry realpath escaping bundle root fails closed
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'helper.js') {
        return realHook;
      }
      return origRealpath.call(fs, p, opts);
    };
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.realpathSync = origRealpath;

    // 3. computeBundleStatVector returns null when subdirectory realpathSync throws
    fs.realpathSync = (p, opts) => {
      if (path.resolve(String(p)).toLowerCase() === realSub.toLowerCase()) {
        throw new Error('EACCES');
      }
      return origRealpath.call(fs, p, opts);
    };
    assert.equal(computeBundleStatVector(pluginDir, spec), null);
    fs.realpathSync = origRealpath;

    // 4. Mid-read file growth exceeding 512 KiB budget triggers ERR_BUNDLE_SIZE_LIMIT_EXCEEDED
    let grewOnce = false;
    fs.readSync = (fd, buf, offset, length, position) => {
      if (!grewOnce && length >= 1024) {
        grewOnce = true;
        buf.fill(65, offset, offset + length);
        return length;
      }
      return origRead.call(fs, fd, buf, offset, length, position);
    };
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    fs.readSync = origRead;
  } finally {
    fs.realpathSync = origRealpath;
    fs.readSync = origRead;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-26: js-sink-analyzer enforces overflow array map/reduce/filter, >64-key export mutation, and standalone analyzeEstreeProgram lexical-this fallback', () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

  // 1. >48-item array passed to reduce / reduceRight / map / filter triggers overflow fail-closed
  const arr55 = JSON.stringify(Array.from({ length: 55 }, (_, i) => (i === 52 ? 'eval' : `k${i}`)));
  assert.equal(
    agAddonCli.scanUnsafeSinksAst(`const a = ${arr55}; const r = a.reduce((acc, x) => x, ""); globalThis[r]("1");`).ok,
    false
  );
  assert.equal(
    agAddonCli.scanUnsafeSinksAst(`const a = ${arr55}; const r = a.reduceRight((acc, x) => x, ""); globalThis[r]("1");`).ok,
    false
  );
  assert.equal(
    agAddonCli.scanUnsafeSinksAst(`const a = ${arr55}; const m = a.map((x) => x); globalThis[m[52]]("1");`).ok,
    false
  );
  assert.equal(
    agAddonCli.scanUnsafeSinksAst(`const a = ${arr55}; const f = a.filter((x) => x === "eval"); globalThis[f[0]]("1");`).ok,
    false
  );

  // 2. Empty array reduce with initial value propagates initial sink string
  assert.equal(
    agAddonCli.scanUnsafeSinksAst(`const r = [].reduce((acc, x) => acc + x, "eval"); globalThis[r]("1");`).ok,
    false
  );

  // 3. Cross-module >64-key exported object mutation hits mergeIntoExportPathTarget objOverflow slot
  const bigExportInit = Array.from({ length: 68 }, (_, i) => `exports.p${i} = "ok";`).join('\n');
  const bigExportMut = analyzeModuleGraph(
    new Map([
      ['big.js', bigExportInit],
      ['mut.js', 'const b = require("./big"); b.extraKey = "eval"; exports.ok = 1;'],
      ['index.js', 'const b = require("./big"); require("./mut"); module.exports = () => globalThis[b.extraKey]("1");'],
    ]),
    'index.js'
  );
  assert.equal(bigExportMut.ok, false);

  // 4. Direct analyzeEstreeProgram without bundleCtx exercises standalone arrow/method lexical this fallback
  const directAst = acorn.parse(
    'const obj = { k: "eval", run() { const f = () => this.k; return f(); } }; globalThis[obj.run()]("1");',
    { ecmaVersion: 'latest', sourceType: 'script' }
  );
  const directRes = analyzeEstreeProgram(directAst);
  assert.equal(directRes.ok, false);
});

test('TC-V600-27: snapshot total-size >8 MiB limit, non-dir rootDir, and ag-addon --from-esm invalid bundle format/dir guards fail closed', () => {
  const tmpDir = makeTempDir('extenra-v6-lim2-');
  try {
    // 1. Total bundle size exceeding 8 MiB (eighteen 500 KiB files) fails closed
    const totDir = path.join(tmpDir, 'total-big');
    fs.mkdirSync(path.join(totDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(totDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const chunk500k = `exports.pad = "${'a'.repeat(500 * 1024)}";\n`;
    for (let i = 0; i < 18; i += 1) {
      fs.writeFileSync(path.join(totDir, 'src', `big${i}.js`), chunk500k, 'utf8');
    }
    assert.throws(
      () => snapshotRendererBundleInMemory(totDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/
    );

    // 2. File in place of rootDir fails closed with ERR_BUNDLE_SYMLINK_ESCAPE
    const fileRootDir = path.join(tmpDir, 'file-root');
    fs.mkdirSync(fileRootDir, { recursive: true });
    fs.writeFileSync(path.join(fileRootDir, 'src'), 'not-a-dir', 'utf8');
    assert.throws(
      () => snapshotRendererBundleInMemory(fileRootDir, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );

    // 3. ag-addon --from-esm rejects manifest with non-cjs bundle format and non-dir rootDir conflict
    const badFmtProj = path.join(tmpDir, 'bad-fmt-esm');
    fs.mkdirSync(path.join(badFmtProj, 'esm'), { recursive: true });
    fs.writeFileSync(path.join(badFmtProj, 'esm', 'index.mjs'), 'export default function() {}\n', 'utf8');
    fs.writeFileSync(
      path.join(badFmtProj, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'esm' } },
        }),
        null,
        2
      ),
      'utf8'
    );
    const badFmtRes = agAddonCli.cmdBuildOrPack(badFmtProj, 'build', { fromEsm: 'esm' });
    assert.equal(badFmtRes.ok, false);

    // 4. ag-addon cmdBuildOrPack rejects missing mainHookScript file in normal CJS mode too
    const missHookProj = path.join(tmpDir, 'miss-hook-cjs');
    fs.mkdirSync(path.join(missHookProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(missHookProj, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(missHookProj, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.ex.misshook',
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          entry: {
            rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
            mainHookScript: 'main/absent.js',
          },
        }),
        null,
        2
      ),
      'utf8'
    );
    assert.equal(agAddonCli.cmdBuildOrPack(missHookProj, 'build').ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-28: ag-addon CLI option parser edges and trust-verifier readVerifiedRendererBundle failure boundaries fail closed', () => {
  const { readVerifiedRendererBundle } = require('../../src/runtime/main/trust-verifier');
  const tmpDir = makeTempDir('extenra-v6-tv-');
  try {
    // 1. ag-addon CLI option parser error paths (missing option values, duplicates, option-like dir arg, unknown cmd)
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest', '-bad']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest', 'a.json', '--manifest', 'b.json']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm=-bad']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '-not-a-flag']).ok, false);

    // 2. trust-verifier readVerifiedRendererBundle: missing approval, SHA mismatch, missing bundle root, and valid match
    const plugDir = path.join(tmpDir, 'trusted-plug');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const manifest = createV4Manifest({
      pluginId: 'com.ex.trustedv4',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
    });
    const snap = snapshotRendererBundleInMemory(plugDir, manifest.entry.rendererBundle);

    const unapprovedRes = readVerifiedRendererBundle(plugDir, manifest, { schemaVersion: 2, approved: {} }, { strictTrustPolicy: true });
    assert.equal(unapprovedRes.ok, false);

    const badShaRes = readVerifiedRendererBundle(
      plugDir,
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: '0'.repeat(64) },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(badShaRes.ok, false);

    const validRes = readVerifiedRendererBundle(
      plugDir,
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: snap.bundleSha256 },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(validRes.ok, true);
    assert.equal(validRes.bundleSha256, snap.bundleSha256);

    const missingDirRes = readVerifiedRendererBundle(
      path.join(tmpDir, 'absent-plug'),
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: snap.bundleSha256 },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(missingDirRes.ok, false);

    // 3. ag-addon --from-esm rejects hardlinked source file inside esm/
    const hlEsmProj = path.join(tmpDir, 'hl-esm-proj');
    fs.mkdirSync(path.join(hlEsmProj, 'esm'), { recursive: true });
    const esmIdx = path.join(hlEsmProj, 'esm', 'index.mjs');
    fs.writeFileSync(esmIdx, 'export default function() {}\n', 'utf8');
    const hlOutside = path.join(tmpDir, 'hl-outside.mjs');
    fs.linkSync(esmIdx, hlOutside);
    fs.writeFileSync(path.join(hlEsmProj, 'addon-manifest.json'), JSON.stringify(createV4Manifest(), null, 2), 'utf8');
    const hlEsmRes = agAddonCli.cmdBuildOrPack(hlEsmProj, 'build', { fromEsm: 'esm' });
    fs.unlinkSync(hlOutside);
    assert.equal(hlEsmRes.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-29: ag-addon remote-web surface targeting, build-remote trustPolicyPath/allowUnpinnedTrusted, and static JSON AST literal guards', () => {
  const tmpDir = makeTempDir('extenra-v6-rwtrust-');
  try {
    // 1. ag-addon check & pack with remote-web hostSurfaces and nested subdirectories
    const rwProj = path.join(tmpDir, 'rw-proj');
    fs.mkdirSync(path.join(rwProj, 'src', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(rwProj, 'src', 'sub', 'util.js'), 'exports.msg = "remote-ok";\n', 'utf8');
    fs.writeFileSync(
      path.join(rwProj, 'src', 'index.js'),
      'const u = require("./sub/util"); module.exports = (ctx) => { ctx.events.emit("rw:ok", { m: u.msg }); };\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(rwProj, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.ex.rwsurf',
          compatibility: { surfaces: ['remote-web'] },
        }),
        null,
        2
      ),
      'utf8'
    );
    const rwCheck = agAddonCli.cmdCheck(rwProj);
    assert.equal(rwCheck.ok, true, `Expected remote-web check ok: ${JSON.stringify(rwCheck.errors)}`);
    const rwPack = agAddonCli.cmdBuildOrPack(rwProj, 'pack');
    assert.equal(rwPack.ok, true, `Expected remote-web pack ok: ${JSON.stringify(rwPack.errors)}`);

    // 2. buildAddonUserscript with trustLevel: trusted across policy approved, unapproved, corrupt policy, and allowUnpinnedTrusted true/false
    const trPlug = path.join(tmpDir, 'trusted-remote');
    fs.mkdirSync(path.join(trPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(trPlug, 'src', 'index.js'), 'module.exports = (ctx) => { ctx.events.emit("ok", {}); };\n', 'utf8');
    const trManPath = path.join(trPlug, 'addon-manifest.json');
    const trManifest = createV4Manifest({
      pluginId: 'com.ex.trrem',
      trustLevel: 'trusted',
      permissions: { net: { httpsHosts: ['example.com'], localLoopback: [43123], userApprovedHttps: true } },
    });
    fs.writeFileSync(trManPath, JSON.stringify(trManifest, null, 2), 'utf8');
    const trSnap = snapshotRendererBundleInMemory(trPlug, trManifest.entry.rendererBundle);

    const goodPolicyPath = path.join(tmpDir, 'trust-good.json');
    fs.writeFileSync(
      goodPolicyPath,
      JSON.stringify({ schemaVersion: 2, approved: { 'com.ex.trrem': { rendererBundleSha256: trSnap.bundleSha256 } } }),
      'utf8'
    );
    const badPolicyPath = path.join(tmpDir, 'trust-bad.json');
    fs.writeFileSync(badPolicyPath, '{corrupt', 'utf8');
    const emptyPolicyPath = path.join(tmpDir, 'trust-empty.json');
    fs.writeFileSync(emptyPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');

    const baseOpts = {
      manifestPath: trManPath,
      pluginDir: trPlug,
      hostLibUrl: 'https://example.invalid/host.js',
      hostLibSha256: 'a'.repeat(64),
    };
    const pinnedRes = buildAddonUserscript({ ...baseOpts, targetDir: path.join(tmpDir, 'out-pin'), trustPolicyPath: goodPolicyPath });
    assert.equal(pinnedRes.buildManifest.trustPinned, true);

    assert.throws(
      () => buildAddonUserscript({ ...baseOpts, targetDir: path.join(tmpDir, 'out-corrupt'), trustPolicyPath: badPolicyPath }),
      /ERR_ADDON_TRUST_NOT_APPROVED/
    );
    assert.throws(
      () => buildAddonUserscript({ ...baseOpts, targetDir: path.join(tmpDir, 'out-unapp'), trustPolicyPath: emptyPolicyPath }),
      /ERR_ADDON_TRUST_NOT_APPROVED/
    );

    const unpinnedDemoted = buildAddonUserscript({ ...baseOpts, targetDir: path.join(tmpDir, 'out-demote'), allowUnpinnedTrusted: false });
    assert.equal(unpinnedDemoted.buildManifest.trustPinned, false);
    const unpinnedAllowed = buildAddonUserscript({ ...baseOpts, targetDir: path.join(tmpDir, 'out-allow'), allowUnpinnedTrusted: true });
    assert.equal(unpinnedAllowed.buildManifest.trustPinned, true);

    // 3. verifyRemoteBundleAst static JSON literal guards: spread in array, duplicate keys in object, computed nested key, >64 depth
    const validReg = `function(defineJs, defineJson) {
      'use strict';
      defineJs("index.js", function(${REMOTE_PARAM_STR}) {
        'use strict';
        module.exports = function() {};
      });
    }`;
    const wrapMeta = (metaExpr) => `
      (function(d) {
        'use strict';
        const rt = globalThis.__addonHostRemoteRuntime;
        if (!rt) { return; }
        rt.registerAddon(d);
      })({ pluginMeta: ${metaExpr}, entryKey: "index.js", registerModules: ${validReg} });
    `;
    assert.equal(verifyRemoteBundleAst(wrapMeta('{ a: [...[1]] }')).ok, false);
    assert.equal(verifyRemoteBundleAst(wrapMeta('{ a: 1, a: 2 }')).ok, false);
    assert.equal(verifyRemoteBundleAst(wrapMeta('{ ["k"]: 1 }')).ok, false);
    let deepObj = '1';
    for (let i = 0; i < 66; i += 1) deepObj = `{ n: ${deepObj} }`;
    assert.equal(verifyRemoteBundleAst(wrapMeta(deepObj)).ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-30: esm-cjs-transpiler enforces import specifiers, class/scope tracking, destructuring, and forbidden ESM constructs', () => {
  const files = new Set(['index.mjs', 'dep.mjs', 'data.json', 'sub/child.mjs']);

  // 1. Valid complex patterns: class decl, export class, export default class, static block, property this,
  //    try/catch param shadowing, for-in/for-of local decl, nested destructuring with defaults/rest, JSON default re-export, BOM
  const validComplex = [
    '\uFEFFimport depDefault, { a as aliasA } from "./dep.mjs";',
    'export { default as cfg } from "./data.json";',
    'export { aliasB as renamedB } from "./dep.mjs";',
    'const { x: [first = 1, ...restArr], ...restObj } = depDefault;',
    'class InternalHelper {',
    '  fieldVal = this.compute();',
    '  static { const blockScoped = 1; void blockScoped; }',
    '  compute() { return aliasA; }',
    '}',
    'export class PublicWidget extends InternalHelper {',
    '  run(items, mapObj) {',
    '    let localVar = 0;',
    '    for (const k in mapObj) { localVar += k.length; }',
    '    for (const v of items) { localVar += Number(v || 0); }',
    '    try { throw new Error("probe"); } catch ({ message }) { return String(message) + String(localVar); }',
    '  }',
    '}',
    'export const summary = { first, restArr, restObj };',
    'export default class DefaultEntry { static tag() { return "ok"; } }',
  ].join('\n');
  const okOut = transpileSingleEsmModule(validComplex, 'index.mjs', files, acorn);
  assert.match(okOut.cjsSource, /exports\.PublicWidget = PublicWidget;/);
  assert.match(okOut.cjsSource, /exports\.default = DefaultEntry;/);
  assert.match(okOut.cjsSource, /exports\.cfg = require\("\.\/data\.json"\);/);
  assert.equal(okOut.deps.has('dep.mjs'), true);
  assert.equal(okOut.deps.has('data.json'), true);

  // 2. Relative resolution from nested subdir ('sub/child.mjs' -> '../dep.mjs')
  const nestedOut = transpileSingleEsmModule('import { a } from "../dep.mjs"; export const out = a;', 'sub/child.mjs', files, acorn);
  assert.equal(nestedOut.deps.has('dep.mjs'), true);

  // 3. Reject unsafe/invalid import specifiers and JSON named re-export
  assert.throws(
    () => transpileSingleEsmModule('import x from "pkg";', 'index.mjs', files, acorn),
    /non-relative-specifier/
  );
  assert.throws(
    () => transpileSingleEsmModule('import x from "./dep\\\\a.mjs";', 'index.mjs', files, acorn),
    /unsafe-specifier/
  );
  assert.throws(
    () => transpileSingleEsmModule('import x from "./dep";', 'index.mjs', files, acorn),
    /missing-explicit-extension/
  );
  assert.throws(
    () => transpileSingleEsmModule('import x from "../../escape.mjs";', 'sub/child.mjs', files, acorn),
    /specifier-escapes-root/
  );
  assert.throws(
    () => transpileSingleEsmModule('import x from "./missing.mjs";', 'index.mjs', files, acorn),
    /unresolved-import/
  );
  assert.throws(
    () => transpileSingleEsmModule('export { named } from "./data.json";', 'index.mjs', files, acorn),
    /json-named-reexport-forbidden/
  );

  // 4. Reject forbidden ESM features and mutable/mutated/dangerous/reserved bindings
  const forbiddenCases = [
    ['export * from "./dep.mjs";', /export-all-forbidden/],
    ['const p = import("./dep.mjs");', /dynamic-import-forbidden/],
    ['const u = import.meta.url;', /import-meta-forbidden/],
    ['const r = await Promise.resolve(1);', /top-level-await-forbidden/],
    ['const t = this;', /top-level-this-forbidden/],
    ['const require = 1;', /forbidden-top-level-binding/],
    ['export const __proto__ = 1;', /dangerous-export-name/],
    ['export let mutableVal = 1;', /mutable-export-var/],
    ['export function fnA() {} fnA = 2;', /mutated-export-binding/],
    ['export default class MutDef {} MutDef = null;', /mutated-default-export/],
    ['let x = 1; export { x };', /mutable-or-undeclared-export/],
    ['function f() {} for (f of [1]) {} export { f };', /mutated-export-binding/],
    ['const bad = {;', /parse-error/],
  ];
  for (const [src, re] of forbiddenCases) {
    assert.throws(() => transpileSingleEsmModule(src, 'index.mjs', files, acorn), re, `Expected rejection for: ${src}`);
  }
});

test('TC-V600-31: manifest-validator enforces rendererBundle static spec and on-disk confinement boundaries', () => {
  // 1. Static spec rejections
  assert.equal(validateRendererBundleStaticSpec(null).reason, 'ERR_MISSING_RENDERER_ENTRY');
  assert.equal(validateRendererBundleStaticSpec([]).reason, 'ERR_MISSING_RENDERER_ENTRY');
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'src', entryFile: 'index.js', format: 'esm' }).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'data/sub', entryFile: 'index.js', format: 'cjs' }).reason,
    'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'node_modules/pkg', entryFile: 'index.js', format: 'cjs' }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: './.', entryFile: 'index.js', format: 'cjs' }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'src', entryFile: 'e\u0301.js', format: 'cjs' }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'src', entryFile: 'index.txt', format: 'cjs' }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'src', entryFile: 'widget.test.js', format: 'cjs' }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: 'not-array',
    }).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );
  assert.equal(
    validateRendererBundleStaticSpec({
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: Array.from({ length: 17 }, (_, i) => `d${i}`),
    }).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );
  assert.equal(
    validateRendererBundleStaticSpec({
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: ['sub/*'],
    }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({
      rootDir: 'src',
      entryFile: 'sub/index.js',
      format: 'cjs',
      excludeDirs: ['sub'],
    }).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  assert.equal(
    validateRendererBundleStaticSpec({ rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, 'src/hook.js').reason,
    'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN'
  );

  // 2. On-disk confinement checks via validateAddonManifest + node fsPort
  const tmpDir = makeTempDir('extenra-v600-mv-');
  const fsPort = createNodeFileSystemPort();
  try {
    const rootDir = path.join(tmpDir, 'plugins');
    const outsideDir = path.join(tmpDir, 'outside');
    const pluginId = 'com.ex.mvconf';
    const pluginDir = path.join(rootDir, pluginId);
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const manifest = createV4Manifest({ pluginId });

    // Missing entry file
    const missingEntryRes = validateAddonManifest(manifest, { pluginsRootDir: rootDir, fsPort, checkFilesExist: true });
    assert.equal(missingEntryRes.ok, false);
    assert.equal(missingEntryRes.reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');

    // Missing bundle root
    const missingRootMan = createV4Manifest({
      pluginId,
      entry: { rendererBundle: { rootDir: 'absent', entryFile: 'index.js', format: 'cjs' } },
    });
    const missingRootRes = validateAddonManifest(missingRootMan, { pluginsRootDir: rootDir, fsPort, checkFilesExist: true });
    assert.equal(missingRootRes.ok, false);
    assert.equal(missingRootRes.reason, 'ERR_BUNDLE_ROOT_NOT_FOUND');

    // Stubbed realpath escape outside pluginsRootDir -> ERR_PLUGIN_DIR_SYMLINK_ESCAPE
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const realPluginDir = fs.realpathSync(pluginDir);
    const realOutsideDir = fs.realpathSync(outsideDir);
    const escapePort = {
      ...fsPort,
      realpathSync: (p) => (fs.realpathSync(p) === realPluginDir ? realOutsideDir : fs.realpathSync(p)),
    };
    const escapeRootRes = validateAddonManifest(manifest, {
      pluginsRootDir: rootDir,
      fsPort: escapePort,
      checkFilesExist: true,
    });
    assert.equal(escapeRootRes.ok, false);
    assert.equal(escapeRootRes.reason, 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE');

    // Stubbed symlink on entry segment -> ERR_BUNDLE_SYMLINK_ESCAPE
    const symPort = {
      ...fsPort,
      isSymbolicLinkSync: (p) => path.basename(p) === 'index.js',
    };
    const symEntryRes = validateAddonManifest(manifest, {
      pluginsRootDir: rootDir,
      fsPort: symPort,
      checkFilesExist: true,
    });
    assert.equal(symEntryRes.ok, false);
    assert.equal(symEntryRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    // Stubbed symlink on bundleRoot segment -> ERR_BUNDLE_SYMLINK_ESCAPE
    const symRootPort = {
      ...fsPort,
      isSymbolicLinkSync: (p) => path.basename(p) === 'src',
    };
    const symRootRes = validateAddonManifest(manifest, {
      pluginsRootDir: rootDir,
      fsPort: symRootPort,
      checkFilesExist: true,
    });
    assert.equal(symRootRes.ok, false);
    assert.equal(symRootRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-32: renderer-bundle-snapshot enforces root validation, excludes, skipped extensions, file count/size limits, and JSON safety', () => {
  const tmpDir = makeTempDir('extenra-v600-snap-');
  try {
    // 1. Invalid roots / format / data overlap / missing directories
    assert.throws(
      () => snapshotRendererBundleInMemory('', { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, { rootDir: 'src', entryFile: 'index.js', format: 'esm' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, { rootDir: 'src\\bad', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, { rootDir: 'data/sub', entryFile: 'index.js', format: 'cjs' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(path.join(tmpDir, 'nope'), { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_ROOT_NOT_FOUND/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, { rootDir: 'missing-src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_ROOT_NOT_FOUND/
    );
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, { rootDir: 'CON', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );

    // 2. Excludes (node_modules + nested excludeDirs), test/spec/non-js skip, valid JSON
    const exclPlug = path.join(tmpDir, 'excl-plug');
    fs.mkdirSync(path.join(exclPlug, 'src', 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(exclPlug, 'src', 'ignored', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(exclPlug, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(exclPlug, 'src', 'widget.spec.js'), 'throw new Error("skip");\n', 'utf8');
    fs.writeFileSync(path.join(exclPlug, 'src', 'readme.txt'), 'ignored text\n', 'utf8');
    fs.writeFileSync(path.join(exclPlug, 'src', 'node_modules', 'pkg', 'dep.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(exclPlug, 'src', 'ignored', 'deep', 'x.js'), 'module.exports = 2;\n', 'utf8');
    const exclSnap = snapshotRendererBundleInMemory(exclPlug, {
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: ['ignored'],
    });
    assert.deepEqual(Array.from(exclSnap.files.keys()), ['index.js']);

    // 3. Invalid JSON inside bundle fails closed
    const badJsonPlug = path.join(tmpDir, 'bad-json');
    fs.mkdirSync(path.join(badJsonPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badJsonPlug, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(badJsonPlug, 'src', 'broken.json'), '{not-json', 'utf8');
    assert.throws(
      () => snapshotRendererBundleInMemory(badJsonPlug, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /JSON|SyntaxError|Unexpected|ERR_/i
    );

    // 4. Single file exceeding 2 MiB limit fails closed
    const bigPlug = path.join(tmpDir, 'big-file');
    fs.mkdirSync(path.join(bigPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(bigPlug, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(bigPlug, 'src', 'huge.js'), `// ${'a'.repeat(2 * 1024 * 1024 + 64)}\n`, 'utf8');
    assert.throws(
      () => snapshotRendererBundleInMemory(bigPlug, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/
    );

    // 5. File count exceeding MAX_BUNDLE_FILES (256) fails closed
    const manyPlug = path.join(tmpDir, 'many-files');
    fs.mkdirSync(path.join(manyPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(manyPlug, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    for (let i = 0; i < 257; i += 1) {
      fs.writeFileSync(path.join(manyPlug, 'src', `m${String(i).padStart(3, '0')}.js`), `exports.v = ${i};\n`, 'utf8');
    }
    assert.throws(
      () => snapshotRendererBundleInMemory(manyPlug, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-33: js-sink-analyzer unified bound-call/bound-fn merging joins multi-branch argument lattices without losing sink reachability', () => {
  // 1. Multiple bound function variants on same callee with identical and differing bound args join in place
  const multiBoundFnSrc = [
    'function runSink(prefix, suffix) { return globalThis[prefix + suffix]("1"); }',
    'let fn = runSink.bind(null, "ev");',
    'if (Math.random() > 0.2) fn = runSink.bind(null, "ev");',
    'if (Math.random() > 0.4) fn = runSink.bind(null, "safe");',
    'if (Math.random() > 0.6) fn = runSink.bind(null, "other");',
    'if (Math.random() > 0.8) fn = runSink.bind(null, "ev", "al");',
    'fn("al");',
  ].join('\n');
  const res1 = agAddonCli.scanUnsafeSinksAst(multiBoundFnSrc);
  assert.equal(res1.ok, false, 'Expected joined bound function variants to still detect eval sink');

  // 2. Cross-module bound method export joined across branches reaches globalThis sink
  const mods = new Map([
    [
      'b.js',
      [
        'const a = "ev";',
        'const b = "safe";',
        'let getter = a.concat.bind(a, "al");',
        'if (Math.random() > 0.25) getter = a.concat.bind(a, "al");',
        'if (Math.random() > 0.5) getter = b.concat.bind(b, "1");',
        'if (Math.random() > 0.75) getter = b.concat.bind(b, "2");',
        'exports.getName = getter;',
      ].join('\n'),
    ],
    ['index.js', 'const b = require("./b"); module.exports = () => globalThis[b.getName()]("1");'],
  ]);
  const res2 = analyzeModuleGraph(mods, 'index.js');
  assert.equal(res2.ok, false, 'Expected cross-module bound method join to detect eval sink');

  // 3. ag-addon desktop-only surface targeting and --from-esm with leading './' + trailing '/'
  const tmpDir = makeTempDir('extenra-v600-desk-');
  try {
    const deskProj = path.join(tmpDir, 'desktop-only');
    fs.mkdirSync(path.join(deskProj, 'esm'), { recursive: true });
    fs.writeFileSync(path.join(deskProj, 'esm', 'index.mjs'), 'export default function(ctx) { ctx.events.emit("d", {}); }\n', 'utf8');
    fs.writeFileSync(
      path.join(deskProj, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.ex.deskonly',
          compatibility: { surfaces: ['desktop'] },
        }),
        null,
        2
      ),
      'utf8'
    );
    assert.equal(agAddonCli.cmdBuildOrPack(deskProj, 'build', { fromEsm: './esm/' }).ok, false);
    assert.equal(agAddonCli.cmdBuildOrPack(deskProj, 'build', { fromEsm: 'esm/' }).ok, false);
    const deskBuild = agAddonCli.cmdBuildOrPack(deskProj, 'build', { fromEsm: 'esm' });
    assert.equal(deskBuild.ok, true, `Expected desktop-only --from-esm build ok: ${JSON.stringify(deskBuild.errors)}`);
    const distCheck = agAddonCli.cmdCheck(path.join(deskProj, 'dist'));
    assert.equal(distCheck.ok, true, `Expected desktop-only dist check ok: ${JSON.stringify(distCheck.errors)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-34: js-sink-analyzer blocks regex replace callbacks, Annex B __lookupSetter__/__lookupGetter__, and reflective protocol URI sinks', () => {
  // 1. Regex replace/replaceAll callback vectors fail closed (single-file and cross-module)
  const regexCallbackPayloads = [
    "const k = 'x'.replace(/[a-z]/, (m) => ({ x: 'eval', '[a-z]': 'safe' })[m]); globalThis[k]('1');",
    "const k = 'x'.replace(/./, (m) => ({ x: 'innerHTML', '.': 'id' })[m]); document.body[k] = '<b>x</b>';",
    "const k = 'eval'.replace(/(ev)(al)/, (m, a, b) => (a ? a + b : 'safe')); globalThis[k]('1');",
    "const k = 'x'.replaceAll(/[a-z]/g, (m) => ({ x: 'eval', '[a-z]': 'safe' })[m]); globalThis[k]('1');",
  ];
  for (const src of regexCallbackPayloads) {
    assert.equal(agAddonCli.scanUnsafeSinksAst(src).ok, false, `Expected regex replace callback rejection: ${src}`);
  }
  const graphRegexRes = analyzeModuleGraph(
    new Map([
      ['a.js', "exports.getKey = () => 'x'.replace(/[a-z]/, (m) => ({ x: 'eval', '[a-z]': 'safe' })[m]);"],
      ['index.js', "const { getKey } = require('./a'); module.exports = () => globalThis[getKey()]('1');"],
    ]),
    'index.js'
  );
  assert.equal(graphRegexRes.ok, false);

  // 2. Annex B __lookupSetter__ / __lookupGetter__ vectors (direct, prototype, .call, Reflect.apply, cross-module)
  const lookupAccessorPayloads = [
    "document.body.__lookupSetter__('innerHTML').call(document.body, '<b>x</b>');",
    "Element.prototype.__lookupSetter__('innerHTML').call(document.body, '<b>x</b>');",
    "Object.prototype.__lookupSetter__.call(document.body, 'innerHTML').call(document.body, '<b>x</b>');",
    "Reflect.apply(Object.prototype.__lookupSetter__, document.body, ['innerHTML']).call(document.body, '<b>x</b>');",
    "HTMLIFrameElement.prototype.__lookupSetter__('srcdoc').call(el, '<b>x</b>');",
    "document.__lookupSetter__('location').call(document, 'javascript:void(0)');",
    "const k = 'in' + 'XXXX'.replace('XXXX', () => 'nerHTML'); document.body.__lookupSetter__(k).call(document.body, '<b>x</b>');",
  ];
  for (const src of lookupAccessorPayloads) {
    assert.equal(agAddonCli.scanUnsafeSinksAst(src).ok, false, `Expected lookup accessor rejection: ${src}`);
  }
  const graphLookupRes = analyzeModuleGraph(
    new Map([
      ['a.js', "exports.setHtml = (el, v) => el.__lookupSetter__('innerHTML').call(el, v);"],
      ['index.js', "const { setHtml } = require('./a'); module.exports = () => setHtml(document.body, '<b>x</b>');"],
    ]),
    'index.js'
  );
  assert.equal(graphLookupRes.ok, false);

  // 3. Reflective protocol URI sinks (Reflect.set, Object.assign, defineProperty, defineProperties, cross-module)
  const protocolPayloads = [
    "Reflect.set(location, 'protocol', 'javascript:');",
    "Reflect.set(location, 'protocol', 'javascript');",
    "Object.assign(location, { protocol: 'javascript:' });",
    "Object.defineProperty(location, 'protocol', { value: 'javascript:' });",
    "Object.defineProperties(location, { protocol: { value: 'javascript:' } });",
    "const a = document.createElement('a'); Reflect.set(a, 'protocol', 'javascript:');",
    "const a = document.createElement('a'); Object.assign(a, { protocol: 'javascript:' });",
  ];
  for (const src of protocolPayloads) {
    assert.equal(agAddonCli.scanUnsafeSinksAst(src).ok, false, `Expected protocol sink rejection: ${src}`);
  }
  const graphProtoRes = analyzeModuleGraph(
    new Map([
      ['a.js', "exports.p = 'javascript:';"],
      ['index.js', "const { p } = require('./a'); module.exports = () => Reflect.set(location, 'protocol', p);"],
    ]),
    'index.js'
  );
  assert.equal(graphProtoRes.ok, false);

  // 4. String.prototype.replace callback edge boundaries (multi-param, bound callback, non-static pattern)
  const replaceCallbackEdges = [
    "const k = 'eval'.replace('a', (m, offset) => m); globalThis[k]('1');",
    "const fn = ((p, m) => p + m).bind(null, 'ev'); const k = 'al'.replace('al', fn); globalThis[k]('1');",
    "function run(pat) { const k = 'ev'.replace(pat, () => 'al'); globalThis[k]('1'); }",
  ];
  for (const src of replaceCallbackEdges) {
    assert.equal(agAddonCli.scanUnsafeSinksAst(src).ok, false, `Expected callback replace rejection: ${src}`);
  }
});

test('TC-V600-35: plugin-module-emitter enforces raw forbidden sequences before shebang stripping and rejects all 5 breakout sequences directly', () => {
  // 1. Hashbang + U+2028/U+2029 parser differential and </script bypass vectors
  const shebangVectors = [
    '#!foo\u2028</script>\nmodule.exports = {};',
    '#!foo\u2028/*\nglobalThis.__p = 1;\n//*/\nmodule.exports = {};',
    '#!foo\u2029module.exports = {};',
  ];
  for (const src of shebangVectors) {
    assert.throws(() => preprocessModuleSource(src, 'index.js'), /ERR_BUNDLE_SYNTAX_INVALID/);
    assert.throws(
      () =>
        emitRegisterModulesFunctionSource(
          { files: new Map([['index.js', { buf: Buffer.from(src, 'utf8') }]]), entryKey: 'index.js' },
          { surface: 'remote' }
        ),
      /ERR_BUNDLE_SYNTAX_INVALID/
    );
  }

  // 2. Direct emitRegisterModulesFunctionSource check for every forbidden raw sequence (kills FORBIDDEN_RAW_SOURCE_RE mutations)
  const rawForbiddenSamples = [
    'const s = "</script>"; module.exports = s;',
    'const s = "</SCRIPT>"; module.exports = s;',
    'const s = "<!--"; module.exports = s;',
    'const s = "-->"; module.exports = s;',
    'const s = "\u2028"; module.exports = s;',
    'const s = "\u2029"; module.exports = s;',
  ];
  for (const src of rawForbiddenSamples) {
    assert.throws(
      () =>
        emitRegisterModulesFunctionSource(
          { files: new Map([['index.js', { buf: Buffer.from(src, 'utf8') }]]), entryKey: 'index.js' },
          { surface: 'remote' }
        ),
      /ERR_BUNDLE_SYNTAX_INVALID/,
      `Expected forbidden sequence rejection for: ${src}`
    );
  }
});

test('TC-V600-36: verifyRemoteBundleAst blocks host-closure descriptors, registerModules param capture, dangerous JSON keys/BigInt, and computed boot warn members', () => {
  const validBody = `function(${REMOTE_PARAM_STR}) { 'use strict'; module.exports = function() {}; }`;

  // 1. Host bundle descriptor inside host closure capturing __capturedGm
  const hostClosureSrc = `
    (function(__hostMods, __packedAddons) {
      'use strict';
      const __capturedGm = { GM_xmlhttpRequest() {} };
      const PACKED_ADDONS = Object.freeze([{
        pluginMeta: { pluginId: "com.ex.hcap" },
        entryKey: "index.js",
        registerModules: function(defineJs, defineJson) {
          'use strict';
          defineJs("index.js", function(${REMOTE_PARAM_STR}) {
            'use strict';
            module.exports = function() { __capturedGm.GM_xmlhttpRequest({}); };
          });
        }
      }]);
      void PACKED_ADDONS;
    })({}, Object.freeze([]));
  `;
  assert.equal(verifyRemoteBundleAst(hostClosureSrc, { isHostBundle: true }).ok, false);

  // 1b. Host bundle canonical 2nd IIFE argument capturing top-level outer binding or registerModules params (defineJs/defineJson)
  const hostOuterLexicalSrc = `
    const __leakedSecret = { token: 'secret' };
    (function(__hostMods, __packedAddons) {
      'use strict';
      void __hostMods;
      void __packedAddons;
    })({}, Object.freeze([{
      pluginMeta: { pluginId: "com.ex.outercap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return __leakedSecret.token; };
        });
      }
    }]));
  `;
  const outerLexRes = verifyRemoteBundleAst(hostOuterLexicalSrc, { isHostBundle: true });
  assert.equal(outerLexRes.ok, false);
  assert.ok(outerLexRes.violations.some((v) => v.includes('FORBIDDEN_OUTER_LEXICAL_CAPTURE')));

  const hostDefineParamCaptureSrc = `
    (function(__hostMods, __packedAddons) {
      'use strict';
      void __hostMods;
      void __packedAddons;
    })({}, Object.freeze([{
      pluginMeta: { pluginId: "com.ex.defparamcap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return [defineJs, defineJson]; };
        });
      }
    }]));
  `;
  const defParamRes = verifyRemoteBundleAst(hostDefineParamCaptureSrc, { isHostBundle: true });
  assert.equal(defParamRes.ok, false);
  assert.ok(defParamRes.violations.some((v) => v.includes('FORBIDDEN_OUTER_LEXICAL_CAPTURE')));

  // 2. Non-host module capturing registerModules parameter defineJs / defineJson
  const captureDefineJsSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: { pluginId: "com.ex.defcap" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", function(${REMOTE_PARAM_STR}) {
          'use strict';
          module.exports = function() { return defineJs; };
        });
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(captureDefineJsSrc).ok, false);

  // 3. Static JSON literal forbidden keys (__proto__, constructor, prototype) and BigInt literal (1n)
  const wrapMeta = (metaExpr) => `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
    })({
      pluginMeta: ${metaExpr},
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", ${validBody});
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "__proto__": { trustLevel: "trusted" } }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "constructor": 1 }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ "prototype": 1 }')).ok, false);
  assert.equal(verifyRemoteBundleAst(wrapMeta('{ count: 1n }')).ok, false);

  // 4. Computed err[message] inside boot catch console.warn guard
  const computedWarnSrc = `
    (function(d) {
      'use strict';
      const rt = globalThis.__addonHostRemoteRuntime;
      if (!rt) { return; }
      rt.registerAddon(d);
      Promise.resolve(rt.bootRemoteWebHost()).catch(function(err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[extenra]', err && err[message] ? err[message] : String(err));
        }
      });
    })({
      pluginMeta: { pluginId: "com.ex.cwarn" },
      entryKey: "index.js",
      registerModules: function(defineJs, defineJson) {
        'use strict';
        defineJs("index.js", ${validBody});
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(computedWarnSrc).ok, false);
});

test('TC-V600-37: kernel-bundle, Remote Web transport, storage-v3, and UI callbacks resist Symbol.split, Symbol.species, Object.prototype.then, and non-Error throws', async () => {
  // 1. Live VM test against committed dist/runtime/renderer/kernel-bundle.cjs for Symbol.split & Symbol.species immunity
  const kernelBundleSrc = fs.readFileSync(
    path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs'),
    'utf8'
  );
  const vmSandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    crypto: globalThis.crypto,
    module: { exports: {} },
  };
  vmSandbox.exports = vmSandbox.module.exports;
  const ctxVm = vm.createContext(vmSandbox);
  vm.runInContext(kernelBundleSrc, ctxVm);
  const resVm = await vm.runInContext(
    `(async () => {
      const k = module.exports.createRendererKernel({ hostSurface: 'desktop', hostBridge: { reportPluginError() {} } });
      const { hostToken } = k.boot({ surface: 'desktop' });
      let splitHits = 0;
      String.prototype[Symbol.split] = function() { splitHits += 1; return ['hijacked.js']; };
      let speciesHits = 0;
      Object.defineProperty(Array, Symbol.species, {
        configurable: true,
        get() { speciesHits += 1; return Array; }
      });
      const stagedB = k.stagePluginHandle({ pluginId: 'com.ex.b', displayName: 'B', version: '1.0.0', trustLevel: 'trusted', capabilities: ['renderer'] }, hostToken, null);
      let got = null;
      const runB = await k.runStagedModuleBundle(stagedB.runNonce, (defineJs) => {
        defineJs('helper.js', (m) => { m.exports = { tag: 'REAL_HELPER' }; });
        defineJs('hijacked.js', (m) => { m.exports = { tag: 'HIJACKED' }; });
        defineJs('index.js', (m, _e, req) => { got = req('./helper.js').tag; m.exports = () => {}; });
      }, 'index.js');
      const stagedC = k.stagePluginHandle({ pluginId: 'com.ex.c', displayName: 'C', version: '1.0.0', trustLevel: 'restricted', capabilities: ['renderer'] }, hostToken, null);
      const runC = await k.runStagedModuleBundle(stagedC.runNonce, (defineJs) => {
        defineJs('../escape/../index.js', (m) => { m.exports = () => {}; });
      }, '../escape/../index.js');
      const errs = k.getErrors();
      return { splitHits, speciesHits, got, runBOk: runB.ok, runCOk: runC.ok, errsIsArr: Array.isArray(errs) };
    })()`,
    ctxVm
  );
  assert.equal(resVm.splitHits, 0);
  assert.equal(resVm.speciesHits, 0);
  assert.equal(resVm.got, 'REAL_HELPER');
  assert.equal(resVm.runBOk, true);
  assert.equal(resVm.runCOk, false);
  assert.equal(resVm.errsIsArr, true);

  // 2. Remote Web createRemoteHostTransport shadows Object.prototype.then before freeze
  const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
  const transport = createRemoteHostTransport({ win: { location: { origin: 'https://example.com' } } });
  assert.equal(Object.prototype.hasOwnProperty.call(transport, 'then'), true);
  assert.equal(transport.then, undefined);
  let protoThenHits = 0;
  Object.defineProperty(Object.prototype, 'then', {
    configurable: true,
    writable: true,
    value() {
      protoThenHits += 1;
    },
  });
  try {
    const resolvedTransport = await Promise.resolve(transport);
    assert.equal(resolvedTransport, transport);
    assert.equal(protoThenHits, 0);
  } finally {
    delete Object.prototype.then;
  }

  // 3. storage-v3 handles non-Error throws without ReferenceError across all catch paths
  const storageErrors = [];
  const throwingLs = {
    getItem() {
      throw 'RAW_GET_ERR';
    },
    setItem() {
      throw 'RAW_SET_ERR';
    },
  };
  const s3Host = createStorageV3(
    { localStorage: throwingLs },
    {
      getHostBridge: () => ({
        getStoragePersistenceMode() {
          throw 'RAW_MODE_ERR';
        },
        writePluginStorage() {
          return Promise.resolve({ ok: true });
        },
      }),
      onError(pid, msg) {
        storageErrors.push({ pid, msg });
      },
    }
  );
  const psHost = s3Host.createPluginStorage('com.ex.s3host', { maxBytes: 4096 });
  assert.equal(psHost.getPersistenceMode(), 'host-file');
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_MODE_ERR')), true);

  const s3Local = createStorageV3(
    { localStorage: throwingLs },
    {
      getHostBridge: () => null,
      onError(pid, msg) {
        storageErrors.push({ pid, msg });
      },
    }
  );
  const psLocal = s3Local.createPluginStorage('com.ex.s3local', { maxBytes: 4096 });
  assert.equal(psLocal.getPersistenceMode(), 'local-storage');
  await psLocal.set('k', 'v');
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_GET_ERR')), true);
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_SET_ERR')), true);

  // 4. ui-schema-renderer & toast-manager report isolated callback errors to onError
  const uiCallbackErrors = [];
  const host = createTestHost({ surface: 'desktop' });
  const container = host.doc.createElement('div');
  const ctrl = createSchemaUiController(host.doc, container, {
    tree: {
      type: 'stack',
      children: [{ type: 'button', id: 'btn1', label: 'Go', actionId: 'act1' }],
    },
    onAction() {
      throw new Error('ACTION_BOOM');
    },
    onError(err, kind) {
      uiCallbackErrors.push({ kind, msg: err && err.message });
    },
  });
  const btn = container.querySelector('button');
  btn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(uiCallbackErrors.some((e) => e.kind === 'onAction' && e.msg === 'ACTION_BOOM'), true);
  assert.ok(ctrl.getElementById('btn1'));

  const toastErrors = [];
  const createdButtons = [];
  const origCreateEl = host.doc.createElement.bind(host.doc);
  host.doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === 'button') createdButtons.push(el);
    return el;
  };
  const tm = createToastAndDialogManager(host.doc, host.win, {
    onError(pid, msg) {
      toastErrors.push({ pid, msg });
    },
  });
  tm.showToast(
    { pluginId: 'com.ex.toast', displayName: 'T' },
    {
      message: 'hi',
      action: {
        label: 'Run',
        onClick() {
          throw new Error('TOAST_BOOM');
        },
      },
    }
  );
  const toastBtn = createdButtons.find((b) => b.className === 'ag-toast-btn');
  assert.ok(toastBtn, 'Expected toast action button to be created');
  toastBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(toastErrors.some((e) => e.pid === 'com.ex.toast' && e.msg.includes('TOAST_BOOM')), true);
  tm.dispose();
});

test('TC-V600-38: trust-policy v2 persistence on revoke, async snapshot zero-sync I/O, colon diagnostic preservation, and computeBundleStatVector non-JS hardlink parity', async () => {
  const tmpDir = makeTempDir('extenra-v600-main-');
  try {
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const addonsDir = path.join(tmpDir, 'addons.d');
    const policyPath = path.join(tmpDir, 'trust-policy.json');
    const pluginId = 'com.ex.v2trust';
    const pluginDir = path.join(pluginsRoot, pluginId);
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const manifest = createV4Manifest({ pluginId, trustLevel: 'trusted' });
    fs.writeFileSync(path.join(addonsDir, `${pluginId}.json`), JSON.stringify(manifest, null, 2), 'utf8');

    // 1. Async snapshot & readVerifiedRendererBundleAsync perform 0 sync FS syscalls
    const syncHits = [];
    const origLstat = fs.lstatSync;
    const origReaddir = fs.readdirSync;
    const origOpen = fs.openSync;
    fs.lstatSync = (...a) => {
      syncHits.push('lstatSync');
      return origLstat.apply(fs, a);
    };
    fs.readdirSync = (...a) => {
      syncHits.push('readdirSync');
      return origReaddir.apply(fs, a);
    };
    fs.openSync = (...a) => {
      syncHits.push('openSync');
      return origOpen.apply(fs, a);
    };
    let asyncSnap;
    try {
      asyncSnap = await snapshotRendererBundleInMemoryAsync(pluginDir, manifest.entry.rendererBundle);
      const asyncVer = await readVerifiedRendererBundleAsync(
        pluginDir,
        manifest,
        { schemaVersion: 2, approved: { [pluginId]: { rendererBundleSha256: asyncSnap.bundleSha256 } } },
        { strictTrustPolicy: true }
      );
      assert.equal(asyncVer.ok, true);
    } finally {
      fs.lstatSync = origLstat;
      fs.readdirSync = origReaddir;
      fs.openSync = origOpen;
    }
    assert.equal(syncHits.length, 0, `Expected 0 sync FS calls in async bundle snapshot/verify, got: ${syncHits.join(',')}`);

    // 2. approveAddonTrust -> revokeAddonTrust preserves trust-policy.json schemaVersion === 2
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath: policyPath,
      profile: { id: 'test-host', supportedCapabilities: ['renderer', 'mainHook'] },
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
      loadRawManifests: () => [{ source: path.join(addonsDir, `${pluginId}.json`), manifest }],
      readCurrentPolicy: () => ({ schemaVersion: 2, approved: {} }),
    });
    const appRes = await admin.approveAddonTrust(pluginId, { expectedRendererBundleSha256: asyncSnap.bundleSha256 });
    assert.equal(appRes.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(policyPath, 'utf8')).schemaVersion, 2);
    const revRes = await admin.revokeAddonTrust(pluginId);
    assert.equal(revRes.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(policyPath, 'utf8')).schemaVersion, 2);

    // 3. computeBundleStatVector rejects non-JS hardlink (nlink=2) and mainHook overlap identically to snapshot
    const outsideNote = path.join(tmpDir, 'outside-note.txt');
    const linkedNote = path.join(pluginDir, 'src', 'note.txt');
    fs.writeFileSync(outsideNote, 'secret', 'utf8');
    fs.linkSync(outsideNote, linkedNote);
    assert.equal(computeBundleStatVector(pluginDir, manifest.entry.rendererBundle), null);
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, manifest.entry.rendererBundle), /ERR_BUNDLE_SYMLINK_ESCAPE/);

    // 4. Colon-suffixed ERR_BUNDLE_SYMLINK_ESCAPE:<name> is preserved across approveAddonTrust and loadVerifiedMainHookModule
    const symAppRes = await admin.approveAddonTrust(pluginId);
    assert.equal(symAppRes.ok, false);
    assert.equal(symAppRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const mhRes = loadVerifiedMainHookModule(
      path.join(pluginDir, 'hook.js'),
      pluginDir,
      manifest,
      { schemaVersion: 2, approved: { [pluginId]: { mainHookBundleSha256: 'a'.repeat(64) } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhRes.ok, false);
    assert.equal(mhRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
    fs.unlinkSync(linkedNote);

    // 5. computeBundleStatVector rejects mainHookScript overlap inside rendererBundle rootDir
    assert.equal(computeBundleStatVector(pluginDir, manifest.entry.rendererBundle, { mainHookScript: 'src/hook.js' }), null);

    // 6. Async snapshot covers nested subdirs, excludeDirs, missing roots/entry, non-dir root, and mainHook overlap
    fs.mkdirSync(path.join(pluginDir, 'src', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'sub', 'helper.js'), 'module.exports = { v: 1 };\n', 'utf8');
    fs.mkdirSync(path.join(pluginDir, 'src', 'ignored'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'ignored', 'skip.js'), 'module.exports = {};\n', 'utf8');
    const nestedAsync = await snapshotRendererBundleInMemoryAsync(pluginDir, {
      ...manifest.entry.rendererBundle,
      excludeDirs: ['ignored'],
    });
    assert.equal(nestedAsync.files.has('sub/helper.js'), true);
    assert.equal(nestedAsync.files.has('ignored/skip.js'), false);
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(path.join(tmpDir, 'no-such-plugin'), manifest.entry.rendererBundle),
      /ERR_BUNDLE_ROOT_NOT_FOUND/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(pluginDir, { rootDir: 'missing-dir', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_ROOT_NOT_FOUND/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(pluginDir, { rootDir: 'src', entryFile: 'no-such.js', format: 'cjs' }),
      /ERR_BUNDLE_MODULE_NOT_FOUND/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(pluginDir, manifest.entry.rendererBundle, { mainHookScript: 'src/hook.js' }),
      /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/
    );
    fs.writeFileSync(path.join(pluginDir, 'not-a-dir'), 'file', 'utf8');
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(pluginDir, { rootDir: 'not-a-dir', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );

    // 7. readVerifiedRendererBundleAsync error boundaries + async snapshot case collision & inode swap guards
    const missingEntryVer = await readVerifiedRendererBundleAsync(
      pluginDir,
      { ...manifest, entry: {} },
      { schemaVersion: 2, approved: {} },
      { strictTrustPolicy: true }
    );
    assert.equal(missingEntryVer.ok, false);
    assert.equal(missingEntryVer.reason, 'ERR_MISSING_RENDERER_ENTRY');

    const missingRootVer = await readVerifiedRendererBundleAsync(
      path.join(tmpDir, 'no-such-plugin'),
      manifest,
      { schemaVersion: 2, approved: {} },
      { strictTrustPolicy: true }
    );
    assert.equal(missingRootVer.ok, false);
    assert.equal(missingRootVer.reason, 'ERR_BUNDLE_ROOT_NOT_FOUND');
    assert.equal(missingRootVer.diagnostic.code, 'ERR_BUNDLE_ROOT_NOT_FOUND');

    // Stubbed async readdir case collision & inode swap TOCTOU fail closed
    const dupFile = path.join(pluginDir, 'src', 'DUP.js');
    fs.writeFileSync(dupFile, 'module.exports = 1;\n', 'utf8');
    const origReaddirAsync = fs.promises.readdir;
    fs.promises.readdir = async (p, opts) => {
      if (String(p).endsWith(path.join(pluginId, 'src'))) {
        return [
          { name: 'dup.js', isSymbolicLink: () => false },
          { name: 'DUP.js', isSymbolicLink: () => false },
        ];
      }
      return origReaddirAsync.call(fs.promises, p, opts);
    };
    try {
      await assert.rejects(
        () => snapshotRendererBundleInMemoryAsync(pluginDir, manifest.entry.rendererBundle),
        /ERR_RENDERER_BUNDLE_CASE_COLLISION/
      );
    } finally {
      fs.promises.readdir = origReaddirAsync;
      fs.unlinkSync(dupFile);
    }

    const origLstatAsync = fs.promises.lstat;
    let indexLstatCalls = 0;
    fs.promises.lstat = async (p, opts) => {
      const st = await origLstatAsync.call(fs.promises, p, opts);
      if (String(p).endsWith(path.join('src', 'index.js'))) {
        indexLstatCalls += 1;
        if (indexLstatCalls === 2) {
          return { ...st, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false, dev: st.dev, ino: st.ino + 1n, nlink: 1n, size: st.size };
        }
      }
      return st;
    };
    try {
      await assert.rejects(
        () => snapshotRendererBundleInMemoryAsync(pluginDir, manifest.entry.rendererBundle),
        /ERR_BUNDLE_SYMLINK_ESCAPE/
      );
    } finally {
      fs.promises.lstat = origLstatAsync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-39: SDK TS contract v4, strict diagnostic ERR_MANIFEST_FILE_NOT_FOUND, {cause} preservation, pack closeSync cleanup, and trust-policy-port dual-field & unnormalized rejection', async () => {
  // 1. packages/sdk/index.d.ts declares sourceSchemaVersion: 4 matching runtime
  const dts = fs.readFileSync(path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'index.d.ts'), 'utf8');
  assert.match(dts, /readonly\s+sourceSchemaVersion:\s*4\s*;/);

  // 2. test-host mountPluginDir emits strict registered code ERR_MANIFEST_FILE_NOT_FOUND and rethrows non-ENOENT errors
  assert.equal(isStrictDiagnosticCode('ERR_MANIFEST_FILE_NOT_FOUND'), true);
  const tmpDir = makeTempDir('extenra-v600-c39-');
  try {
    const emptyDir = path.join(tmpDir, 'empty-plug');
    fs.mkdirSync(emptyDir, { recursive: true });
    const host = createTestHost({ surface: 'desktop' });
    await assert.rejects(() => host.mountPluginDir(emptyDir), /ERR_MANIFEST_FILE_NOT_FOUND/);

    const origLstat = fs.lstatSync;
    fs.lstatSync = (p, ...rest) => {
      if (String(p).includes('empty-plug') && String(p).endsWith('.json')) {
        const e = new Error('Simulated EACCES');
        e.code = 'EACCES';
        throw e;
      }
      return origLstat.call(fs, p, ...rest);
    };
    try {
      await assert.rejects(() => host.mountPluginDir(emptyDir), /Simulated EACCES/);
    } finally {
      fs.lstatSync = origLstat;
    }

    // 3. esm-cjs-transpiler preserves { cause } on parse error
    try {
      transpileSingleEsmModule('const broken = {;', 'index.mjs', new Set(['index.mjs']), acorn);
      assert.fail('Expected parse-error throw');
    } catch (err) {
      assert.match(err.message, /parse-error/);
      assert.ok(err.cause instanceof Error, 'Expected original parse error in err.cause');
    }

    // 4. pack-runtime-release cleans up .tmp.* file when fs.closeSync throws EIO
    const packOutDir = path.join(tmpDir, 'pack-out');
    fs.mkdirSync(packOutDir, { recursive: true });
    const origOpen = fs.openSync;
    const origClose = fs.closeSync;
    let targetFd = null;
    fs.openSync = (p, ...rest) => {
      const fd = origOpen.call(fs, p, ...rest);
      if (String(p).includes('.tmp.')) targetFd = fd;
      return fd;
    };
    fs.closeSync = (fd) => {
      if (targetFd !== null && fd === targetFd) {
        targetFd = null;
        origClose.call(fs, fd);
        const e = new Error('SIMULATED_EIO_CLOSE');
        e.code = 'EIO';
        throw e;
      }
      return origClose.call(fs, fd);
    };
    try {
      assert.throws(() => packRuntimeRelease({ outDir: packOutDir }), /SIMULATED_EIO_CLOSE/);
    } finally {
      fs.openSync = origOpen;
      fs.closeSync = origClose;
    }
    const leftovers = fs.readdirSync(packOutDir).filter((f) => f.includes('.tmp.'));
    assert.deepEqual(leftovers, [], 'Expected zero leftover .tmp files after closeSync EIO');

    // Also verify writeReleaseFileSafe logs warnings and propagates original error when cleanup closeSync/unlinkSync fail
    const packOutDir2 = path.join(tmpDir, 'pack-out-2');
    fs.mkdirSync(packOutDir2, { recursive: true });
    const origWriteFile = fs.writeFileSync;
    const origUnlink = fs.unlinkSync;
    const origStderrWrite = process.stderr.write;
    const stderrChunks = [];
    let tmpFd2 = null;
    let tmpPath2 = null;
    fs.openSync = (p, ...rest) => {
      const fd = origOpen.call(fs, p, ...rest);
      if (String(p).includes('pack-out-2') && String(p).includes('.tmp.')) {
        tmpFd2 = fd;
        tmpPath2 = p;
      }
      return fd;
    };
    fs.writeFileSync = (target, ...rest) => {
      if (tmpFd2 !== null && target === tmpFd2) {
        const e = new Error('SIMULATED_WRITE_FAIL');
        e.code = 'ENOSPC';
        throw e;
      }
      return origWriteFile.call(fs, target, ...rest);
    };
    fs.closeSync = (fd) => {
      if (tmpFd2 !== null && fd === tmpFd2) {
        tmpFd2 = null;
        origClose.call(fs, fd);
        const e = new Error('SIMULATED_CLEANUP_CLOSE_ERR');
        e.code = 'EIO';
        throw e;
      }
      return origClose.call(fs, fd);
    };
    fs.unlinkSync = (p) => {
      if (tmpPath2 && p === tmpPath2) {
        const e = new Error('SIMULATED_CLEANUP_UNLINK_ERR');
        e.code = 'EACCES';
        throw e;
      }
      return origUnlink.call(fs, p);
    };
    process.stderr.write = (chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    };
    try {
      assert.throws(() => packRuntimeRelease({ outDir: packOutDir2 }), /SIMULATED_WRITE_FAIL/);
    } finally {
      fs.openSync = origOpen;
      fs.writeFileSync = origWriteFile;
      fs.closeSync = origClose;
      fs.unlinkSync = origUnlink;
      process.stderr.write = origStderrWrite;
      if (tmpPath2 && fs.existsSync(tmpPath2)) origUnlink.call(fs, tmpPath2);
    }
    const stderrAll = stderrChunks.join('');
    assert.match(stderrAll, /cleanup closeSync warning/);
    assert.match(stderrAll, /cleanup unlinkSync warning/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. trust-policy-port fails closed on unnormalized rendererMode:'bundle' with null rendererBundle AND dual-field legacy+v6 pin records
  const sha = 'a'.repeat(64);
  const unnormRes = evaluateTrustDecision(
    { pluginId: 'com.ex.u', trustLevel: 'trusted', rendererMode: 'bundle', entry: { rendererBundle: null }, capabilities: ['renderer'] },
    {},
    { approved: { 'com.ex.u': {} } }
  );
  assert.equal(unnormRes.ok, false);
  assert.equal(unnormRes.reason, 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN');

  const dualFieldRes = evaluateTrustDecision(
    {
      pluginId: 'com.ex.dual',
      trustLevel: 'trusted',
      rendererMode: 'bundle',
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      capabilities: ['renderer'],
    },
    { rendererBundleSha256: sha },
    { approved: { 'com.ex.dual': { rendererSha256: sha, rendererBundleSha256: sha } } }
  );
  assert.equal(dualFieldRes.ok, false);
  assert.equal(dualFieldRes.reason, 'ERR_TRUST_POLICY_MISSING_RENDERER_PIN');

  const noneMismatch = evaluateTrustDecision(
    { pluginId: 'com.ex.none', trustLevel: 'trusted', rendererMode: 'none', entry: {}, capabilities: ['renderer'] },
    {},
    { approved: { 'com.ex.none': { rendererBundleSha256: sha } } }
  );
  assert.equal(noneMismatch.ok, false);
  assert.equal(noneMismatch.reason, 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH');
});

test('TC-V600-40: ag-addon dist swap AggregateError & --from-esm overlap, async config-bridge scope guards, async mainHook snapshot limits, and profile detectOnly contract', async () => {
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { snapshotPluginBundleInMemoryAsync } = require('../../src/runtime/main/trust-verifier');
  const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

  // 1. Profile-injected updateSurvival detectOnly policy
  assert.equal(ANTIGRAVITY_HOST_PROFILE.updateSurvival.resolveDetectOnly('darwin'), true);
  assert.equal(ANTIGRAVITY_HOST_PROFILE.updateSurvival.resolveDetectOnly('win32'), false);
  assert.equal(ANTIGRAVITY_HOST_PROFILE.updateSurvival.resolveDetectOnly('linux'), false);

  const tmpDir = makeTempDir('extenra-v600-c40-');
  try {
    // 2. ag-addon --from-esm overlapping rendererBundle.rootDir or dist fails closed
    const overlapProj = path.join(tmpDir, 'overlap-proj');
    fs.mkdirSync(path.join(overlapProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(overlapProj, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(overlapProj, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(overlapProj, 'addon-manifest.json'), JSON.stringify(createV4Manifest(), null, 2), 'utf8');
    const overlapRes = agAddonCli.cmdBuildOrPack(overlapProj, 'pack', { fromEsm: 'src' });
    assert.equal(overlapRes.ok, false);
    assert.equal(overlapRes.reason, 'ERR_INVALID_CLI_OPTION');
    const overlapDistRes = agAddonCli.cmdBuildOrPack(overlapProj, 'pack', { fromEsm: 'dist' });
    assert.equal(overlapDistRes.ok, false);
    assert.equal(overlapDistRes.reason, 'ERR_INVALID_CLI_OPTION');

    // 3. ag-addon dist swap + rollback dual failure wraps both errors in AggregateError cause; backup cleanup logs warning
    const swapProj = path.join(tmpDir, 'swap-proj');
    fs.mkdirSync(path.join(swapProj, 'src'), { recursive: true });
    fs.mkdirSync(path.join(swapProj, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(swapProj, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(swapProj, 'addon-manifest.json'), JSON.stringify(createV4Manifest(), null, 2), 'utf8');

    const origRename = fs.renameSync;
    let renameCalls = 0;
    fs.renameSync = (from, to) => {
      const f = String(from);
      const t = String(to);
      if (f.includes('swap-proj') && (f.endsWith(`${path.sep}dist`) || t.endsWith(`${path.sep}dist`))) {
        renameCalls += 1;
        if (renameCalls === 1) return origRename.call(fs, from, to); // dist -> dist.bak
        if (renameCalls === 2) {
          const e = new Error('SIMULATED_SWAP_FAIL');
          e.code = 'EACCES';
          throw e;
        }
        if (renameCalls === 3) {
          const e = new Error('SIMULATED_ROLLBACK_FAIL');
          e.code = 'EIO';
          throw e;
        }
      }
      return origRename.call(fs, from, to);
    };
    let dualRes = null;
    try {
      dualRes = agAddonCli.cmdBuildOrPack(swapProj, 'pack');
    } finally {
      fs.renameSync = origRename;
    }
    assert.equal(dualRes.ok, false);
    assert.match(dualRes.errors.join(' '), /SIMULATED_SWAP_FAIL/);
    assert.match(dualRes.errors.join(' '), /SIMULATED_ROLLBACK_FAIL/);

    // Backup cleanup non-ENOENT failure warns on stderr without losing successful build
    fs.mkdirSync(path.join(swapProj, 'dist'), { recursive: true });
    const origRm = fs.rmSync;
    const origStderr = process.stderr.write;
    const warnings = [];
    fs.rmSync = (p, opts) => {
      if (String(p).includes('dist.bak-')) {
        const e = new Error('SIMULATED_BAK_RM_ERR');
        e.code = 'EBUSY';
        throw e;
      }
      return origRm.call(fs, p, opts);
    };
    process.stderr.write = (chunk) => {
      warnings.push(String(chunk));
      return true;
    };
    try {
      const okSwap = agAddonCli.cmdBuildOrPack(swapProj, 'pack');
      assert.equal(okSwap.ok, true);
    } finally {
      fs.rmSync = origRm;
      process.stderr.write = origStderr;
    }
    assert.match(warnings.join(''), /backup cleanup warning/);

    // 4. Async config-bridge writeScopeForPluginAsync enforces all scope/access/unsupported/exception boundaries
    const cfgFile = path.join(tmpDir, 'scope.json');
    const roFile = path.join(tmpDir, 'ro.json');
    fs.writeFileSync(cfgFile, '{"a":1}\n', 'utf8');
    fs.writeFileSync(roFile, '{"b":2}\n', 'utf8');
    const bridge = createConfigBridge({
      configScopes: {
        'demo:rw': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 },
        'demo:ro': { kind: 'file', path: roFile, access: 'ro', maxBytes: 4096 },
      },
    });
    const binding = {
      pluginId: 'com.ex.cfg',
      scopes: [
        { scopeId: 'demo:rw', access: 'rw', maxBytes: 4096 },
        { scopeId: 'demo:ro', access: 'rw', maxBytes: 4096 },
        { scopeId: 'demo:ro-plug', access: 'ro', maxBytes: 4096 },
        { scopeId: 'demo:missing-host', access: 'rw', maxBytes: 4096 },
      ],
    };
    assert.equal((await bridge.writeScopeForPluginAsync('com.ex.cfg', binding, '', '{}')).reason, 'ERR_INVALID_CONFIG_SCOPE_ID');
    assert.equal((await bridge.writeScopeForPluginAsync('com.ex.cfg', binding, 'demo:undeclared', '{}')).reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    assert.equal((await bridge.writeScopeForPluginAsync('com.ex.cfg', binding, 'demo:ro-plug', '{}')).reason, 'ERR_CONFIG_SCOPE_READ_ONLY');
    assert.equal((await bridge.writeScopeForPluginAsync('com.ex.cfg', binding, 'demo:missing-host', '{}')).reason, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED');
    assert.equal((await bridge.writeScopeForPluginAsync('com.ex.cfg', binding, 'demo:ro', '{}')).reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    // 5. Async mainHook bundle snapshot rejects oversized (>8 MiB) file and escaped realpath
    const mhDir = path.join(tmpDir, 'mh-oversize');
    fs.mkdirSync(mhDir, { recursive: true });
    fs.writeFileSync(path.join(mhDir, 'big.js'), Buffer.alloc(8 * 1024 * 1024 + 64, 0x20));
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(mhDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    const mhOkDir = path.join(tmpDir, 'mh-ok');
    fs.mkdirSync(mhOkDir, { recursive: true });
    fs.writeFileSync(path.join(mhOkDir, 'hook.js'), 'module.exports = {};\n', 'utf8');
    const origRealpathAsync = fs.promises.realpath;
    fs.promises.realpath = async (p) => {
      if (String(p).endsWith('hook.js')) return path.join(tmpDir, 'outside.js');
      return origRealpathAsync.call(fs.promises, p);
    };
    try {
      await assert.rejects(() => snapshotPluginBundleInMemoryAsync(mhOkDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    } finally {
      fs.promises.realpath = origRealpathAsync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-41: js-sink-analyzer blocks string-replace callback $ literal/stateful vectors, __proto__ prototype chains, and non-linear regex unions across single-file and module-graph modes', () => {
  const { scanUnsafeSinksAst } = agAddonCli;
  const singleAndGraphCases = [
    ['replace-$$', "const k = ({ '$$': 'eval', '$': 'safe' })['x'.replace('x', () => '$$')]; globalThis[k]('1');"],
    ['replace-$&', "const k = ({ '$&': 'innerHTML', 'x': 'id' })['x'.replace('x', () => '$&')]; document.body[k] = '<img>';"],
    ['replaceAll-$$', "const k = ({ '$$': 'eval', '$': 'safe' })['x'.replaceAll('x', () => '$$')]; globalThis[k]('1');"],
    ['replace-$\'', `const k = ({ "$'z": 'eval', 'zz': 'safe' })['xz'.replace('x', () => "$'")]; globalThis[k]('1');`],
    ['replace-$`', "const k = ({ 'a$`': 'eval', 'aa': 'safe' })['ax'.replace('x', () => '$`')]; globalThis[k]('1');"],
    ['replace-call-$$', "const k = ({ '$$': 'eval', '$': 'safe' })[String.prototype.replace.call('x','x',()=>'$$')]; globalThis[k]('1');"],
    ['replace-empty-pat', "const k = ({ '$$x': 'eval', '$x': 'safe' })['x'.replace('',()=>'$$')]; globalThis[k]('1');"],
    ['replaceAll-stateful-counter', "let c = 0; const k = ({ 'ab': 'eval', 'aa': 'safe' })['xx'.replaceAll('x', () => (c++ === 0 ? 'a' : 'b'))]; globalThis[k]('1');"],
    ['replaceAll-rest-offset', "const k = ({ 'ab': 'eval', 'aa': 'safe' })['xx'.replaceAll('x', (...a) => a[1] === 0 ? 'a' : 'b')]; globalThis[k]('1');"],
    ['replaceAll-arguments-offset', "const k = ({ 'ab': 'eval', 'aa': 'safe' })['xx'.replaceAll('x', function() { return arguments[1] === 0 ? 'a' : 'b'; })]; globalThis[k]('1');"],
    ['replaceAll-queue-shift', "const q = ['a', 'b']; const k = ({ 'ab': 'eval', 'aa': 'safe' })['xx'.replaceAll('x', () => q.shift())]; globalThis[k]('1');"],
    ['proto-async-desc', 'const k = globalThis.unk; Object.getOwnPropertyDescriptor((async()=>{}).__proto__, k);'],
    ['proto-async-computed', 'const k = globalThis.unk; ((async()=>{}).__proto__)[k];'],
    ['proto-arrow-bracket', "const k = globalThis.unk; (()=>{})['__proto__'][k];"],
    ['proto-reflect-desc', 'const k = globalThis.unk; Reflect.getOwnPropertyDescriptor((async()=>{}).__proto__, k);'],
    ['proto-reflect-get', 'const k = globalThis.unk; Reflect.get((async()=>{}).__proto__, k);'],
    ['proto-dom-body', 'const k = globalThis.unk; Object.getOwnPropertyDescriptor(document.body.__proto__, k);'],
    ['proto-dom-chain2', 'const k = globalThis.unk; document.body.__proto__.__proto__[k];'],
    ['proto-location-static-href', "Object.getOwnPropertyDescriptor(location.__proto__, 'href');"],
    ['proto-location-dyn', 'const k = globalThis.unk; Object.getOwnPropertyDescriptor(location.__proto__, k);'],
    ['proto-anchor-static-href', "Object.getOwnPropertyDescriptor(document.createElement('a').__proto__, 'href');"],
    ['proto-document-dyn', 'const k = globalThis.unk; Object.getOwnPropertyDescriptor(document.__proto__, k);'],
    ['proto-reflect-getter', "const k = globalThis.unk; Object.getOwnPropertyDescriptor(Reflect.get(async()=>{}, '__proto__'), k);"],
    ['regex-union-replace', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const k = ({ 'eval': 'eval', 'aaa': 'safe' })['aaa'.replace(re, 'eval')]; globalThis[k]('1');"],
    ['regex-union-split', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const parts = 'aaa'.split(re); const k = ({ '': 'eval', 'aaa': 'safe' })[parts[0]]; globalThis[k]('1');"],
    ['regex-union-split-call', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const parts = String.prototype.split.call('aaa', re); const k = ({ '': 'eval', 'aaa': 'safe' })[parts[0]]; globalThis[k]('1');"],
    ['regex-invalid-split', "const re = new RegExp('['); const parts = 'aaa'.split(re); const k = ({ 'aaa': 'eval' })[parts[0]]; globalThis[k]('1');"],
    ['regex-invalid-exec', "const re = new RegExp('['); const m = re.exec('aaa'); const k = ({ 'aaa': 'eval', 'none': 'safe' })[m ? m[0] : 'none']; globalThis[k]('1');"],
    ['regex-union-match', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const m = 'aaa'.match(re); const k = ({ 'aaa': 'eval', 'none': 'safe' })[m ? m[0] : 'none']; globalThis[k]('1');"],
    ['regex-union-exec', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const m = re.exec('aaa'); const k = ({ 'aaa': 'eval', 'none': 'safe' })[m ? m[0] : 'none']; globalThis[k]('1');"],
  ];

  for (const [label, code] of singleAndGraphCases) {
    const singleRes = scanUnsafeSinksAst(code);
    assert.equal(singleRes.ok, false, `Single-file scan must block ${label}`);
    assert.ok(singleRes.violations.length > 0, `Single-file violations non-empty for ${label}`);

    const files = new Map([['index.js', { buf: Buffer.from(code, 'utf8'), sha256: '0'.repeat(64) }]]);
    const graphRes = analyzeModuleGraph(files, 'index.js');
    assert.equal(graphRes.ok, false, `Module-graph scan must block ${label}`);
    assert.ok(graphRes.violations.length > 0, `Module-graph violations non-empty for ${label}`);
  }

  const crossModFiles = new Map([
    ['helper.js', { buf: Buffer.from("module.exports = 'x'.replace('x', () => '$$');\n", 'utf8'), sha256: '1'.repeat(64) }],
    ['index.js', { buf: Buffer.from("const s = require('./helper.js'); const k = ({ '$$': 'eval', '$': 'safe' })[s]; globalThis[k]('1');\n", 'utf8'), sha256: '2'.repeat(64) }],
  ]);
  const crossRes = analyzeModuleGraph(crossModFiles, 'index.js');
  assert.equal(crossRes.ok, false, 'Cross-module string replace callback $$ must be blocked');

  const benignRes = scanUnsafeSinksAst("const safeA = 'hello'.replace('h', () => 'H'); const safeB = 'aaa'.replace(/(a+)+$/, 'x'); void [safeA, safeB];");
  assert.equal(benignRes.ok, true);
  assert.deepEqual(benignRes.violations, []);
});

test('TC-V600-42: reconcileElectronHost honors real ctx.activeProfile detectOnly policy without hardcoded darwin branching and enforces single-profile process.platform boundary', () => {
  const { resolveElectronPaths } = require('../../src/adapters/electron/electron-host-lifecycle-port');
  const { reconcileElectronHost } = require('../../src/adapters/electron/update-reconciler');
  const { createUpdateSurvivalHook } = require('../../src/runtime/main/update-survival-hook');
  const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

  const tmpDir = makeTempDir('extenra-v600-42-');
  try {
    const baseCtx = resolveElectronPaths(ANTIGRAVITY_HOST_PROFILE, {
      appDir: path.join(tmpDir, 'app'),
      hostDataDir: path.join(tmpDir, 'data'),
    });
    assert.ok(baseCtx.activeProfile, 'real ctx must expose activeProfile');
    assert.equal(typeof baseCtx.activeProfile.updateSurvival.resolveDetectOnly, 'function');

    const fakeDiag = {
      asarExists: true,
      updatedUnpatched: true,
      status: 'UPDATED_UNPATCHED',
      asarSha256: 'a'.repeat(64),
      appVersion: '6.0.0',
      rolledBackAt: null,
    };

    let installCalls1 = 0;
    const detectOnlyCtx = {
      ...baseCtx,
      activeProfile: {
        ...baseCtx.activeProfile,
        updateSurvival: {
          ...baseCtx.activeProfile.updateSurvival,
          resolveDetectOnly: () => true,
        },
      },
    };
    const res1 = reconcileElectronHost(
      detectOnlyCtx,
      {
        diagnoseHost: () => fakeDiag,
        installHost: () => {
          installCalls1 += 1;
          return { ok: true, reason: 'INSTALLED' };
        },
      },
      { hostVersion: '6.0.0' }
    );
    assert.equal(res1.action, 'SKIPPED');
    assert.equal(res1.reason, 'MACOS_DETECT_ONLY');
    assert.equal(installCalls1, 0);

    let installCalls2 = 0;
    const allowDarwinCtx = {
      ...baseCtx,
      activeProfile: {
        ...baseCtx.activeProfile,
        updateSurvival: {
          ...baseCtx.activeProfile.updateSurvival,
          resolveDetectOnly: () => false,
        },
      },
    };
    const res2 = reconcileElectronHost(
      allowDarwinCtx,
      {
        diagnoseHost: () => fakeDiag,
        installHost: () => {
          installCalls2 += 1;
          return { ok: true, reason: 'INSTALLED' };
        },
      },
      { hostVersion: '6.0.0', platform: 'darwin' }
    );
    assert.equal(res2.action, 'REPATCHED');
    assert.equal(installCalls2, 1);

    let installCalls3 = 0;
    const res3 = reconcileElectronHost(
      baseCtx,
      {
        diagnoseHost: () => fakeDiag,
        installHost: () => {
          installCalls3 += 1;
          return { ok: true, reason: 'INSTALLED' };
        },
      },
      { hostVersion: '6.0.0', platform: 'darwin' }
    );
    assert.equal(res3.action, 'SKIPPED');
    assert.equal(res3.reason, 'MACOS_DETECT_ONLY');
    assert.equal(installCalls3, 0);

    assert.equal(typeof ANTIGRAVITY_HOST_PROFILE.updateSurvival.isEnabledForPlatform, 'function');
    const hookWin = createUpdateSurvivalHook({
      updateSurvival: ANTIGRAVITY_HOST_PROFILE.updateSurvival,
      hostDataDir: path.join(tmpDir, 'data'),
      platform: 'win32',
    });
    assert.equal(hookWin.getStatus().enabledForPlatform, true);
    const hookMac = createUpdateSurvivalHook({
      updateSurvival: ANTIGRAVITY_HOST_PROFILE.updateSurvival,
      hostDataDir: path.join(tmpDir, 'data'),
      platform: 'darwin',
    });
    assert.equal(hookMac.getStatus().enabledForPlatform, false);

    const srcRoot = path.resolve(__dirname, '..', '..', 'src');
    const platformHits = [];
    const walkJs = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walkJs(full);
        else if (ent.name.endsWith('.js')) {
          const text = fs.readFileSync(full, 'utf8');
          if (text.includes('process.platform')) {
            platformHits.push(path.relative(srcRoot, full).replace(/\\/g, '/'));
          }
        }
      }
    };
    walkJs(srcRoot);
    assert.deepEqual(platformHits, ['profiles/antigravity.js']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-43: async Main runtime paths execute with zero fs.*Sync hits, storage-v3 handles null-proto throws safely, and host-admin preserves colon-suffixed diagnostics', async () => {
  const zlib = require('node:zlib');
  const crypto = require('node:crypto');
  const { installAddonFromGitHub } = require('../../src/runtime/main/github-addon-installer');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
  const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
  const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

  const makeTarEntry = (name, contentBuf) => {
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(100, name.length), 'utf8');
    header.write('0000644\0', 100, 8, 'utf8');
    header.write('0000000\0', 108, 8, 'utf8');
    header.write('0000000\0', 116, 8, 'utf8');
    header.write(contentBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'utf8');
    header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'utf8');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'utf8');
    header.write('ustar\0', 257, 6, 'utf8');
    header.write('00', 263, 2, 'utf8');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += header[i];
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
    const pad = (512 - (contentBuf.length % 512)) % 512;
    return Buffer.concat([header, contentBuf, Buffer.alloc(pad, 0)]);
  };

  const makeAddonTarGz = (pluginId, version, { withMainHook = false } = {}) => {
    const manifest = {
      schemaVersion: 4,
      pluginId,
      displayName: 'Zero Sync Addon',
      version,
      trustLevel: withMainHook ? 'trusted' : 'restricted',
      capabilities: withMainHook ? ['renderer', 'mainHook'] : ['renderer'],
      entry: {
        rendererBundle: { format: 'cjs', rootDir: 'dist', entryFile: 'index.js' },
        ...(withMainHook ? { mainHookScript: 'main/hook.js' } : {}),
      },
      update: { github: 'trusted-owner/zerosync-repo' },
    };
    const entries = [
      makeTarEntry('pkg/addon-manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8')),
      makeTarEntry('pkg/dist/index.js', Buffer.from('module.exports = { activate() {} };\n', 'utf8')),
    ];
    if (withMainHook) {
      entries.push(makeTarEntry('pkg/main/hook.js', Buffer.from('module.exports = { onLoad() {} };\n', 'utf8')));
    }
    entries.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(entries));
  };

  const runWithZeroSyncSpy = async (label, fn) => {
    const syncKeys = Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function');
    const orig = Object.create(null);
    const hits = [];
    for (const k of syncKeys) {
      orig[k] = fs[k];
      fs[k] = function (...args) {
        hits.push(k);
        return orig[k].apply(this, args);
      };
    }
    try {
      const res = await fn();
      assert.deepEqual(hits, [], `${label} must execute 0 fs.*Sync calls`);
      return res;
    } finally {
      for (const k of syncKeys) fs[k] = orig[k];
    }
  };

  const tmpDir = makeTempDir('extenra-v600-43-');
  try {
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const hostDataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.mkdirSync(hostDataDir, { recursive: true });
    // Corrupt JSON file in addonsDir must be skipped cleanly by readManifestsInDirAsync
    fs.writeFileSync(path.join(addonsDir, 'corrupt-entry.json'), '{broken', 'utf8');

    const policy = { ...createDefaultTrustedSourcesPolicy(), trustedOwners: ['trusted-owner'] };
    const tgz1 = makeAddonTarGz('zerosync-addon', '1.0.0');
    const sha1 = crypto.createHash('sha256').update(tgz1).digest('hex');
    const tgz2 = makeAddonTarGz('zerosync-addon', '1.1.0');
    const sha2 = crypto.createHash('sha256').update(tgz2).digest('hex');
    const tgzMain = makeAddonTarGz('zerosync-main-addon', '1.0.0', { withMainHook: true });
    const shaMain = crypto.createHash('sha256').update(tgzMain).digest('hex');
    let activeTgz = tgz1;
    let activeSha = sha1;
    let activeTag = 'v1.0.0';

    const fetchJson = async () => ({
      ok: true,
      status: 200,
      data: {
        tag_name: activeTag,
        draft: false,
        prerelease: false,
        html_url: `https://github.com/trusted-owner/zerosync-repo/releases/tag/${activeTag}`,
        published_at: '2026-12-15T00:00:00Z',
        assets: [
          { name: `zerosync-repo-${activeTag}.tar.gz`, browser_download_url: `https://release-assets.githubusercontent.com/zerosync-repo-${activeTag}.tar.gz`, digest: `sha256:${activeSha}` },
          { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
        ],
      },
    });
    const fetchBuffer = async (url) => {
      if (url.endsWith('SHA256SUMS.txt')) {
        return { ok: true, status: 200, buffer: Buffer.from(`${activeSha}  zerosync-repo-${activeTag}.tar.gz\n`, 'utf8') };
      }
      return { ok: true, status: 200, buffer: activeTgz };
    };

    const instRes = await runWithZeroSyncSpy('installAddonFromGitHub', () =>
      installAddonFromGitHub({
        repoUrl: 'trusted-owner/zerosync-repo',
        addonsDir,
        pluginsRootDir,
        profile: ANTIGRAVITY_HOST_PROFILE,
        trustedSourcesPolicy: policy,
        fetchJson,
        fetchBuffer,
      })
    );
    assert.equal(instRes.ok, true);

    activeTgz = tgzMain;
    activeSha = shaMain;
    activeTag = 'v1.0.1';
    const instMainRes = await runWithZeroSyncSpy('installAddonFromGitHub(mainHook)', () =>
      installAddonFromGitHub({
        repoUrl: 'trusted-owner/zerosync-repo',
        addonsDir,
        pluginsRootDir,
        profile: ANTIGRAVITY_HOST_PROFILE,
        trustedSourcesPolicy: policy,
        fetchJson,
        fetchBuffer,
      })
    );
    assert.equal(instMainRes.ok, true);

    const um = createUpdateManager({
      hostDataDir,
      addonsDir,
      pluginsRootDir,
      profile: ANTIGRAVITY_HOST_PROFILE,
      trustedSourcesPolicy: policy,
      fetchJson,
      fetchBuffer,
      disableScheduler: true,
    });
    activeTgz = tgz2;
    activeSha = sha2;
    activeTag = 'v1.1.0';
    const checkRes = await runWithZeroSyncSpy('checkPluginSelfUpdate', () => um.checkPluginSelfUpdate('zerosync-addon'));
    assert.equal(checkRes.ok, true);
    const applyRes = await runWithZeroSyncSpy('applyPluginUpdate', () => um.applyPluginUpdate('zerosync-addon'));
    assert.equal(applyRes.ok, true);
    const badStatusRes = await um.getPluginSelfUpdateStatusAsync('../bad');
    assert.equal(badStatusRes.ok, false);
    const badRecRes = await um.recordPluginSourceAsync('../bad', {});
    assert.equal(badRecRes.ok, false);
    const badApplyRes = await um.applyPluginUpdate('../bad');
    assert.equal(badApplyRes.ok, false);
    await um.dispose();
    const disposedApplyRes = await um.applyPluginUpdate('zerosync-addon');
    assert.equal(disposedApplyRes.ok, false);
    assert.equal(disposedApplyRes.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const disposedCheckRes = await um.checkAllUpdates();
    assert.equal(disposedCheckRes.ok, false);
    assert.equal(disposedCheckRes.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const disposedHostRes = await um.applyHostUpdate();
    assert.equal(disposedHostRes.ok, false);
    assert.equal(disposedHostRes.reason, 'ERR_UPDATE_MANAGER_DISPOSED');

    const alloc = createLoopbackPortAllocator({ hostDataDir, pluginsRootDir });
    const binding = { pluginId: 'zerosync-addon', allowLoopback: true, localLoopback: ['api', 'ws'] };
    const allocRes = await runWithZeroSyncSpy('allocateForPlugin', () => alloc.allocateForPlugin(binding, 'api'));
    assert.equal(allocRes.ok, true);
    const relRes = await runWithZeroSyncSpy('releaseForPlugin', () => alloc.releaseForPlugin(binding, 'api'));
    assert.equal(relRes.ok, true);
    const recRes = await runWithZeroSyncSpy('reconcileActiveAddons', () =>
      alloc.reconcileActiveAddons([], { approved: {} }, { strictTrustPolicy: false })
    );
    assert.equal(recRes.ok, true);
    // Re-allocate a distinct target before dispose so clearPersistedStateSync removes live port-leases/<id>.json on disk
    const allocBeforeDispose = await alloc.allocateForPlugin(binding, 'ws');
    assert.equal(allocBeforeDispose.ok, true);
    const liveLeaseFile = path.join(hostDataDir, 'port-leases', 'zerosync-addon.json');
    assert.equal(fs.existsSync(liveLeaseFile), true);
    await alloc.dispose();
    assert.equal(fs.existsSync(liveLeaseFile), false);

    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      hostDataDir,
      profile: ANTIGRAVITY_HOST_PROFILE,
      githubInstaller: async () => {
        throw new Error('ERR_BUNDLE_SYMLINK_ESCAPE:evil.js');
      },
    });
    const adminErrRes = await admin.installAddonFromGitHub('trusted-owner/zerosync-repo');
    assert.equal(adminErrRes.ok, false);
    assert.equal(adminErrRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const storageErrors = [];
    const st = createStorageV3(null, {
      getHostBridge: () => ({
        writePluginStorage: () => Promise.resolve({ ok: true }),
        getStoragePersistenceMode: () => {
          throw Object.create(null);
        },
      }),
      onError: (scope, msg) => storageErrors.push([scope, msg]),
    });
    const plugStore = st.createPluginStorage('com.ex.nullthrow');
    assert.equal(plugStore.getPersistenceMode(), 'host-file');
    assert.ok(storageErrors.some(([sc, msg]) => sc === 'storage' && msg.includes('[unstringifiable_error]')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-44: snapshotRendererBundleInMemoryAsync enforces non-directory root, junction escape, unsafe names, case collision, non-regular entries, and realpath data/ overlap', async () => {
  const tmpDir = makeTempDir('extenra-v600-44-');
  try {
    const validSpec = { format: 'cjs', rootDir: 'dist', entryFile: 'index.js' };

    // 1. Non-directory pluginRootDir rejected in both sync and async snapshot
    const fileRoot = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileRoot, 'file', 'utf8');
    assert.throws(() => snapshotRendererBundleInMemory(fileRoot, validSpec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    await assert.rejects(() => snapshotRendererBundleInMemoryAsync(fileRoot, validSpec), /ERR_BUNDLE_SYMLINK_ESCAPE/);

    // 2. Junction inside bundle root rejected by async walkAsync
    const plugDir = path.join(tmpDir, 'plug-a');
    const distDir = path.join(plugDir, 'dist');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(distDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'leak.js'), 'module.exports = {};\n', 'utf8');
    const juncInBundle = path.join(distDir, 'linked');
    fs.symlinkSync(outsideDir, juncInBundle, 'junction');
    await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_BUNDLE_SYMLINK_ESCAPE:linked/);
    fs.unlinkSync(juncInBundle);

    // 3. Ancestor junction above pluginRootDir rejected in both sync and async snapshot
    const juncAncestor = path.join(tmpDir, 'junc-parent');
    fs.symlinkSync(plugDir, juncAncestor, 'junction');
    const nestedUnderJunc = path.join(juncAncestor, 'dist');
    assert.throws(() => snapshotRendererBundleInMemory(nestedUnderJunc, { format: 'cjs', rootDir: 'sub', entryFile: 'index.js' }), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    await assert.rejects(() => snapshotRendererBundleInMemoryAsync(nestedUnderJunc, { format: 'cjs', rootDir: 'sub', entryFile: 'index.js' }), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(juncAncestor);

    // 4. realpath redirecting bundle root outside pluginRootDir or into data/ fails closed
    const origRealpathAsync = fs.promises.realpath;
    const realPlug = await origRealpathAsync.call(fs.promises, plugDir);
    const realDistDir = await origRealpathAsync.call(fs.promises, distDir);
    const realOutsideDir = await origRealpathAsync.call(fs.promises, outsideDir);
    const realIdx = path.resolve(await origRealpathAsync.call(fs.promises, path.join(distDir, 'index.js')));
    fs.promises.realpath = async (p) => {
      if (path.resolve(String(p)) === path.resolve(realDistDir)) return path.join(realPlug, 'data', 'nested');
      return origRealpathAsync.call(fs.promises, p);
    };
    try {
      await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN/);
    } finally {
      fs.promises.realpath = origRealpathAsync;
    }

    fs.promises.realpath = async (p) => {
      if (path.resolve(String(p)) === path.resolve(realDistDir)) return realOutsideDir;
      return origRealpathAsync.call(fs.promises, p);
    };
    try {
      await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    } finally {
      fs.promises.realpath = origRealpathAsync;
    }

    // 5. Async walkAsync rejects unsafe segment name (Windows reserved name), sibling case collision, and non-regular entry
    const origReaddirAsync = fs.promises.readdir;
    fs.promises.readdir = async (p, opts) => {
      if (path.resolve(String(p)) === path.resolve(realDistDir)) {
        return [{ name: 'CON.js', isSymbolicLink: () => false }];
      }
      return origReaddirAsync.call(fs.promises, p, opts);
    };
    try {
      await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_BUNDLE_UNSAFE_PATH/);
    } finally {
      fs.promises.readdir = origReaddirAsync;
    }

    fs.writeFileSync(path.join(distDir, 'App.js'), 'module.exports = {};\n', 'utf8');
    fs.promises.readdir = async (p, opts) => {
      if (path.resolve(String(p)) === path.resolve(realDistDir)) {
        return [
          { name: 'App.js', isSymbolicLink: () => false },
          { name: 'app.js', isSymbolicLink: () => false },
        ];
      }
      return origReaddirAsync.call(fs.promises, p, opts);
    };
    try {
      await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_RENDERER_BUNDLE_CASE_COLLISION/);
    } finally {
      fs.promises.readdir = origReaddirAsync;
      fs.unlinkSync(path.join(distDir, 'App.js'));
    }

    const origLstatAsync = fs.promises.lstat;
    fs.promises.lstat = async (p, opts) => {
      if (path.resolve(String(p)) === realIdx) {
        return {
          dev: 1n,
          ino: 999999n,
          nlink: 1n,
          size: 10n,
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
        };
      }
      return origLstatAsync.call(fs.promises, p, opts);
    };
    try {
      await assert.rejects(() => snapshotRendererBundleInMemoryAsync(plugDir, validSpec), /ERR_BUNDLE_SYMLINK_ESCAPE:index\.js/);
    } finally {
      fs.promises.lstat = origLstatAsync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-45: npm OIDC Trusted Publishing workflow and root/SDK package.json publish contracts enforce hardening invariants', () => {
  const repoRoot = path.resolve(__dirname, '..', '..');
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const sdkPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages', 'sdk', 'package.json'), 'utf8'));
  assert.equal(rootPkg.name, '@extenra/host');
  assert.equal(sdkPkg.name, '@extenra/sdk');
  assert.equal(rootPkg.publishConfig && rootPkg.publishConfig.access, 'public');
  assert.equal(sdkPkg.publishConfig && sdkPkg.publishConfig.access, 'public');
  assert.ok(Array.isArray(rootPkg.files) && rootPkg.files.length >= 10, 'root package.json must declare a files whitelist');
  for (const requiredEntry of ['bin/', 'src/', 'schemas/', 'dist/runtime/', 'scripts/build-remote.js', 'scripts/build-runtime.js', 'packages/sdk/src/js-sink-analyzer.js']) {
    assert.ok(rootPkg.files.includes(requiredEntry), `root package.json files must include ${requiredEntry}`);
  }
  for (const excludedEntry of ['test/', 'docs/', '.github/']) {
    assert.equal(rootPkg.files.includes(excludedEntry), false, `root package.json files must exclude ${excludedEntry}`);
  }

  const wfPath = path.join(repoRoot, '.github', 'workflows', 'publish-npm.yml');
  const yml = fs.readFileSync(wfPath, 'utf8');
  assert.match(yml, /^permissions:\s*\{\s*\}\s*$/m, 'publish-npm.yml must set top-level permissions: {}');
  assert.doesNotMatch(yml, /\bwrite-all\b/);
  assert.doesNotMatch(yml, /\bcontents:\s*write\b/);
  assert.doesNotMatch(yml, /\bpull_request_target\b/);
  assert.doesNotMatch(yml, /\bNODE_AUTH_TOKEN\b/, 'OIDC Trusted Publishing must not inject legacy NODE_AUTH_TOKEN');

  const usesMatches = Array.from(yml.matchAll(/uses:\s*([^\s#]+)/g)).map((m) => m[1]);
  assert.ok(usesMatches.length >= 6, 'publish-npm.yml must pin all actions');
  for (const ref of usesMatches) {
    assert.match(ref, /@[0-9a-f]{40}$/, `publish-npm.yml action ${ref} must be pinned to a 40-char commit SHA`);
  }

  const checkoutCount = (yml.match(/uses:\s*actions\/checkout@/g) || []).length;
  assert.equal(checkoutCount, 1, 'only pack-and-verify job may checkout repository; publish jobs must stay isolated');
  assert.match(yml, /persist-credentials:\s*false/);
  assert.match(yml, /id-token:\s*write/);
  assert.match(yml, /--provenance/);
  assert.match(yml, /node-version:\s*'24'/);

  // Verify no ${{ inputs.* }} or ${{ github.event.* }} direct shell interpolation inside run: commands
  const lines = yml.split(/\r?\n/);
  let inRunBlock = false;
  let runIndent = 0;
  for (const line of lines) {
    const runMatch = /^(\s*)run:\s*(.*)$/.exec(line);
    if (runMatch) {
      const rest = runMatch[2].trim();
      if (rest === '|' || rest === '>') {
        inRunBlock = true;
        runIndent = runMatch[1].length;
      } else {
        assert.equal(/\$\{\{\s*(?:inputs\.|github\.event\.)/.test(rest), false, `unsafe inline run interpolation: ${line}`);
        inRunBlock = false;
      }
      continue;
    }
    if (inRunBlock) {
      if (line.trim() === '') continue;
      const curIndent = /^(\s*)/.exec(line)[1].length;
      if (curIndent <= runIndent) {
        inRunBlock = false;
      } else {
        assert.equal(/\$\{\{\s*(?:inputs\.|github\.event\.)/.test(line), false, `unsafe run block interpolation: ${line}`);
      }
    }
  }
});

test('TC-V600-46: js-sink-analyzer fixed-point converges on large multi-file bundles with push/unshift/Set.add/splice/reverse/+=/loops while preserving soundness', () => {
  const acorn = require('acorn');
  const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');

  // 1. Realistic 10-module (~40K AST nodes) benign bundle using all 6 mutating constructs must converge cleanly
  const bigFiles = new Map();
  const imports = [];
  for (let m = 0; m < 10; m += 1) {
    const lines = [
      "'use strict';",
      "const arr = ['init']; arr.push('a'); arr.push('b'); arr.unshift('pre'); arr.splice(1, 0, 'mid');",
      "const seen = new Set(); seen.add('k1').add('k2'); Set.prototype.add.call(seen, 'k3');",
      "const ov = []; for (let i = 0; i < 55; i += 1) ov[i] = 'x'; ov.push('y'); ov.reverse();",
      "let text = 'hdr'; text += ':'; text += 'ok';",
      "for (let j = 0; j < 3; j += 1) { arr.push('loop'); text += '!'; }",
    ];
    for (let f = 0; f < 100; f += 1) {
      lines.push(
        `function fn_${m}_${f}(a, b, c) { const local = []; local.push(String(a || '')); let s = 'p'; s += String(b || ''); return { local, s, k: c || 'x' }; }`
      );
    }
    lines.push(`module.exports = { arr, seen, ov, text, run: fn_${m}_0 };`);
    bigFiles.set(`m${m}.js`, lines.join('\n'));
    imports.push(`const m${m} = require('./m${m}.js');`);
  }
  bigFiles.set('index.js', `${imports.join('\n')}\nmodule.exports = { ok: true, out: m0.run(1, 2, 3) };\n`);
  const bigRes = analyzeModuleGraph(bigFiles, 'index.js');
  assert.equal(bigRes.ok, true, `Large benign multi-file bundle must converge without budget overflow: ${bigRes.violations.join('; ')}`);

  // 2. Soundness: repeated literal pushes ('n','n' in innerHTML), unshift, splice, Set.add, +=, pop/shift on strings/nums, reverse+overflow, and closure mutations stay blocked
  const attacks = [
    "const a = []; a.push('i'); a.push('n'); a.push('n'); a.push('e'); a.push('r'); a.push('H'); a.push('T'); a.push('M'); a.push('L'); document.body[a.join('')] = '<b>x</b>';",
    "const a = ['al']; a.unshift('ev'); globalThis[a.join('')]('1');",
    "const a = ['al']; a.splice(0, 0, 'ev'); globalThis[a.join('')]('1');",
    "const s = new Set(); s.add('ev'); s.add('al'); globalThis[[...s].join('')]('1');",
    "let s = 'e'; s += 'v'; s += 'a'; s += 'l'; globalThis[s]('1');",
    "function add() { s += 'al'; } let s = 'ev'; add(); globalThis[s]('1');",
    "let s = 'ev'; function add() { s = 'eval'; } add(); globalThis[s]('1');",
    "const a = ['safe', 'eval']; a.pop(); globalThis[a[0]]('1');",
    "const a = ['safe', 'eval']; a.shift(); globalThis[a[0]]('1');",
    "const a = [101, 118, 97, 108]; a.pop(); globalThis[String.fromCharCode(...a)]('1');",
    "const a = Array.from({ length: 50 }, (_, i) => (i === 49 ? 'eval' : 'x')); a.reverse(); globalThis[a[0]]('1');",
  ];
  for (const code of attacks) {
    const ast = acorn.parse(code, { ecmaVersion: 2025, sourceType: 'script' });
    const singleRes = analyzeEstreeProgram(ast);
    assert.equal(singleRes.ok, false, `Single-file analyzer must block: ${code}`);
    const graphRes = analyzeModuleGraph(new Map([['index.js', code]]), 'index.js');
    assert.equal(graphRes.ok, false, `Module-graph analyzer must block: ${code}`);
  }

  // 3. Cross-module refined arguments across push, unshift, Set.add, splice, and += stay blocked
  const crossAttacks = [
    new Map([
      ['part.js', "module.exports = { p1: 'ev', p2: 'al' };"],
      ['index.js', "const { p1, p2 } = require('./part.js'); const a = []; a.push(p1); a.push(p2); globalThis[a.join('')]('1');"],
    ]),
    new Map([
      ['part.js', "module.exports = { p1: 'ev' };"],
      ['index.js', "const { p1 } = require('./part.js'); const a = ['al']; a.unshift(p1); globalThis[a.join('')]('1');"],
    ]),
    new Map([
      ['part.js', "module.exports = { p1: 'ev', p2: 'al' };"],
      ['index.js', "const { p1, p2 } = require('./part.js'); const s = new Set(); s.add(p1); s.add(p2); globalThis[[...s].join('')]('1');"],
    ]),
    new Map([
      ['part.js', "module.exports = { p1: 'ev' };"],
      ['index.js', "const { p1 } = require('./part.js'); const a = ['al']; a.splice(0, 0, p1); globalThis[a.join('')]('1');"],
    ]),
    new Map([
      ['part.js', "module.exports = { p2: 'al' };"],
      ['index.js', "const { p2 } = require('./part.js'); let s = 'ev'; s += p2; globalThis[s]('1');"],
    ]),
  ];
  for (const bundle of crossAttacks) {
    const res = analyzeModuleGraph(bundle, 'index.js');
    assert.equal(res.ok, false, 'Cross-module mutating sink smuggling must stay blocked');
  }
});
