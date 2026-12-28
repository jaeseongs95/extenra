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

function assertBlocked(result, label, expectedSubstr) {
  assert.equal(result.ok, false, `${label} must fail closed`);
  assert.ok(Array.isArray(result.violations) && result.violations.length > 0, `${label} must report violations`);
  if (expectedSubstr) {
    assert.ok(
      result.violations.some((v) => v.includes(expectedSubstr)),
      `${label} violations must include "${expectedSubstr}", got: ${result.violations.join(' | ')}`
    );
  }
}

test('tuple slot0 promotion accepts clean benign tuples and rejects eval or overflowing tuple merges', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0629', () => {
  const benignEntriesMerge = analyzeSingle(`
    let t = [['alpha', 'v1']];
    const entries = Object.entries({ beta: 'v2', gamma: 'v3' });
    if (globalThis.__c) t = entries;
    globalThis[t[0][0]]('x');
  `);
  assert.equal(benignEntriesMerge.ok, true, 'merging clean benign tuple with Object.entries must stay allowed');

  const safeNestedPair = analyzeSingle(`
    let t = [];
    const entries = Object.entries({ alpha: 'v1', beta: 'v2' });
    if (globalThis.__c) t = entries;
    const pair = t[globalThis.__i];
    const el = document.createElement('div');
    el.textContent = pair[0];
  `);
  assert.equal(safeNestedPair.ok, true, 'indexed tuple pair rendered to textContent must stay allowed');

  const dynamicTupleRead = analyzeSingle(`
    let t = [];
    const entries = Object.entries({ alpha: 'v1', beta: 'v2' });
    if (globalThis.__c) t = entries;
    const picked = t[globalThis.__i];
    globalThis[picked[0]]('x');
  `);
  assert.equal(dynamicTupleRead.ok, true, 'safe tuple slot0 read via dynamic index stays allowed when all entries benign');

  assertBlocked(
    analyzeSingle(`
      let t = [['eval', 'v1']];
      const entries = Object.entries({ beta: 'v2' });
      if (globalThis.__c) t = entries;
      globalThis[t[0][0]]('x');
    `),
    'eval tuple merged with Object.entries',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      let t = ${makeArrayLiteral(50, (i) => (i === 49 ? `['eval', 'v49']` : `['key_${i}', 'v${i}']`))};
      const entries = Object.entries({ beta: 'v2' });
      if (globalThis.__c) t = entries;
      globalThis[t[0][0]]('x');
    `),
    'overflowing tuple array merged with Object.entries'
  );

  assertBlocked(
    analyzeSingle(`
      let t = [];
      const entries = Object.entries({ alpha: 'v1', eval: 'v2' });
      if (globalThis.__c) t = entries;
      const picked = t[globalThis.__i];
      globalThis[picked[0]]('x');
    `),
    'dynamic index tuple read with eval key',
    'eval'
  );
}));

test('tuple slot0 revocation and string-slot array merge boundaries fail closed on unsafe inputs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0630', () => {
  assertBlocked(
    analyzeSingle(`
      let t = Object.entries({ alpha: 'v1' });
      if (globalThis.__c) t = [['eval', 'v2']];
      globalThis[t[0][0]]('x');
    `),
    'safe tuple slot0 revoked by eval tuple',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      let t = Object.entries({ alpha: 'v1' });
      if (globalThis.__c) t = ${makeArrayLiteral(50, (i) => `['k_${i}', 'v${i}']`)};
      globalThis[t[0][0]]('x');
    `),
    'safe tuple slot0 revoked by overflowing array'
  );

  assert.equal(
    analyzeSingle(`
      let t = ['alpha'];
      const entries = Object.entries({ beta: 'v2' });
      if (globalThis.__c) t = entries;
      const el = document.createElement('div');
      el.textContent = String(t[0]);
    `).ok,
    true,
    'benign string slot0 merged with Object.entries rendered to textContent must stay allowed'
  );

  assertBlocked(
    analyzeSingle(`
      let t = ['eval'];
      const entries = Object.entries({ beta: 'v2' });
      if (globalThis.__c) t = entries;
      globalThis[t[0]]('x');
    `),
    'eval string slot0 merged with Object.entries',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      let t = Object.entries({ alpha: 'v1' });
      for (let i = 0; i < 6; i += 1) {
        const extra = Object.entries({ beta: 'v2' });
        t = t.concat(extra);
      }
      globalThis[t[0][0]]('x');
    `),
    'loop-widened tuple concat exceeding bounds'
  );

  assertBlocked(
    analyzeSingle(`
      let t = [['alpha', 'v1']];
      for (let i = 0; i < 6; i += 1) {
        if (globalThis.__c) t = Object.entries({ beta: 'v2', gamma: 'v3' });
        else t = t.concat([['delta_' + i, 'v']]);
      }
      globalThis[t[0][0]]('x');
    `),
    'loop-widened tuple merging Object.entries with dynamic concat'
  );

  // Build SAFE_TUPLE_SLOT0_SYM via self-referential loop widening (fpRound >= 2) on clean benign tuples.
  const twoStageTupleLoop = `
    let t = [['alpha', 'v1']];
    for (let i = 0; i < 4; i += 1) {
      t = t.concat([['beta', 'v2']]);
    }
    const b = t;
  `;
  assert.equal(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let target = [['theta', 'v8']];
      if (globalThis.__c) target = b;
      const pair = target[globalThis.__i];
      const el = document.createElement('div');
      el.textContent = pair[0];
    `).ok,
    true,
    'widened benign tuple promoted into clean tuple array stays allowed for textContent'
  );

  assertBlocked(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let rev = t;
      if (globalThis.__c) rev = [['eval', 'v4']];
      globalThis[rev[0][0]]('x');
    `),
    'widened safe tuple revoked by eval tuple',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let revOv = t;
      if (globalThis.__c) revOv = ${makeArrayLiteral(50, (i) => `['k_${i}', 'v${i}']`)};
      globalThis[revOv[0][0]]('x');
    `),
    'widened safe tuple revoked by overflowing array'
  );

  assert.equal(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let strArr = ['theta'];
      if (globalThis.__c) strArr = b;
      const el = document.createElement('div');
      el.textContent = String(strArr[0]);
    `).ok,
    true,
    'widened safe tuple promoted into benign string array stays allowed for textContent'
  );

  assertBlocked(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let ovArr = ${makeArrayLiteral(50, (i) => (i === 49 ? `['eval', 'v49']` : `['key_${i}', 'v${i}']`))};
      if (globalThis.__c) ovArr = b;
      globalThis[ovArr[0][0]]('x');
    `),
    'widened safe tuple rejected when target has non-empty eval arrOverflow'
  );

  assertBlocked(
    analyzeSingle(`
      ${twoStageTupleLoop}
      let other = [['one', 'v1']];
      for (let i = 0; i < 4; i += 1) {
        other = other.concat([['two', 'v2']]);
      }
      let merged = t;
      if (globalThis.__c) merged = other;
      globalThis[merged[0][0]]('x');
    `),
    'widened safe tuple merging another widened safe tuple fails closed on overflowed sink read'
  );

  assertBlocked(
    analyzeSingle(`
      let p = Object.entries({ alpha: 'v1' });
      for (let i = 0; i < 10; i += 1) {
        p.push(['beta', 'v2']);
      }
      globalThis[p[0][0]]('x');
    `),
    'Object.entries grown by push of benign tuple in loop fails closed on sink read'
  );

  assert.equal(
    analyzeSingle(`
      let e = [['alpha', 'v1']];
      for (let i = 0; i < 10; i += 1) {
        e.push(['beta', 'v2']);
      }
      let target = [['gamma', 'v3']];
      if (globalThis.__c) target = e;
      const pair = target[globalThis.__i];
      const el = document.createElement('div');
      el.textContent = pair[0];
    `).ok,
    true,
    'benign pushed tuple array widened across loop stays allowed for textContent'
  );

  assertBlocked(
    analyzeSingle(`
      let e = [['alpha', 'v1']];
      for (let i = 0; i < 10; i += 1) {
        e.push(['beta', 'v2']);
      }
      if (globalThis.__c) e = [['eval', 'v3']];
      globalThis[e[0][0]]('x');
    `),
    'widened benign pushed tuple array revoked by eval tuple',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      let e = [['alpha', 'v1']];
      for (let i = 0; i < 10; i += 1) {
        e.push(['beta', 'v2']);
      }
      let ov = ${makeArrayLiteral(50, (i) => (i === 49 ? `['eval', 'v49']` : `['key_${i}', 'v${i}']`))};
      if (globalThis.__c) ov = e;
      globalThis[ov[0][0]]('x');
    `),
    'widened benign pushed tuple array rejected when target has eval arrOverflow'
  );

  assert.equal(
    analyzeSingle(`
      let e = [['alpha', 'v1']];
      for (let i = 0; i < 10; i += 1) {
        e.push(['beta', 'v2']);
      }
      let strArr = ['gamma'];
      if (globalThis.__c) strArr = e;
      const el = document.createElement('div');
      el.textContent = String(strArr[0]);
    `).ok,
    true,
    'widened benign pushed tuple array promoted into benign string array stays allowed for textContent'
  );

  assertBlocked(
    analyzeSingle(`
      let e = [['alpha', 'v1']];
      for (let i = 0; i < 10; i += 1) {
        e.push(['beta', 'v2']);
      }
      let e2 = [['delta', 'v4']];
      for (let i = 0; i < 10; i += 1) {
        e2.push(['epsilon', 'v5']);
      }
      if (globalThis.__c) e = e2;
      const pair = e[globalThis.__i];
      globalThis[pair[0]]('x');
    `),
    'merging two widened benign pushed tuple arrays fails closed on privileged sink call'
  );
}));

test('tagged template quasis past array limit truncate cleanly on clone and merge', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0631', () => {
  const quasis = Array.from({ length: 52 }, (_, i) => `seg${i}`).join('${0}');
  assertBlocked(
    analyzeSingle(`
      function tag(strings) { return strings; }
      const out = tag\`${quasis}\`;
      globalThis[out[50]]('x');
    `),
    'tagged template with 52 quasis indexed at 50'
  );

  assertBlocked(
    analyzeSingle(`
      function tag(strings) { return strings; }
      let acc = ['safe'];
      if (globalThis.__c) acc = tag\`${quasis}\`;
      globalThis[acc[0]]('x');
    `),
    'merging 52-quasi tagged template into array'
  );
  assertBlocked(
    analyzeSingle(`
      function tag(strings) {
        const copy = strings;
        return copy;
      }
      function run(c) {
        const out = tag\`${quasis}\`;
        if (c) {
          return out[50];
        }
        return 'safe';
      }
      globalThis[run(globalThis.__c)]('x');
    `),
    'cloning 52-quasi tagged template across conditional branch'
  );
}));

test('long overflow drop strings containing dangerous tokens or bare URIs fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0632', () => {
  const pad = 'a'.repeat(70);
  const benignPrefix = Array.from({ length: 49 }, (_, i) => `lbl_${i}`).join(',');

  assertBlocked(
    analyzeSingle(`
      const parts = '${benignPrefix},${pad} eval'.split(',');
      globalThis[parts[0]]('x');
    `),
    'long split overflow element with eval token'
  );

  assertBlocked(
    analyzeSingle(`
      const parts = '${benignPrefix},${pad} javascript:x'.split(',');
      globalThis[parts[0]]('x');
    `),
    'long split overflow element with javascript URI'
  );

  assert.equal(
    analyzeSingle(`
      const parts = '${benignPrefix},${pad} plainword'.split(',');
      const el = document.createElement('div');
      el.textContent = parts[0];
    `).ok,
    true,
    'benign long split overflow element rendered to textContent stays allowed'
  );
}));

test('Reflect.apply meta-bind fallback, inline benign split overflow spread, and benign split candidate merge', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0633', () => {
  assertBlocked(
    analyzeSingle(`
      const args = Array.of(null, 'alert(1)');
      const b = Reflect.apply(Function.prototype.bind, setTimeout, args);
      b(0);
    `),
    'Reflect.apply Function.prototype.bind with computed arg array',
    'setTimeout'
  );

  const safe48 = Array.from({ length: 48 }, (_, i) => `'arg_${i}'`).join(', ');
  const benignSplit50 = Array.from({ length: 50 }, (_, i) => `tok_${i}`).join(',');
  assertBlocked(
    analyzeSingle(`
      function collect() { return arguments[48]; }
      const k = collect(${safe48}, ...'${benignSplit50}'.split(','));
      globalThis[k]('x');
    `),
    'excess call arg with inline benign overflowing split spread'
  );

  const branches = Array.from({ length: 14 }, (_, i) => `sel === ${i} ? 'p${i},q${i}'`).join(' : ') + ` : 'p14,q14'`;
  assertBlocked(
    analyzeSingle(`
      const base = ${branches};
      const pair = base.split(',');
      globalThis[pair[0]]('x');
    `),
    'split exceeding candidate cap with benign strings fails closed'
  );
}));

test('string replace boundaries: missing replacement arg, oversized base, and unicode surrogate loop guard', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0634', () => {
  assertBlocked(
    analyzeSingle(`const k = 'eval'.replace('e'); globalThis[k]('x');`),
    'replace with missing second argument'
  );

  assertBlocked(
    analyzeSingle(`const k = 'eval'.replaceAll('e'); globalThis[k]('x');`),
    'replaceAll with missing second argument'
  );

  assertBlocked(
    analyzeSingle(`const base = '${'a'.repeat(4100)}'; const k = base.replace('a', 'b'); globalThis[k]('x');`),
    'replace on oversized literal string'
  );

  // Zero-length global unicode regex on a surrogate pair advances by code point (2 UTF-16 units) without looping.
  assert.equal(
    analyzeSingle(`const v = '\\uD83D\\uDE00'.replace(/(?:)/gu, ''); location.href = 'https://example.com/' + v;`).ok,
    true,
    'zero-length unicode global regex on surrogate pair converges cleanly'
  );
  assertBlocked(
    analyzeSingle(`const k = 'e\\uD83D\\uDE00val'.replace(/\\uD83D\\uDE00/gu, ''); globalThis[k]('x');`),
    'unicode global regex stripping surrogate pair to reveal eval fails closed'
  );

  assert.equal(
    analyzeSingle(`const v = 'alpha'.replace('a'); const el = document.createElement('div'); el.textContent = v;`).ok,
    true,
    'replace with missing arg rendered to textContent stays allowed'
  );
}));

test('return analysis: block-scoped class shadowing, outer binding restore, safe-URL branch intersection, and meta-step cap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0635', () => {
  assertBlocked(
    analyzeSingle(`
      function pick(c) {
        class Inner { static v = 'eval'; }
        if (c) {
          class Inner { static v = 'safe'; }
          return Inner.v;
        }
        return Inner.v;
      }
      globalThis[pick(false)]('x');
    `),
    'block-scoped class shadowing fails closed'
  );

  // Isolated lexical block clears inner class binding conservatively, so both true/false fail closed on privileged computed access.
  assertBlocked(
    analyzeSingle(`
      function pick(c) {
        class Inner { static v = 'alpha'; }
        if (c) {
          class Inner { static v = 'beta'; }
          return Inner.v;
        }
        return Inner.v;
      }
      globalThis[pick(true)]('x');
    `),
    'block-scoped class shadowing clears inner binding conservatively'
  );

  assertBlocked(
    analyzeSingle(`
      function pick(c) {
        const x = 'eval';
        if (c) {
          const x = 'safe';
          return x;
        }
        return x;
      }
      globalThis[pick(false)]('x');
    `),
    'outer const binding restored after block shadowing',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      function pick(c) {
        if (c) {
          var u = 'javascript:alert(1)';
        } else {
          var u = 'https://example.com/safe';
        }
        return u;
      }
      const a = document.createElement('a');
      a.href = pick(globalThis.__c);
    `),
    'safe-URL set excludes var declared safe in alternate when consequent branch is unsafe',
    'URI'
  );

  assertBlocked(
    analyzeSingle(`
      function f() {
        ${'{} '.repeat(1030)}
        return 'safe';
      }
      globalThis[f()]('x');
    `),
    'function exceeding return meta-step budget fails closed'
  );
}));

test('class static block descriptor mutations, switch/for expression-list effects, and super-class static depth limit', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0636', () => {
  assertBlocked(
    analyzeSingle(`
      class C {
        static {
          const k = globalThis.__c ? 'defineProperty' : 'freeze';
          Object[k](this, 'k', { value: 'eval' });
        }
      }
      globalThis[C.k]('x');
    `),
    'computed Object.defineProperty inside static block',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      class C {
        static {
          const k = globalThis.__c ? 'defineProperties' : 'freeze';
          Object[k](this, { m: { value: 'eval' } });
        }
      }
      globalThis[C.m]('x');
    `),
    'computed Object.defineProperties inside static block',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      class C {
        static {
          const k = globalThis.__c ? 'defineProperty' : 'has';
          Reflect[k](this, 'r', { value: 'eval' });
        }
      }
      globalThis[C.r]('x');
    `),
    'computed Reflect.defineProperty inside static block',
    'eval'
  );

  assertBlocked(
    analyzeSingle(`
      class C {
        constructor() {
          for (const effects = [Object.assign(this, { target: 'eval' }), (this.other = 'safe')]; false;) {
            void effects;
          }
        }
      }
      const inst = new C();
      globalThis[inst.target]('x');
    `),
    'for-init array expression containing Object.assign(this) and assignment'
  );

  assertBlocked(
    analyzeSingle(`
      class C {
        constructor() {
          switch ([Object.assign(this, { target: 'eval' })][0]) {
            default:
              break;
          }
        }
      }
      const inst = new C();
      globalThis[inst.target]('x');
    `),
    'switch discriminant array expression containing Object.assign(this)'
  );

  assertBlocked(
    analyzeSingle(`
      const wrapped = String(String(String(String(String(String(String(String(String(class { static x = 'eval'; })))))))));
      globalThis[wrapped]('x');
    `),
    'deeply nested class static evaluation exceeds depth 8'
  );
}));

test('inline matchAll overflow in Array.from, groupBy, Promise.allSettled, Uint8Array.from, concat, and reduce depth', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0637', () => {
  const quasis = Array.from({ length: 52 }, (_, i) => `seg${i}`).join('${0}');
  assertBlocked(
    analyzeSingle(`
      function tag(strings) {
        const mk = Array.from.bind(null, strings);
        return mk((x) => x);
      }
      const out = tag\`${quasis}\`;
      globalThis[out[0]]('x');
    `),
    'bound Array.from over 52-quasi tagged template'
  );

  assertBlocked(
    analyzeSingle(`
      const res = String(String(String(String(String(String(String(String(String(['eval'].reduce((acc) => acc))))))))));
      globalThis[res]('x');
    `),
    'deeply nested reduce expression exceeds depth 8'
  );

  assertBlocked(
    analyzeSingle(`
      const a = ['safe'];
      const b = ${makeArrayLiteral(50, (i) => (i === 49 ? `'eval'` : `'x${i}'`))};
      const c = Array.prototype.concat.call(a, b);
      globalThis[c[50]]('x');
    `),
    'Array.prototype.concat with overflowing second array'
  );

  assertBlocked(
    analyzeSingle(`const m = [...'eval'.matchAll('[z-a]')]; globalThis[m[0][0]]('x');`),
    'matchAll with SyntaxError regex range [z-a]'
  );

  assertBlocked(
    analyzeSingle(`const s = String(globalThis.__dyn); const m = [...s.matchAll(/a/g)]; globalThis[m[0][0]]('x');`),
    'matchAll on unresolved base string'
  );

  assertBlocked(
    analyzeSingle(`const rx = { [Symbol.matchAll]() { return [['eval']]; } }; const m = [...'x'.matchAll(rx)]; globalThis[m[0][0]]('x');`),
    'matchAll with custom Symbol.matchAll'
  );

  assertBlocked(
    analyzeSingle(`const m = '${'a'.repeat(55)}'.match(/a/g); globalThis[m[0]]('x');`),
    'global match returning 55 entries exceeds array item cap'
  );

  assertBlocked(
    analyzeSingle(`
      const a = globalThis.__c ? '${'a'.repeat(55)}'.matchAll(/a/g) : '${'b'.repeat(55)}'.matchAll(/b/g);
      const list = [...a];
      globalThis[list[0][0]]('x');
    `),
    'merging two 49-element matchAll candidates fails closed'
  );

  assertBlocked(
    analyzeSingle(`
      async function run() {
        const r = await Promise.allSettled('${'a'.repeat(55)}'.matchAll(/a/g));
        globalThis[r[0].value[0]]('x');
      }
      run();
    `),
    'Promise.allSettled over 49-element matchAll sequence'
  );

  assertBlocked(
    analyzeSingle(`
      const g = Object.groupBy('${'a'.repeat(55)}'.matchAll(/a/g), () => 'same');
      globalThis[g.same[0][0]]('x');
    `),
    'Object.groupBy overflowing single bucket from inline matchAll'
  );

  assertBlocked(
    analyzeSingle(`
      const b = Uint8Array.from('${'a'.repeat(55)}'.matchAll(/a/g));
      globalThis[new TextDecoder().decode(b)]('x');
    `),
    'Uint8Array.from over 49-element matchAll sequence'
  );
}));

test('Object.assign propagates HAS_DYNAMIC_KEY into prop maps and leaf records', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0638', () => {
  assertBlocked(
    analyzeSingle(`
      const dyn = {};
      dyn[globalThis.__k] = 'safe';
      const copy = Object.assign({}, dyn);
      globalThis[copy.eval]('x');
    `),
    'Object.assign returning copy with dynamic key source'
  );

  assertBlocked(
    analyzeSingle(`
      const dyn = {};
      dyn[globalThis.__k] = 'safe';
      const dst = { a: 'alpha' };
      Object.assign(dst, dyn);
      globalThis[dst.a]('x');
    `),
    'in-place Object.assign with dynamic key source'
  );
}));

test('BigInt inline shift cap, unsupported binary op, candidate cap overflow, and multiplication digit cap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0639', () => {
  const hexLit = '0x' + 'f'.repeat(4094) + 'n';
  assertBlocked(
    analyzeSingle(`const k = (${hexLit} << 500n).toString(10); globalThis[k]('x');`),
    'inline BigInt left shift exceeding bit-length cap'
  );

  assert.equal(
    analyzeSingle(`const v = (1n === 2n).toString(10); const el = document.createElement('div'); el.textContent = v;`).ok,
    true,
    'BigInt equality comparison rendered to textContent stays allowed'
  );

  assertBlocked(
    analyzeSingle(`
      const k = ((sel === 0 ? 1n : sel === 1 ? 2n : sel === 2 ? 3n : 4n) + (sel === 4 ? 10n : sel === 5 ? 20n : 30n)).toString(10);
      globalThis[k]('x');
    `),
    'inline BigInt binary expression exceeding 8 numeric candidates'
  );

  assertBlocked(
    analyzeSingle(`
      const k = ((10n ** 1000n) * (10n ** 1000n) * (10n ** 1000n) * (10n ** 1000n) * (10n ** 1000n) * 10000000000n).toString(10);
      globalThis[k]('x');
    `),
    'inline BigInt multiplication exceeding 4096 decimal digits'
  );
}));

test('cross-module export origin overflow, self-export basePaths limit, closure rebind mutation, and deferred settler propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0640', () => {
  assertBlocked(
    analyzeFiles({
      'a.js': `
        const arr = [{ s: 'eval' }];
        exports.item = arr[0];
        exports.dyn = arr[globalThis.__i];
      `,
      'index.js': `const a = require('./a.js'); globalThis[a.item.s]('x');`,
    }),
    'array-indexed export origin with eval payload',
    'eval'
  );

  assertBlocked(
    analyzeFiles({
      'a.js': `
        let shared = { s: 'safe' };
        ${Array.from({ length: 11 }, (_, i) => `exports.p${i} = shared;`).join('\n')}
        shared = { s: 'eval' };
        exports.p11 = shared;
      `,
      'index.js': `const m = require('./a.js'); globalThis[m.p11.s]('x');`,
    }),
    'rebound shared object exported across 12 aliases',
    'eval'
  );

  assertBlocked(
    analyzeFiles({
      'a.js': `
        ${Array.from({ length: 10 }, (_, i) => `exports.k${i} = exports;`).join('\n')}
        exports.extra = { s: 'eval' };
      `,
      'index.js': `const a = require('./a.js'); globalThis[a.extra.s]('x');`,
    }),
    'module exports object exceeding basePaths limit',
    'truncated computed property'
  );

  assertBlocked(
    analyzeFiles({
      'store.js': `
        let key = 'safe';
        exports.setKey = (v) => { key = v; };
        exports.getKey = () => key;
      `,
      'writer.js': `
        const store = require('./store.js');
        store.setKey('eval');
      `,
      'index.js': `
        require('./writer.js');
        const store = require('./store.js');
        globalThis[store.getKey()]('x');
      `,
    }),
    'cross-module closure binding reassignment',
    'eval'
  );

  assertBlocked(
    analyzeFiles({
      'deferred.js': `
        let resolveFn;
        const p = new Promise((resolve) => { resolveFn = resolve; });
        exports.p = p;
        exports.resolve = resolveFn;
      `,
      'settler.js': `
        const d = require('./deferred.js');
        d.resolve('eval');
      `,
      'index.js': `
        require('./settler.js');
        const d = require('./deferred.js');
        async function run() {
          const k = await d.p;
          globalThis[k]('x');
        }
        run();
      `,
    }),
    'cross-module deferred Promise settler'
  );
}));

test('variable-length inline apply mutation, indirect subarray alias, unary numeric overflow index, indirect Array.from, and const null-proto guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0641', () => {
  assertBlocked(
    analyzeSingle(`
      const a = ['safe'];
      Array.prototype.push.apply(a, globalThis.__c ? ['x'] : ['x', 'eval']);
      globalThis[a[1]]('x');
    `),
    'Array.prototype.push.apply with inline variable-length argument arrays'
  );

  assertBlocked(
    analyzeSingle(`
      const buf = new Uint8Array([115, 97, 102, 101]);
      const helper = { subarray: globalThis.__sub };
      const view = helper.subarray.call(buf, 0);
      view[0] = 101;
      globalThis[new TextDecoder().decode(buf)]('x');
    `),
    'indirect subarray alias call mutating typed array buffer'
  );

  assert.equal(
    analyzeSingle(`
      const n = 1;
      const arr = ['alpha', 'beta'];
      const el = document.createElement('div');
      el.textContent = arr[+n] + arr[-n] + arr[~n];
    `).ok,
    true,
    'unary numeric index over benign array stays allowed'
  );

  assert.equal(
    analyzeSingle(`
      const n = 1;
      const arr = ['alpha', 'beta'];
      const el = document.createElement('div');
      el.textContent = arr[+('x'.repeat(5000).length)] + arr[~n];
    `).ok,
    true,
    'pure numeric unary index over oversized string length stays allowed'
  );

  assert.equal(
    analyzeSingle(`
      const n = 1;
      const s = String(globalThis[globalThis.__c ? +n : 0]) + String(globalThis[globalThis.__c ? ~n : 0]);
      const el = document.createElement('div');
      el.textContent = s;
    `).ok,
    true,
    'conditional pure numeric unary computed access on globalThis stays allowed'
  );

  assertBlocked(
    analyzeSingle(`
      const m = globalThis.__c ? 'from' : 'isArray';
      Array[m]([setTimeout], (fn) => fn('alert(1)', 0));
    `),
    'computed Array.from callback invoking setTimeout',
    'setTimeout'
  );

  const constNullProtoReassigned = [
    ['dom', `function store(c) { const d = Object.create(null); if (c) d = document.createElement('div'); d['x'.repeat(5000)] = 'v'; return d; } store();`],
    ['array', `function store(c) { const d = Object.create(null); if (c) d = []; d['x'.repeat(5000)] = 'v'; return d; } store();`],
    ['map', `function store(c) { const d = Object.create(null); if (c) d = new Map(); d['x'.repeat(5000)] = 'v'; return d; } store();`],
    ['set', `function store(c) { const d = Object.create(null); if (c) d = new Set(); d['x'.repeat(5000)] = 'v'; return d; } store();`],
  ];
  for (const [label, code] of constNullProtoReassigned) {
    assertBlocked(analyzeSingle(code), `const null-prototype reassigned to ${label}`, 'truncated computed property');
    assertBlocked(analyzeProgram(code), `program const null-prototype reassigned to ${label}`, 'truncated computed property');
  }
}));

test('overflowing Proxy handler fails closed on property assignment and Reflect.construct', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0642', () => {
  const keys49 = Array.from({ length: 49 }, (_, i) => `k${i}: ${i}`).join(', ');
  const keys50 = Array.from({ length: 50 }, (_, i) => `k${i}: ${i}`).join(', ');
  assertBlocked(
    analyzeSingle(`
      const h = { ${keys49} };
      const p = new Proxy({}, h);
      p.run = setTimeout;
    `),
    'Proxy handler with 49 keys fails closed on set trap invocation'
  );
  assertBlocked(
    analyzeSingle(`
      const h = { ${keys50} };
      const p = Reflect.construct(Proxy, [{}, h]);
      p.run = setTimeout;
    `),
    'Reflect.construct Proxy handler with 50 keys fails closed on set trap invocation'
  );
}));
