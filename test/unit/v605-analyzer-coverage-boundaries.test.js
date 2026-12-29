'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('acorn');

const { analyzeModuleGraph, analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function analyzeFiles(files, entryKey = 'index.js', options = {}) {
  const map = new Map();
  for (const [key, src] of Object.entries(files)) {
    map.set(key, { buf: Buffer.from(src, 'utf8') });
  }
  return analyzeModuleGraph(map, entryKey, { acorn, ...options });
}

function analyzeSingle(source, options = {}) {
  return analyzeFiles({ 'index.js': source }, 'index.js', options);
}

function analyzeProgram(source) {
  const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  return analyzeEstreeProgram(ast);
}

function makeArrayLiteral(count, itemFn = (i) => `'item_${i}'`) {
  return `[${Array.from({ length: count }, (_, i) => itemFn(i)).join(', ')}]`;
}

function makeObjectLiteral(count, valFn = (i) => `'item_${i}'`) {
  return `{ ${Array.from({ length: count }, (_, i) => `k${i}: ${valFn(i)}`).join(', ')} }`;
}

function makeCallableOverflowDecls(fnName = 'fn', bodyExpr = "g('alert(1)', 0);") {
  const defs = Array.from({ length: 13 }, (_, i) => `function f${i}(g) { ${i === 12 ? bodyExpr : 'void g;'} }`).join('\n');
  const branches = Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) ${fnName} = f${i};`).join('\n');
  return `${defs}\nlet ${fnName} = f0;\n${branches}`;
}

test('string replace and replaceAll dollar tokens, empty-pattern expansion, regex zero-length loops, and length caps', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0514', () => {
  const blockedCases = [
    ['dollar-ampersand', `const k = 'e'.replace('e', '$&val'); globalThis[k]('x');`],
    ['dollar-backtick-sliced', `const k = 'ex'.replace('x', '$\`val').slice(1); globalThis[k]('x');`],
    ['dollar-quote-sliced', `const k = 'xal'.replace('x', "ev$'").slice(0, 4); globalThis[k]('x');`],
    ['dollar-escaped-match', `const k = 'e'.replace('e', '$$val'); globalThis[k === '$val' ? 'eval' : 'safe']('x');`],
    ['dollar-single-capture', `const k = 'e_val'.replace(/(e)_(val)/, '$1$2'); globalThis[k]('x');`],
    ['dollar-two-digit-capture', `const k = 'abcdefghiev_al'.replace(/(a)(b)(c)(d)(e)(f)(g)(h)(i)(ev)_(al)/, '$10$11'); globalThis[k]('x');`],
    ['dollar-out-of-range-digit', `const k = 'e'.replace(/(e)/, '$9'); globalThis[k === '$9' ? 'eval' : 'safe']('x');`],
    ['dollar-unknown-token', `const k = 'e'.replace('e', '$x'); globalThis[k === '$x' ? 'eval' : 'safe']('x');`],
    ['dollar-trailing', `const k = 'x'.replace('x', 'a$'); globalThis[k === 'a$' ? 'eval' : 'safe']('x');`],
    ['replaceAll-empty-plain', `const k = 'va'.replaceAll('', 'e'); globalThis[k === 'eva' ? 'eval' : 'safe']('x');`],
    ['replaceAll-empty-dollar', `const k = 'va'.replaceAll('', '$&e'); globalThis[k === 'eva' ? 'eval' : 'safe']('x');`],
    ['replaceAll-empty-overflow', `const k = '${'a'.repeat(1500)}'.replaceAll('', 'bbb'); globalThis[k]('x');`],
    ['replaceAll-empty-dollar-overflow', `const k = '${'a'.repeat(1500)}'.replaceAll('', 'bbb$&'); globalThis[k]('x');`],
    ['replaceAll-empty-char-step-overflow', `const k = '${'a'.repeat(4090)}'.replaceAll('', 'x'); globalThis[k]('x');`],
    ['replaceAll-plain-overflow', `const k = '${'a'.repeat(2000)}'.replaceAll('a', 'bbb'); globalThis[k]('x');`],
    ['replaceAll-dollar-overflow', `const k = '${'a'.repeat(2000)}'.replaceAll('a', '$&$&$&'); globalThis[k]('x');`],
    ['replace-base-over-limit', `const k = '${'a'.repeat(4100)}'.replace('a', 'b'); globalThis[k]('x');`],
    ['replace-dollar-output-over-limit', `const k = '${'a'.repeat(4096)}'.replace('a', 'b$&'); globalThis[k]('x');`],
    ['replace-dollar-backtick-overflow', `const k = '${'a'.repeat(3000)}b'.replace('b', '$\`$\`'); globalThis[k]('x');`],
    ['replace-regex-zero-length-global', `const k = 'val'.replace(/(?=v)/g, 'e'); globalThis[k]('x');`],
    ['replace-regex-zero-length-end', `const k = 'eva'.replace(/$/g, 'l'); globalThis[k]('x');`],
    ['replace-regex-zero-length-overflow', `const k = '${'a'.repeat(2000)}'.replace(/(?:)/g, 'bbb'); globalThis[k]('x');`],
    ['replace-regex-plain-long-tail', `const k = 'ab'.replace(/a/g, '${'z'.repeat(4096)}'); globalThis[k]('x');`],
    ['replace-regex-non-global-tail-overflow', `const k = 'a${'b'.repeat(4090)}'.replace(/a/, '${'z'.repeat(20)}'); globalThis[k]('x');`],
    ['replace-regex-dollar-capture-overflow', `const k = 'a${'b'.repeat(2500)}'.replace(/(a)(b+)/g, '$2$2'); globalThis[k]('x');`],
  ];
  for (const [label, code] of blockedCases) {
    assert.equal(analyzeSingle(code).ok, false, `replace boundary ${label} must fail closed`);
  }

  // Exact folding checks: non-sink results must stay allowed without false positives.
  assert.equal(
    analyzeSingle(`const k = 'eva'.replace(/(?:)/g, 'l'); globalThis[k]('x');`).ok,
    true,
    'zero-length global regex producing exact benign lelvlal must stay allowed'
  );
  assert.equal(
    analyzeSingle(`const k = 'ex'.replace('x', '$\`val'); globalThis[k]('x');`).ok,
    true,
    'dollar-backtick exact result eeval is not a forbidden sink'
  );
  assert.equal(
    analyzeSingle(`const k = 'xal'.replace('x', "ev$'"); globalThis[k]('x');`).ok,
    true,
    'dollar-quote exact result evalal is not a forbidden sink'
  );
  assert.equal(
    analyzeSingle(`
      const a = 'hello'.replace('h', '$$H');
      const b = 'world'.replace('w', '$q');
      const c = 'ab'.replace(/(a)(b)/, '$9$2');
      const d = 'xy'.replaceAll('', '-');
      const el = document.createElement('div');
      el.textContent = a + b + c + d;
    `).ok,
    true,
    'non-sink dollar and empty-pattern replacements rendered to textContent must stay allowed'
  );
}));

test('BigInt binary operators, zero divisors, exponent and shift overflow caps, and candidate truncation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0515', () => {
  assert.equal(
    analyzeSingle(`
      const el = document.createElement('div');
      const parts = [
        (10n - 3n).toString(10),
        (3n * 4n).toString(10),
        (20n / 4n).toString(10),
        (11n % 3n).toString(10),
        (2n ** 4n).toString(10),
        (1n << 3n).toString(10),
        (16n >> 2n).toString(10),
        (5n & 3n).toString(10),
        (5n ^ 3n).toString(10),
        (5n | 2n).toString(10),
      ];
      el.textContent = parts.join(',');
    `).ok,
    true,
    'bounded BigInt arithmetic rendered to textContent must stay allowed'
  );

  // Single-digit base with exponent <= 1000 stays well below the 4096-digit cap and folds cleanly.
  assert.equal(
    analyzeSingle(`const v = (9n ** 999n).toString(10); const el = document.createElement('div'); el.textContent = v;`).ok,
    true,
    'single-digit BigInt power within cap must stay allowed'
  );

  const blockedCases = [
    ['sub-match-eval', `const k = (10n - 3n).toString(10) === '7' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['mul-match-eval', `const k = (3n * 4n).toString(10) === '12' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['div-match-eval', `const k = (20n / 4n).toString(10) === '5' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['mod-match-eval', `const k = (11n % 3n).toString(10) === '2' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['pow-match-eval', `const k = (2n ** 4n).toString(10) === '16' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['shl-match-eval', `const k = (1n << 3n).toString(10) === '8' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['shr-match-eval', `const k = (16n >> 2n).toString(10) === '4' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['and-match-eval', `const k = (5n & 3n).toString(10) === '1' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['xor-match-eval', `const k = (5n ^ 3n).toString(10) === '6' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['or-match-eval', `const k = (5n | 2n).toString(10) === '7' ? 'eval' : 'safe'; globalThis[k]('x');`],
    ['pow-exp-limit', `const k = (2n ** 1001n).toString(10); globalThis[k]('x');`],
    ['pow-negative-exp', `const k = (2n ** -1n).toString(10); globalThis[k]('x');`],
    ['pow-digits-limit', `const k = (1000000n ** 800n).toString(10); globalThis[k]('x');`],
    ['shl-shift-limit', `const k = (1n << 1001n).toString(10); globalThis[k]('x');`],
    ['shr-shift-limit', `const k = (1n >> -1001n).toString(10); globalThis[k]('x');`],
    ['shl-size-limit', `const big = BigInt('9'.repeat(4095)); const k = (big << 500n).toString(10); globalThis[k]('x');`],
    ['res-string-over-limit', `const big = BigInt('9'.repeat(4096)); const k = (big * 100n).toString(10); globalThis[k]('x');`],
    ['candidate-count-overflow', `
      const a = sel === 0 ? 1n : sel === 1 ? 2n : 3n;
      const b = sel === 2 ? 10n : sel === 3 ? 20n : 30n;
      const k = (a + b).toString(10);
      globalThis[k]('x');
    `],
    ['div-zero-and-mod-zero', `
      const d = (5n / 0n).toString(10);
      const m = (5n % 0n).toString(10);
      globalThis[d + m]('x');
    `],
  ];
  for (const [label, code] of blockedCases) {
    assert.equal(analyzeSingle(code).ok, false, `BigInt ${label} must fail closed`);
  }
}));

test('excess call arguments with spreads, dynamic spreads, and benign overflow arrays fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0516', () => {
  const safe48 = Array.from({ length: 48 }, (_, i) => `'arg_${i}'`).join(', ');
  const benign52 = makeArrayLiteral(52, (i) => `'safe_item_${i}'`);
  const benignSplit50 = Array.from({ length: 50 }, (_, i) => `safe_${i}`).join(',');

  const cases = [
    ['positional-49th', `function f() { return arguments[48]; } const k = f(${safe48}, 'eval'); globalThis[k]('x');`],
    ['literal-spread-49th', `function f() { return arguments[48]; } const k = f(${safe48}, ...['eval', 'safe']); globalThis[k]('x');`],
    ['dynamic-spread-49th', `function f() { return arguments[48]; } const dyn = globalThis.__extraArgs; const k = f(${safe48}, ...dyn); globalThis[k]('x');`],
    ['benign-overflow-spread-49th', `function f() { return arguments[48]; } const extra = '${benignSplit50}'.split(','); const k = f(${safe48}, ...extra); globalThis[k]('x');`],
    ['beyond-scan-limit', `function f() { return arguments[0]; } const k = f(${safe48}, ${Array.from({ length: 140 }, (_, i) => `'x${i}'`).join(', ')}, 'eval'); globalThis[k]('x');`],
    ['array-of-49', `const k = Array.of(${safe48}, 'eval')[48]; globalThis[k]('x');`],
    ['array-ctor-49', `const a = new Array(${safe48}, 'eval'); globalThis[a[48]]('x');`],
    ['bound-from-52', `const src = ${benign52}; const b = Array.from.bind(null, src); const out = b((x) => x); globalThis[out[0]]('x');`],
    ['obj-assign-49th-arg', `const dst = {}; Object.assign(dst, ${safe48}, { z: 'eval' }); globalThis[dst.z]('x');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `excess call arg case ${label} must fail closed`);
  }
}));

test('bound Array.from and Array.fromAsync mapper variants cover function, bound, tag, overflow, and non-callable paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0517', () => {
  const arr50 = makeArrayLiteral(50, (i) => `'s${i}'`);
  const cases = [
    ['bound-fn-mapper', `const mk = Array.from.bind(null, ['eval']); const out = mk((x) => x); globalThis[out[0]]('x');`],
    ['bound-bound-fn-mapper', `function id(prefix, x) { return prefix + x; } const mk = Array.from.bind(null, ['val']); const out = mk(id.bind(null, 'e')); globalThis[out[0]]('x');`],
    ['bound-tag-mapper', `const mk = Array.from.bind(null, ['ZXZhbA==']); const out = mk(atob); globalThis[out[0]]('x');`],
    ['bound-non-callable-mapper', `const mk = Array.from.bind(null, ['safe']); const out = mk({ notFn: 1 }); globalThis[out[0]]('x');`],
    ['bound-overflow-mapper-no-fn', `const mk = Array.from.bind(null, ['safe']); const out = mk(globalThis.__mapper); globalThis[out[0]]('x');`],
    ['bound-overflow-mapper-with-fn', `${makeCallableOverflowDecls('m', 'return g;')} const mk = Array.from.bind(null, ['eval']); const out = mk(m); globalThis[out[0]]('x');`],
    ['bound-mapper-50-items', `const mk = Array.from.bind(null, ${arr50}); const out = mk((x) => x); globalThis[out[49]]('x');`],
    ['bound-mapper-split-50-items', `const src = '${Array.from({ length: 50 }, (_, i) => `seg${i}`).join(',')}'.split(','); const mk = Array.from.bind(null, src); const out = mk((x) => x); globalThis[out[0]]('x');`],
    ['direct-from-callback-sink', `Array.from([setTimeout], (fn) => fn('alert(1)', 0));`],
    ['fromAsync-bound-mapper', `async function run() { const mk = Array.fromAsync.bind(null, ['eval']); const out = await mk((x) => x); globalThis[out[0]]('x'); } run();`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `Array.from mapper case ${label} must fail closed`);
    assert.equal(analyzeProgram(code).ok, false, `Program Array.from mapper case ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`
      const mk = Array.from.bind(null, ['alpha', 'beta']);
      const out = mk((x) => x.toUpperCase());
      const el = document.createElement('div');
      el.textContent = out[0];
    `).ok,
    true,
    'safe bound Array.from mapper rendered to textContent must stay allowed'
  );
}));

test('matchAll edge paths: 49+ matches, string pattern coercion, invalid regex syntax, non-regex input, and candidate caps', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0518', () => {
  const cases = [
    ['match-count-overflow', `const m = [...'${'a'.repeat(55)}'.matchAll(/a/g)]; globalThis[m[0][0]]('x');`],
    ['string-pattern-coercion', `const m = [...'eval'.matchAll('eval')]; globalThis[m[0][0]]('x');`],
    ['invalid-regex-syntax', `const m = [...'eval'.matchAll('[unclosed')]; globalThis[m[0][0]]('x');`],
    ['non-regex-object', `const m = [...'eval'.matchAll({})]; globalThis[m[0][0]]('x');`],
    ['dynamic-pattern', `const m = [...'eval'.matchAll(globalThis.__rx)]; globalThis[m[0][0]]('x');`],
    ['candidate-cap-exceeded', `
      const b = sel === 0 ? 'ab' : sel === 1 ? 'ac' : sel === 2 ? 'ad' : 'ae';
      const r = sel === 4 ? /a/g : sel === 5 ? /a./g : sel === 6 ? /./g : /[a-z]/g;
      const m = [...b.matchAll(r)];
      globalThis[m[0][0]]('x');
    `],
    ['empty-base-with-regex', `const m = [...''.matchAll(/a/g)]; globalThis[m[0]]('x');`],
    ['exec-non-global-capture-array', `const rx = /(e)(v)(a)(l)/; const m = 'eval'.match(rx); globalThis[m[1] + m[2] + m[3] + m[4]]('x');`],
    ['spread-long-string-overflow', `const arr = [...'${'x'.repeat(55)}']; globalThis[arr[0]]('x');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `matchAll/spread edge ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`
      const m = [...'abc'.matchAll('a')];
      const el = document.createElement('div');
      el.textContent = m[0][0];
    `).ok,
    true,
    'safe literal string pattern matchAll assigned to textContent must stay allowed'
  );
}));

test('Promise combinators on non-array iterables, thenables, and 49+ allSettled entries fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0519', () => {
  const arr50 = makeArrayLiteral(50, (i) => (i === 49 ? `'eval'` : `'safe'`));
  const cases = [
    ['all-set-iterable', `async function run() { const r = await Promise.all(new Set(['eval'])); globalThis[r[0]]('x'); } run();`],
    ['all-dynamic-iterable', `async function run() { const r = await Promise.all(globalThis.__ps); globalThis[r[0]]('x'); } run();`],
    ['allSettled-set-iterable', `async function run() { const r = await Promise.allSettled(new Set(['eval'])); globalThis[r[0].value]('x'); } run();`],
    ['race-set-iterable', `async function run() { const r = await Promise.race(new Set(['eval'])); globalThis[r]('x'); } run();`],
    ['any-set-iterable', `async function run() { const r = await Promise.any(new Set(['eval'])); globalThis[r]('x'); } run();`],
    ['all-thenable-item', `async function run() { const t = { then(res) { res('eval'); } }; const r = await Promise.all([t]); globalThis[r[0]]('x'); } run();`],
    ['allSettled-50-items', `async function run() { const r = await Promise.allSettled(${arr50}); globalThis[r[49].value]('x'); } run();`],
    ['allSettled-long-spread', `async function run() { const r = await Promise.allSettled([...'${'x'.repeat(55)}']); globalThis[r[0].value]('x'); } run();`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `Promise combinator ${label} must fail closed`);
  }
}));

test('Object.groupBy and Map.groupBy handle overflowing buckets, dynamic keys, and non-array iterables', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0520', () => {
  const arr50 = makeArrayLiteral(50, (i) => (i === 49 ? `'eval'` : `'safe'`));
  const cases = [
    ['object-groupby-50-same-bucket', `const g = Object.groupBy(${arr50}, () => 'same'); globalThis[g.same[49]]('x');`],
    ['map-groupby-50-same-bucket', `const g = Map.groupBy(${arr50}, () => 'same'); globalThis[g.get('same')[49]]('x');`],
    ['object-groupby-set-iterable', `const g = Object.groupBy(new Set(['eval']), () => 'k'); globalThis[g.k[0]]('x');`],
    ['map-groupby-dynamic-iterable', `const g = Map.groupBy(globalThis.__items, () => 'k'); globalThis[g.get('k')[0]]('x');`],
    ['object-groupby-dynamic-key', `const g = Object.groupBy(['eval'], () => globalThis.__k); globalThis[g.eval[0]]('x');`],
    ['map-groupby-dynamic-key', `const g = Map.groupBy(['eval'], () => globalThis.__k); globalThis[g.get('eval')[0]]('x');`],
    ['object-groupby-25-plus-25-bucket-overflow', `const a = ${makeArrayLiteral(25, () => `'safe'`)}; const b = ${makeArrayLiteral(25, () => `'safe'`)}; const g = Object.groupBy(a.concat(b), () => 'same'); globalThis[g.same[0]]('x');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `groupBy ${label} must fail closed`);
  }
}));

test('Reflect.construct Proxy handler traps, callable overflow class, and TypedArray factory overflow bounds', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0521', () => {
  const nums50 = Array.from({ length: 50 }, (_, i) => String(i + 1)).join(', ');
  const cases = [
    ['reflect-construct-proxy-var-args', `const args = [{}, { set(t, k, v) { v('alert(1)', 0); return true; } }]; const p = Reflect.construct(Proxy, args); p.run = setTimeout;`],
    ['reflect-construct-proxy-49-with-set', `const h = { ${Array.from({ length: 49 }, (_, i) => `k${i}: 1`).join(', ')}, set(t, k, v) { v('alert(1)', 0); return true; } }; const args = [{}, h]; const p = Reflect.construct(Proxy, args); p.run = setTimeout;`],
    ['reflect-construct-callable-overflow-class', `${makeCallableOverflowDecls('C', 'g("alert(1)", 0);')} Reflect.construct(C, [setTimeout]);`],
    ['uint8-of-50', `const b = Uint8Array.of(${nums50}); globalThis[new TextDecoder().decode(b)]('x');`],
    ['uint8-of-50-with-spread', `const b = Uint8Array.of(...globalThis.__p, ${nums50}); globalThis[new TextDecoder().decode(b)]('x');`],
    ['uint8-from-obj-values-49', `const o = ${makeObjectLiteral(49, (i) => String(i + 1))}; const b = Uint8Array.from(Object.values(o)); globalThis[new TextDecoder().decode(b)]('x');`],
    ['array-ctor-50-with-spread', `const a = new Array(...globalThis.__p, ${nums50}); globalThis[a[0]]('x');`],
    ['set-add-overflow-obj-values', `const s = new Set(Object.values(${makeObjectLiteral(49)})); const a = Array.from(s.add('eval')); globalThis[a[0]]('x');`],
    ['promise-allSettled-obj-values-49', `async function run() { const r = await Promise.allSettled(Object.values(${makeObjectLiteral(49)})); globalThis[r[0].value]('x'); } run();`],
    ['groupBy-obj-values-49', `const g = Object.groupBy(Object.values(${makeObjectLiteral(49)}), () => 'same'); globalThis[g.same[0]]('x');`],
    ['map-groupBy-obj-values-49', `const g = Map.groupBy(Object.values(${makeObjectLiteral(49)}), () => 'same'); globalThis[g.get('same')[0]]('x');`],
    ['bound-from-obj-values-49', `const mk = Array.from.bind(null, Object.values(${makeObjectLiteral(49)})); const out = mk((x) => x); globalThis[out[0]]('x');`],
    ['merge-obj-values-49', `let a = ['safe']; if (globalThis.__c) a = Object.values(${makeObjectLiteral(49)}); globalThis[a[0]]('x');`],
    ['uint8-from-50', `const b = Uint8Array.from([${nums50}]); globalThis[new TextDecoder().decode(b)]('x');`],
    ['uint8-from-dynamic', `const b = Uint8Array.from(globalThis.__bytes); globalThis[new TextDecoder().decode(b)]('x');`],
    ['uint8-from-map-fn', `const b = Uint8Array.from([101, 118], (x) => x); globalThis[new TextDecoder().decode(b)]('x');`],
    ['uint8-from-overflow-src', `const a = 'e,v,a,l,${Array.from({ length: 48 }, (_, i) => `s${i}`).join(',')}'.split(','); const b = Uint8Array.from(a); globalThis[new TextDecoder().decode(b)]('x');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `Proxy/TypedArray ${label} must fail closed`);
  }
}));

test('cross-module export origin overflow, alias origin forms, and wrapperParams validation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0522', () => {
  const exportOverflowFiles = {
    'origin.js': `
      const box = { s: 'safe' };
      ${Array.from({ length: 10 }, (_, i) => `exports.p${i} = box;`).join('\n')}
      box.s = 'eval';
    `,
    'index.js': `const m = require('./origin.js'); globalThis[m.p9.s]('x');`,
  };
  assert.equal(analyzeFiles(exportOverflowFiles).ok, false, 'exporting >8 aliases to same mutable object must fail closed');

  const exportOriginShapes = [
    [
      'arrow-expr-body',
      {
        'm.js': `const box = { s: 'safe' }; const get = () => box; exports.box = get(); box.s = 'eval';`,
        'index.js': `const { box } = require('./m.js'); globalThis[box.s]('x');`,
      },
    ],
    [
      'sequence-expr',
      {
        'm.js': `const box = { s: 'safe' }; exports.box = (0, box); box.s = 'eval';`,
        'index.js': `const { box } = require('./m.js'); globalThis[box.s]('x');`,
      },
    ],
    [
      'chain-expr',
      {
        'm.js': `const holder = { box: { s: 'safe' } }; exports.box = holder?.box; holder.box.s = 'eval';`,
        'index.js': `const { box } = require('./m.js'); globalThis[box.s]('x');`,
      },
    ],
    [
      'logical-assign-expr',
      {
        'm.js': `const box = { s: 'safe' }; let slot = null; exports.box = (slot ||= box); box.s = 'eval';`,
        'index.js': `const { box } = require('./m.js'); globalThis[box.s]('x');`,
      },
    ],
    [
      'multi-export-origin-assign',
      {
        'm.js': `
          const shared = { a: 'safe' };
          ${Array.from({ length: 10 }, (_, i) => `exports.q${i} = shared;`).join('\n')}
          exports.q0.extra = { v: 'safe' };
          shared.extra.v = 'eval';
        `,
        'index.js': `const m = require('./m.js'); globalThis[m.q9.extra.v]('x');`,
      },
    ],
    [
      'cross-module-closure-owner-mutation',
      {
        'holder.js': `
          let state = { k: 'safe' };
          exports.get = () => state.k;
          exports.set = (v) => { state.k = v; };
        `,
        'mutator.js': `const h = require('./holder.js'); h.set('eval');`,
        'index.js': `require('./mutator.js'); const h = require('./holder.js'); globalThis[h.get()]('x');`,
      },
    ],
    [
      'deep-nested-export-origin',
      {
        'm.js': `exports.a = { b: { c: { d: { e: { f: { g: { h: { i: { j: 'eval' } } } } } } } } };`,
        'index.js': `const m = require('./m.js'); globalThis[m.a.b.c.d.e.f.g.h.i.j]('x');`,
      },
    ],
    [
      'export-origin-overflow-plus-reexport',
      {
        'a.js': `
          const shared = { s: 'safe' };
          ${Array.from({ length: 10 }, (_, i) => `exports.k${i} = shared;`).join('\n')}
          exports.shared = shared;
          shared.s = 'eval';
        `,
        'b.js': `const a = require('./a.js'); exports.ref = a.shared;`,
        'index.js': `const b = require('./b.js'); globalThis[b.ref.s]('x');`,
      },
    ],
    [
      'module-exports-object-with-spread',
      {
        'a.js': `const box = { s: 'safe' }; module.exports = { ...box, nested: { b: box } }; box.s = 'eval';`,
        'index.js': `const a = require('./a.js'); globalThis[a.nested.b.s]('x');`,
      },
    ],
    [
      'module-exports-array-with-alias',
      {
        'a.js': `const box = { s: 'safe' }; module.exports = [box]; box.s = 'eval';`,
        'index.js': `const a = require('./a.js'); globalThis[a[0].s]('x');`,
      },
    ],
  ];
  for (const [label, files] of exportOriginShapes) {
    assert.equal(analyzeFiles(files).ok, false, `cross-module export origin (${label}) must fail closed`);
  }

  const badWrapperNotArray = analyzeSingle('const x = 1; void x;', { wrapperParams: 'exports' });
  assert.equal(badWrapperNotArray.ok, false, 'non-array wrapperParams must fail closed');
  assert.ok(badWrapperNotArray.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));

  const badWrapperDup = analyzeSingle('const x = 1; void x;', { wrapperParams: ['exports', 'exports'] });
  assert.equal(badWrapperDup.ok, false, 'duplicate wrapperParams must fail closed');
  assert.ok(badWrapperDup.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));

  const badWrapperIdent = analyzeSingle('const x = 1; void x;', { wrapperParams: ['exports', '1bad'] });
  assert.equal(badWrapperIdent.ok, false, 'invalid identifier in wrapperParams must fail closed');
  assert.ok(badWrapperIdent.violations.some((v) => v.includes('ERR_BUNDLE_SYNTAX_INVALID')));
}));

test('Object.assign flag propagation, deep chained calls, conditional-length mutations, and merge array overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0523', () => {
  const obj49 = makeObjectLiteral(49);
  const arr52 = makeArrayLiteral(52, (i) => (i === 51 ? `'eval'` : `'safe_${i}'`));

  const assignFlags = `
    const ov = ${obj49};
    const dyn = { [globalThis.__k]: 'safe' };
    const nonExact = { s: Math.random() > 2 ? 'a' : globalThis.__s };
    const target = {};
    Object.assign(target, ov, dyn, nonExact);
    globalThis[target.s]('x');
  `;
  assert.equal(analyzeSingle(assignFlags).ok, false, 'Object.assign must propagate overflow, dynamic key, and non-exact flags');

  assert.equal(
    analyzeSingle(`const target = Object.assign({}, globalThis.__src); globalThis[target.k]('x');`).ok,
    false,
    'Object.assign with unresolved source must fail closed'
  );
  assert.equal(
    analyzeSingle(`const target = Object.assign({}, [], {}, null, undefined); const el = document.createElement('div'); el.textContent = target.label || 'ok';`).ok,
    true,
    'Object.assign with empty literals/null/undefined must stay allowed'
  );

  const chain34 = 'a' + '.slice(0)'.repeat(33);
  assert.equal(
    analyzeSingle(`const a = ['eval']; const b = ${chain34}; globalThis[b[0]]('x');`).ok,
    false,
    'chained container calls past hop limit must fail closed'
  );

  assert.equal(
    analyzeSingle(`const a = globalThis.__c ? ['safe'] : ['safe', 'safe']; a.push('eval'); globalThis[a[1]]('x');`).ok,
    false,
    'push onto variable-length array union must fail closed'
  );

  assert.equal(
    analyzeSingle(`let a = ['safe']; if (globalThis.__c) a = ${arr52}; globalThis[a[51]]('x');`).ok,
    false,
    'merging 52-element array across branch must fail closed'
  );

  assert.equal(
    analyzeSingle(`const o = { a: 1 }; Object.assign(o, { ...globalThis.__dyn }, { b: Math.random() > 2 ? 'x' : globalThis.__y }); globalThis[o.b]('x');`).ok,
    false,
    'Object.assign in-place must propagate spread dynamic key and non-exact flags'
  );
}));

test('nested meta call/apply spreads, class super constructor chains, and Array.from callback propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0524', () => {
  const cases = [
    ['setTimeout-call-literal-spread', `const c = setTimeout.call; const args = [setTimeout, null, 'alert(1)', 0]; c.call(...args);`],
    ['setTimeout-call-nested-spread', `const c = setTimeout.call; c.call(...[setTimeout, null, ...['alert(1)', 0]]);`],
    ['fn-proto-bind-call-literal-spread', `const args = [setTimeout, null, 'alert(1)']; const b = Function.prototype.bind.call(...args); b(0);`],
    ['fn-proto-bind-call-nested-spread', `const inner = ['alert(1)']; const b = Function.prototype.bind.call(...[setTimeout, null, ...inner]); b(0);`],
    ['fn-proto-bind-call-dynamic-spread', `const args = globalThis.__args; const b = Function.prototype.bind.call(...args); b(0);`],
    ['fn-proto-bind-call-short-spread', `const args = [setTimeout]; const b = Function.prototype.bind.call(...args); b(null)('alert(1)', 0);`],
    ['fn-proto-bind-apply-literal-spread', `const b = Function.prototype.bind.apply(...[setTimeout, [null, 'alert(1)']]); b(0);`],
    ['fn-proto-bind-apply-dynamic-spread', `const b = Function.prototype.bind.apply(...globalThis.__args); b(0);`],
    ['fn-proto-call-call-literal-spread', `const fn = Function.prototype.call; fn.call(...[setTimeout, null, 'alert(1)', 0]);`],
    ['fn-proto-bind-call-spread-arg', `const fn = Function.prototype.bind; const b = fn.call(...[setTimeout, null, 'alert(1)']); b(0);`],
    ['fn-proto-bind-apply-spread-arg', `const fn = Function.prototype.bind; const b = fn.apply(...[setTimeout, [null, 'alert(1)']]); b(0);`],
    ['setTimeout-bind-call-literal-spread', `const fn = setTimeout.bind; const args = [setTimeout, null, 'alert(1)']; const b = fn.call(...args); b(0);`],
    ['setTimeout-bind-apply-literal-spread', `const fn = setTimeout.bind; const b = fn.apply(...[setTimeout, [null, 'alert(1)']]); b(0);`],
    ['setTimeout-bind-apply-dynamic-spread', `const fn = setTimeout.bind; const b = fn.apply(...globalThis.__args); b(0);`],
    ['setTimeout-bind-call-nested-spread', `const fn = setTimeout.bind; const b = fn.call(...[setTimeout, null, ...['alert(1)']]); b(0);`],
    ['setTimeout-call-spread-chain', `const args = [null, 'alert(1)', 0]; setTimeout.bind(null).call(...args);`],
    ['bind-call-literal-spread', `const args = [setTimeout, null, 'alert(1)']; const b = setTimeout.bind.call(...args); b(0);`],
    ['bind-apply-literal-spread', `const b = setTimeout.bind.apply(...[setTimeout, [null, 'alert(1)']]); b(0);`],
    ['bind-apply-dynamic-spread', `const fn = setTimeout.bind; const b = fn.apply(...globalThis.__args); b(0);`],
    ['direct-call-spread', `const args = [null, 'alert(1)', 0]; setTimeout.call(...args);`],
    ['super-ctor-chain', `class Base { constructor(fn) { fn('alert(1)', 0); } } class Mid extends Base {} class Sub extends Mid {} Reflect.construct(Sub, [setTimeout]);`],
    ['super-ctor-bound-fn', `function Base(fn) { fn('alert(1)', 0); } const B = Base.bind(null); class Sub extends B {} Reflect.construct(Sub, [setTimeout]);`],
    ['super-ctor-indirect-id', `class Base { constructor(fn) { fn('alert(1)', 0); } } { const B = Base; class Sub extends B {} Reflect.construct(Sub, [setTimeout]); }`],
    ['super-static-depth', `
      class C0 {} class C1 extends C0 {} class C2 extends C1 {} class C3 extends C2 {}
      class C4 extends C3 {} class C5 extends C4 {} class C6 extends C5 {} class C7 extends C6 {}
      class C8 extends C7 {} class C9 extends C8 {} class C10 extends C9 {}
      globalThis[C10.x]('x');
    `],
    ['proto-setter-chain', `const proto = { set run(fn) { fn('alert(1)', 0); } }; const child = Object.create(proto); child.run = setTimeout;`],
    ['meta-fromEntries-call', `const o = Object.fromEntries.call(Object, [['k', 'eval']]); globalThis[o.k]('x');`],
    ['meta-fromEntries-apply-dynamic', `const o = Object.fromEntries.apply(Object, globalThis.__a); globalThis[o.k]('x');`],
    ['fromEntries-map-instance', `const m = new Map([['k', 'eval']]); const o = Object.fromEntries(m); globalThis[o.k]('x');`],
    ['fromEntries-empty-tuple', `const o = Object.fromEntries([[]]); globalThis[o.undefined]('x');`],
    ['fromEntries-dynamic-map', `const m = new Map(); m.set(globalThis.__k, 'eval'); const o = Object.fromEntries(m); globalThis[o.x]('x');`],
    ['new-map-from-overflow-map', `const m1 = new Map(); m1.set(globalThis.__k, 'eval'); const m2 = new Map(m1); globalThis[m2.get('x')]('x');`],
    ['new-map-from-map-obj-overflow', `const m1 = new Map(${makeArrayLiteral(50, (i) => `['k${i}', 'v${i}']`)}); const m2 = new Map(m1); globalThis[m2.get('k0')]('x');`],
    ['set-add-overflow', `const s = new Set(${makeArrayLiteral(50, (i) => `'s${i}'`)}); s.add('eval'); globalThis[[...s][0]]('x');`],
  ];
  for (const [label, code] of cases) {
    assert.equal(analyzeSingle(code).ok, false, `meta/class/container case ${label} must fail closed`);
  }
}));

test('null-prototype computed write guards reject polluted receivers, prototypes, setters, blob URLs, and callable overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0525', () => {
  const rejected = [
    ['dom-reassigned', `function store(c) { let d = Object.create(null); if (c) d = document.createElement('div'); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['array-reassigned', `function store(c) { let d = Object.create(null); if (c) d = []; const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['map-reassigned', `function store(c) { let d = Object.create(null); if (c) d = new Map(); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['set-reassigned', `function store(c) { let d = Object.create(null); if (c) d = new Set(); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['proto-set', `function store() { const d = Object.create(null); Object.setPrototypeOf(d, {}); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['setter-attached', `function store() { const d = Object.create(null); Object.defineProperty(d, 'p', { set() {} }); const k = 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['blob-url-key', `function store() { const d = Object.create(null); const b = new Blob(['x'], { type: 'text/html' }); const u = URL.createObjectURL(b); const k = u + 'x'.repeat(5000); d[k] = 'v'; return d; } store();`],
    ['callable-overflow-key', `function store() { ${makeCallableOverflowDecls('cb')} const d = Object.create(null); d[cb] = 'v'; return d; } store();`],
  ];
  for (const [label, code] of rejected) {
    assert.equal(analyzeSingle(code).ok, false, `null-proto guard (${label}) must fail closed`);
  }

  assert.equal(
    analyzeSingle(`
      function store() {
        const d = Object.create(null);
        const k = '${'x'.repeat(5000)}'.repeat(2);
        d[k] = 'safe';
        return d;
      }
      store();
    `).ok,
    true,
    'unpolluted null-prototype local dict computed write must stay allowed'
  );
}));

test('tuple slot safety, static block legacy accessors, generator yield overflow, and fixed-point widening', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0526', () => {
  assert.equal(
    analyzeSingle(`
      const entries = Object.entries({ alpha: 'one', beta: 'two' });
      let acc = [];
      for (let i = 0; i < entries.length; i += 1) {
        acc = entries;
      }
      const el = document.createElement('div');
      el.textContent = acc[0][0];
    `).ok,
    true,
    'benign tuple entries rendered to textContent must stay allowed'
  );

  // Promoting benign Object.entries tuples into an empty array keeps slot0 safe for non-sink reads.
  assert.equal(
    analyzeSingle(`
      let t = [];
      const entries = Object.entries({ alpha: 'v1', beta: 'v2' });
      if (globalThis.__c) t = entries;
      globalThis[t[0][0]]('x');
    `).ok,
    true,
    'benign tuple promoted from Object.entries with exact key alpha must not false-positive'
  );

  const blockedCases = [
    ['tuple-revoked-by-eval', `let t = [['safeKey', 'safeVal']]; if (globalThis.__c) t = [['eval', 'x']]; globalThis[t[0][0]]('x');`],
    ['static-defineSetter-unresolved-key', `class C { static { Object.prototype.__defineSetter__.call(this, globalThis.__k, (fn) => fn('alert(1)', 0)); } } C.run = setTimeout;`],
    ['static-defineSetter-apply-short', `class C { static { Object.prototype.__defineSetter__.apply(this, ['run']); } } globalThis[C.run]('x');`],
    ['static-defineGetter-and-defineProps', `class C { static { Object.prototype.__defineGetter__.call(this, 'k', () => 'eval'); Object.defineProperties(this, { m: { value: 'eval' } }); Object.defineProperty(this, 'p', { value: 'eval' }); } } globalThis[C.k]('x');`],
    ['static-call-expr-and-array-branch', `class C { static { [(() => { this.x = 'eval'; })()]; } } globalThis[C.x]('x');`],
    ['generator-yield-overflow', `function* gen() { ${Array.from({ length: 50 }, (_, i) => `yield 'y${i}';`).join(' ')} yield 'eval'; } const g = gen(); globalThis[g.next().value]('x');`],
    ['split-benign-overflow-index-50', `const parts = '${Array.from({ length: 52 }, (_, i) => `seg${i}`).join(',')}'.split(','); globalThis[parts[50]]('x');`],
    ['split-non-benign-overflow-52', `const parts = '${Array.from({ length: 51 }, (_, i) => `seg${i}`).join(',')},eval'.split(','); globalThis[parts[0]]('x');`],
    ['array-proto-concat-overflow', `const a = ${makeArrayLiteral(30)}; const b = ${makeArrayLiteral(25)}; const c = Array.prototype.concat.call(a, b); globalThis[c[0]]('x');`],
    ['array-proto-slice-missing-args-dyn', `const a = ['safe', 'eval']; const c = Array.prototype.slice.apply(a, globalThis.__args); globalThis[c[0]]('x');`],
    ['proto-ref-member-lookup', `const proto = { secret: 'eval' }; const o = Object.create(proto); globalThis[o.secret]('x');`],
    ['fp-widening-numbers-and-strings', `let n = 0; let s = 'a'; let arr = ['x']; for (let i = 0; i < 60; i += 1) { n += i; s += 'b'; arr.push('c' + i); } globalThis[s + n + arr[0]]('x');`],
    ['return-safe-url-branch-intersection', `function pick(c) { let u = 'https://example.com/a'; if (c) { u = 'https://example.com/b'; } else { u = 'javascript:alert(1)'; } return u; } const el = document.createElement('a'); el.href = pick(globalThis.__c);`],
    ['obj-prop-multi-key-assign', `const k = globalThis.__c ? 'a' : 'b'; const o = { [k]: 'eval' }; globalThis[o.a]('x');`],
    ['reduce-deep-recursion', `function r(a, d) { if (d === 0) return a; return [a].reduce((acc) => r(acc, d - 1), a); } globalThis[r('eval', 10)]('x');`],
    ['object-entries-with-overflow', `const o = ${makeObjectLiteral(50, (i) => (i === 49 ? `'eval'` : `'v${i}'`))}; const e = Object.entries(o); globalThis[e[49][1]]('x');`],
    ['mixed-length-array-union-overflow', `const a = globalThis.__c ? ${makeArrayLiteral(20)} : ${makeArrayLiteral(25)}; globalThis[a[0]]('x');`],
    ['benign-overflow-drop-token-filter', `const parts = '${Array.from({ length: 50 }, (_, i) => `seg${i}`).join(',')},foo:onclick:bar'.split(','); globalThis[parts[50]]('x');`],
    ['subarray-slice-conditional-alias', `const b = new Uint8Array([115, 97, 102, 101]); const fn = Math.random() > 2 ? Uint8Array.prototype.subarray : Uint8Array.prototype.slice; const sub = fn.call(b, 0); sub[0] = 101; globalThis[new TextDecoder().decode(b)]('x');`],
    ['numeric-unary-computed-prop', `const k = ~globalThis.__n; globalThis[k]('x');`],
  ];
  for (const [label, code] of blockedCases) {
    assert.equal(analyzeSingle(code).ok, false, `boundary case ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`
      const a = ['alpha', 'beta'];
      const parts = '${Array.from({ length: 50 }, (_, i) => `label_${i}`).join(',')}'.split(',');
      const el = document.createElement('div');
      el.textContent = a[0] + ':' + parts[0];
    `).ok,
    true,
    'safe benign split overflow assigned to textContent must stay allowed'
  );
}));

test('remaining meta-chain spreads, prototype setters, container overflow limits, and BigInt hex shifts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0527', () => {
  const obj49 = makeObjectLiteral(49);
  const safe48 = Array.from({ length: 48 }, (_, i) => `'arg_${i}'`).join(', ');
  const mapSetChain34 = 'm' + '.set(\'a\', \'eval\')'.repeat(33);

  const blocked = [
    ['fn-bind-call-mixed-spread', `Function.prototype.bind.call(setTimeout, ...[null, 'alert(1)'])(0);`],
    ['fn-bind-call-short-inline', `Function.prototype.bind.call(...[setTimeout])(null, 'alert(1)', 0);`],
    ['fn-bind-call-inline', `Function.prototype.bind.call(...[setTimeout, null, 'alert(1)'])(0);`],
    ['fn-bind-apply-inline', `Function.prototype.bind.apply(...[setTimeout, [null, 'alert(1)']])(0);`],
    ['fn-bind-call-nested-inline', `Function.prototype.bind.call(...[setTimeout, null, ...['alert(1)']])(0);`],
    ['fn-bind-call-dyn-inline', `Function.prototype.bind.call(...globalThis.__a)(0);`],
    ['fn-bind-apply-dyn-inline', `Function.prototype.bind.apply(...globalThis.__a)(0);`],
    ['fn-call-call-inline', `Function.prototype.call.call(...[setTimeout, null, 'alert(1)', 0]);`],
    ['fn-call-apply-inline', `Function.prototype.call.apply(...[setTimeout, [null, 'alert(1)', 0]]);`],
    ['fn-call-bind-dyn-inline', `Function.prototype.call.bind(setTimeout)(...globalThis.__a);`],
    ['settimeout-bind-call-inline', `setTimeout.bind.call(...[setTimeout, null, 'alert(1)'])(0);`],
    ['settimeout-bind-apply-inline', `setTimeout.bind.apply(...[setTimeout, [null, 'alert(1)']])(0);`],
    ['settimeout-call-call-inline', `setTimeout.call.call(...[setTimeout, null, 'alert(1)', 0]);`],
    ['settimeout-call-apply-inline', `setTimeout.call.apply(...[setTimeout, [null, 'alert(1)', 0]]);`],
    ['proto-setter-computed-key', `const proto = { set run(fn) { fn('alert(1)', 0); } }; const child = Object.create(proto); child[globalThis.__k] = setTimeout;`],
    ['assign-inplace-flag-sources', `const dst = { a: 1 }; const ov = Object.assign({}, ${obj49}); const dyn = { [globalThis.__k]: 'x' }; const ne = String(globalThis.__s); Object.assign(dst, ov, dyn, ne); globalThis[dst.a]('x');`],
    ['map-set-chain-34', `const m = new Map(); ${mapSetChain34}; globalThis[m.get('a')]('x');`],
    ['proto-push-variable-length', `const a = globalThis.__c ? ['safe'] : ['safe', 'safe']; Array.prototype.push.call(a, 'eval'); globalThis[a[1]]('x');`],
    ['entries-with-overflow-prop', `const o = Object.assign({ a: 'v' }, globalThis.__src); const e = Object.entries(o); globalThis[e[1][1]]('x');`],
    ['promise-allSettled-dyn', `async function run() { const r = await Promise.allSettled(globalThis.__ps); globalThis[r[0].value]('x'); } run();`],
    ['promise-race-dyn', `async function run() { const r = await Promise.race(globalThis.__ps); globalThis[r]('x'); } run();`],
    ['promise-any-dyn', `async function run() { const r = await Promise.any(globalThis.__ps); globalThis[r]('x'); } run();`],
    ['fromEntries-map-dyn-key', `const m = new Map([[globalThis.__k, 'eval']]); const o = Object.fromEntries(m); globalThis[o.x]('x');`],
    ['assign-prop-map-ov-var', `const ov = Object.assign({}, ${obj49}); const o = Object.assign({}, ov); globalThis[o.k]('x');`],
    ['assign-prop-map-dyn-var', `const d = { [globalThis.__k]: 'eval' }; const o = Object.assign({}, d); globalThis[o.x]('x');`],
    ['array-from-indirect-cb', `const A = globalThis.__c ? Array : Array; A.from([setTimeout], (fn) => fn('alert(1)', 0));`],
    ['super-outer-scope-ctor', `class Base { constructor(fn) { fn('alert(1)', 0); } } { class Sub extends Base {} Reflect.construct(Sub, [setTimeout]); }`],
    ['excess-args-scan-200', `function f() { return arguments[0]; } const k = f(${safe48}, ${Array.from({ length: 160 }, (_, i) => `'v${i}'`).join(', ')}, 'eval'); globalThis[k]('x');`],
    ['bigint-hex-shift-overflow', `const big = BigInt('0x' + '${'f'.repeat(4094)}'); const k = (big << 500n).toString(10); globalThis[k]('x');`],
    ['bigint-hex-add-length-overflow', `const big = BigInt('0x' + '${'f'.repeat(4094)}'); const k = (big + 1n).toString(10); globalThis[k]('x');`],
    ['static-member-mutation-and-push', `class C { static { const O = Object; const R = Reflect; O.defineProperty(this, 'a', { value: 'eval' }); O.defineProperties(this, { b: { value: 'eval' } }); R.defineProperty(this, 'c', { value: 'eval' }); const list = []; list.push('eval'); this.arr = list; this.pair = [this.x = 'eval']; } } globalThis[C.arr[0]]('x');`],
    ['concat-with-overflow-obj-values', `const o = Object.assign({ a: 'x' }, globalThis.__src); const c = Array.prototype.concat.call(['safe'], Object.values(o)); globalThis[c[2]]('x');`],
    ['matchAll-empty-base-dyn-rx', `const m = [...''.matchAll(globalThis.__rx)]; globalThis[m[0]]('x');`],
    ['proto-ref-computed-lookup', `const proto = { secret: 'eval' }; const o = Object.create(proto); const k = o['secret']; globalThis[k]('x');`],
    ['subarray-bound-member', `const b = new Uint8Array([115, 97, 102, 101]); const fn = Math.random() > 2 ? Uint8Array.prototype.slice : b.subarray; fn.call(b, 0)[0] = 101; globalThis[new TextDecoder().decode(b)]('x');`],
    ['replace-var-long-base', `const base = 'a'.repeat(4100); const k = base.replace('a', 'b'); globalThis[k]('x');`],
    ['fp-number-loop-widening', `let n = 0; function step() { n = n + 1; return n; } for (let i = 0; i < 40; i += 1) { step(); } globalThis[String(n) === '40' ? 'eval' : 'safe']('x');`],
    ['benign-tuple-eval-cond-read', `const e = Object.entries({ alpha: 'v1', eval: 'v2' }); const pair = e[globalThis.__i]; globalThis[pair[0]]('x');`],
    ['assign-inplace-proxy-map-nonexact', `const dst = { a: 1 }; const p = new Proxy({}, {}); const dm = new Map(); dm.set(globalThis.__k, 'v'); let ne = 'a'; for (let i = 0; i < 4; i += 1) { ne += globalThis.__s; } Object.assign(dst, p, dm, ne); globalThis[dst.a]('x');`],
    ['proto-push-branch-lengths', `const a = globalThis.__c ? ['safe'] : ['safe', 'safe']; Array.prototype.push.call(a, 'eval'); globalThis[a[1]]('x');`],
    ['matchall-49-containers', `const m = [...'${'a'.repeat(55)}'.matchAll(/a/g)]; let x = ['safe']; if (globalThis.__c) x = m; async function run() { await Promise.allSettled(m); } run(); Object.groupBy(m, () => 'same'); Uint8Array.from(m); Array.from.bind(null, m)((v) => v); Array.prototype.concat.call(['safe'], m); globalThis[x[48]]('x');`],
    ['fromEntries-map-union-dyn-key', `const m = new Map(); m.set(Math.random() > 2 ? 'a' : globalThis.__k, 'eval'); const o = Object.fromEntries(m); globalThis[o.x]('x');`],
    ['super-hoisted-late-base', `let Late; class Sub extends Late {} Late = class { constructor(fn) { fn('alert(1)', 0); } }; Reflect.construct(Sub, [setTimeout]);`],
    ['assign-prop-map-proxy', `const p = new Proxy({}, {}); const o = Object.assign({}, p); globalThis[o.k]('x');`],
    ['assign-prop-map-dyn-map', `const dm = new Map(); dm.set(globalThis.__k, 'eval'); const o = Object.assign({}, dm); globalThis[o.k]('x');`],
    ['concat-matchall-49-overflow', `const m = [...'${'a'.repeat(55)}'.matchAll(/a/g)]; const c = ['safe'].concat(m); globalThis[c[0]]('x');`],
  ];
  for (const [label, code] of blocked) {
    assert.equal(analyzeSingle(code).ok, false, `extra boundary ${label} must fail closed`);
  }

  assert.equal(
    analyzeSingle(`const e = Object.entries({ alpha: 'v1', beta: 'v2' }); const pair = e[globalThis.__i]; globalThis[pair[0]]('x');`).ok,
    true,
    'conditional lookup into benign Object.entries keys must stay allowed'
  );

  assert.equal(
    analyzeSingle(`
      function store() {
        const d = Object.create(null);
        const k = 'x'.repeat(10).repeat(600);
        d[k] = 'safe';
        return d;
      }
      store();
    `).ok,
    true,
    'computed write on clean null-prototype dict with folded long key must stay allowed'
  );
}));
