'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const {
  analyzeEstreeProgram,
  analyzeModuleGraph,
  isLinearTimeSafeRegex,
} = require('../../packages/sdk/src/js-sink-analyzer');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function parseScript(src) {
  return acorn.parse(src, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowReturnOutsideFunction: true,
  });
}

function scan(src) {
  return analyzeEstreeProgram(parseScript(src));
}

function scanModules(filesObj, entryKey = 'index.js', options = undefined) {
  const filesMap = new Map();
  for (const [k, v] of Object.entries(filesObj)) {
    filesMap.set(k, Buffer.from(v, 'utf8'));
  }
  return analyzeModuleGraph(filesMap, entryKey, options);
}

function assertBlocked(src, label, pattern = null) {
  const res = scan(src);
  assert.equal(res.ok, false, `Expected blocked for: ${label} (got ok=true)`);
  assert.ok(res.violations.length > 0, `Expected non-empty violations for: ${label}`);
  if (pattern) {
    assert.ok(
      res.violations.some((v) => pattern.test(v)),
      `Expected violation matching ${pattern} for ${label}, got: ${JSON.stringify(res.violations)}`
    );
  }
}

function assertSafe(src, label) {
  const res = scan(src);
  assert.equal(res.ok, true, `Expected safe for: ${label}, got violations: ${JSON.stringify(res.violations)}`);
  assert.deepEqual(res.violations, [], `Expected zero violations for: ${label}`);
}

test('string folding overflow, benign-drop token filtering, and bounded replace limits', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0667', () => {
  // Long benign-prefixed string >64 chars carrying bare dangerous protocol word inside >24-item tuple list
  const longBenign = 'prefix_segment_value_alpha_beta_gamma_delta_epsilon_zeta_eta_theta_123456';
  const longBareProto = 'prefix_segment_value_alpha_beta_gamma_delta_epsilon_zeta javascript theta_987';
  const tupleEntries = [];
  for (let i = 0; i < 28; i += 1) {
    const k = i === 26 ? longBareProto : `${longBenign}_${i}`;
    tupleEntries.push(`['${k}', 'ok']`);
  }
  assertSafe(
    `function run(flag) {
       const pairs = [${tupleEntries.join(',')}];
       let acc = [];
       for (let i = 0; i < 28; i += 1) {
         acc = pairs[i];
         if (flag) acc = ['${longBareProto}', 'ok'];
       }
       const out = String(acc[0]).trim();
     }`,
    'tuple slot0 bare protocol token growing beyond MAX_CONST_CANDIDATES without privileged sink'
  );

  // Widening loop accumulating >24 long benign strings plus one containing bare protocol token
  const benignList = Array.from({ length: 26 }, (_, i) => `'${longBenign}_${i}'`).join(',');
  assertBlocked(
    `function run(flag) {
       const pool = [${benignList}, '${longBareProto}'];
       let cur = pool[0];
       for (const item of pool) {
         cur = flag ? item : cur;
       }
       window[cur]('1');
     }`,
    'loop widening with >24 benign strings and bare protocol string'
  );

  // Clean >24 benign strings stay safe when only benign string slot is read without privileged computed lookup
  const benignEntries = [];
  for (let i = 0; i < 26; i += 1) {
    benignEntries.push(`['${longBenign}_${i}', 'v${i}']`);
  }
  assertSafe(
    `const pairs = [${benignEntries.join(',')}];
     const label = pairs[0][0];
     const out = String(label).trim();`,
    'benign >24 tuple strings without sink'
  );

  // dedupeStrings length > MAX_FOLD_STRING_LEN (4096) and hardLimit (96 sink-relevant distinct strings)
  assertBlocked(
    `const huge = '${'a'.repeat(4200)}';
     const k = Math.random() > 0.5 ? huge : 'eval';
     window[k]('1');`,
    'literal string exceeding MAX_FOLD_STRING_LEN folded into candidate set'
  );
  assertBlocked(
    `const huge = '${'a'.repeat(4200)}';
     const k = String(huge).trim();
     window[k]('1');`,
    'literal >4096 string passed through String.trim dedupeStrings'
  );

  const manySinkStrs = [];
  for (let i = 0; i < 105; i += 1) {
    manySinkStrs.push(`'eval_${i}'`);
  }
  assertBlocked(
    `const arr = [${manySinkStrs.join(',')}];
     const k = arr.join('|');
     window[k]('1');`,
    'over 96 distinct sink-relevant strings hitting dedupeStrings hardLimit'
  );

  // Build >96 sink-relevant candidates directly through a chained conditional into a member key
  let condExpr = `'eval_0'`;
  for (let i = 1; i <= 105; i += 1) {
    condExpr = `(c${i} ? 'eval_${i}' : ${condExpr})`;
  }
  assertBlocked(
    `function run(${Array.from({ length: 105 }, (_, i) => `c${i + 1}`).join(',')}) {
       const k = String(${condExpr});
       window[k]('1');
     }`,
    'nested conditionals producing >96 distinct sink-relevant candidates'
  );

  // boundedReplaceByString / boundedReplaceByRegex exceeding MAX_FOLD_STRING_LEN (using literal 3000-char string)
  const str3000a = 'a'.repeat(3000);
  const str2500x = 'x'.repeat(2500);
  assertBlocked(
    `const res = '${str3000a}'.replaceAll('a', 'bb');
     window[res]('1');`,
    'replaceAll growth exceeding MAX_FOLD_STRING_LEN'
  );
  assertBlocked(
    `const res = '${str3000a}'.replaceAll('', 'bb');
     window[res]('1');`,
    'replaceAll empty pattern exceeding MAX_FOLD_STRING_LEN'
  );
  assertBlocked(
    `const res = '${str3000a}'.replace(/a/g, 'bb');
     window[res]('1');`,
    'regex global replace growth exceeding MAX_FOLD_STRING_LEN'
  );
  assertBlocked(
    `const res = '${str3000a}'.replace(/(?:)/g, 'bb');
     window[res]('1');`,
    'zero-length regex global replace growth exceeding MAX_FOLD_STRING_LEN'
  );
  assertBlocked(
    `const res = '${str2500x}'.replace(/x/g, '$&$&');
     window[res]('1');`,
    'regex dollar-replacement growth exceeding MAX_FOLD_STRING_LEN'
  );
}));

test('call argument overflow with spread of benign-overflow and regular arrays', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0668', () => {
  const bigBenign = Array.from({ length: 55 }, (_, i) => `'safeitem_${i}'`).join(',');
  const padArgs = Array.from({ length: 50 }, (_, i) => `'arg_${i}'`).join(',');
  assertBlocked(
    `function sink() {}
     const big = [${bigBenign}];
     sink(${padArgs}, ...big);
     window[big[54]]('1');`,
    'call argument overflow scanning spread of >48 benign items'
  );

  // Spread directly inside >48 args triggers appendOverflowCallArg SpreadElement branch with BENIGN_ARR_OVERFLOW_SYM
  assertBlocked(
    `const res = String.prototype.concat.call('x', ${padArgs}, ...[${bigBenign}]);
     window[res]('1');`,
    'overflow call arg spread with inline benign array overflow into privileged receiver'
  );
  assertBlocked(
    `const big = [${bigBenign}];
     const res = String.prototype.concat.call('x', ${padArgs}, ...big);
     window[res]('1');`,
    'overflow call arg spread with benign array overflow into privileged receiver'
  );

  // Unresolvable spread past MAX_ARR_ITEMS arguments
  assertBlocked(
    `function run(unknownList) {
       const res = String.prototype.concat.call('x', ${padArgs}, ...unknownList);
       window[res]('1');
     }`,
    'overflow call arg with unresolvable spread element'
  );

  // Over MAX_CALL_ARGS_OVERFLOW_SCAN (256) excess arguments
  const excessArgs = Array.from({ length: 320 }, (_, i) => `'p_${i}'`).join(',');
  assertBlocked(
    `const res = String.prototype.concat.call('x', ${excessArgs});
     window[res]('1');`,
    'call argument list exceeding MAX_CALL_ARGS_OVERFLOW_SCAN'
  );
}));

test('JSON.stringify and JSON.parse folding boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0669', () => {
  // Nested array with unresolvable item, union item, and >8 items
  assertBlocked(
    `function run(u) {
       const s = JSON.stringify([u]);
       window[s]('1');
     }`,
    'JSON.stringify array with unresolvable element'
  );
  assertBlocked(
    `function run(flag) {
       let x = 'eval';
       if (flag) x = 'noop';
       const s = JSON.stringify([x]);
       window[s]('1');
     }`,
    'JSON.stringify array with multi-value union variable'
  );
  assertBlocked(
    `const s = JSON.stringify([1,2,3,4,5,6,7,8,9,10]);
     window[s]('1');`,
    'JSON.stringify array exceeding 8 items'
  );

  // Object with unresolvable prop, union prop, >8 props, deep nesting, cycle
  assertBlocked(
    `function run(u) {
       const s = JSON.stringify({ a: u });
       window[s]('1');
     }`,
    'JSON.stringify object with unresolvable property'
  );
  assertBlocked(
    `function run(flag) {
       let x = 'eval';
       if (flag) x = 'noop';
       const s = JSON.stringify({ a: x });
       window[s]('1');
     }`,
    'JSON.stringify object with multi-value union variable property'
  );
  assertBlocked(
    `const s = JSON.stringify({ a:1, b:2, c:3, d:4, e:5, f:6, g:7, h:8, i:9 });
     window[s]('1');`,
    'JSON.stringify object exceeding 8 keys'
  );
  assertBlocked(
    `const s = JSON.stringify({ a: { b: { c: { d: { e: 'eval' } } } } });
     window[s]('1');`,
    'JSON.stringify object exceeding depth limit 3'
  );
  assertBlocked(
    `const cyc = {};
     cyc.self = cyc;
     const s = JSON.stringify(cyc);
     window[s]('1');`,
    'JSON.stringify cyclic object graph'
  );
  assertBlocked(
    `const s = JSON.stringify({ a: 'eval' }, (k, v) => v, 2);
     window[s]('1');`,
    'JSON.stringify with replacer callback'
  );

  // Safe JSON.stringify with null replacer and numeric space on plain literal data
  assertSafe(
    `const s = JSON.stringify({ mode: 'compact' }, null, 2);
     const out = s.trim();`,
    'JSON.stringify safe literal object with null replacer'
  );
}));

test('array with, toSpliced, flat, string-array-like, merge candidates, and length/index writes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0670', () => {
  // Array.prototype.with invalid/missing/overflow/non-integer/out-of-range/multi-candidate indices
  assertBlocked(
    `const a = ['x', 'y'].with();
     window[a[0]]('1');`,
    'Array.with missing arguments'
  );
  assertBlocked(
    `const a = ['x', 'y'].with(0);
     window[a[0]]('1');`,
    'Array.with missing replacement value'
  );
  assertBlocked(
    `const a = ['x', 'y'].with(1 / 0, 'eval');
     window[a[0]]('1');`,
    'Array.with non-finite index'
  );
  assertBlocked(
    `const a = ['x', 'y'].with('not-a-number', 'eval');
     window[a[0]]('1');`,
    'Array.with non-numeric string index'
  );
  assertBlocked(
    `const a = ['x', 'y'].with(0.5, 'eval');
     window[a[0]]('1');`,
    'Array.with fractional index'
  );
  assertBlocked(
    `const a = ['x', 'y'].with(-1, 'eval');
     window[a[1]]('1');`,
    'Array.with negative index writing eval'
  );
  assertBlocked(
    `const a = ['x', 'y'].with(10, 'eval');
     window[a[0]]('1');`,
    'Array.with out-of-range index'
  );

  // toSpliced boundaries
  assertBlocked(
    `const a = ['x', 'y'].toSpliced(0, 1, 'eval');
     window[a[0]]('1');`,
    'Array.toSpliced inserting eval'
  );
  assertBlocked(
    `const a = ['x', 'y'].toSpliced(NaN, 1, 'eval');
     window[a[0]]('1');`,
    'Array.toSpliced with NaN start index'
  );
  assertBlocked(
    `const a = ['x', 'y'].toSpliced(0, 'bad', 'eval');
     window[a[0]]('1');`,
    'Array.toSpliced with uncoercible deleteCount'
  );

  // flat boundaries
  assertBlocked(
    `const a = [['eval']].flat(1);
     window[a[0]]('1');`,
    'Array.flat(1) unwrapping eval'
  );
  assertBlocked(
    `const a = [[['eval']]].flat(2);
     window[a[0]]('1');`,
    'Array.flat(2) marking overflow'
  );

  // stringToArrayLikeItems with >48 char string and concat
  assertBlocked(
    `const s = 'a'.repeat(60);
     const a = Array.prototype.slice.call(s);
     window[a[0]]('1');`,
    'Array.prototype.slice.call on string longer than MAX_ARR_ITEMS'
  );
  assertBlocked(
    `const a = Array.prototype.concat.call('eval', 'x');
     window[a[0]]('1');`,
    'Array.prototype.concat.call on string receiver'
  );

  // mergeArrayCandidatesToRecs with >12 candidate arrays of equal length (BENIGN_CAND_OVERFLOW_SYM)
  let arrCond = `['safe_0']`;
  for (let i = 1; i <= 15; i += 1) {
    arrCond = `(c${i} ? ['safe_${i}'] : ${arrCond})`;
  }
  assertBlocked(
    `function run(${Array.from({ length: 15 }, (_, i) => `c${i + 1}`).join(',')}) {
       const arr = ${arrCond};
       window[arr[0]]('1');
     }`,
    'merged array exceeding MAX_ARR_CANDIDATES with equal length'
  );

  // syncArrayPropWriteToLeaf: length truncation, non-integer/negative/unknown length, index >= MAX_ARR_ITEMS
  assertBlocked(
    `function run(n) {
       const a = ['ok'];
       a.length = n;
       window[a[0]]('1');
     }`,
    'array length write with unresolved value'
  );
  assertBlocked(
    `const a = ['ok'];
     a.length = -1;
     window[a[0]]('1');`,
    'array length write with negative integer'
  );
  assertBlocked(
    `const a = ['ok'];
     a.length = 1.5;
     window[a[0]]('1');`,
    'array length write with fractional number'
  );
  assertBlocked(
    `const a = ['ok', 'two'];
     a.length = 0;
     window[a[0]]('1');`,
    'array length write truncating existing elements'
  );
  assertBlocked(
    `function run(flag) {
       const a = ['ok', 'two'];
       a.length = flag ? 0 : 5;
       window[a[0]]('1');
     }`,
    'array length write with union truncating branch'
  );
  assertBlocked(
    `const a = ['ok'];
     a[55] = 'eval';
     window[a[55]]('1');`,
    'array index write >= MAX_ARR_ITEMS'
  );
  assertSafe(
    `const a = ['ok'];
     a.length = 5;
     const s = a[0].trim();`,
    'array length expansion keeps safe benign slot'
  );
  assertSafe(
    `function run(flag) {
       const a = ['ok'];
       a.length = flag ? 1 : 5;
       const s = a[0].trim();
     }`,
    'array length multi-value non-truncating union preserves safe slot'
  );
  assertBlocked(
    `const a = ['ok'];
     Object.defineProperty(a, '55', { value: 'eval' });
     window[a[55]]('1');`,
    'Object.defineProperty writing array index >= MAX_ARR_ITEMS'
  );
}));

test('URL protocol guard narrowing inside user function if/else, switch, try, and loop returns', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0671', () => {
  assertSafe(
    `function safeHref(raw) {
       const u = new URL(raw);
       if (u.protocol === 'https:') {
         return u.href;
       } else {
         return 'https://example.com/';
       }
     }
     const a = document.createElement('a');
     a.href = safeHref('https://example.org/path');`,
    'if/else guarded https URL return assigned to anchor href'
  );

  assertBlocked(
    `function leakyHref(raw) {
       const u = new URL(raw);
       if (u.protocol === 'https:') {
         return u.href;
       } else {
         return raw;
       }
     }
     const a = document.createElement('a');
     a.href = leakyHref('javascript:alert(1)');`,
    'if/else unguarded alternate branch returning raw URI to anchor href',
    /URI|href|protocol|javascript/i
  );

  assertBlocked(
    `function switched(k) {
       label: {
         switch (k) {
           case 1:
             return 'eval';
           default:
             try {
               throw 'eval';
             } catch (e) {
               return e;
             }
         }
       }
     }
     window[switched(1)]('1');`,
    'switch/try/labeled return flow reaching privileged receiver'
  );
}));

test('class this-aliasing, container destructuring, member mutations, legacy accessors, and method inlining', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0672', () => {
  assertBlocked(
    `class AliasObj {
       constructor() {
         const box = { me: this };
         const { me } = box;
         me.k = 'eval';
       }
       run() {
         window[this.k]('1');
       }
     }
     new AliasObj().run();`,
    'class constructor object container alias destructuring'
  );

  assertBlocked(
    `class AliasArr {
       constructor() {
         const arr = [this];
         const [me] = arr;
         me.k = 'eval';
       }
       run() {
         window[this.k]('1');
       }
     }
     new AliasArr().run();`,
    'class constructor array container alias destructuring'
  );

  assertBlocked(
    `class AliasMember {
       constructor(flag, other, dyn) {
         const box = {};
         box.me = flag ? this : other;
         box.me.k = 'eval';
         const condAlias = flag ? this : other;
         condAlias.p = 'eval';
         const logicAlias = other || this;
         logicAlias.q = 'eval';
         const loose = (0, this) || other;
         loose.m = 'eval';
         const wildcard = {};
         wildcard[dyn] = this;
         wildcard.any.n = 'eval';
         const objRef = flag ? Object : other;
         objRef.defineProperty(this, 'dp', { value: 'eval' });
         objRef.defineProperties(this, { dps: { value: 'eval' } });
         const refRef = flag ? Reflect : other;
         refRef.defineProperty(this, 'rp', { value: 'eval' });
         refRef.set(this, 'rs', 'eval');
       }
       run() {
         window[this.k]('1');
         window[this.dp]('1');
         window[this.dps]('1');
         window[this.rp]('1');
         window[this.rs]('1');
       }
     }
     new AliasMember().run();`,
    'class constructor member alias, sequence/logical alias, wildcard alias container, and indirect Object/Reflect mutations'
  );

  assertBlocked(
    `class AliasReassign {
       constructor(other) {
         let s = this;
         let box = { x: this };
         let a;
         ({ x: a } = box);
         a.k = 'eval';
         const arrBox = [this];
         let b;
         [b] = arrBox;
         b.m = 'eval';
         s = other;
         s.n = 'safe';
       }
       run() {
         window[this.k]('1');
       }
     }
     new AliasReassign().run();`,
    'class constructor reassigned alias and pattern assignments'
  );

  assertBlocked(
    `class MemberMutations {
       constructor() {
         Object.assign(this, { a: 'eval' });
         Reflect.set(this, 'b', 'eval');
         Object.defineProperty(this, 'c', { value: 'eval' });
         Reflect.defineProperty(this, 'd', { value: 'eval' });
         Object.defineProperties(this, { e: { value: 'eval' } });
         this.__defineSetter__('f', (v) => { window[v]('1'); });
         this.setG('eval');
         this.recur();
       }
       setG(v) {
         this.g = v;
       }
       recur() {
         this.recur();
       }
       run() {
         window[this.a]('1');
         window[this.b]('1');
         window[this.c]('1');
         window[this.d]('1');
         window[this.e]('1');
         window[this.g]('1');
       }
     }
     new MemberMutations().run();`,
    'class constructor Object/Reflect/legacy setter mutations and inlined/recursive method calls'
  );

  assertBlocked(
    `class DeepChain {
       constructor() { this.m1(); }
       m1() { this.m2(); }
       m2() { this.m3(); }
       m3() { this.m4(); }
       m4() { this.m5(); }
       m5() { this.m6(); }
       m6() { this.m7(); }
       m7() { this.m8(); }
       m8() { this.k = 'eval'; }
       run() { window[this.k]('1'); }
     }
     new DeepChain().run();`,
    'class constructor deep method chain exceeding inline depth 6'
  );
}));

test('class private field mutation inside instance methods', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0673', () => {
  assertBlocked(
    `class PrivMut {
       #k = 'ok';
       mutate() {
         if (true) {
           this.#k = 'eval';
         }
       }
       run() {
         window[this.#k]('1');
       }
     }
     const p = new PrivMut();
     p.mutate();
     p.run();`,
    'private field mutated inside instance method reaching privileged sink'
  );

  assertSafe(
    `class PrivSafe {
       #label = 'title';
       read() {
         return this.#label;
       }
     }
     const out = new PrivSafe().read();`,
    'unmutated benign private field read'
  );
}));

test('regex matchAll capture group overflow and linear-time regex validation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0674', () => {
  const manyGroups = '(a)'.repeat(50);
  assert.equal(isLinearTimeSafeRegex(manyGroups, 'g'), false);
  assert.equal(isLinearTimeSafeRegex('(a+)+$', ''), false);
  assert.equal(isLinearTimeSafeRegex('^[a-z0-9_-]{1,16}$', 'i'), true);

  assertBlocked(
    `const re = /${manyGroups}/g;
     const m = [...'${'a'.repeat(50)}'.matchAll(re)];
     window[m[0][0]]('1');`,
    'matchAll with >48 capture groups'
  );

  assertBlocked(
    `const re = /(a)(b)(c)/g;
     const m = Array.from('abc'.repeat(60).matchAll(re));
     window[m[0][1]]('1');`,
    'matchAll producing >48 matches'
  );

  assertBlocked(
    `const re = new RegExp('([unclosed', 'g');
     const m = Array.from('abc'.matchAll(re));
     window[m[0]]('1');`,
    'matchAll with invalid RegExp syntax'
  );
}));

test('object spread and Object.assign enumerable index props and overflow propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0675', () => {
  // Object spread and Object.assign copying literal strings and arrays
  const str60 = 'a'.repeat(60);
  const longArr = Array.from({ length: 55 }, (_, i) => `'x${i}'`).join(',');
  assertBlocked(
    `const o = { ...['a', 'b', 'eval'] };
     window[o[2]]('1');`,
    'object spread copying array index properties'
  );
  assertBlocked(
    `const big = [${longArr}];
     const o = { ...big };
     window[o[54]]('1');`,
    'object spread copying >48 array elements causing overflow'
  );
  assertBlocked(
    `const o = { ...'eval' };
     window[o[0] + o[1] + o[2] + o[3]]('1');`,
    'object spread copying string characters reconstructed into eval'
  );
  assertSafe(
    `const o = { ...'eval' };
     const ch = o[0];
     window[ch];`,
    'object spread single char e is benign exact property name'
  );
  assertBlocked(
    `const o = { ...'${str60}' };
     window[o[0]]('1');`,
    'object spread copying literal >48-char string causing overflow'
  );
  assertBlocked(
    `function run(flag) {
       const s = flag ? 'eval' : 'noop';
       const o = { ...s };
       window[o[0]]('1');
     }`,
    'object spread copying multi-candidate string causing overflow'
  );
  assertBlocked(
    `function run(unknownObj) {
       const o = { ...unknownObj };
       window[o.x]('1');
     }`,
    'object spread from unresolved object'
  );

  // Object.assign with array, literal >48-char string, overflow array, and unresolved arg
  assertBlocked(
    `const o = Object.assign({}, ['a', 'eval']);
     window[o[1]]('1');`,
    'Object.assign copying array index props'
  );
  assertBlocked(
    `const o = Object.assign({}, '${str60}');
     window[o[0]]('1');`,
    'Object.assign copying literal >48-char string causing overflow'
  );
  assertBlocked(
    `const o = {};
     Object.assign(o, [${longArr}]);
     window[o[0]]('1');`,
    'in-place Object.assign with >48 element array'
  );
  assertBlocked(
    `const o = {};
     Object.assign(o, '${str60}');
     window[o[0]]('1');`,
    'in-place Object.assign with literal >48-char string'
  );
  assertBlocked(
    `function run(u) {
       const o = Object.assign({}, u);
       window[o.x]('1');
     }`,
    'Object.assign with unresolved non-literal source'
  );
}));

test('computed property precision, BigInt unary plus, and pure numeric index expressions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0676', () => {
  assertBlocked(`window[null];`, 'computed null property on window');
  assertBlocked(`window[undefined];`, 'computed undefined property on window');
  assertBlocked(`window[true];`, 'computed boolean property on window');
  assertSafe(`window[1n];`, 'direct BigInt literal property is treated as numeric literal key');
  assertBlocked(
    `const big = 1n;
     window[big];`,
    'BigInt variable property on window'
  );
  assertBlocked(
    `const holeArr = [, 'x'];
     window[holeArr[0]];`,
    'sparse array hole as computed property on window'
  );
  assertBlocked(
    `function run(flag) { window[flag ? 'location' : null]; }`,
    'computed conditional with null branch on window'
  );
  assertBlocked(
    `function run(flag) { window[flag ? 'location' : true]; }`,
    'computed conditional with boolean branch on window'
  );
  assertBlocked(
    `function run(flag) { window[flag ? 'location' : 1n]; }`,
    'computed conditional with BigInt branch on window'
  );
  assertBlocked(
    `function run(flag) { window[flag ? 'location' : undefined]; }`,
    'computed conditional with undefined branch on window'
  );
  assertBlocked(
    `const bad = +1n;
     window[bad];`,
    'unary plus on BigInt marking overflow on window'
  );
  assertBlocked(
    `const a = -2n;
     const b = ~a;
     const c = b + BigInt(3);
     window[c];`,
    'BigInt unary minus, bitwise not, and BigInt() call'
  );

  // Inline pure numeric unary/binary expressions on privileged window/frames receiver remain safe
  assertSafe(
    `const idx = 1;
     const f1 = window[+idx];
     const f2 = window[idx + 2];
     const f3 = window[(idx * 2) - 1];
     const f4 = frames[-idx + 1];
     const f5 = frames[~idx + 2];`,
    'inline pure numeric unary and binary expressions as computed index'
  );
}));

test('Promise executor AST budget overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0677', () => {
  const fillerStmts = Array.from({ length: 140 }, (_, i) => `const v${i} = ${i};`).join('\n');
  assertBlocked(
    `new Promise((resolve) => {
       ${fillerStmts}
       resolve('eval');
     }).then((k) => {
       window[k]('1');
     });`,
    'Promise executor exceeding 128 AST node budget'
  );
}));

test('Proxy handler prototype overflow, set/defineProperty/get traps, and dynamic keys', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0678', () => {
  const fiftyProps = Array.from({ length: 52 }, (_, i) => `p${i}: ${i}`).join(',');
  assertBlocked(
    `const proto = { ${fiftyProps} };
     const handler = {};
     Object.setPrototypeOf(handler, proto);
     const p = new Proxy({}, handler);
     p.x = 'eval';`,
    'Proxy handler inheriting overflowed prototype via setPrototypeOf',
    /truncated|callable|sink/i
  );

  assertBlocked(
    `const handler = {
       ${fiftyProps},
       set: eval,
       defineProperty: eval.bind(null),
       get(t, k) { return 'eval'; },
     };
     const p = new Proxy({}, handler);
     p.x = 'eval';
     Object.defineProperty(p, 'y', { value: 'eval' });`,
    'Proxy with overflowed handler carrying set/defineProperty bound traps and get trap'
  );

  assertBlocked(
    `const handler = {
       set: eval.bind(null),
       defineProperty: eval,
     };
     const p = new Proxy(new Proxy({}, handler), handler);
     function run(dynKey) {
       p[dynKey] = 'eval';
       Object.defineProperty(p, dynKey, { value: 'eval' });
     }`,
    'nested Proxy set and defineProperty bound/tag traps invoked with dynamic key'
  );

  assertBlocked(
    `function run(unknownHandler) {
       const p = new Proxy({}, unknownHandler);
       window[p.x]('1');
     }`,
    'Proxy with unknown handler accessed on privileged receiver'
  );
}));

test('Object.groupBy and Map.groupBy bucket overflow and key overflow boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0679', () => {
  const items52 = Array.from({ length: 52 }, (_, i) => `'item_${i}'`).join(',');
  assertBlocked(
    `const g = Object.groupBy([${items52}], () => 'bucket');
     window[g.bucket[0]]('1');`,
    'Object.groupBy bucket exceeding MAX_ARR_ITEMS'
  );
  assertBlocked(
    `const g = Map.groupBy([${items52}], () => 'bucket');
     window[g.get('bucket')[0]]('1');`,
    'Map.groupBy bucket exceeding MAX_ARR_ITEMS'
  );
  assertBlocked(
    `function run(keyFn) {
       const g = Object.groupBy(['eval'], keyFn);
       window[g.any[0]]('1');
     }`,
    'Object.groupBy with unresolved grouping key function'
  );
  assertBlocked(
    `Map.groupBy(['eval'], (x) => {
       window[x]('1');
       return 'k';
     });`,
    'Map.groupBy callback propagating element to privileged sink'
  );
}));

test('Uint8Array.fromBase64 decoding boundaries and Object.defineProperty/defineProperties return propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0680', () => {
  assertBlocked(
    `function run(raw) {
       const b = Uint8Array.fromBase64(raw);
       const k = new TextDecoder().decode(b);
       window[k]('1');
     }`,
    'Uint8Array.fromBase64 with unresolved argument'
  );
  assertBlocked(
    `const b = Uint8Array.fromBase64('!!!invalid-base64!!!');
     const k = new TextDecoder().decode(b);
     window[k]('1');`,
    'Uint8Array.fromBase64 with malformed base64'
  );
  assertBlocked(
    `const b = Uint8Array.fromBase64('${'YWJjZA=='.repeat(16)}');
     const k = new TextDecoder().decode(b);
     window[k]('1');`,
    'Uint8Array.fromBase64 decoding >48 bytes'
  );
  assertBlocked(
    `function run(flag) {
       const b = Uint8Array.fromBase64(flag ? 'ZXZhbA==' : 'bm9vcA==');
       const k = new TextDecoder().decode(b);
       window[k]('1');
     }`,
    'Uint8Array.fromBase64 merging valid base64 candidates'
  );

  // defineProperty / defineProperties return value retains defined sink prop
  assertBlocked(
    `const o = Object.defineProperty({}, 'k', { value: 'eval' });
     window[o.k]('1');`,
    'Object.defineProperty return value carrying defined prop'
  );
  assertBlocked(
    `const o = Object.defineProperties({}, { k: { value: 'eval' } });
     window[o.k]('1');`,
    'Object.defineProperties return value carrying defined prop'
  );
  assertBlocked(
    `Promise.resolve('eval').then((k) => window[k]('1'));`,
    'Promise.resolve propagating value into then'
  );
  assertBlocked(
    `Promise.try((k) => window[k]('1'), 'eval');`,
    'Promise.try forwarding argument into callback'
  );
}));

test('Map/Set clear and delete invalidation and prototype meta container mismatched lengths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0681', () => {
  assertBlocked(
    `const m = new Map([['a', 'eval']]);
     m.clear();
     window[m.get('a')]('1');`,
    'Map.clear invalidating entries before privileged access'
  );
  assertBlocked(
    `const m = new Map([['a', 'eval']]);
     m.delete('a');
     window[m.get('a')]('1');`,
    'Map.delete invalidating entry before privileged access'
  );
  assertBlocked(
    `const m = new Map([['a', 'eval']]);
     m.delete();
     window[m.get('a')]('1');`,
    'Map.delete with zero arguments'
  );
  assertBlocked(
    `const s = new Set(['safe']);
     s.clear();
     s.delete('safe');
     const k = Array.from(s)[0];
     window[k]('1');`,
    'Set.clear and Set.delete marking overflow'
  );

  // Mismatched lengths on push/unshift/splice via .apply / Reflect.apply
  assertBlocked(
    `function run(flag) {
       const arr = ['safe'];
       Array.prototype.push.apply(arr, flag ? ['a'] : ['a', 'b']);
       window[arr[1]]('1');
     }`,
    'Array.prototype.push.apply with mismatched arg lengths'
  );
  assertBlocked(
    `function run(flag) {
       const arr = ['safe', 'x'];
       Array.prototype.unshift.apply(arr, flag ? ['a'] : ['a', 'b']);
       window[arr[0]]('1');
     }`,
    'Array.prototype.unshift.apply with mismatched arg lengths'
  );
  assertBlocked(
    `function run(flag) {
       const arr = ['safe', 'x'];
       Reflect.apply(Array.prototype.splice, arr, flag ? [0] : [0, 1]);
       window[arr[0]]('1');
     }`,
    'Reflect.apply splice with mismatched arg lengths'
  );
}));

test('multi-descriptor defineProperties, Reflect.set, global prototype setters, and for-of overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0682', () => {
  // Inline and mapped Object.defineProperties on array with length/index and setter
  assertBlocked(
    `const a = ['ok'];
     Object.defineProperties(a, {
       length: { value: 0 },
       0: { value: 'eval' },
       p: { set(v) { window[v]('1'); } },
     });
     window[a[0]]('1');`,
    'inline Object.defineProperties updating array length, index, and setter'
  );
  assertBlocked(
    `const a = ['ok'];
     const descs = {
       length: { value: 0 },
       0: { value: 'eval' },
       p: { set(v) { window[v]('1'); } },
     };
     Object.defineProperties(a, descs);
     window[a[0]]('1');`,
    'mapped Object.defineProperties updating array length, index, and setter'
  );
  assertBlocked(
    `function run(unknownDesc) {
       const o = {};
       Object.defineProperties(o, { ...unknownDesc });
       window[o.k]('1');
     }`,
    'Object.defineProperties with unresolved spread descriptor'
  );

  // Global prototype setters (Object.prototype & Array.prototype) triggered with exact and dynamic keys
  assertBlocked(
    `Object.defineProperty(Object.prototype, 'polluted', {
       set(v) { window[v]('1'); }
     });
     function run(dynKey) {
       const o = {};
       o[dynKey] = 'eval';
     }`,
    'Object.prototype setter triggered via dynamic key write'
  );
  assertBlocked(
    `Object.defineProperty(Array.prototype, 'arrTrap', {
       set(v) { window[v]('1'); }
     });
     const a = [];
     a.arrTrap = 'eval';`,
    'Array.prototype setter triggered via named write'
  );
  assertBlocked(
    `function sink(v) { window[v]('1'); }
     const o = {};
     Object.defineProperty(o, 'x', { set: sink.bind(null) });
     o.x = 'eval';`,
    'bound setter function triggered via property assignment'
  );
  assertBlocked(
    `Object.defineProperty(Object.prototype, 'pollutedTag', {
       set: eval
     });
     Object.defineProperty(Object.prototype, 'pollutedBound', {
       set: eval.bind(null)
     });
     function run(dynKey) {
       const o = {};
       o[dynKey] = 'eval';
     }`,
    'Object.prototype tag/bound setters triggered via dynamic key write'
  );
  assertBlocked(
    `const o = {};
     Object.defineProperty(o, 'x', { set: eval.bind(null) });
     o.x = 'eval';`,
    'bound eval setter triggered via property assignment'
  );

  // Reflect.set dynamic key, array index, and length mutation
  assertBlocked(
    `function run(dynKey) {
       const o = {};
       Reflect.set(o, dynKey, 'eval');
       window[o.x]('1');
     }`,
    'Reflect.set with dynamic key'
  );
  assertBlocked(
    `const a = ['safe'];
     Reflect.set(a, '0', 'eval');
     Reflect.set(a, 'length', 0);
     window[a[0]]('1');`,
    'Reflect.set writing canonical array index and length'
  );

  // for..of over >48-item array and custom Symbol.iterator
  const items52 = Array.from({ length: 52 }, (_, i) => (i === 50 ? `'eval'` : `'s${i}'`)).join(',');
  assertBlocked(
    `const big = [${items52}];
     for (const k of big) {
       window[k]('1');
     }`,
    'for-of over array exceeding MAX_ARR_ITEMS'
  );
  assertBlocked(
    `const iterable = {
       [Symbol.iterator]() {
         return { next() { return { value: 'eval', done: false }; } };
       }
     };
     for (const k of iterable) {
       window[k]('1');
     }`,
    'for-of over custom Symbol.iterator'
  );
  assertSafe(
    `for (const el of document.querySelectorAll('div')) {
       el.textContent = 'ok';
     }`,
    'for-of over DOM element list writing safe textContent'
  );
}));

test('TypedArray parameter destructuring buffer/subarray/computed taint propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0683', () => {
  assertBlocked(
    `function decodeBuf(view) {
       const { buffer } = view;
       return new TextDecoder().decode(new Uint8Array(buffer));
     }
     const bytes = new Uint8Array([101, 118, 97, 108]);
     window[decodeBuf(bytes)]('1');`,
    'TypedArray param destructuring buffer'
  );
  assertBlocked(
    `function decodeSub(view) {
       const { subarray } = view;
       return new TextDecoder().decode(subarray.call(view, 0, 4));
     }
     const bytes = new Uint8Array([101, 118, 97, 108]);
     window[decodeSub(bytes)]('1');`,
    'TypedArray param destructuring subarray'
  );
  assertBlocked(
    `function decodeComp(view, prop) {
       const { [prop]: val } = view;
       return val;
     }
     const bytes = new Uint8Array([101, 118, 97, 108]);
     window[decodeComp(bytes, 'buffer')]('1');`,
    'TypedArray param computed destructuring'
  );
}));

test('meta callback overflow checks across Promise.try, JSON, Array.from, groupBy, and replace', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0684', () => {
  const fnDecls = Array.from({ length: 14 }, (_, i) => `function f${i}(x) { return x; }`).join('\n');
  let pickExpr = 'f0';
  for (let i = 1; i < 14; i += 1) {
    pickExpr = `(c${i} ? f${i} : ${pickExpr})`;
  }
  const params = Array.from({ length: 13 }, (_, i) => `c${i + 1}`).join(',');
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       Promise.try.call(Promise, cb, 'eval');
     }`,
    'Promise.try.call with overflowed callback target and eval arg',
    /truncated|callable/i
  );
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       JSON.stringify.call(JSON, { a: 'eval' }, cb);
     }`,
    'JSON.stringify.call with overflowed replacer target',
    /truncated|callable/i
  );
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       JSON.parse.call(JSON, '{"a":"eval"}', cb);
     }`,
    'JSON.parse.call with overflowed reviver target',
    /truncated|callable/i
  );
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       Array.from.call(Array, ['eval'], cb);
     }`,
    'Array.from.call with overflowed mapper target',
    /truncated|callable/i
  );
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       Object.groupBy.call(Object, ['eval'], cb);
     }`,
    'Object.groupBy.call with overflowed callback target',
    /truncated|callable/i
  );
  assertBlocked(
    `${fnDecls}
     function run(${params}) {
       const cb = ${pickExpr};
       String.prototype.replace.call('eval', /eval/, cb);
     }`,
    'String.prototype.replace.call with overflowed replacer target',
    /truncated|callable/i
  );
}));

test('class inheritance Reflect.construct, ES2024/2025 builtin callbacks, and throw/catch escape', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0685', () => {
  assertBlocked(
    `class Base {
       constructor(k) { window[k]('1'); }
     }
     class Sub extends Base {}
     Reflect.construct(Sub, ['eval']);`,
    'Reflect.construct walking superclass constructor'
  );
  assertBlocked(
    `function BaseFn(k) { window[k]('1'); }
     class SubFn extends BaseFn {}
     Reflect.construct(SubFn, ['eval']);`,
    'Reflect.construct walking outer function superclass'
  );
  assertBlocked(
    `let LateBase;
     class SubLate extends LateBase {}
     LateBase = class { constructor(k) { window[k]('1'); } };
     Reflect.construct(SubLate, ['eval']);`,
    'Reflect.construct walking late-assigned superclass binding'
  );
  assertBlocked(
    `function run(flag, other) {
       const J = flag ? JSON : other;
       J.parse('{"a":"eval"}', (k, v) => { window[v]('1'); });
       const A = flag ? Array : other;
       A.fromAsync(['eval'], (k) => { window[k]('1'); });
       const P = flag ? Promise : other;
       P.try((k) => { window[k]('1'); }, 'eval');
     }`,
    'indirect JSON.parse, Array.fromAsync, and Promise.try callback forwarding'
  );
  assertBlocked(
    `Array.fromAsync(['eval'], (k) => { window[k]('1'); });`,
    'Array.fromAsync callback forwarding'
  );
  assertBlocked(
    `JSON.parse('{"a":"eval"}', (k, v) => { window[v]('1'); });`,
    'JSON.parse reviver callback forwarding'
  );
  assertBlocked(
    `function maybeThrow(unknownFn) {
       if (unknownFn) throw 'noop';
       unknownFn();
     }
     try {
       maybeThrow();
     } catch (e) {
       window[e]('1');
     }`,
    'unknown throw propagating from callee with throw statement to outer catch'
  );
  assertBlocked(
    `function throwEval() {
       throw 'eval';
     }
     try {
       Reflect.apply(throwEval, null, []);
     } catch (e) {
       window[e]('1');
     }`,
    'Reflect.apply propagating callee throw to catch'
  );
  assertBlocked(
    `function throwEval() {
       throw 'eval';
     }
     try {
       throwEval.call(null);
     } catch (e) {
       window[e]('1');
     }`,
    'Function.call propagating callee throw to catch'
  );
  const fnDecls = Array.from({ length: 14 }, (_, i) => `function t${i}() { throw 'safe_${i}'; }`).join('\n');
  let pickFn = 't0';
  for (let i = 1; i < 14; i += 1) pickFn = `(c${i} ? t${i} : ${pickFn})`;
  assertBlocked(
    `${fnDecls}
     function run(${Array.from({ length: 13 }, (_, i) => `c${i + 1}`).join(',')}) {
       const fn = ${pickFn};
       try {
         fn.call(null);
       } catch (e) {
         window[e]('1');
       }
     }`,
    'overflowed callable invoked via .call inside try/catch'
  );
  assertBlocked(
    `class Boom {
       constructor() { throw 'eval'; }
     }
     try {
       new Boom();
     } catch (e) {
       window[e]('1');
     }`,
    'class constructor throw caught by outer catch'
  );

  // Deeply nested member write >32 segments on overflowed Proxy root triggers truncated callable sink
  const deepChain = Array.from({ length: 35 }, (_, i) => `p${i}`).join('.');
  assertBlocked(
    `const root = new Proxy({}, {});
     root.${deepChain} = 'eval';`,
    'deep >32-segment member assignment on overflowed Proxy root',
    /truncated|callable/i
  );
  assertSafe(
    `function retObj() { return { key: 'safe' }; }
     const x = retObj();
     x.key = 'other';`,
    'returned non-identifier object literal does not alias local binding'
  );
}));

test('cross-module analyzeModuleGraph container paths, export origin overflow, deferred settlers, and outer scope mutations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0686', () => {
  // Returned-identifier container mutation propagated via module export
  const retIdentRes = scanModules({
    'store.js': `
      const box = { key: 'safe' };
      function getBox() { return box; }
      getBox().key = 'eval';
      exports.box = box;
    `,
    'index.js': `
      const store = require('./store.js');
      window[store.box.key]('1');
    `,
  });
  assert.equal(retIdentRes.ok, false, 'Expected returned-ident mutation exported across modules to be blocked');
  assert.ok(retIdentRes.violations.length > 0);

  // Export origin path overflow (>8 aliases pointing to same local object) with nested export write
  const manyExports = Array.from({ length: 11 }, (_, i) => `exports.e${i} = shared;`).join('\n');
  const originOvRes = scanModules({
    'shared.js': `
      const shared = { val: 'safe' };
      ${manyExports}
      exports.e0.sub = shared;
      shared.val = 'eval';
    `,
    'index.js': `
      const s = require('./shared.js');
      window[s.e10.val]('1');
    `,
  });
  assert.equal(originOvRes.ok, false, 'Expected >8 export origin aliases mutation to be blocked');
  assert.ok(originOvRes.violations.length > 0);

  // Deep member write (>32 segments) on exported module object
  const deepPath = Array.from({ length: 35 }, (_, i) => `n${i}`).join('.');
  const deepModRes = scanModules({
    'deep.js': `exports.root = {};`,
    'index.js': `
      const d = require('./deep.js');
      d.root.${deepPath} = 'eval';
      window[d.root.n0]('1');
    `,
  });
  assert.equal(deepModRes.ok, false, 'Expected deep cross-module member assignment to be blocked');
  assert.ok(deepModRes.violations.length > 0);

  // Cross-module global prototype setter
  const globalProtoRes = scanModules({
    'proto.js': `
      Object.defineProperty(Object.prototype, 'crossTrap', {
        set(v) { window[v]('1'); }
      });
    `,
    'index.js': `
      require('./proto.js');
      const obj = {};
      obj.crossTrap = 'eval';
    `,
  });
  assert.equal(globalProtoRes.ok, false, 'Expected cross-module Object.prototype setter to be blocked');
  assert.ok(globalProtoRes.violations.length > 0);

  // Cross-module deferred Promise settler channel
  const deferredRes = scanModules({
    'defer.js': `
      let resolveFn = null;
      const p = new Promise((resolve) => { resolveFn = resolve; });
      exports.p = p;
      exports.resolve = (v) => { if (resolveFn) resolveFn(v); };
    `,
    'index.js': `
      const d = require('./defer.js');
      d.resolve('eval');
      d.p.then((k) => { window[k]('1'); });
    `,
  });
  assert.equal(deferredRes.ok, false, 'Expected cross-module deferred Promise settler to be blocked');
  assert.ok(deferredRes.violations.length > 0);

  // Cross-module mutation of shared outer scope binding via outerProgramAst + outerParentScopeByModule
  const outerAst = parseScript(`let outerKey = 'safe'; function readOuter() { window[outerKey]('1'); }`);
  const modAst = parseScript(`outerKey = 'eval';`);
  const filesMap = new Map([['index.js', Buffer.from(`outerKey = 'eval';`, 'utf8')]]);
  const outerParentScopeByModule = new Map([['index.js', outerAst]]);
  const outerRes = analyzeModuleGraph(filesMap, 'index.js', {
    preParsedJsAsts: new Map([['index.js', modAst]]),
    outerProgramAst: outerAst,
    outerParentScopeByModule,
  });
  assert.equal(outerRes.ok, false, 'Expected cross-module outer scope mutation to be blocked');
  assert.ok(outerRes.violations.length > 0);

  // Benign cross-module bundle control stays safe
  const safeModRes = scanModules({
    'helper.js': `exports.label = function() { return 'status-ok'; };`,
    'index.js': `
      const h = require('./helper.js');
      const text = h.label().toUpperCase();
    `,
  });
  assert.equal(safeModRes.ok, true, `Expected safe bundle, got: ${JSON.stringify(safeModRes.violations)}`);
  assert.deepEqual(safeModRes.violations, []);
}));
