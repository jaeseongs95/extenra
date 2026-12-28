'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { isLinearTimeSafeRegex } = require('../../packages/sdk/src/js-sink-analyzer');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function assertBothModes(code, expectedOk, label) {
  const ac = scanUnsafeSinksAst(code);
  assert.equal(ac.ok, expectedOk, `[Acorn] ${label} expected ok=${expectedOk}, got ${JSON.stringify(ac)}`);
}

// ============================================================================
// TC-V401-01: host-admin-service own-key guard against Object.prototype IDs
// ============================================================================
test('TC-V401-01: host-admin-service rejects inherited Object.prototype keys for pluginId maps without crash', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0232', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v401-admin-'));
  try {
    const addonsDir = path.join(tmp, 'addons');
    const pluginsDir = path.join(tmp, 'plugins');
    const hostDataDir = path.join(tmp, 'host-data');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(hostDataDir, { recursive: true });

    const protoIds = ['toString', 'valueOf', 'hasOwnProperty'];
    const rawEntries = protoIds.map((pid) => ({
      source: path.join(addonsDir, `${pid}.json`),
      manifest: {
        schemaVersion: 3,
        pluginId: pid,
        displayName: `Proto ${pid}`,
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: {},
      },
    }));

    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      hostDataDir,
      profile: { id: 'test-desktop', remoteProfileId: 'test-remote', remoteSupportedCapabilities: ['renderer'] },
      strictTrustPolicy: true,
      loadRawManifests: () => rawEntries,
      readTrustPolicy: () => ({ schemaVersion: 1, approved: {} }),
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
      getLifecycleStates: () => ({}),
    });

    const state = svc.getState();
    assert.equal(state.addons.length, protoIds.length);
    for (const pid of protoIds) {
      const addon = state.addons.find((a) => a.pluginId === pid);
      assert.ok(addon, `Expected addon entry for ${pid}`);
      assert.equal(addon.trustApproved, false, `${pid} must NOT inherit trustApproved: true from Object.prototype`);
      assert.equal(addon.trustRejectReason, 'ERR_TRUST_POLICY_NOT_APPROVED');
      assert.equal(addon.updateSource, null, `${pid} must NOT report undefined/undefined updateSource`);
      assert.equal(addon.desktopLifecycleState, null);

      const approvals = svc.getPluginNetApprovals(pid);
      assert.deepEqual(approvals, { approvedHttpsHosts: [], loopbackPorts: [] });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ============================================================================
// TC-V401-02: Acorn AST non-strict let & invalid arrow params
// ============================================================================
test('TC-V401-02: Acorn AST parses non-strict let operators and rejects invalid generator/async arrow params', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0233', () => {
  // Valid non-strict JS must pass under Acorn AST analysis
  assertBothModes('var let; for (let in { a: 1 }) { void let; }', true, 'for (let in obj)');
  assertBothModes('var let = "a"; let in { a: 1 };', true, 'let in obj');
  assertBothModes('var let = {}; let instanceof Object;', true, 'let instanceof Object');
  assertBothModes('let of = 1; for (let x of [1, 2]) { void (of + x); }', true, 'let of declaration');
  assertBothModes('const ok = ({ a = 1 }, ...rest) => a + rest.length;', true, 'shorthand default & rest arrow params');

  // Invalid arrow parameter patterns must fail-closed under Acorn AST analysis
  assertBothModes(
    'function* g() { const f = (yield) => { el[yield] = x; }; f("innerHTML"); } g().next();',
    false,
    '(yield) => inside generator'
  );
  assertBothModes(
    'async function a() { const f = (await) => { el[await] = x; }; f("innerHTML"); }',
    false,
    '(await) => inside async function'
  );
  assertBothModes('const f = (a.b) => a;', false, 'MemberExpression arrow parameter');
  assertBothModes('const f = ({ get a() {} }) => 1;', false, 'getter in arrow parameter object pattern');
  // Valid ES destructuring with elision hole & `let` followed by newline + `[` lexical declaration parity with Acorn
  assertBothModes('let [, x] = [1, 2];', true, 'array destructuring elision hole');
  assertBothModes('let\n[x] = [1];', true, 'let followed by newline and destructuring pattern');
  assertBothModes('let\n[0];', false, 'let followed by newline and non-binding bracket fails closed');
}));

// ============================================================================
// TC-V401-03: Linear-time regex ReDoS prevention & d/v flags
// ============================================================================
test('TC-V401-03: isLinearTimeSafeRegex blocks nested-group alternation and chained repeat ReDoS patterns rapidly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0234', () => {
  const redosPatterns = [
    ['((a|a))+$', ''],
    ['(?:(a|a))+$', ''],
    ['(a+)(a+)(a+)(a+)(a+)(a+)(a+)(a+)(a+)(a+)b', ''],
    ['(a+|b){6}c', ''],
    ['(a+|b)(c+|d)', ''],
    ['(a+)+$', ''],
  ];
  for (const [pat, fl] of redosPatterns) {
    assert.equal(isLinearTimeSafeRegex(pat, fl), false, `Expected /${pat}/${fl} to be rejected as non-linear`);
    const benignCode = `const s = ("a".repeat(40) + "b").replace(/${pat}/${fl}, "");`;
    const benignRes = scanUnsafeSinksAst(benignCode);
    assert.equal(benignRes.ok, true);
    assert.deepEqual(benignRes.violations, []);
    const sinkCode = `el[("a".repeat(40) + "b").replace(/${pat}/${fl}, "")] = x;`;
    const sinkRes = scanUnsafeSinksAst(sinkCode);
    assert.equal(sinkRes.ok, false);
    assert.ok(sinkRes.violations.some((v) => v.includes('truncated')));
  }

  // Safe linear patterns including ES2022+ `d` flag remain accepted
  assert.equal(isLinearTimeSafeRegex('z', 'd'), true);
  assert.equal(isLinearTimeSafeRegex('1', 'g'), true);
  assert.equal(isLinearTimeSafeRegex('foo|bar', 'i'), true);
  assert.equal(isLinearTimeSafeRegex('^[a-z]+$', ''), true);
}));

// ============================================================================
// TC-V401-04: Cap saturation, overflow containers, nested mutations, delayed rebinding
// ============================================================================
test('TC-V401-04: analyzer blocks cap-flooded fragments, overflow containers, deep nested mutations, and same-size delayed rebindings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0235', () => {
  const pad25 = Array.from({ length: 25 }, (_, i) => `if (c${i}) k = "s${i}";`).join(' ');
  const vectors = [
    // Cap saturation partial fragments, base64, unconverged 18-hop fragment loop
    ['cap-partial-fragment', `let k = "a0"; ${pad25} if (c99) k = "inner"; el[k + "HTML"] = x;`],
    ['cap-base64-fragment', `let k = "a0"; ${pad25} if (c99) k = "aW5uZXJIVE1M"; el[atob(k)] = x;`],
    ['cap-uri-fragment', `let k = "a0"; ${pad25} if (c99) k = "%69nnerHTML"; el[decodeURIComponent(k)] = x;`],
    [
      '18hop-fragment-loop',
      `let v0="inner",${Array.from({ length: 17 }, (_, i) => `v${i + 1}="s${i}"`).join(',')}; for(let i=0;i<20;i++){${Array.from({ length: 17 }, (_, i) => `v${17 - i}=v${16 - i};`).join('')}} el[v17+"HTML"]=x;`,
    ],
    // >24-key object & >64-key overflow object, >32-item & >64-item overflow array
    ['25key-obj', `const o = {${Array.from({ length: 24 }, (_, i) => `k${i}:"a"`).join(',')}, z:"innerHTML"}; el[o.z]=x;`],
    ['70key-overflow-obj', `const o = {${Array.from({ length: 70 }, (_, i) => `k${i}:"a"`).join(',')}, z:"innerHTML"}; el[o.z]=x;`],
    ['70key-overflow-write-and-values', `const o = {${Array.from({ length: 66 }, (_, i) => `k${i}:"a"`).join(',')}}; o.extra = "innerHTML"; const copy = { ...o }; el[Object.values(copy)[64]] = x;`],
    ['dynamic-computed-key-obj', 'const o = { [unknownKey]: "innerHTML" }; el[o.anyKey] = x;'],
    ['assign-overflow-src', `const src = {${Array.from({ length: 66 }, (_, i) => `k${i}:"a"`).join(',')}, z:"innerHTML"}; const dst = {}; Object.assign(dst, src); el[dst.z] = x;`],
    ['33item-arr', `const a = [${Array.from({ length: 32 }, () => '"a"').join(',')}, "innerHTML"]; el[a[32]]=x;`],
    ['70item-overflow-arr', `const a = [${Array.from({ length: 70 }, () => '"a"').join(',')}, "innerHTML"]; el[a[70]]=x;`],
    ['push-overflow-arr', `const a = [${Array.from({ length: 64 }, () => '"a"').join(',')}]; a.push("innerHTML"); el[a[64]] = x;`],
    ['unshift-overflow-arr', `const a = [${Array.from({ length: 63 }, () => '"a"').join(',')}, "innerHTML"]; a.unshift("x"); el[a[64]] = x;`],
    ['reversed-cap-fragment', `let k = "a0"; ${pad25} if (c99) k = "LMTHrenni"; el[k.split("").reverse().join("")] = x;`],
    // Deep nested container mutations & multi-branch for-of
    ['nested-arr-write', 'const a = [[]]; a[0][0] = "innerHTML"; el[a[0][0]] = x;'],
    ['3level-obj-write', 'const o = { a: { b: {} } }; o.a.b.c = "innerHTML"; el[o.a.b.c] = x;'],
    ['nested-arr-push', 'const o = { a: [] }; o.a.push("innerHTML"); el[o.a[0]] = x;'],
    ['nested-arr-sort', 'const o = { a: ["z", "innerHTML"] }; o.a.sort(); el[o.a[0]] = x;'],
    ['nested-obj-assign', 'const o = { a: {} }; Object.assign(o.a, { k: "innerHTML" }); el[o.a.k] = x;'],
    ['for-of-branch-string', 'for (const ch of (cond ? "t" : "i")) { el[ch + "nnerHTML"] = x; }'],

    // Delayed rebinding with same-sized containers & >4 fn bindings
    [
      'join-bind-rebind',
      'function g(el,x){ el[f()] = x; } let f = Array.prototype.join.bind(["textContent"]); f = Array.prototype.join.bind(["innerHTML"]); g(el,x);',
    ],
    [
      'fromEntries-bind-rebind',
      'function g(el){ Object.assign(el, f()); } let f = Object.fromEntries.bind(Object, [["safe", 1]]); f = Object.fromEntries.bind(Object, [["innerHTML", x]]); g(el);',
    ],
    [
      'sink-bind-obj-rebind',
      'function sink(o){ el[o.k] = x; } function run(){ f(); } let f = sink.bind(null, { k: "textContent" }); f = sink.bind(null, { k: "innerHTML" }); run();',
    ],
    [
      'sink-bind-arr-rebind',
      'function sink(a){ el[a[0]] = x; } function run(){ f(); } let f = sink.bind(null, ["textContent"]); f = sink.bind(null, ["innerHTML"]); run();',
    ],
    [
      '5th-delayed-bind',
      'function sink(k){ el[k] = x; } function run(){ f(); } let f = sink.bind(null,"a"); f = sink.bind(null,"b"); f = sink.bind(null,"c"); f = sink.bind(null,"d"); f = sink.bind(null,"innerHTML"); run();',
    ],
  ];
  for (const [label, code] of vectors) {
    assertBothModes(code, false, label);
  }
}));

// ============================================================================
// TC-V401-05: Coercion, function-expression meta-calls, and standard builtins
// ============================================================================
test('TC-V401-05: analyzer blocks array coercion, function-expression meta-calls, multi-branch transforms, and standard builtins via unified Acorn AST', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0236', () => {
  const vectors = [
    // String/array coercion and meta-call forwarding
    ['timer-array-literal', 'setTimeout(["alert(1)"], 0);'],
    ['timer-array-var', 'const a = ["alert(1)"]; setTimeout(a, 0);'],
    ['fn-expr-bind-timer', 'const b = (() => {}).bind; const f = b.call(setTimeout, window, "alert(1)", 0); f();'],
    ['fn-expr-bind-apply-timer', 'const b = (() => {}).bind; const f = b.apply(setTimeout, [window, "alert(1)", 0]); f();'],
    ['fn-expr-reflect-bind-timer', 'const b = (() => {}).bind; const f = Reflect.apply(b, setTimeout, [window, "alert(1)", 0]); f();'],
    ['fn-expr-call-timer', 'const c = (() => {}).call; c.call(setTimeout, window, "alert(1)", 0);'],
    ['fn-expr-apply-timer', 'const a = (() => {}).apply; a.call(setTimeout, window, ["alert(1)", 0]);'],

    // Multi-branch string/array transforms and regex splits
    ['reflect-set-arr', 'Reflect.set(el, ["innerHTML"], x);'],
    ['reflect-get-arr', 'Reflect.get(window, ["eval"])("1");'],
    ['fromCodePoint-arr', 'el[String.fromCodePoint([105],[110],[110],[101],[114],[72],[84],[77],[76])] = x;'],
    ['call-call-fromCodePoint', 'el[(() => {}).call.call(String.fromCodePoint, null, 105,110,110,101,114,72,84,77,76)] = x;'],
    ['apply-call-fromCodePoint', 'el[(() => {}).apply.call(String.fromCodePoint, null, [105,110,110,101,114,72,84,77,76])] = x;'],
    ['call-bind-fromCodePoint', 'const f = (() => {}).call.bind(String.fromCodePoint, null, 105,110,110,101,114,72,84,77,76); el[f()] = x;'],
    ['reflect-apply-call-fcp', 'el[Reflect.apply((() => {}).call, String.fromCodePoint, [null, 105,110,110,101,114,72,84,77,76])] = x;'],
    ['bind-call-reflect-set', 'const b = (() => {}).bind; b.call(Reflect.set, null, el, "innerHTML", x)();'],
    ['string-raw-branch', 'el[String.raw({ raw: false ? "textContent" : "innerHTML" })] = x;'],

    // Standard builtins, constructors, and bound meta-calls
    ['spread-branch-str', 'el[[...(false ? "textContent" : "innerHTML")].join("")] = x;'],
    ['slice-branch-idx', 'el[["textContent", "innerHTML"].slice(false ? 0 : 1)[0]] = x;'],
    ['toSpliced-branch-idx', 'el[["textContent", "innerHTML"].toSpliced(0, false ? 0 : 1)[0]] = x;'],
    ['split-regex', 'el["in1ner1HTML".split(/1/).join("")] = x;'],
    ['array-from-str', 'el[Array.from("innerHTML").join("")] = x;'],
    ['array-from-call', 'el[Array.from.call(Array, "innerHTML").join("")] = x;'],
    ['array-of', 'el[Array.of("inner", "HTML").join("")] = x;'],
    ['object-keys', 'el[Object.keys({ innerHTML: 1 })[0]] = x;'],
    ['object-values', 'el[Object.values({ a: "innerHTML" })[0]] = x;'],
    ['object-entries', 'el[Object.entries({ a: "innerHTML" })[0][1]] = x;'],
    ['concat-call', 'el[Array.prototype.concat.call(["inner"], ["HTML"]).join("")] = x;'],
    ['arr-proto-toSpliced-with-sort-call', 'el[Array.prototype.sort.call(Array.prototype.with.call(Array.prototype.toSpliced.call(["x"], 0, 0, "safe"), 0, "innerHTML"))[0]] = x;'],
    ['join-call-str-this', 'el[Array.prototype.join.call("innerHTML", "")] = x;'],
    ['regexp-call', 'el["in1nerHTML".replace(RegExp("1"), "")] = x;'],
    ['slice-str-index', 'el["xinnerHTML".slice("1")] = x;'],
    ['replace-d-flag', 'el["innerHTML".replace(/z/d, "")] = x;'],
    ['new-string', 'el[new String("innerHTML")] = x;'],
    ['new-array', 'el[new Array("inner", "HTML").join("")] = x;'],
    ['array-sort', 'el[["innerHTML"].sort()[0]] = x;'],
    ['call-call-atob', 'el[(() => {}).call.call(atob, null, "aW5uZXJIVE1M")] = x;'],
    ['call-call-bound-atob', 'const bf = atob.bind(null, "aW5uZXJIVE1M"); el[(() => {}).call.call(bf, null)] = x;'],

    // DOM/Object/Reflect descriptor sinks and spread fromEntries
    ['createElement-arr', 'document.createElement(["script"]);'],
    ['setAttribute-arr', 'el.setAttribute(["onclick"], "alert(1)");'],
    ['obj-gopd-arr', 'Object.getOwnPropertyDescriptor(Element.prototype, ["innerHTML"]);'],
    ['reflect-gopd-arr', 'Reflect.getOwnPropertyDescriptor(Element.prototype, ["innerHTML"]);'],
    ['obj-dp-arr', 'Object.defineProperty(el, ["innerHTML"], { value: x });'],
    ['reflect-dp-arr', 'Reflect.defineProperty(el, ["innerHTML"], { value: x });'],
    ['assign-spread-fromEntries', 'Object.assign(el, { ...Object.fromEntries([["innerHTML", x]]) });'],
    ['defineProps-spread-fromEntries', 'Object.defineProperties(el, { ...Object.fromEntries([["innerHTML", { value: x }]]) });'],
    ['bind-call-createElement', 'const b = (() => {}).bind; b.call(document.createElement, document, "script")();'],
    ['array-ctor-call', 'el[Array("inner", "HTML").join("")] = x;'],
    ['arr-proto-concat-scalar', 'el[Array.prototype.concat.call(["inner"], "HTML").join("")] = x;'],
    ['array-from-bound-var', 'const fn = Array.from.bind(Array, ["inner", "HTML"]); el[fn().join("")] = x;'],
    ['array-sort-equal-keys', 'el[["innerHTML", "innerHTML", "zzz"].sort()[0]] = x;'],
    ['array-splice-1arg', 'const a = ["innerHTML", "drop"]; a.splice(1); el[a[0]] = x;'],
    ['nested-arr-fill-noop-unknown', 'const o = { a: [] }; o.a.fill("x"); o.a.push("innerHTML"); el[o.a[0]] = x;'],
  ];
  for (const [label, code] of vectors) {
    assertBothModes(code, false, label);
  }

  // Precision controls: benign minified patterns, numeric-length Array(n), non-integer with(), and unsafe/invalid split regex remain allowed
  assertBothModes('const run = (n, r) => window.setTimeout(n, r); run(() => {}, 100);', true, 'safe minified timer param');
  assertBothModes('const a = Array(10); const b = ["a"].with(1.5, "b"); const c = "ab".split(/(a+)+b/); const d = "ab".split(new RegExp("["));', true, 'safe Array(n), non-int with, unsafe/invalid split regex');
}));
