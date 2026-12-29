'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, analyzeSingle } = require('./v600-analyzer-and-remote-ast-boundaries.helpers');
veridgerKind('INT');

test('js-sink-analyzer: slice/splice/with/normalize/replace-callback/TextDecoder/BigInt/URLSearchParams edge boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0011', () => {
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
}));
