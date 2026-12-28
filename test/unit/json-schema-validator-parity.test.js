'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv');

const { compileSchemaValidator, deepEqual } = require('../../src/core/json-schema-validator');
const V4_SCHEMA = require('../../schemas/addon-manifest.v4.schema.json');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function validV4Base() {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'parity-v4',
    displayName: 'Parity V4',
    version: '4.0.0',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: {
      net: {
        httpsHosts: ['api.example.com'],
        localLoopback: [8080, 'local-ollama'],
      },
    },
  };
}

test('json-schema-validator: 100% boolean parity with Ajv across AddonManifest.v4 cases', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0005', () => {
  const suites = [
    {
      name: 'v4',
      schema: V4_SCHEMA,
      cases: [
        ['valid baseline with oneOf localLoopback', validV4Base(), true],
        ['missing required displayName', { ...validV4Base(), displayName: undefined }, false],
        ['extra root property', { ...validV4Base(), rogue: true }, false],
        ['wrong schemaVersion const', { ...validV4Base(), schemaVersion: 3 }, false],
        ['invalid pluginId pattern', { ...validV4Base(), pluginId: 'BAD_ID!' }, false],
        ['duplicate capabilities uniqueItems', { ...validV4Base(), capabilities: ['renderer', 'renderer'] }, false],
        ['empty capabilities minItems', { ...validV4Base(), capabilities: [] }, false],
        ['unknown capability enum', { ...validV4Base(), capabilities: ['unknown'] }, false],
        ['loadOrder below minimum', { ...validV4Base(), loadOrder: -1 }, false],
        ['loadOrder above maximum', { ...validV4Base(), loadOrder: 1001 }, false],
        ['loadOrder non-integer float', { ...validV4Base(), loadOrder: 10.5 }, false],
        ['displayName empty minLength', { ...validV4Base(), displayName: '' }, false],
        ['displayName too long maxLength', { ...validV4Base(), displayName: 'a'.repeat(121) }, false],
        ['displayName 120 astral emoji code points', { ...validV4Base(), displayName: '😀'.repeat(120) }, true],
        ['displayName 121 astral emoji code points', { ...validV4Base(), displayName: '😀'.repeat(121) }, false],
        ['nullable entry rendererBundle', { ...validV4Base(), entry: { rendererBundle: null } }, true],
        ['legacy entry rendererScript rejected', { ...validV4Base(), entry: { rendererScript: 'renderer.js' } }, false],
        [
          'invalid rendererBundle format rejected',
          { ...validV4Base(), entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'esm' } } },
          false,
        ],
        ['invalid non-object root', ['not-an-object'], false],
        [
          'valid configBridge + integrity',
          {
            ...validV4Base(),
            integrity: { rendererBundleSha256: 'a'.repeat(64), mainHookBundleSha256: null },
            configBridge: { scopes: [{ scopeId: 'host:prefs', access: 'rw', maxBytes: 4096 }] },
          },
          true,
        ],
        [
          'invalid integrity hash pattern',
          { ...validV4Base(), integrity: { rendererBundleSha256: 'not-hex' } },
          false,
        ],
        [
          'invalid configBridge scope access enum',
          { ...validV4Base(), configBridge: { scopes: [{ scopeId: 'host:prefs', access: 'admin' }] } },
          false,
        ],
        [
          'invalid oneOf localLoopback port out of range',
          { ...validV4Base(), permissions: { net: { localLoopback: [80] } } },
          false,
        ],
        [
          'invalid oneOf localLoopback boolean',
          { ...validV4Base(), permissions: { net: { localLoopback: [true] } } },
          false,
        ],
        [
          'too many surfaces maxItems',
          {
            ...validV4Base(),
            compatibility: { surfaces: ['desktop', 'remote-web', 'desktop', 'remote-web', 'desktop'] },
          },
          false,
        ],
        [
          'valid uiSlots with shadow flag',
          {
            ...validV4Base(),
            uiSlots: [{ slot: 'status-bar', slotId: 'parity.bar', shadow: true }],
          },
          true,
        ],
      ],
    },
  ];

  for (const suite of suites) {
    const ajv = new Ajv({ allErrors: true, strict: true });
    const ajvValidate = ajv.compile(suite.schema);
    const localValidate = compileSchemaValidator(suite.schema);

    for (const [label, sample, expected] of suite.cases) {
      const cleaned = JSON.parse(JSON.stringify(sample));
      const ajvOk = Boolean(ajvValidate(cleaned));
      const localOk = Boolean(localValidate(cleaned));
      assert.equal(ajvOk, expected, `[${suite.name}] Ajv expectation mismatch for ${label}`);
      assert.equal(localOk, ajvOk, `[${suite.name}] Local validator parity mismatch for ${label}`);
      if (localOk) {
        assert.equal(localValidate.errors, null);
      } else {
        assert.ok(Array.isArray(localValidate.errors) && localValidate.errors.length > 0);
      }
    }

    // Raw JS object parity WITHOUT JSON.parse(JSON.stringify(...)) masking explicit `undefined` / null-proto / non-finite values
    const rawJsCases = [
      ['raw undefined required displayName', { ...validV4Base(), displayName: undefined }, false],
      ['raw undefined optional loadOrder', { ...validV4Base(), loadOrder: undefined }, true],
      ['raw undefined unknown key', { ...validV4Base(), rogue: undefined }, false],
      ['raw NaN loadOrder', { ...validV4Base(), loadOrder: Number.NaN }, false],
      ['raw Infinity loadOrder', { ...validV4Base(), loadOrder: Number.POSITIVE_INFINITY }, false],
      ['raw null-prototype valid object', Object.assign(Object.create(null), validV4Base()), true],
    ];
    for (const [label, sample, expected] of rawJsCases) {
      const ajvOk = Boolean(ajvValidate(sample));
      const localOk = Boolean(localValidate(sample));
      assert.equal(localOk, expected, `[${suite.name}] Local raw-JS expectation mismatch for ${label}`);
      assert.equal(localOk, ajvOk, `[${suite.name}] Local vs Ajv raw-JS parity mismatch for ${label}`);
    }
  }
}));

test('json-schema-validator: covers remaining keyword edges, deepEqual, pointer escaping, and invalid schema guard', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0006', () => {
  assert.throws(() => compileSchemaValidator(null), /ERR_INVALID_JSON_SCHEMA/);
  assert.throws(() => compileSchemaValidator('bad'), /ERR_INVALID_JSON_SCHEMA/);

  const schema = {
    type: 'object',
    properties: {
      'a/b~c': { type: 'number', minimum: 1.5, maximum: 5.5 },
      flag: { type: 'boolean' },
      nothing: { type: 'null' },
      weird: { type: 'unknown-type' },
      ambiguous: { oneOf: [{ type: 'number' }, { minimum: 0 }] },
      nestedArr: { type: 'array', maxItems: 2, uniqueItems: true },
    },
    additionalProperties: { type: 'string', minLength: 2 },
  };
  const validate = compileSchemaValidator(schema);

  assert.equal(
    validate({
      'a/b~c': 2.5,
      flag: true,
      nothing: null,
      ambiguous: -5,
      nestedArr: [
        { k: [1, 2] },
        { k: [1, 3] },
      ],
      extraOk: 'hi',
    }),
    true
  );

  // Ambiguous oneOf (matches BOTH branches -> invalid), bad additionalProperties schema, duplicate nested objects, pointer escape, unknown type
  assert.equal(
    validate({
      'a/b~c': 9,
      flag: 'no',
      nothing: 0,
      weird: 'x',
      ambiguous: 10,
      nestedArr: [{ k: [1, 2] }, { k: [1, 2] }, { k: [3] }],
      extraBad: 'x',
    }),
    false
  );
  const paths = validate.errors.map((e) => e.instancePath);
  assert.ok(paths.includes('/a~1b~0c'), 'JSON Pointer escaping for / and ~ must follow RFC 6901');
  assert.ok(paths.includes('/extraBad'), 'Schema-valued additionalProperties must validate unknown keys');
  assert.ok(validate.errors.some((e) => e.keyword === 'oneOf'));
  assert.ok(validate.errors.some((e) => e.keyword === 'uniqueItems'));
  assert.ok(validate.errors.some((e) => e.keyword === 'maxItems'));

  // deepEqual branch coverage
  assert.equal(deepEqual([1, 2], [1, 2]), true);
  assert.equal(deepEqual([1, 2], [1]), false);
  assert.equal(deepEqual([1, 2], [1, 3]), false);
  assert.equal(deepEqual([1], { 0: 1 }), false);
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(deepEqual({ a: 1 }, { b: 1 }), false);
  assert.equal(deepEqual({ a: 1 }, { a: 2 }), false);
  assert.equal(deepEqual(null, {}), false);
  assert.equal(deepEqual(1, 2), false);
}));
