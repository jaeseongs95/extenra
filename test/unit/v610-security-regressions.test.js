'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const policy = require('../../packages/sdk/src/analyzer-policy');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const buildRuntime = require('../../scripts/build-runtime');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const {
  readSettingsFileSnapshot,
  readSettingsFileSnapshotAsync,
  writeSettingsFileSnapshot,
  writeSettingsFileSnapshotAsync,
} = require('../../src/runtime/main/settings-bridge');
const { removeManifestEntryNoFollow } = require('../../src/adapters/electron/electron-addon-store-port');
const { verifyDistRuntimeTreeIntegrity, applyHostUpdate } = require('../../src/runtime/main/host-self-updater');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
const { createScopedTrustedTypesGuard } = require('../../src/adapters/remote-web/trusted-types-guard');
const { filterSafeNodeOptions, buildUnpackagedBootstrapSource } = require('../../src/adapters/electron/env-launcher-transport');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const domGuard = require('../../src/adapters/remote-web/dom-guard');
const { buildMv3ExtensionManifest } = require('../../src/adapters/remote-web/extension-manifest');
const promiseSafe = require('../../src/runtime/renderer/promise-safe');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

function withPatchedProto(proto, key, descriptor, fn) {
  const prev = Object.getOwnPropertyDescriptor(proto, key);
  Object.defineProperty(proto, key, { configurable: true, ...descriptor });
  const restore = () => {
    if (prev) Object.defineProperty(proto, key, prev);
    else delete proto[key];
  };
  try {
    const res = fn();
    if (res && typeof res.then === 'function') return res.finally(restore);
    restore();
    return res;
  } catch (err) {
    restore();
    throw err;
  }
}

function analyzeSingle(code) {
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  return analyzeEstreeProgram(ast);
}

function analyzeFiles(files, entry = 'index.js') {
  const map = new Map();
  for (const [k, v] of Object.entries(files)) {
    map.set(k, { buf: Buffer.from(v, 'utf8') });
  }
  return analyzeModuleGraph(map, entry, { acorn });
}

test('zero-dependency AST gate blocks all 25 indirect execution, timer, loader, and reflection vectors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0203', (t) => {
  const dir = makeTempDir(t, 'extenra-zerodep-');
  const vectors = [
    ['v01_fn_proto_alias_ctor.js', "const fp = Function.prototype; const C = fp.constructor; C('return 1')();"],
    ['v02_fndecl_ctor.js', "function f() {} const C = f.constructor; C('return 1')();"],
    ['v03_builtin_fn_ctor.js', "const C = Object.prototype.toString.constructor; C('return 1')();"],
    ['v04_seq_ctor.js', "function f() {} (0, f.constructor)('return 1')();"],
    ['v05_destr_ctor.js', "const { constructor: C } = Object.prototype.toString; C('return 1')();"],
    ['v06_setTimeout_var.js', "const code = '1+1'; setTimeout(code, 0);"],
    ['v07_setTimeout_tpl.js', 'setTimeout(`1+1`, 0);'],
    ['v08_setTimeout_bin.js', "setTimeout('1' + '+1', 0);"],
    ['v09_global_setTimeout.js', "globalThis.setTimeout('1+1', 0);"],
    ['v10_module_alias_req.js', "const m = module; m.require('node:vm');"],
    ['v11_module_destr_req.js', "const { require: r } = module; r('node:vm');"],
    ['v12_req_main_req.js', "require.main.require('node:vm');"],
    ['v13_reflect_get_apply.js', "Reflect.get.apply(null, [process, 'getBuiltinModule'])('node:vm');"],
    ['v14_reflect_get_bind.js', "const g = Reflect.get.bind(null, process); g('getBuiltinModule')('node:vm');"],
    ['v15_global_process_trim.js', "globalThis.process['getBuiltinModule'.trim()]('node:vm');"],
    ['v16_global_global_trim.js', "globalThis.globalThis['eval'.trim()]('1+1');"],
    ['v17_box_process_fromCodePoint.js', "const box = { p: process }; box.p[String.fromCodePoint(103,101,116,66,117,105,108,116,105,110,77,111,100,117,108,101)]('node:vm');"],
    ['v18_arr_global_slice.js', "const a = [globalThis]; a[0]['xeval'.slice(1)]('1+1');"],
    ['v19_symbol_reassign_spoof.js', "let k = Symbol.for('x'); k = 'xeval'.slice(1); globalThis[k]('1+1');"],
    ['v20_destr_getOwnPropDescs.js', "const { getOwnPropertyDescriptors: g } = Object; const d = g(process); const k = 'xgetBuiltinModule'.slice(1); d[k].value('node:vm');"],
    ['v21_destr_process_binding.js', "const { binding } = process; binding('fs');"],
    ['v22_iife_process_atob.js', "(() => process)[atob('Z2V0QnVpbHRpbk1vZHVsZQ==')]('node:vm');"],
    ['v23_object_assign_global.js', "const copy = Object.assign({}, globalThis); copy['xeval'.slice(1)]('1+1');"],
    ['v24_reflect_construct_ctor.js', "Reflect.construct(Object.prototype.toString.constructor, ['return 1'])();"],
    ['v25_direct_eval.js', "eval('1+1');"],
  ];
  assert.equal(vectors.length, 25);
  for (const [name, code] of vectors) {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, `'use strict';\n${code}\n`, 'utf8');
    const viols = buildRuntime.scanAstZeroDepFile(filePath, { rootDir: dir });
    assert.ok(Array.isArray(viols) && viols.length >= 1, `expected zero-dep AST gate to block ${name}`);
  }
}));

test('AnalyzerPolicyV1 enforces DOM rule classification, ASCII-only Blob MIME validation, parse errors, and policy version checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0204', () => {
  const domMessages = [
    'Forbidden DOM call: document.write',
    'Forbidden DOM attribute: srcdoc',
    'Forbidden DOM command: execCommand',
    'Forbidden call: serviceWorker.register',
    'Forbidden attribute node sink: setAttributeNode',
    'Forbidden Object.assign sink: innerHTML',
    'Forbidden descriptor sink: outerHTML',
    'Forbidden Reflect.defineProperty descriptor sink: innerHTML',
  ];
  for (const msg of domMessages) {
    const diag = policy.classifyViolationMessage(msg, 'index.js');
    assert.equal(diag.ruleId, policy.RULE_IDS.DOM, `expected EXA-DOM-001 for "${msg}", got ${diag.ruleId}`);
    assert.equal(diag.tier, policy.RULE_TIERS.CONFIRMED_SINK);
  }

  for (const badMime of [
    'text/plain\r\n;charset=utf-8',
    'text/plain\u00a0;charset=utf-8',
    'text/plain\n',
    'text/html',
    'application/octet-stream',
    '',
    null,
  ]) {
    assert.equal(policy.isSafeNonExecutableBlobMime(badMime), false, `expected MIME rejected: ${JSON.stringify(badMime)}`);
  }
  assert.equal(policy.isSafeNonExecutableBlobMime('text/plain; charset=utf-8'), true);

  for (const badMimeLiteral of ["'text/plain\\r\\n;charset=utf-8'", "'text/plain\\u00a0;charset=utf-8'"]) {
    const res = analyzeSingle(`const u = URL.createObjectURL(new Blob(['x'], { type: ${badMimeLiteral} })); const a = document.createElement('a'); a.href = u;`);
    assert.equal(res.ok, false, `analyzer must block Blob MIME ${badMimeLiteral}`);
  }

  const badJs = analyzeFiles({ 'index.js': 'const broken = {' });
  assert.equal(badJs.ok, false);
  assert.ok(badJs.diagnostics.some((d) => d.ruleId === policy.RULE_IDS.PARSE));

  const badJson = analyzeFiles({ 'index.js': "require('./bad.json');", 'bad.json': '{ invalid' });
  assert.equal(badJson.ok, false);
  assert.ok(badJson.diagnostics.some((d) => d.ruleId === policy.RULE_IDS.PARSE));

  assert.equal(policy.validatePolicyVersion(undefined).ok, true);
  assert.equal(policy.validatePolicyVersion(null).ok, true);
  assert.equal(policy.validatePolicyVersion(1).ok, true);
  assert.equal(policy.validatePolicyVersion('1').ok, true);
  for (const badVer of [0, -1, 2, 1.5, '0', '2', ' 1', '1\n', '1 ', '', true, {}, []]) {
    const vr = policy.validatePolicyVersion(badVer);
    assert.equal(vr.ok, false, `expected policy version rejected: ${JSON.stringify(badVer)}`);
    assert.equal(vr.reason, policy.POLICY_ERROR_CODES.UNSUPPORTED_POLICY_VERSION);
  }
}));

test('static analyzer blocks numeric coercion, JSON.stringify variants, cyclic graphs, unicode surrogate strips, and 25th candidates', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0205', () => {
  const blocked = [
    ['fn-length-idx', 'function f(a, b) {} const arr = ["safe", "eval"]; window[arr[f.length - 1]]("1");'],
    ['ta-length-idx', 'const u = new Uint8Array(2); const arr = ["safe", "eval"]; window[arr[u.length - 1]]("1");'],
    ['unary-plus-str', 'const s = +"0"; window[["eval", "safe"][s]]("1");'],
    ['bool-idx-math', 'window[["eval", "safe"][+false]]("1");'],
    ['json-fn-union', 'const o = cond ? { a: () => 1 } : { a: "x" }; const s = JSON.stringify(o); const t = ["s0","s1","innerHTML"]; el[t[s.length]] = x;'],
    ['json-prop-fn-union', 'const o = { a: cond ? () => 1 : "x" }; const s = JSON.stringify(o); window[s === "{}" ? "eval" : "safe"]("1");'],
    ['json-own-tojson', 'const o = cond ? { toJSON() { return "eval"; } } : { a: 1 }; window[JSON.stringify(o).slice(1, -1)]("1");'],
    ['json-fn-arr', 'const a = [cond ? () => 1 : "x"]; const s = JSON.stringify(a); window[s === "[null]" ? "eval" : "safe"]("1");'],
    ['json-empty-arr', 'const s = JSON.stringify({ a: [] }); const t = ["s0","s1","s2","s3","s4","s5","s6","s7","eval"]; window[t[s.length]]("1");'],
    ['json-empty-obj', 'const s = JSON.stringify({ a: {} }); const t = ["s0","s1","s2","s3","s4","s5","s6","s7","eval"]; window[t[s.length]]("1");'],
    ['json-regex', 'const s = JSON.stringify({ a: /x/ }); const t = ["s0","s1","s2","s3","s4","s5","s6","s7","eval"]; window[t[s.length]]("1");'],
    ['json-space-obj', 'const s = JSON.stringify({ a: 1 }, null, cond ? {} : 2); const t = ["s0","s1","s2","s3","s4","s5","s6","s7","eval"]; window[t[s.length]]("1");'],
    ['json-space-arr', 'const s = JSON.stringify({ a: 1 }, null, cond ? [] : 2); const t = ["s0","s1","s2","s3","s4","s5","s6","s7","eval"]; window[t[s.length]]("1");'],
    ['json-nested-empty-arr', 'const s = JSON.stringify([[]]); const t = ["s0","s1","s2","s3","eval"]; window[t[s.length]]("1");'],
    ['cyc-obj-self', 'const o = {}; o.self = o; window[JSON.stringify(o)]("1");'],
    ['cyc-obj-wrap', 'const o = { a: 1 }; o.self = { back: o }; window[JSON.stringify(o)]("1");'],
    ['cyc-arr-push', 'const a = [1]; a.push(a); window[JSON.stringify(a)]("1");'],
    ['cyc-arr-wrap', 'const a = [1]; a.push([a]); window[JSON.stringify(a)]("1");'],
    ['surrogate-strip-eval', 'const s = "e\\uD83D\\uDE00val".replace(/\\uD83D\\uDE00/gu, ""); window[s]("1");'],
    ['candidate-25th-eval', `let k = 'a'; ${Array.from({ length: 24 }, (_, i) => `if (c${i}) k = 's${i}';`).join(' ')} if (c24) k = 'eval'; window[k]('1');`],
  ];
  for (const [label, code] of blocked) {
    assert.equal(analyzeSingle(code).ok, false, `expected blocked: ${label}`);
  }
  const benign = [
    'const s = String("textContent").toString().valueOf().normalize("NFC"); el[s] = x;',
    'const emptyRe = new RegExp(); el["textContent".replace(emptyRe, "")] = x;',
    'const o = { a: 1 }; o.b = o.a; window[JSON.stringify(o)]("1");',
    'const s = BigInt("10").toString(16); el[s] = x;',
  ];
  for (const code of benign) {
    const res = analyzeSingle(code);
    assert.equal(res.ok, true, `expected benign allowed: ${code} -> ${JSON.stringify(res.violations)}`);
  }
}));

test('static analyzer blocks typed-array aliasing, entries spread, and container coercion bypasses', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0206', () => {
  const blocked = [
    ['u8-slice', 'const u = new Uint8Array([101, 118, 97, 108]); const s = new TextDecoder().decode(u.slice(0)); window[s]("1");'],
    ['u8-subarray-write', 'const u = new Uint8Array([101, 118, 97, 108]); const sub = u.subarray(0); sub[0] = 101; const s = new TextDecoder().decode(u); window[s]("1");'],
    ['entries-spread', 'const o = { eval: 1 }; const k = [...Object.entries(o)][0][0]; window[k]("1");'],
    ['from-entries-dyn', 'const o = Object.fromEntries([[dynKey, "eval"]]); window[o.x]("1");'],
    ['set-delete-readd', 'const s = new Set(["safe"]); s.delete("safe"); s.add("ev" + "al"); window[[...s][0]]("1");'],
    ['map-get-dyn', 'const m = new Map(); m.set("a", "safe"); m.set(dynKey, "eval"); window[m.get("a")]("1");'],
  ];
  for (const [label, code] of blocked) {
    assert.equal(analyzeSingle(code).ok, false, `expected blocked: ${label}`);
  }
  const benign = [
    'const u = new Uint8Array([1, 2, 3]); const copy = u.slice(0); el.textContent = String(copy.length);',
    'const pairs = [...Object.entries({ alpha: 1, beta: 2 })]; el.textContent = pairs[0][0];',
    'const s = new Set(["safe"]); s.delete("safe"); s.add("ok"); el.textContent = [...s][0];',
    'const m = new Map(); m.set("a", "safe"); el.textContent = m.get("a");',
  ];
  for (const code of benign) {
    const res = analyzeSingle(code);
    assert.equal(res.ok, true, `expected benign allowed: ${code} -> ${JSON.stringify(res.violations)}`);
  }
}));

test('static analyzer blocks executable Blob URLs, setter escapes, Map alias clear, lexical shadowing, and importScripts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0207', () => {
  const blocked = [
    ['blob-html', 'const u = URL.createObjectURL(new Blob(["<b>x</b>"], { type: "text/html" })); const a = document.createElement("a"); a.href = u;'],
    ['blob-svg-concat', 'const u = URL.createObjectURL(new Blob(["<svg/>"], { type: "image/" + "svg+xml" })); location.href = u;'],
    ['push-setter', 'const target = {}; Object.defineProperty(target, "x", { set(v) { const a = document.createElement("a"); a.href = v; } }); const list = []; list.push(target); list[0].x = "javascript:alert(1)";'],
    ['box-ret-setter', 'function box(o) { Object.defineProperty(o, "x", { set(v) { el.innerHTML = v; } }); return o; } const b = box({}); b.x = globalThis.u;'],
    ['map-alias-clear', 'const m = new Map(); const a = m; a.set("k", "eval"); a.clear(); window[m.get("k")]("1");'],
    ['lexical-shadow', 'function outer(safeFn) { return function inner(safeFn) { return safeFn; }; } const id = outer(() => "ok"); location.href = id("javascript:alert(1)");'],
    ['import-scripts', 'importScripts("https://cdn.example/evil.js");'],
    ['plus-assign-eval', 'let k = "ev"; k += "al"; window[k]("1");'],
  ];
  for (const [label, code] of blocked) {
    assert.equal(analyzeSingle(code).ok, false, `expected blocked: ${label}`);
  }
  const benign = [
    'const u = new Uint8Array([1, 2, 3]); const copy = u.slice(0); el.textContent = String(copy.length);',
    'const pairs = [...Object.entries({ alpha: 1, beta: 2 })]; el.textContent = pairs[0][0];',
    'const s = new Set(["safe"]); s.delete("safe"); s.add("ok"); el.textContent = [...s][0];',
    'const m = new Map(); m.set("a", "safe"); el.textContent = m.get("a");',
  ];
  for (const code of benign) {
    const res = analyzeSingle(code);
    assert.equal(res.ok, true, `expected benign allowed: ${code} -> ${JSON.stringify(res.violations)}`);
  }
}));

test('trust revocation cleans up active main hooks, renderer registrations, and refuses revoked privileged access', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0208', async (t) => {
  const dir = makeTempDir(t, 'extenra-revoke-');
  const pluginDir = path.join(dir, 'revoke-demo');
  fs.mkdirSync(pluginDir, { recursive: true });
  const flagFile = path.join(dir, 'disposed.flag');
  const hookFile = path.join(pluginDir, 'hook.js');
  fs.writeFileSync(
    hookFile,
    `'use strict';\nconst fs = require('node:fs');\nmodule.exports = { activate() {}, dispose() { fs.writeFileSync(${JSON.stringify(flagFile)}, '1', 'utf8'); } };\n`,
    'utf8'
  );

  const runner = createMainHookRunner({
    pluginsRootDir: dir,
    strictTrustPolicy: false,
    mainHookTimeoutMs: 500,
  });
  const addon = {
    pluginId: 'revoke-demo',
    manifest: {
      schemaVersion: 4,
      pluginId: 'revoke-demo',
      displayName: 'Revoke Demo',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['main'],
      entry: { mainHookScript: 'hook.js' },
    },
    resolvedEntries: { mainHookScript: hookFile },
  };
  await runner.reconcile([addon], {});
  assert.deepEqual(runner.getActivePluginIds(), ['revoke-demo']);
  await runner.reconcile([], {});
  assert.deepEqual(runner.getActivePluginIds(), []);
  assert.equal(fs.existsSync(flagFile), true);
  await runner.disposeAll();

  const strictRunner = createMainHookRunner({
    pluginsRootDir: dir,
    strictTrustPolicy: true,
    mainHookTimeoutMs: 500,
  });
  await strictRunner.reconcile([addon], { approved: {} });
  assert.deepEqual(strictRunner.getActivePluginIds(), []);
  await strictRunner.disposeAll();

  const bundleSrcDir = path.join(pluginDir, 'src');
  fs.mkdirSync(bundleSrcDir, { recursive: true });
  fs.writeFileSync(path.join(bundleSrcDir, 'index.js'), "'use strict'; module.exports = function () {};\n", 'utf8');

  const deactivated = [];
  const injector = createRendererInjector({
    kernelBundleSource: "'use strict'; globalThis.__addonHostKernel = { boot: () => ({ ok: true }), registerPlugin: () => ({ ok: true }), disposePlugin: () => ({ ok: true }) };",
    originResolver: {
      isSessionAllowed: () => true,
      isAllowedUrl: () => true,
      getState: () => ({ docGenId: 1, nonce: '0123456789abcdef0123', url: 'http://127.0.0.1:1234/' }),
      rotateGeneration: () => ({ docGenId: 1, nonce: '0123456789abcdef0123', url: 'http://127.0.0.1:1234/' }),
      clearWebContents: () => {},
    },
    strictTrustPolicy: false,
    onPluginDeactivated: (pid) => {
      deactivated.push(pid);
    },
    planProvider: () => ({
      active: [
        {
          pluginId: 'revoke-demo',
          manifest: {
            schemaVersion: 4,
            pluginId: 'revoke-demo',
            displayName: 'Revoke Demo',
            version: '1.0.0',
            trustLevel: 'trusted',
            compatibility: { apiVersion: 3, surfaces: ['desktop'] },
            permissions: { net: { httpsHosts: ['api.example.com'] } },
            entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          },
          resolvedEntries: { pluginRootDir: pluginDir, rendererBundleRoot: bundleSrcDir },
        },
      ],
    }),
    policyProvider: () => ({ approved: {} }),
  });
  const execInWorld = async (_worldId, scripts) => {
    const code = Array.isArray(scripts) && scripts[0] ? String(scripts[0].code || '') : '';
    if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'rn-0123456789abcdef' };
    return { ok: true };
  };
  const fakeWc = {
    id: 42,
    isDestroyed: () => false,
    getURL: () => 'http://127.0.0.1:1234/',
    on() {},
    removeListener() {},
    executeJavaScriptInIsolatedWorld: execInWorld,
    mainFrame: { executeJavaScriptInIsolatedWorld: execInWorld },
  };
  injector.attachWebContents(fakeWc);
  await injector.scheduleSync(fakeWc);
  assert.equal(injector.getPluginNetBinding(42, 'revoke-demo') !== null, true);
  injector.revokePluginImmediately('revoke-demo');
  assert.equal(injector.getPluginNetBinding(42, 'revoke-demo'), null);
  assert.equal(injector.getTrustedSettingsBinding(42, 'revoke-demo'), null);
  assert.equal(injector.getTrustedConfigBinding(42, 'revoke-demo'), null);
  assert.equal(injector.getTrustedSecretsBinding(42, 'revoke-demo'), null);
  assert.equal(injector.getPluginStorageBinding(42, 'revoke-demo'), null);
  assert.deepEqual(deactivated, ['revoke-demo']);
  const notifyPayloads = [];
  const trustPolicyPath = path.join(dir, 'trust-policy.json');
  fs.writeFileSync(
    trustPolicyPath,
    JSON.stringify({ schemaVersion: 2, approved: { 'revoke-demo': { sha256: 'a'.repeat(64) } } }),
    'utf8'
  );
  const adminSvc = createHostAdminService({
    addonsDir: path.join(dir, 'addons'),
    pluginsRootDir: dir,
    trustPolicyPath,
    onPolicyOrAddonsChanged: (info) => {
      notifyPayloads.push(info);
    },
  });
  const revRes = await adminSvc.revokeAddonTrust('revoke-demo');
  assert.equal(revRes.ok, true);
  assert.equal(revRes.revoked, true);
  assert.deepEqual(notifyPayloads, [{ revokedPluginId: 'revoke-demo' }]);
  injector.dispose();
}));

test('settings-bridge enforces plaintext secret rejection even when Object.prototype.rejectSecrets is polluted false', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0209', async (t) => {
  const dir = makeTempDir(t, 'extenra-settings-m40-');
  const filePath = path.join(dir, 'prefs.json');
  const secretPayload = JSON.stringify({ githubToken: 'ghp_' + 'a1b2c3d4e5'.repeat(4) });
  const spec = { fileName: 'prefs.json', maxBytes: 8192 };

  await withPatchedProto(Object.prototype, 'rejectSecrets', { value: false }, async () => {
    const writeSync = writeSettingsFileSnapshot(dir, spec, secretPayload);
    assert.equal(writeSync.ok, false);
    assert.equal(writeSync.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const writeAsync = await writeSettingsFileSnapshotAsync(dir, spec, secretPayload);
    assert.equal(writeAsync.ok, false);
    assert.equal(writeAsync.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    fs.writeFileSync(filePath, secretPayload, 'utf8');
    const readSync = readSettingsFileSnapshot(dir, spec);
    assert.equal(readSync.status, 'error');
    assert.equal(readSync.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const readAsync = await readSettingsFileSnapshotAsync(dir, spec);
    assert.equal(readAsync.status, 'error');
    assert.equal(readAsync.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
  });
}));

test('main FS guards block post-mkdir junction swap, junctioned manifest removal, missing runtime digests, and unsafe launcher paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0210', async (t) => {
  const root = makeTempDir(t, 'extenra-fs-m37-m39-');
  const outside = path.join(root, 'outside');
  const syncStorage = path.join(root, 'storage-sync');
  const asyncStorage = path.join(root, 'storage-async');
  fs.mkdirSync(outside, { recursive: true });

  // M39: post-mkdir TOCTOU junction swap (sync + async)
  const swapSyncFs = {
    ...fs,
    mkdirSync(target, opts) {
      fs.symlinkSync(outside, target, 'junction');
      return target;
    },
  };
  const syncStore = createPluginStorageStore({ storageDir: syncStorage, fsImpl: swapSyncFs });
  const syncRes = syncStore.writeBucket('com.probe.m39', JSON.stringify({ k: 'v' }));
  assert.equal(syncRes.ok, false);
  assert.equal(syncRes.reason, 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN');
  assert.deepEqual(fs.readdirSync(outside), []);

  const swapAsyncFsp = {
    ...fs.promises,
    async mkdir(target, opts) {
      fs.symlinkSync(outside, target, 'junction');
      return target;
    },
  };
  const asyncStore = createPluginStorageStore({ storageDir: asyncStorage, fsImpl: { ...fs, promises: swapAsyncFsp } });
  const asyncRes = await asyncStore.writeBucketAsync('com.probe.m39', JSON.stringify({ k: 'v' }));
  assert.equal(asyncRes.ok, false);
  assert.equal(asyncRes.reason, 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN');
  assert.deepEqual(fs.readdirSync(outside), []);

  // M37: removeManifestEntryNoFollow must refuse paths beneath a junction ancestor
  const victim = path.join(outside, 'victim.json');
  fs.writeFileSync(victim, '{"keep":true}', 'utf8');
  const junctionDir = path.join(root, 'addons-link');
  fs.symlinkSync(outside, junctionDir, 'junction');
  const removed = removeManifestEntryNoFollow(path.join(junctionDir, 'victim.json'));
  assert.equal(removed, false);
  assert.equal(fs.existsSync(victim), true);

  // host-self-updater tree integrity check fails closed on missing runtime directory
  const integrity = verifyDistRuntimeTreeIntegrity(path.join(root, 'missing-runtime'));
  assert.equal(integrity.ok, false);

  // Full 64-hex buildSha256 comparison: valid existing dir with same 8-char prefix but different full digest MUST be replaced
  const hostDataDir = path.join(root, 'host-data');
  const runtimeBaseDir = path.join(hostDataDir, 'runtime');
  const packedDir = path.join(root, 'packed-release');
  fs.mkdirSync(runtimeBaseDir, { recursive: true });
  const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const packRes = packRuntimeRelease({ outDir: packedDir, privateKeyPem: privateKey });
  assert.equal(packRes.ok, true);
  const shimSrc = buildHostLoaderScriptSource(
    {
      HOST_DATA_DIR: hostDataDir,
      LOADER_SCRIPT_PATH: loaderPath,
      ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
      PLUGINS_ROOT_DIR: path.join(hostDataDir, 'plugins'),
      CONFIG_JSON_PATH: path.join(hostDataDir, 'mcp_config.json'),
    },
    ANTIGRAVITY_HOST_PROFILE,
    {
      hostVersion: '3.6.0',
      buildSha8: '11223344',
      runtimeEntryDir: path.join(hostDataDir, 'runtime', '11223344'),
    }
  );
  fs.writeFileSync(loaderPath, shimSrc, 'utf8');
  const collidingDir = path.join(runtimeBaseDir, packRes.buildSha8);
  fs.cpSync(path.resolve(__dirname, '..', '..', 'dist', 'runtime'), collidingDir, { recursive: true });
  const initMainPath = path.join(collidingDir, 'main', 'init-main.js');
  const staleMarker = '// stale-same-sha8-prefix-different-sha256\n';
  fs.appendFileSync(initMainPath, staleMarker, 'utf8');
  const manifestPath = path.join(collidingDir, 'build-manifest.json');
  const collidingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  collidingManifest.files['main/init-main.js'] = crypto
    .createHash('sha256')
    .update(fs.readFileSync(initMainPath))
    .digest('hex');
  const sortedKeys = Object.keys(collidingManifest.files).sort((a, b) => (a < b ? -1 : Number(a > b)));
  const digestHasher = crypto.createHash('sha256');
  for (const rel of sortedKeys) {
    digestHasher.update(`${rel}\0${collidingManifest.files[rel]}\n`, 'utf8');
  }
  collidingManifest.buildSha256 = digestHasher.digest('hex');
  collidingManifest.buildSha8 = collidingManifest.buildSha256.slice(0, 8);
  fs.writeFileSync(manifestPath, JSON.stringify(collidingManifest, null, 2), 'utf8');
  const preCheck = verifyDistRuntimeTreeIntegrity(collidingDir);
  assert.equal(preCheck.ok, true);
  assert.notEqual(preCheck.buildSha256, packRes.buildSha256);

  const tarBuf = fs.readFileSync(packRes.tarballPath);
  const sumsBuf = fs.readFileSync(packRes.checksumPath);
  const sigBuf = fs.readFileSync(packRes.sigPath);
  const hostPolicy = {
    ...createDefaultTrustedSourcesPolicy(),
    hostSource: {
      owner: 'jaeseongs95',
      repo: 'extenra',
      publicKeyPem: publicKey,
      requireSignature: true,
    },
  };
  const fakeRelease = {
    tag_name: `v${packRes.version}`,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/jaeseongs95/extenra/releases/tag/v${packRes.version}`,
    published_at: '2026-12-01T00:00:00Z',
    assets: [
      {
        name: packRes.tarballName,
        browser_download_url: `https://release-assets.githubusercontent.com/${packRes.tarballName}`,
        digest: `sha256:${packRes.tarballSha256}`,
      },
      { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
      { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig' },
    ],
  };
  const applied = await applyHostUpdate({
    currentHostVersion: '3.6.0',
    hostDataDir,
    loaderScriptPath: loaderPath,
    runtimeBaseDir,
    trustedSourcesPolicy: hostPolicy,
    fetchJson: async () => ({ ok: true, status: 200, data: fakeRelease }),
    fetchBuffer: async (u) => {
      if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: sumsBuf };
      if (u.endsWith('SHA256SUMS.txt.sig')) return { ok: true, status: 200, buffer: sigBuf };
      return { ok: true, status: 200, buffer: tarBuf };
    },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.buildSha256, packRes.buildSha256);
  const postCheck = verifyDistRuntimeTreeIntegrity(collidingDir);
  assert.equal(postCheck.ok, true);
  assert.equal(postCheck.buildSha256, packRes.buildSha256);
  assert.equal(fs.readFileSync(initMainPath, 'utf8').includes('stale-same-sha8-prefix-different-sha256'), false);

  // env-launcher-transport strips unsafe NODE_OPTIONS and rejects UNC/reserved bootstrap paths
  const filtered = filterSafeNodeOptions('--max-old-space-size=1024 --require=evil.js');
  assert.equal(filtered.includes('evil.js'), false);
  assert.throws(() => buildUnpackagedBootstrapSource('\\\\server\\share\\loader.js'), /unsafe|path|invalid/i);
  assert.throws(() => buildUnpackagedBootstrapSource('C:\\tmp\\CON'), /unsafe|path|invalid/i);
}));

test('remote-web blocks prototype pollution on hydrate/clipboard, WebIDL TrustedTypePolicy misuse, bad manifest keys, and unsafe DOM attrs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0211', async () => {
  await withPatchedProto(Object.prototype, 'hydrateKey', { value: () => Promise.resolve('hijacked') }, async () => {
    const tr = createRemoteHostTransport({
      win: { location: { origin: 'https://remote.example' } },
      storage: { getItem: () => null, setItem() {}, removeItem() {} },
      fetchFn: async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{"ok":true}' }),
    });
    const res = await tr.hydrate();
    assert.equal(res.configured, false);
    assert.equal(res.connected, false);
  });

  await withPatchedProto(Object.prototype, 'writeText', { value: async () => { throw new Error('polluted'); } }, async () => {
    const br = createRemoteHostBridge({
      win: { location: { origin: 'https://remote.example' }, navigator: { clipboard: {} } },
      doc: { createElement: () => ({ setAttribute() {}, appendChild() {}, textContent: '' }) },
    });
    const res = await br.port.writeClipboardText('hi');
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_CLIPBOARD_UNAVAILABLE');
  });

  const attrs = [];
  const doc = {
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      childNodes: [],
      firstChild: null,
      textContent: '',
      setAttribute(k, v) { attrs.push([k, v]); },
      removeChild() {},
    }),
  };
  for (const attr of ['poster', 'background', 'data']) {
    assert.throws(() => domGuard.createElementSafe(doc, 'div', { [attr]: 'javascript:alert(1)' }), /Forbidden URL scheme/);
  }

  // Scoped TrustedTypes guard: WebIDL prototype createScriptURL works, while Object.prototype.createScriptURL is ignored
  class FakeTrustedTypePolicy {
    constructor(rules) {
      this._rules = rules;
    }
    createScriptURL(u) {
      if (!(this instanceof FakeTrustedTypePolicy)) throw new TypeError('Illegal invocation');
      return { __trustedScriptUrl: this._rules.createScriptURL(u) };
    }
  }
  const webIdlWin = {
    location: { origin: 'https://remote.example' },
    trustedTypes: {
      createPolicy(_name, rules) {
        return new FakeTrustedTypePolicy(rules);
      },
    },
  };
  const ttGuard = createScopedTrustedTypesGuard(webIdlWin, { policyName: 'remote-web-policy-test' });
  assert.equal(ttGuard.hasPolicy, true);
  assert.deepEqual(ttGuard.createSafeScriptUrl('https://remote.example/addon.js'), {
    __trustedScriptUrl: 'https://remote.example/addon.js',
  });
  assert.throws(() => ttGuard.createSafeScriptUrl('https://evil.example/x.js'), /Blocked non-same-origin/);

  let pollutedCalled = 0;
  withPatchedProto(
    Object.prototype,
    'createScriptURL',
    {
      value() {
        pollutedCalled += 1;
        return 'POLLUTED';
      },
    },
    () => {
      const barePolicyWin = {
        location: { origin: 'https://remote.example' },
        trustedTypes: {
          createPolicy() {
            return {};
          },
        },
      };
      const bareGuard = createScopedTrustedTypesGuard(barePolicyWin, { policyName: 'remote-web-bare-test' });
      assert.equal(bareGuard.createSafeScriptUrl('https://remote.example/safe.js'), 'https://remote.example/safe.js');
    }
  );
  assert.equal(pollutedCalled, 0);

  withPatchedProto(Object.prototype, 'allowedOrigins', { value: ['https://polluted.example'] }, () => {
    const mf = buildMv3ExtensionManifest({
      profile: { id: 'remote-web', displayName: 'Remote Web', allowedOrigins: ['https://example.com'] },
      version: '1.0.0',
    });
    assert.equal(Object.hasOwn(mf, '__proto__'), false);
    assert.equal(mf.manifest_version, 3);
    assert.equal(JSON.stringify(mf).includes('polluted.example'), false);
  });
}));

test('renderer enforces promise-safe thenable isolation, closed shadow bodyEl null, getElementById isolation, and hostToken validation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0212', async () => {
  const arr = Object.freeze([10, 20]);
  await withPatchedProto(Array.prototype, 'then', { value: (resolve) => resolve('HIJACKED') }, async () => {
    const resolved = await promiseSafe.makeResolvedPromise(arr);
    assert.deepEqual(Array.from(resolved), [10, 20]);
  });

  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  const kernel = createRendererKernel(host.doc, host.win);
  assert.equal(kernel.boot({ docGenId: 1, hostToken: '   '.repeat(8), surface: 'desktop' }).reason, 'ERR_INVALID_HOST_TOKEN');
  assert.throws(() => kernel.reportPluginError('p', 'x'), /ERR_FORBIDDEN_HOST_TOKEN/);

  const manifest = {
    schemaVersion: 4,
    pluginId: 'iso-demo',
    displayName: 'Iso Demo',
    version: '1.0.0',
    trustLevel: 'restricted',
    compatibility: { apiVersion: 3, surfaces: ['desktop'] },
    permissions: { ui: { overlays: true, settingsPages: true } },
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
  };
  const ctx = await host.mountPlugin(manifest, (c) => {
    const handle = c.ui.openModal({
      title: 'Isolated Modal',
      tree: { type: 'stack', id: 'root-stack', children: [{ type: 'text', id: 't1', text: 'Safe' }] },
    });
    assert.equal(handle.element, null);
    assert.equal(handle.bodyEl, null);
    assert.equal(handle.getElementById('root-stack'), null);
  });
  assert.ok(ctx);
  await withPatchedProto(Object.prototype, 'then', { value: (r) => r('HIJACKED') }, async () => {
    const overlays = await host.getOverlays({ pluginId: 'iso-demo' });
    assert.equal(overlays.length, 1);
    const first = await overlays[0];
    assert.equal(first.title, 'Isolated Modal');
  });
  await host.dispose();
}));

test('TestHarnessV1 masks uppercase PASSWORD prompt defaults and overlay password fields and deep-freezes DTOs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0213', async () => {
  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  try {
    const manifest = {
      schemaVersion: 4,
      pluginId: 'pw-mask-demo',
      displayName: 'PW Mask Demo',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: { apiVersion: 3, surfaces: ['desktop'] },
      permissions: { ui: { overlays: true, dialogs: true } },
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
    };
    const ctx = await host.mountPlugin(manifest, () => {});

    // M33 kill: uppercase/padded PASSWORD inputType must still mask defaultValue and value
    const pwPromise = ctx.ui.prompt({
      title: 'Token',
      inputType: ' PASSWORD ',
      defaultValue: 'TOP-SECRET-M33',
    });
    const dialogs = host.getDialogs({ pluginId: 'pw-mask-demo' });
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].defaultValue, null);
    assert.equal(dialogs[0].value, null);
    assert.equal(JSON.stringify(dialogs).includes('TOP-SECRET-M33'), false);
    assert.throws(() => { dialogs[0].title = 'mutated'; }, TypeError);
    host.respondDialog(dialogs[0].id, { action: 'confirm', value: 'TOP-SECRET-M33', trusted: false });
    assert.equal(host.getDialogs()[0].value, null);
    host.respondDialog(dialogs[0].id, { action: 'cancel', trusted: true });
    assert.equal(await pwPromise, null);

    // Uppercase/padded PASSWORD inputType inside openModal must mask state & node DTOs, and persist masking across wizard step updates
    const ov = ctx.ui.openModal({
      title: 'Wizard',
      state: { apiKey: 'sk-live-SECRET-M34', label: 'prod' },
      tree: {
        type: 'stack',
        id: 'wiz-root',
        children: [
          { type: 'input', id: 'api-input', field: 'apiKey', inputType: ' PASSWORD ', label: 'API Key' },
          { type: 'input', id: 'lbl-input', field: 'label', inputType: 'text', label: 'Label' },
        ],
      },
    });
    const st = host.getOverlayState(ov.overlayId);
    assert.equal(st.apiKey, null);
    assert.equal(st.label, 'prod');
    assert.equal(JSON.stringify(st).includes('sk-live-SECRET-M34'), false);
    assert.throws(() => { st.label = 'hacked'; }, TypeError);
    const pwNode = host.getOverlayNode(ov.overlayId, 'api-input');
    assert.equal(pwNode !== null, true);
    assert.equal(pwNode.value, null);
    assert.equal(JSON.stringify(pwNode).includes('sk-live-SECRET-M34'), false);

    // Step 2 replaces the tree without the password input node; known password field must remain masked
    ov.update(
      { type: 'text', id: 'wiz-step2', text: 'Review settings' },
      { apiKey: 'sk-live-SECRET-STEP2', label: 'staging' }
    );
    const st2 = host.getOverlayState(ov.overlayId);
    assert.equal(st2.apiKey, null);
    assert.equal(st2.label, 'staging');
    assert.equal(JSON.stringify(st2).includes('sk-live-SECRET-STEP2'), false);

    // Step 3: >16 depth nested state object in getOverlayState() must not mutate original plugin state
    const deepRoot = { label: 'deep-keep' };
    let cur = deepRoot;
    for (let d = 0; d < 20; d += 1) {
      cur.next = { depth: d };
      cur = cur.next;
    }
    ov.update({ type: 'text', id: 'wiz-step3', text: 'Deep state' }, deepRoot);
    const stDeep = host.getOverlayState(ov.overlayId);
    assert.equal(stDeep.label, 'deep-keep');
    // Original deepRoot must remain untouched at full depth 20
    let walk = deepRoot;
    let measuredDepth = 0;
    while (walk && walk.next) {
      walk = walk.next;
      measuredDepth += 1;
    }
    assert.equal(measuredDepth, 20);
  } finally {
    await host.dispose();
  }
}));
