'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const { analyzeModuleGraph, analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function analyzeFiles(files, entryKey = 'index.js') {
  const map = new Map();
  for (const [key, src] of Object.entries(files)) {
    map.set(key, { buf: Buffer.from(src, 'utf8') });
  }
  return analyzeModuleGraph(map, entryKey, { acorn });
}

function analyzeSingle(source) {
  return analyzeFiles({ 'index.js': source }, 'index.js');
}

function analyzeProgram(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  return analyzeEstreeProgram(ast);
}

function makeCallableOverflowDecls(fnName = 'fn', bodyExpr = "g('alert(1)', 0);") {
  const defs = Array.from({ length: 13 }, (_, i) => `function f${i}(g) { ${i === 12 ? bodyExpr : 'void g;'} }`).join('\n');
  const branches = Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) ${fnName} = f${i};`).join('\n');
  return `${defs}\nlet ${fnName} = f0;\n${branches}`;
}

function make49SafePlusEvalEntries() {
  const entries = Array.from({ length: 48 }, (_, i) => `['k${i}', 'safe']`);
  entries.push(`['k0', 'eval']`);
  return `[${entries.join(', ')}]`;
}

function make49SafePlusEvalArray() {
  const items = Array.from({ length: 48 }, () => `'safe'`);
  items.push(`'eval'`);
  return `[${items.join(', ')}]`;
}

test('js-sink-analyzer contains no vm.compileFunction and validates syntax strictly via Acorn', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0478', () => {
  const srcPath = path.resolve(__dirname, '../../packages/sdk/src/js-sink-analyzer.js');
  const src = fs.readFileSync(srcPath, 'utf8');
  assert.equal(/\bcompileFunction\b/.test(src), false, 'vm.compileFunction must be completely removed');
  assert.equal(/require\(\s*['"]node:vm['"]\s*\)/.test(src), false, 'node:vm loader must be removed');

  const invalidSyntax = analyzeSingle('function broken( { return 1;');
  assert.equal(invalidSyntax.ok, false, 'invalid syntax must fail via Acorn');
  assert.ok(invalidSyntax.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));

  const wrapperEscape = analyzeSingle('}); globalThis.x = 1; (function() {');
  assert.equal(wrapperEscape.ok, false, 'wrapper breakout attempt must fail closed');
  assert.ok(wrapperEscape.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));
}));

test('matchAll and custom Symbol.iterator fail closed across spread, Array.from, and for-of', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0479', () => {
  const cases = [
    ['matchAll-spread', `const m = [...'eval'.matchAll(/eval/g)]; globalThis[m[0][0] || 'safe']('alert(1)');`],
    ['matchAll-array-from', `const m = Array.from('eval'.matchAll(/eval/g)); globalThis[m[0][0] || 'safe']('alert(1)');`],
    ['matchAll-for-of', `let k = 'safe'; for (const m of 'eval'.matchAll(/eval/g)) { k = m[0]; } globalThis[k]('alert(1)');`],
    ['matchAll-call', `const m = Array.from(String.prototype.matchAll.call('eval', /eval/g)); globalThis[m[0][0] || 'safe']('alert(1)');`],
    ['matchAll-non-global', `const m = [...'eval'.matchAll(/eval/)]; globalThis[m[0] || 'safe']('alert(1)');`],
    ['matchAll-innerHTML', `const m = [...'<img src=x>'.matchAll(/<img src=x>/g)]; const el = document.createElement('div'); el.innerHTML = m[0][0] || 'ok';`],
    ['matchAll-union-linear', `const rx = Math.random() > 2 ? /safe/g : /eval/g; const m = [...'eval'.matchAll(rx)]; globalThis[m[0][0] || 'safe']('alert(1)');`],
    ['matchAll-capture-len', `const m = [...'eval'.matchAll(/(e)(v)(a)(l)/g)]; const k = m[0].length === 5 ? 'eval' : 'safe'; globalThis[k]('alert(1)');`],
    ['spread-custom-iter', `const it = { [Symbol.iterator]() { return { next() { return { value: 'eval', done: false }; } }; } }; const k = [...it][0] || 'safe'; globalThis[k]('alert(1)');`],
    ['array-from-custom-iter', `const it = { [Symbol.iterator]() { return { next() { return { value: 'eval', done: false }; } }; } }; const k = Array.from(it)[0] || 'safe'; globalThis[k]('alert(1)');`],
    ['for-of-custom-iter', `const it = { [Symbol.iterator]() { return { next() { return { value: 'eval', done: false }; } }; } }; let k = 'safe'; for (const x of it) { k = x; } globalThis[k]('alert(1)');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `Single-file ${label} must be blocked`);
    assert.equal(analyzeProgram(code).ok, false, `Program ${label} must be blocked`);
  }

  const xmMatchAll = analyzeFiles({
    'lib.js': `exports.res = [...'eval'.matchAll(/eval/g)];`,
    'index.js': `const { res } = require('./lib.js'); globalThis[res[0][0] || 'safe']('alert(1)');`,
  });
  assert.equal(xmMatchAll.ok, false, 'Cross-module matchAll must be blocked');

  const safeMatchAll = analyzeSingle(`
    const matches = [...'abc'.matchAll(/a/g)];
    const el = document.createElement('div');
    el.textContent = matches[0][0];
  `);
  assert.equal(safeMatchAll.ok, true, 'Safe non-sink matchAll textContent must remain allowed');
}));

test('unresolved spread index shift, multi-candidate container ops, and TypedArray buffer aliasing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0480', () => {
  const spreadShift = `
    function dyn() { return globalThis.__dynArr; }
    const a = [...dyn(), 'safe'];
    globalThis[a[0]]('alert(1)');
  `;
  assert.equal(analyzeSingle(spreadShift).ok, false, 'spread shift a[0] must fail closed');

  const spreadShiftIdx1 = `
    function dyn() { return globalThis.__dynArr; }
    const a = [...dyn(), 'safe'];
    globalThis[a[1]]('alert(1)');
  `;
  assert.equal(analyzeSingle(spreadShiftIdx1).ok, false, 'spread shift a[1] must fail closed');

  const xmSpreadShift = analyzeFiles({
    'a.js': `function dyn() { return globalThis.__dynArr; } exports.arr = [...dyn(), 'safe'];`,
    'index.js': `const { arr } = require('./a.js'); globalThis[arr[0]]('alert(1)');`,
  });
  assert.equal(xmSpreadShift.ok, false, 'cross-module spread shift must fail closed');

  const condUnshift = `
    const a = ['safe'];
    const fn = Math.random() > 2 ? Math.max : Array.prototype.unshift;
    fn.apply(a, ['eval']);
    globalThis[a[0]]('alert(1)');
  `;
  assert.equal(analyzeSingle(condUnshift).ok, false, 'conditional unshift.apply must inspect all callee candidates');

  const condPushArgs = `
    const a = [];
    Array.prototype.push.apply(a, Math.random() > 2 ? ['safe'] : [globalThis.__s]);
    globalThis[a[0]]('alert(1)');
  `;
  assert.equal(analyzeSingle(condPushArgs).ok, false, 'conditional push.apply arg array must union all variants');

  const xmCondPush = analyzeFiles({
    'm.js': `const a = []; Array.prototype.push.apply(a, Math.random() > 2 ? ['safe'] : [globalThis.__s]); exports.k = a[0];`,
    'index.js': `const { k } = require('./m.js'); globalThis[k]('alert(1)');`,
  });
  assert.equal(xmCondPush.ok, false, 'cross-module conditional push.apply must fail closed');

  const bufferGetter = `
    const b = new Uint8Array([115, 97, 102, 101]);
    const buf = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get.call(b);
    new Uint8Array(buf)[0] = 101;
    const k = new TextDecoder().decode(b);
    globalThis[k]('alert(1)');
  `;
  assert.equal(analyzeSingle(bufferGetter).ok, false, 'TypedArray.prototype.buffer getter call must poison b');

  const xmBufferGetter = analyzeFiles({
    'b.js': `
      const b = new Uint8Array([115, 97, 102, 101]);
      const g = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get;
      new Uint8Array(g.call(b))[0] = 101;
      exports.k = new TextDecoder().decode(b);
    `,
    'index.js': `const { k } = require('./b.js'); globalThis[k]('alert(1)');`,
  });
  assert.equal(xmBufferGetter.ok, false, 'cross-module TypedArray buffer getter call must fail closed');

  const bufferAliasVar = `
    const b = new Uint8Array([115, 97, 102, 101]);
    const alias = b;
    new Uint8Array(alias.buffer)[0] = 101;
    globalThis[new TextDecoder().decode(b)]('alert(1)');
  `;
  assert.equal(analyzeSingle(bufferAliasVar).ok, false, 'variable alias .buffer access must poison original TypedArray');

  const bufferViaFn = `
    function gb(x) { return x.buffer; }
    const b = new Uint8Array([115, 97, 102, 101]);
    new Uint8Array(gb(b))[0] = 101;
    globalThis[new TextDecoder().decode(b)]('alert(1)');
  `;
  assert.equal(analyzeSingle(bufferViaFn).ok, false, 'helper function reading x.buffer must poison caller TypedArray');

  const reflectApplySubarray = `
    const b = new Uint8Array([115, 97, 102, 101]);
    const sub = Reflect.apply(Uint8Array.prototype.subarray, b, [0]);
    sub[0] = 101;
    globalThis[new TextDecoder().decode(b)]('alert(1)');
  `;
  assert.equal(analyzeSingle(reflectApplySubarray).ok, false, 'Reflect.apply(subarray, b, [0]) must poison b');
}));

test('cross-module exported object/array local alias mutations fail closed while non-mutating 24-module bundle converges', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0481', () => {
  const xmCases = [
    [
      'direct-assign',
      {
        'wild.js': `const box = { s: 'safe' }; exports.box = box; box.s = 'eval';`,
        'index.js': `const m = require('./wild.js'); globalThis[m.box.s]('alert(1)');`,
      },
    ],
    [
      'direct-2step-plus',
      {
        'wild.js': `const box = { s: 'e' }; exports.box = box; box.s += 'v'; box.s += 'al';`,
        'index.js': `const m = require('./wild.js'); globalThis[m.box.s]('alert(1)');`,
      },
    ],
    [
      'module-exports-alias',
      {
        'wild.js': `const box = { s: 'safe' }; module.exports = { box }; box.s = 'eval';`,
        'index.js': `const m = require('./wild.js'); globalThis[m.box.s]('alert(1)');`,
      },
    ],
    [
      'loop-3iter',
      {
        'wild.js': `const box = { s: 'e' }; exports.box = box; const ch = ['v', 'a', 'l']; for (let i = 0; i < ch.length; i += 1) { box.s += ch[i]; }`,
        'index.js': `const { box } = require('./wild.js'); globalThis[box.s]('alert(1)');`,
      },
    ],
    [
      'closure-mut-before-export',
      {
        'wild.js': `const box = { s: 'safe' }; function mut() { box.s = 'eval'; } exports.box = box; exports.mut = mut; mut();`,
        'index.js': `const m = require('./wild.js'); globalThis[m.box.s]('alert(1)');`,
      },
    ],
    [
      'arr-alias-pop',
      {
        'wild.js': `const arr = ['safe', 'eval']; exports.arr = arr; arr.pop();`,
        'index.js': `const { arr } = require('./wild.js'); globalThis[arr[0]]('alert(1)');`,
      },
    ],
    [
      'object-assign-exports-alias',
      {
        'wild.js': `const box = { s: 'safe' }; Object.assign(exports, { box }); box.s = 'eval';`,
        'index.js': `const { box } = require('./wild.js'); globalThis[box.s]('alert(1)');`,
      },
    ],
    [
      'innerHTML-loop',
      {
        'wild.js': `const box = { h: '<b' }; exports.box = box; for (let i = 0; i < 2; i += 1) { box.h += '>'; }`,
        'index.js': `const { box } = require('./wild.js'); const el = document.createElement('div'); el.innerHTML = box.h;`,
      },
    ],
  ];
  for (const [label, files] of xmCases) {
    assert.equal(analyzeFiles(files).ok, false, `Cross-module alias mutation ${label} must be blocked`);
  }

  // Non-mutating 24-module realistic bundle with idiomatic patterns must converge cleanly with 0 false positives.
  const bundle = {
    'constants.json': JSON.stringify({ app: 'demo', prefix: 'ext', version: 1 }),
  };
  for (let i = 0; i < 22; i += 1) {
    const dep = i === 0 ? `const cfg = require('./constants.json');` : `const prev = require('./mod_${String(i - 1).padStart(2, '0')}.js');`;
    const baseVal = i === 0 ? `cfg.prefix` : `prev.label`;
    const extra = i % 3 === 0
      ? `const items = ['a', 'b', 'c'].map((x) => x.toUpperCase()).filter((x) => x !== 'B');`
      : i % 3 === 1
        ? `const parts = 'x-y-z'.split('-'); const joined = parts.join(':');`
        : `const s = ('ok_' + String(${i})).replace('ok', 'safe');`;
    bundle[`mod_${String(i).padStart(2, '0')}.js`] = `
      ${dep}
      ${extra}
      const box = { tag: 'mod_${String(i).padStart(2, '0')}', label: ${baseVal} + '_${i}' };
      function format(name) { return box.tag + ':' + name; }
      exports.box = box;
      exports.label = box.label;
      exports.format = format;
    `;
  }
  bundle['index.js'] = `
    const last = require('./mod_21.js');
    const el = document.createElement('div');
    el.textContent = last.format(last.label);
  `;
  const realisticRes = analyzeFiles(bundle, 'index.js');
  assert.equal(realisticRes.ok, true, `24-module realistic bundle must converge cleanly: ${realisticRes.violations.join('; ')}`);
  assert.deepEqual(realisticRes.violations, []);
}));

test('bind CALLABLE_OVERFLOW, Array.fromAsync, groupBy, and replace/replaceAll meta calls', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0482', () => {
  const bindOverflow = `
    ${makeCallableOverflowDecls('f')}
    const b = f.bind(null);
    b(setTimeout);
  `;
  assert.equal(analyzeSingle(bindOverflow).ok, false, 'f.bind(null)(setTimeout) with 13 fns must fail closed');

  const xmObjBind = analyzeFiles({
    'm.js': `${makeCallableOverflowDecls('f')} exports.o = { f };`,
    'index.js': `const { o } = require('./m.js'); const b = o.f.bind(null); b(setTimeout);`,
  });
  assert.equal(xmObjBind.ok, false, 'cross-module o.f.bind(null) must fail closed');

  const fromAsyncOverflow = `
    ${makeCallableOverflowDecls('f')}
    Array.fromAsync([setTimeout], f);
  `;
  assert.equal(analyzeSingle(fromAsyncOverflow).ok, false, 'Array.fromAsync with 13-fn overflow must fail closed');

  const fromAsyncDirect = `
    Array.fromAsync([setTimeout], (fn) => fn('alert(1)', 0));
  `;
  assert.equal(analyzeSingle(fromAsyncDirect).ok, false, 'Array.fromAsync direct callback must propagate setTimeout');

  const xmFromAsync = analyzeFiles({
    'm.js': `${makeCallableOverflowDecls('f')} exports.f = f;`,
    'index.js': `const { f } = require('./m.js'); Array.fromAsync([setTimeout], f);`,
  });
  assert.equal(xmFromAsync.ok, false, 'cross-module Array.fromAsync must fail closed');

  const objGroupByOverflow = `
    ${makeCallableOverflowDecls('f')}
    Object.groupBy([setTimeout], f);
  `;
  assert.equal(analyzeSingle(objGroupByOverflow).ok, false, 'Object.groupBy with 13-fn overflow must fail closed');

  const mapGroupByOverflow = `
    ${makeCallableOverflowDecls('f')}
    Map.groupBy([setTimeout], f);
  `;
  assert.equal(analyzeSingle(mapGroupByOverflow).ok, false, 'Map.groupBy with 13-fn overflow must fail closed');

  const objGroupByDirect = `
    Object.groupBy([setTimeout], (fn) => { fn('alert(1)', 0); return 'k'; });
  `;
  assert.equal(analyzeSingle(objGroupByDirect).ok, false, 'Object.groupBy direct callback must propagate setTimeout');

  const replaceCall = `
    ${makeCallableOverflowDecls('f')}
    String.prototype.replace.call('x', 'x', f);
  `;
  assert.equal(analyzeSingle(replaceCall).ok, false, 'String.prototype.replace.call with 13-fn overflow must fail closed');

  const replaceAllApply = `
    ${makeCallableOverflowDecls('f')}
    String.prototype.replaceAll.apply('x', ['x', f]);
  `;
  assert.equal(analyzeSingle(replaceAllApply).ok, false, 'String.prototype.replaceAll.apply with 13-fn overflow must fail closed');

  const reflectApplyReplace = `
    ${makeCallableOverflowDecls('f')}
    Reflect.apply(String.prototype.replace, 'x', ['x', f]);
  `;
  assert.equal(analyzeSingle(reflectApplyReplace).ok, false, 'Reflect.apply(replace, ...) with 13-fn overflow must fail closed');
}));

test('destructuring/for-of setters, Reflect.set/Object.assign meta calls, __defineSetter__ meta calls, and Proxy set trap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0483', () => {
  const setterCases = [
    ['obj-destructure', `const o = { set run(fn) { fn('alert(1)', 0); } }; ({ run: o.run } = { run: setTimeout });`],
    ['arr-destructure', `const o = { set run(fn) { fn('alert(1)', 0); } }; [o.run] = [setTimeout];`],
    ['computed-destructure', `const k = 'run'; const o = { set run(fn) { fn('alert(1)', 0); } }; ({ [k]: o[k] } = { run: setTimeout });`],
    ['default-destructure', `const o = { set run(fn) { fn('alert(1)', 0); } }; ({ run: o.run = setTimeout } = {});`],
    ['for-of-setter', `const o = { set run(fn) { fn('alert(1)', 0); } }; for (o.run of [setTimeout]) {}`],
    ['reflect-set-call', `const o = { set run(fn) { fn('alert(1)', 0); } }; Reflect.set.call(Reflect, o, 'run', setTimeout);`],
    ['reflect-apply-reflect-set', `const o = { set run(fn) { fn('alert(1)', 0); } }; Reflect.apply(Reflect.set, Reflect, [o, 'run', setTimeout]);`],
    ['object-assign-call', `const o = { set run(fn) { fn('alert(1)', 0); } }; Object.assign.call(Object, o, { run: setTimeout });`],
    ['object-assign-bind', `const o = { set run(fn) { fn('alert(1)', 0); } }; const a = Object.assign.bind(null, o); a({ run: setTimeout });`],
    ['defineSetter-call', `const o = {}; Object.prototype.__defineSetter__.call(o, 'run', (fn) => fn('alert(1)', 0)); o.run = setTimeout;`],
    ['defineSetter-reflect-apply', `const o = {}; Reflect.apply(Object.prototype.__defineSetter__, o, ['run', (fn) => fn('alert(1)', 0)]); o.run = setTimeout;`],
    ['static-defineSetter-call', `class C { static { Object.prototype.__defineSetter__.call(this, 'run', (fn) => fn('alert(1)', 0)); } } C.run = setTimeout;`],
    ['proxy-set-trap', `new Proxy({}, { set(t, k, v) { v('alert(1)', 0); return true; } }).run = setTimeout;`],
    ['proxy-revocable-set-trap', `const p = Proxy.revocable({}, { set(t, k, v) { v('alert(1)', 0); return true; } }); p.proxy.run = setTimeout;`],
    ['reflect-construct-proxy-set-trap', `const p = Reflect.construct(Proxy, [{}, { set(t, k, v) { v('alert(1)', 0); return true; } }]); p.run = setTimeout;`],
  ];
  for (const [label, code] of setterCases) {
    assert.equal(analyzeSingle(code).ok, false, `Setter bypass ${label} must be blocked`);
  }

  const xmDestruct = analyzeFiles({
    's.js': `exports.o = { set run(fn) { fn('alert(1)', 0); } };`,
    'index.js': `const { o } = require('./s.js'); ({ run: o.run } = { run: setTimeout });`,
  });
  assert.equal(xmDestruct.ok, false, 'cross-module destructuring setter must be blocked');

  const xmReflectSet = analyzeFiles({
    's.js': `exports.o = { set run(fn) { fn('alert(1)', 0); } };`,
    'index.js': `const { o } = require('./s.js'); Reflect.set.call(Reflect, o, 'run', setTimeout);`,
  });
  assert.equal(xmReflectSet.ok, false, 'cross-module Reflect.set.call setter must be blocked');

  const xmDefineSetter = analyzeFiles({
    's.js': `const o = {}; Object.prototype.__defineSetter__.call(o, 'run', (fn) => fn('alert(1)', 0)); exports.o = o;`,
    'index.js': `const { o } = require('./s.js'); o.run = setTimeout;`,
  });
  assert.equal(xmDefineSetter.ok, false, 'cross-module __defineSetter__.call must be blocked');
}));

test('mixed boolean/null/undefined/bigint unions never collapse to a single exact primitive or index', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0484', () => {
  for (const alt of ['true', 'false', 'null', 'undefined', '0n']) {
    const filterCode = `
      const x = Math.random() > 2 ? 0 : ${alt};
      const idx = [x].filter((v) => v === 0).length;
      globalThis[['eval', 'safe'][idx]]('alert(1)');
    `;
    assert.equal(analyzeSingle(filterCode).ok, false, `filter union with ${alt} must fail closed`);
  }

  for (const [idxExpr, arrExpr] of [
    ['Math.random() > 2 ? 0 : true', `['safe', 'eval']`],
    ['Math.random() > 2 ? 1 : null', `['eval', 'safe']`],
    ['Math.random() > 2 ? 1 : undefined', `['eval', 'safe']`],
    ['Math.random() > 2 ? 0 : 0n', `['eval', 'safe']`],
  ]) {
    assert.equal(
      analyzeSingle(`const k = ${arrExpr}.at(${idxExpr}); globalThis[k]('alert(1)');`).ok,
      false,
      `.at(${idxExpr}) must fail closed`
    );
  }

  assert.equal(
    analyzeSingle(`const k = ['safe', 'safe'].with(Math.random() > 2 ? 0 : true, 'eval')[1]; globalThis[k]('alert(1)');`).ok,
    false,
    `.with(cond ? 0 : true, 'eval')[1] must fail closed`
  );
  assert.equal(
    analyzeSingle(`const k = ['safe', 'safe'].with(Math.random() > 2 ? 1 : false, 'eval')[0]; globalThis[k]('alert(1)');`).ok,
    false,
    `.with(cond ? 1 : false, 'eval')[0] must fail closed`
  );
}));

test('new Map(entries) with 49+ entries propagates arrOverflow and FOLD_OVERFLOW', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0485', () => {
  const entries = make49SafePlusEvalEntries();
  assert.equal(
    analyzeSingle(`const entries = ${entries}; const m = new Map(entries); globalThis[m.get('k0')]('alert(1)');`).ok,
    false,
    'new Map(49 entries).get(k0) must fail closed'
  );
  assert.equal(
    analyzeSingle(`const entries = ${entries}; const m = new Map(entries); const k = [...m.entries()][0][1]; globalThis[k]('alert(1)');`).ok,
    false,
    '[...new Map(49 entries).entries()][0][1] must fail closed'
  );
  assert.equal(
    analyzeFiles({
      'm.js': `const entries = ${entries}; exports.m = new Map(entries);`,
      'index.js': `const { m } = require('./m.js'); globalThis[m.get('k0')]('alert(1)');`,
    }).ok,
    false,
    'cross-module new Map(49 entries) must fail closed'
  );
}));

test('isKnownNumericPropertyNode requires ALL branches purely numeric on privileged receivers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0486', () => {
  const cases = [
    `globalThis[Math.random() > 2 ? 0 : globalThis.__dynKey]('alert(1)');`,
    `document.body[Math.random() > 2 ? 0 : globalThis.__dk] = '<img src=x onerror=alert(1)>';`,
    `function run(getKey) { globalThis[Math.random() > 2 ? 0 : getKey()]('alert(1)'); }`,
    `function run(k) { globalThis[Math.random() > 2 ? 0 : k]('alert(1)'); }`,
  ];
  for (const code of cases) {
    assert.equal(analyzeSingle(code).ok, false, `mixed numeric/dynamic computed prop must fail closed: ${code}`);
  }
  assert.equal(
    analyzeFiles({
      'k.js': `exports.k = Math.random() > 2 ? 0 : globalThis.__dynKey;`,
      'index.js': `const { k } = require('./k.js'); globalThis[k]('alert(1)');`,
    }).ok,
    false,
    'cross-module mixed numeric/dynamic prop must fail closed'
  );
  assert.equal(analyzeSingle(`const arr = ['safe']; const i = 0; const el = document.createElement('div'); el.textContent = arr[i];`).ok, true);
  assert.equal(analyzeSingle(`const idx = 0; void globalThis[idx];`).ok, true, 'pure numeric index on globalThis stays allowed');
}));

test('TryStatement catch parameter binding in class static {} and constructor', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0487', () => {
  const staticTry = `
    class C {
      static {
        this.x = 'safe';
        try { throw 'eval'; } catch (e) { this.x = e; }
      }
    }
    globalThis[C.x]('alert(1)');
  `;
  assert.equal(analyzeSingle(staticTry).ok, false, 'static {} try/catch throw eval must fail closed');

  const ctorTry = `
    class C {
      constructor() {
        this.x = 'safe';
        try { throw 'eval'; } catch (e) { this.x = e; }
      }
    }
    globalThis[new C().x]('alert(1)');
  `;
  assert.equal(analyzeSingle(ctorTry).ok, false, 'constructor try/catch throw eval must fail closed');

  const unknownThrow = `
    class C {
      static {
        this.x = 'safe';
        try { globalThis.maybeThrow(); } catch (e) { this.x = e; }
      }
    }
    globalThis[C.x]('alert(1)');
  `;
  assert.equal(analyzeSingle(unknownThrow).ok, false, 'static {} unknown throw in try/catch must fail closed');

  const xmStaticTry = analyzeFiles({
    'c.js': `class C { static { this.x = 'safe'; try { throw 'eval'; } catch (e) { this.x = e; } } } exports.C = C;`,
    'index.js': `const { C } = require('./c.js'); globalThis[C.x]('alert(1)');`,
  });
  assert.equal(xmStaticTry.ok, false, 'cross-module static {} try/catch must fail closed');

  const safeStaticTry = `
    class C {
      static {
        try { throw 'safeLabel'; } catch (e) { this.x = e; }
      }
    }
    const el = document.createElement('div');
    el.textContent = C.x;
  `;
  assert.equal(analyzeSingle(safeStaticTry).ok, true, 'safe literal throw assigned to non-sink must stay allowed');
}));

test('boundary overflow paths plus BigInt/charCode/String.raw handling', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0488', () => {
  const arr49 = make49SafePlusEvalArray();

  // P2-01: evalSingleFilterFn with 49th element overflow
  assert.equal(
    analyzeSingle(`const a = ${arr49}; const f = a.filter((v) => v === 'eval'); globalThis[f[0] || 'safe']('alert(1)');`).ok,
    false,
    'filter over 49-element array must not skip overflow slot 48'
  );

  // P2-02: applyArrProtoMetaTag with arrOverflow
  assert.equal(
    analyzeSingle(`const a = ${arr49}; const r = Array.prototype.toReversed.call(a); globalThis[r[0]]('alert(1)');`).ok,
    false,
    'Array.prototype.toReversed.call on 49-element array must propagate arrOverflow'
  );

  // P2-03: mergeSuperClassStaticRec copying objOverflow & CALLABLE_OVERFLOW
  const superStaticOv = `
    class Base { static {} }
    ${Array.from({ length: 40 }, (_, i) => `Base.p${i} = 'ok';`).join('\n')}
    Base.extra = 'eval';
    class Sub extends Base {}
    globalThis[Sub.extra]('alert(1)');
  `;
  assert.equal(analyzeSingle(superStaticOv).ok, false, 'subclass must inherit superclass static objOverflow');

  // P2-04: BigInt unary ~, binary +, overflow, and toString radix overflow
  assert.equal(
    analyzeSingle(`const k = 'e' + (BigInt(123n)).toString(10); const b = (~1n + 2n).toString(10); globalThis[b === '0' ? 'eval' : 'safe']('alert(1)'); void k;`).ok,
    false,
    'BigInt unary ~ and binary + must propagate accurately'
  );
  assert.equal(
    analyzeSingle(`const r = Math.random() > 2 ? 10 : globalThis.__r; const k = (14).toString(r) + 'val'; globalThis[k]('alert(1)');`).ok,
    false,
    'toString with unresolved radix must mark overflow'
  );

  // P2-05: Promise.allSettled 49th overflow & non-array iterable
  assert.equal(
    analyzeSingle(`async function f() { const r = await Promise.allSettled(${arr49}); globalThis[r[48].value]('alert(1)'); } f();`).ok,
    false,
    'Promise.allSettled with 49 items must overflow'
  );
  assert.equal(
    analyzeSingle(`async function f() { const s = new Set(['eval']); const r = await Promise.allSettled(s); globalThis[r[0].value]('alert(1)'); } f();`).ok,
    false,
    'Promise.allSettled with non-array iterable must fail closed'
  );

  // P2-06: Object.assign(o, src) propagating src.objOverflow to setter
  const assignOverflowSetter = `
    const o = { set run(fn) { fn('alert(1)', 0); } };
    const src = { ${Array.from({ length: 40 }, (_, i) => `k${i}: 1`).join(', ')}, run: setTimeout };
    Object.assign(o, src);
  `;
  assert.equal(analyzeSingle(assignOverflowSetter).ok, false, 'Object.assign src.objOverflow must trigger setter sink');

  // BigInt literal prefix, NON_EXACT_STRING fromCharCode, String.raw rawProp overflow
  assert.equal(
    analyzeSingle(`const el = document.createElement('a'); el.href = 'javascript:alert(' + 1n + ')';`).ok,
    false,
    'bigint literal in URI prefix parts must not silently drop'
  );
  assert.equal(
    analyzeSingle(`const k = 1n + 'x'; const el = document.createElement('a'); el.href = 'javascript:' + k;`).ok,
    false,
    'bigint literal prefix folded into variable must not silently drop'
  );
  assert.equal(
    analyzeSingle(`let code = 101; for (let i = 0; i < 2; i += 1) { code = globalThis.__c; } globalThis[String.fromCharCode(code) + 'val']('alert(1)');`).ok,
    false,
    'fromCharCode with non-exact argument must mark overflow'
  );
  assert.equal(
    analyzeSingle(`const rawArr = ${arr49}; const s = String.raw({ raw: rawArr }); globalThis[s]('alert(1)');`).ok,
    false,
    'String.raw with overflowing raw array must mark overflow'
  );

  // Safe positive control for sorting normal strings
  assert.equal(analyzeSingle(`const out = ['z', 'a', 'm'].sort(); const el = document.createElement('div'); el.textContent = out[0];`).ok, true);

  // Safe positive controls for JSON.stringify(obj, null, 2) and Map.set/get
  assert.equal(
    analyzeSingle(`const s = JSON.stringify({ a: 1 }, null, 2); const o = { a: 1 }; void o[s];`).ok,
    true,
    'JSON.stringify with null replacer must not trigger overflow'
  );
  assert.equal(
    analyzeSingle(`const m = new Map(); m.set('k', 'safe'); const v = m.get('k'); const o = {}; void o[v];`).ok,
    true,
    'Map.set must not be poisoned by TypedArray.set handler'
  );
}));

test('sparse toReversed and reverse overflow fail closed in single-file and cross-module graphs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0528', () => {
  const singleCases = [
    ['toReversed-at-neg1', `const a = []; a[50] = 'eval'; const r = a.toReversed(); globalThis[r.at(-1)]('alert(1)');`],
    ['toReversed-index-0', `const a = []; a[50] = 'eval'; const r = a.toReversed(); globalThis[r[0]]('alert(1)');`],
    ['toReversed-pop', `const a = []; a[50] = 'eval'; const r = a.toReversed(); globalThis[r.pop()]('alert(1)');`],
    ['proto-toReversed-call-at-neg1', `const a = []; a[50] = 'eval'; const r = Array.prototype.toReversed.call(a); globalThis[r.at(-1)]('alert(1)');`],
    ['proto-toReversed-call-index-0', `const a = []; a[50] = 'eval'; const r = Array.prototype.toReversed.call(a); globalThis[r[0]]('alert(1)');`],
    ['proto-toReversed-call-pop', `const a = []; a[50] = 'eval'; const r = Array.prototype.toReversed.call(a); globalThis[r.pop()]('alert(1)');`],
    ['reverse-method-at-neg1', `const a = []; a[50] = 'eval'; const r = a.reverse(); globalThis[r.at(-1)]('alert(1)');`],
    ['proto-reverse-call-at-neg1', `const a = []; a[50] = 'eval'; const r = Array.prototype.reverse.call(a); globalThis[r.at(-1)]('alert(1)');`],
    ['proto-reverse-call-index-0', `const a = []; a[50] = 'eval'; const r = Array.prototype.reverse.call(a); globalThis[r[0]]('alert(1)');`],
    ['proto-reverse-call-pop', `const a = []; a[50] = 'eval'; const r = Array.prototype.reverse.call(a); globalThis[r.pop()]('alert(1)');`],
    ['seeded-toReversed-at-neg1', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); globalThis[r.at(-1)]('alert(1)');`],
    ['seeded-toReversed-index-0', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); globalThis[r[0]]('alert(1)');`],
    ['seeded-toReversed-pop', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); globalThis[r.pop()]('alert(1)');`],
    ['seeded-toReversed-at-0', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); globalThis[r.at(0)]('alert(1)');`],
    ['seeded-toReversed-void-at-neg1', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); const o = {}; void o[r.at(-1)];`],
    ['seeded-toReversed-void-index-0', `const a = ['safe']; a[50] = 'eval'; const r = a.toReversed(); const o = {}; void o[r[0]];`],
    ['seeded-proto-toReversed-at-neg1', `const a = ['safe']; a[50] = 'eval'; const r = Array.prototype.toReversed.call(a); globalThis[r.at(-1)]('alert(1)');`],
    ['seeded-proto-toReversed-index-0', `const a = ['safe']; a[50] = 'eval'; const r = Array.prototype.toReversed.call(a); globalThis[r[0]]('alert(1)');`],
    ['seeded-proto-reverse-at-neg1', `const a = ['safe']; a[50] = 'eval'; const r = Array.prototype.reverse.call(a); globalThis[r.at(-1)]('alert(1)');`],
    ['seeded-proto-reverse-index-0', `const a = ['safe']; a[50] = 'eval'; const r = Array.prototype.reverse.call(a); globalThis[r[0]]('alert(1)');`],
  ];
  for (const [label, code] of singleCases) {
    assert.equal(analyzeSingle(code).ok, false, `Single-file sparse ${label} must fail closed`);
    assert.equal(analyzeProgram(code).ok, false, `Program sparse ${label} must fail closed`);
  }

  const xmCases = [
    [
      'toReversed-export-at-neg1',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'toReversed-export-index-0',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r[0]]('alert(1)');`,
      },
    ],
    [
      'toReversed-export-pop',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.pop()]('alert(1)');`,
      },
    ],
    [
      'proto-toReversed-call-export',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.r = Array.prototype.toReversed.call(a);`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'proto-reverse-call-export-at-neg1',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.r = Array.prototype.reverse.call(a);`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'proto-reverse-call-consumer',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.a = a;`,
        'index.js': `const { a } = require('./arr.js'); const r = Array.prototype.reverse.call(a); globalThis[r.pop()]('alert(1)');`,
      },
    ],
    [
      'toReversed-consumer',
      {
        'arr.js': `const a = []; a[50] = 'eval'; exports.a = a;`,
        'index.js': `const { a } = require('./arr.js'); const r = a.toReversed(); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'seeded-toReversed-export-at-neg1',
      {
        'arr.js': `const a = ['safe']; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'seeded-toReversed-export-pop',
      {
        'arr.js': `const a = ['safe']; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.pop()]('alert(1)');`,
      },
    ],
    [
      'seeded-toReversed-export-index-0',
      {
        'arr.js': `const a = ['safe']; a[50] = 'eval'; exports.r = a.toReversed();`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r[0]]('alert(1)');`,
      },
    ],
    [
      'seeded-proto-toReversed-export-at-neg1',
      {
        'arr.js': `const a = ['safe']; a[50] = 'eval'; exports.r = Array.prototype.toReversed.call(a);`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
    [
      'seeded-proto-reverse-export-at-neg1',
      {
        'arr.js': `const a = ['safe']; a[50] = 'eval'; exports.r = Array.prototype.reverse.call(a);`,
        'index.js': `const { r } = require('./arr.js'); globalThis[r.at(-1)]('alert(1)');`,
      },
    ],
  ];
  for (const [label, files] of xmCases) {
    assert.equal(analyzeFiles(files).ok, false, `Cross-module sparse ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`const a = ['b', 'a']; const r = a.toReversed(); const el = document.createElement('div'); el.textContent = r[0];`).ok,
    true,
    'dense safe toReversed assigned to textContent must stay allowed'
  );
}));

test('sparse new Map(entries) overflow fails closed in single-file and cross-module graphs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0529', () => {
  const singleCases = [
    ['sparse-literal-key', `const e = []; e[50] = ['k0', 'eval']; const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`],
    ['sparse-computed-key', `const e = []; const k = 'k' + 0; e[50] = [k, 'eval']; const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`],
    ['sparse-computed-index', `const e = []; const idx = 50; e[idx] = ['k0', 'eval']; const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`],
    ['sparse-entries-spread', `const e = []; e[50] = ['k0', 'eval']; const m = new Map(e); const k = [...m.entries()][0][1]; globalThis[k]('alert(1)');`],
    ['seeded-sparse-literal-key', `const e = [['k0', 'safe']]; e[50] = ['k0', 'eval']; const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`],
    ['seeded-sparse-computed-key', `const e = [['k0', 'safe']]; const k = 'k' + 0; e[50] = [k, 'eval']; const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`],
    ['seeded-sparse-void-read', `const e = [['k0', 'safe']]; e[50] = ['k0', 'eval']; const m = new Map(e); const o = {}; void o[m.get('k0')];`],
    ['empty-sparse-void-read', `const e = []; e[50] = ['k0', 'eval']; const m = new Map(e); const o = {}; void o[m.get('k0')];`],
  ];
  for (const [label, code] of singleCases) {
    assert.equal(analyzeSingle(code).ok, false, `Single-file ${label} must fail closed`);
    assert.equal(analyzeProgram(code).ok, false, `Program ${label} must fail closed`);
  }

  const xmCases = [
    [
      'sparse-literal-key-export',
      {
        'm.js': `const e = []; e[50] = ['k0', 'eval']; exports.m = new Map(e);`,
        'index.js': `const { m } = require('./m.js'); globalThis[m.get('k0')]('alert(1)');`,
      },
    ],
    [
      'sparse-computed-key-export',
      {
        'm.js': `const e = []; const k = 'k' + 0; e[50] = [k, 'eval']; exports.m = new Map(e);`,
        'index.js': `const { m } = require('./m.js'); globalThis[m.get('k0')]('alert(1)');`,
      },
    ],
    [
      'sparse-entries-consumer',
      {
        'e.js': `const e = []; e[50] = ['k0', 'eval']; exports.e = e;`,
        'index.js': `const { e } = require('./e.js'); const m = new Map(e); globalThis[m.get('k0')]('alert(1)');`,
      },
    ],
    [
      'seeded-sparse-literal-key-export',
      {
        'm.js': `const e = [['k0', 'safe']]; e[50] = ['k0', 'eval']; exports.m = new Map(e);`,
        'index.js': `const { m } = require('./m.js'); globalThis[m.get('k0')]('alert(1)');`,
      },
    ],
    [
      'seeded-sparse-computed-key-export',
      {
        'm.js': `const e = [['k0', 'safe']]; const k = 'k' + 0; e[50] = [k, 'eval']; exports.m = new Map(e);`,
        'index.js': `const { m } = require('./m.js'); globalThis[m.get('k0')]('alert(1)');`,
      },
    ],
  ];
  for (const [label, files] of xmCases) {
    assert.equal(analyzeFiles(files).ok, false, `Cross-module ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`const m = new Map([['k0', 'safe']]); const el = document.createElement('div'); el.textContent = m.get('k0');`).ok,
    true,
    'dense safe Map lookup assigned to textContent must stay allowed'
  );
}));

test('branch overwrite, static nested throw, numeric coercion, and leading spread bind boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0530', () => {
  const cases = [
    ['if-else-overwrite-eval-branch', `let k = 'safe'; if (globalThis.__cond) { k = 'eval'; } else { k = 'safe'; } globalThis[k]('alert(1)');`],
    ['if-else-overwrite-prior-eval', `let k = 'eval'; if (globalThis.__cond) { k = 'safe'; } else { k = 'safe'; } globalThis[k]('alert(1)');`],
    ['static-throw-helper', `function helper() { throw 'eval'; } class C { static { this.x = 'safe'; try { helper(); } catch (e) { this.x = e; } } } globalThis[C.x]('alert(1)');`],
    ['coerce-nan-at', `const k = ['safe', 'eval'].at('NaN'); globalThis[k]('alert(1)');`],
    ['coerce-infinity-at', `const k = ['safe', 'eval'].at('Infinity'); globalThis[k]('alert(1)');`],
    ['coerce-nan-slice', `const k = 'eval'.slice(Number('NaN')); globalThis[k]('alert(1)');`],
    ['coerce-mixed-slice-infinity', `const idx = Math.random() > 2 ? 0 : 'Infinity'; const k = ['safe', 'eval'].slice(idx)[0]; globalThis[k]('alert(1)');`],
    ['coerce-mixed-with-nan', `const idx = Math.random() > 2 ? 1 : 'NaN'; const k = ['safe', 'safe'].with(idx, 'eval')[0]; globalThis[k]('alert(1)');`],
    ['coerce-mixed-padStart-nan', `const k = 'val'.padStart(Math.random() > 2 ? 3 : 'NaN', 'e'); globalThis[k]('alert(1)');`],
    ['bind-leading-spread-literal', `const args = [null, 'alert(1)']; const b = setTimeout.bind(...args); b(0);`],
    ['bind-leading-spread-dynamic', `const args = globalThis.__args; const b = setTimeout.bind(...args); b(0);`],
    ['bind-call-leading-spread-literal', `const args = [setTimeout, null, 'alert(1)']; const b = Function.prototype.bind.call(...args); b(0);`],
    ['bind-call-leading-spread-dynamic', `const args = globalThis.__args; const b = Function.prototype.bind.call(setTimeout, ...args); b(0);`],
    ['bind-leading-spread-global-eval', `const b = globalThis.eval.bind(...[null, 'alert(1)']); b();`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `${label} must fail closed`);
  }

  const xmStaticThrow = analyzeFiles({
    'h.js': `exports.helper = function helper() { throw 'eval'; };`,
    'c.js': `const { helper } = require('./h.js'); class C { static { this.x = 'safe'; try { helper(); } catch (e) { this.x = e; } } } exports.C = C;`,
    'index.js': `const { C } = require('./c.js'); globalThis[C.x]('alert(1)');`,
  });
  assert.equal(xmStaticThrow.ok, false, 'cross-module static block nested helper throw must fail closed');

  assert.equal(
    analyzeSingle(`function show(msg) { const el = document.createElement('div'); el.textContent = msg; } const b = show.bind(...[null, 'ok']); b();`).ok,
    true,
    'safe user function bound with literal spread must stay allowed'
  );
}));

test('Object container limits, 3-module SCC mutation, preParsedJsAsts raw checks, and JSON raw checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0531', () => {
  const obj49Assign = Array.from({ length: 48 }, (_, i) => `k${i}: 'safe'`).concat(["k48: 'eval'"]).join(', ');
  const entries49 = make49SafePlusEvalEntries();
  assert.equal(
    analyzeSingle(`const o = Object.assign({}, { ${obj49Assign} }); globalThis[o.k48]('alert(1)');`).ok,
    false,
    'Object.assign with 49+ keys must fail closed'
  );
  assert.equal(
    analyzeSingle(`const o = Object.fromEntries(${entries49}); globalThis[o.k0]('alert(1)');`).ok,
    false,
    'Object.fromEntries with 49+ entries must fail closed'
  );
  assert.equal(
    analyzeFiles({
      'm.js': `exports.o = Object.fromEntries(${entries49});`,
      'index.js': `const { o } = require('./m.js'); globalThis[o.k0]('alert(1)');`,
    }).ok,
    false,
    'cross-module Object.fromEntries with 49+ entries must fail closed'
  );
  assert.equal(
    analyzeSingle(`const a = ['safe', 'eval']; const vals = Object.values(a); globalThis[vals[1]]('alert(1)');`).ok,
    false,
    'Object.values(array) must preserve element values and fail closed'
  );
  assert.equal(
    analyzeSingle(`const a = ${make49SafePlusEvalArray()}; const vals = Object.values(a); globalThis[vals[0]]('alert(1)');`).ok,
    false,
    'Object.values on overflowing array must fail closed'
  );

  const xmSccNoExport = analyzeFiles({
    'a.js': `require('./b.js'); const box = { k: 'safe' }; function set() { box.k = 'eval'; } globalThis.__reg = set; exports.box = box;`,
    'b.js': `require('./c.js');`,
    'c.js': `require('./a.js'); if (typeof globalThis.__reg === 'function') globalThis.__reg();`,
    'index.js': `const { box } = require('./a.js'); globalThis[box.k]('alert(1)');`,
  });
  assert.equal(xmSccNoExport.ok, false, '3-module SCC with no-export relay mutating shared closure must fail closed');

  const xmSccClosure = analyzeFiles({
    'a.js': `const b = require('./b.js'); let s = 'safe'; function mut() { s = 'eval'; } b.set(mut); exports.val = () => s;`,
    'b.js': `const c = require('./c.js'); exports.set = (fn) => c.run(fn);`,
    'c.js': `exports.run = (fn) => { fn(); };`,
    'index.js': `const a = require('./a.js'); globalThis[a.val()]('alert(1)');`,
  });
  assert.equal(xmSccClosure.ok, false, '3-module closure callback mutation must fail closed');

  for (const [label, raw] of [
    ['line-separator', 'const x = 1;\u2028void x;'],
    ['closing-script-tag', 'const s = "</script>"; void s;'],
  ]) {
    const ast = acorn.parse(raw, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeModuleGraph(
      new Map([['index.js', { buf: Buffer.from(raw, 'utf8') }]]),
      'index.js',
      { acorn, preParsedJsAsts: new Map([['index.js', ast]]) }
    );
    assert.equal(res.ok, false, `preParsedJsAsts ${label} raw sequence must fail closed`);
    assert.ok(res.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));
  }

  for (const [label, jsonSrc] of [
    ['closing-script-tag', '{"a":"</script>"}'],
    ['line-separator', '{"a":"line\u2028break"}'],
  ]) {
    const res = analyzeFiles({
      'bad.json': jsonSrc,
      'index.js': `const d = require('./bad.json'); void d;`,
    });
    assert.equal(res.ok, false, `JSON forbidden raw sequence (${label}) must fail closed`);
    assert.ok(res.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));
  }
}));

test('long literal templates, null-prototype computed writes, URL overflow, and setAttribute overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0532', () => {
  const longBenign = 'x'.repeat(5000);
  assert.equal(
    analyzeSingle(`const el = document.createElement('div'); el.textContent = \`${longBenign}\`;`).ok,
    true,
    'single-quasi benign long template literal assigned to textContent must stay allowed'
  );
  assert.equal(
    analyzeSingle(`const el = document.createElement('a'); el.href = \`https://example.com/${longBenign}\`;`).ok,
    true,
    'single-quasi benign long template URL assigned to href must stay allowed'
  );
  assert.equal(
    analyzeSingle(`const u = new URL(\`https://example.com/${longBenign}\`); const el = document.createElement('a'); el.href = u.href;`).ok,
    false,
    'new URL with benign long template literal must propagate overflow to href sink'
  );
  assert.equal(
    analyzeSingle(`const u = new URL("https://example.com/${longBenign}"); const el = document.createElement('a'); el.href = u.href;`).ok,
    false,
    'new URL with benign long string literal must propagate overflow to href sink'
  );

  assert.equal(
    analyzeSingle(`function store() { const d = Object.create(null); const k = '${longBenign}'.repeat(2); d[k] = 'v'; return d; } store();`).ok,
    true,
    'clean null-prototype const computed write inside function scope must stay allowed'
  );
  for (const [label, code] of [
    ['plain-object', `function store() { const d = {}; const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['object-setPrototypeOf', `function store() { const d = Object.create(null); Object.setPrototypeOf(d, {}); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['reflect-setPrototypeOf', `function store() { const d = Object.create(null); Reflect.setPrototypeOf(d, {}); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['dunder-proto-assign', `function store() { const d = Object.create(null); d.__proto__ = {}; const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['defineProperty-dunder-proto', `function store() { const d = Object.create(null); Object.defineProperty(d, '__proto__', { value: {} }); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['dangerous-uri-rhs', `function store() { const d = Object.create(null); d['href'] = 'javascript:alert(1)'; return d; } store();`],
  ]) {
    assert.equal(analyzeSingle(code).ok, false, `Null-prototype guard (${label}) must fail closed`);
  }

  const makeTernary = (branches, leaf) =>
    Array.from({ length: branches - 1 }, (_, i) => `sel === ${i} ? 'data-k${i}' : `).join('') + `'${leaf}'`;
  assert.equal(
    analyzeSingle(`const sel = globalThis.__sel; const el = document.createElement('div'); el.setAttribute(${makeTernary(17, 'data-last')}, 'v');`).ok,
    true,
    '17-branch ternary with only safe data attributes must stay allowed'
  );
  assert.equal(
    analyzeSingle(`const sel = globalThis.__sel; const el = document.createElement('div'); el.setAttribute(${makeTernary(17, 'onclick')}, 'alert(1)');`).ok,
    false,
    '17-branch ternary ending in onclick must fail closed'
  );
  assert.equal(
    analyzeSingle(`const sel = globalThis.__sel; const el = document.createElement('div'); el.setAttribute(${makeTernary(25, 'data-last')}, 'v');`).ok,
    false,
    '25-branch ternary overflowing attribute candidates must fail closed'
  );
  assert.equal(
    analyzeSingle(`const pairs = []; for (let i = 0; i < 17; i += 1) { pairs.push(['k' + i, i === 16 ? 'onclick' : 'title']); } const el = document.createElement('div'); el.setAttribute(pairs[16][1], 'alert(1)');`).ok,
    false,
    '17-iteration pairs.push carrying onclick must fail closed'
  );
  const attrs49 = '[' + Array.from({ length: 48 }, (_, i) => `'data-k${i}'`).concat(["'onclick'"]).join(', ') + ']';
  assert.equal(
    analyzeSingle(`const attrs = ${attrs49}; const el = document.createElement('div'); el.setAttribute(attrs[48], 'alert(1)');`).ok,
    false,
    '49th onclick attribute entry must fail closed'
  );
  assert.equal(
    analyzeSingle(`const el = document.createElement('div'); el.setAttribute(globalThis.__attr, 'v');`).ok,
    false,
    'unknown dynamic attribute name must fail closed'
  );
}));

test('nested descriptor getter, non-finite at() index, leading spread meta-bind, and pushed Map entries fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0533', () => {
  const nestedGetterCases = [
    [
      'inline-dot-get',
      `const b = new Uint8Array([115, 97, 102, 101]); const g = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get; new Uint8Array(g.call(b))[0] = 101; globalThis[new TextDecoder().decode(b)]('x');`,
    ],
    [
      'reflect-get',
      `const b = new Uint8Array([115, 97, 102, 101]); const g = Reflect.get(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer'), 'get'); new Uint8Array(g.call(b))[0] = 101; globalThis[new TextDecoder().decode(b)]('x');`,
    ],
    [
      'computed-get',
      `const b = new Uint8Array([115, 97, 102, 101]); const g = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer')['get']; new Uint8Array(g.call(b))[0] = 101; globalThis[new TextDecoder().decode(b)]('x');`,
    ],
  ];
  for (const [label, code] of nestedGetterCases) {
    assert.equal(analyzeSingle(code).ok, false, `Nested buffer getter (${label}) must fail closed`);
    assert.equal(analyzeProgram(code).ok, false, `Program nested buffer getter (${label}) must fail closed`);
  }

  for (const nonFinite of ['NaN', 'Infinity']) {
    assert.equal(
      analyzeSingle(`const idx = Math.random() > 2 ? 0 : '${nonFinite}'; const k = ['safe', 'eval'].at(idx); globalThis[k]('x');`).ok,
      false,
      `Array.prototype.at with '${nonFinite}' must propagate overflow`
    );
  }
  assert.equal(
    analyzeSingle(`const k = ['safe', 'eval'].at(0); globalThis[k]('x');`).ok,
    true,
    'Array.prototype.at with exact numeric index 0 must stay allowed'
  );

  for (const [label, code] of [
    ['aliased-bind-call-spread', `const fn = setTimeout.bind; const args = globalThis.__args; const b = fn.call(...args); b(0);`],
    ['direct-bind-call-spread', `const args = globalThis.__args; const b = setTimeout.bind.call(...args); b(0);`],
    ['aliased-bind-apply-spread', `const fn = setTimeout.bind; const args = globalThis.__args; const b = fn.apply(...args); b(0);`],
  ]) {
    assert.equal(analyzeSingle(code).ok, false, `Leading spread meta-bind (${label}) must fail closed`);
  }

  for (const [label, code] of [
    ['json-parse-pair', `const pairs = [['a', 'safe']]; pairs.push(JSON.parse(globalThis.__j)); const m = new Map(pairs); globalThis[m.get('a')]('x');`],
    ['unknown-pair', `const pairs = [['a', 'safe']]; pairs.push(globalThis.__p); const m = new Map(pairs); globalThis[m.get('a')]('x');`],
    ['unknown-val-overwrite', `const pairs = [['a', 'safe']]; pairs.push(['a', globalThis.__x]); const m = new Map(pairs); globalThis[m.get('a')]('x');`],
  ]) {
    assert.equal(analyzeSingle(code).ok, false, `Pushed Map entry (${label}) must fail closed`);
  }
  assert.equal(
    analyzeSingle(`const pairs = [['a', 'safe']]; pairs.push(['b', 'safe']); const m = new Map(pairs); const el = document.createElement('div'); el.textContent = m.get('a');`).ok,
    true,
    'Pushed static Map entry used for textContent must stay allowed'
  );
  assert.equal(
    analyzeSingle(`const pairs = [['a', 'safe']]; pairs.push(['a', globalThis.__x]); const m = new Map(pairs); const el = document.createElement('div'); el.textContent = m.get('a');`).ok,
    true,
    'Pushed unresolved Map value used for non-sink textContent must stay allowed'
  );
}));
