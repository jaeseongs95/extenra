'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv');

const { compileSchemaValidator, deepEqual } = require('../../src/core/json-schema-validator');
const V1_SCHEMA = require('../../schemas/addon-manifest.v1.schema.json');
const V2_SCHEMA = require('../../schemas/addon-manifest.v2.schema.json');
const V3_SCHEMA = require('../../schemas/addon-manifest.v3.schema.json');

function validV1Base() {
  return {
    schemaVersion: 1,
    pluginId: 'parity-v1',
    displayName: 'Parity V1',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js' },
    isolation: { noTranslate: true, i18nSelfManaged: true },
  };
}

function validV2Base() {
  return {
    schemaVersion: 2,
    pluginId: 'parity-v2',
    displayName: 'Parity V2',
    version: '2.0.0',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js', mainHookScript: null },
    isolation: { noTranslate: true, i18nSelfManaged: true },
  };
}

function validV3Base() {
  return {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'parity-v3',
    displayName: 'Parity V3',
    version: '3.0.0',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js' },
    permissions: {
      net: {
        httpsHosts: ['api.example.com'],
        localLoopback: [8080, 'local-ollama'],
      },
    },
  };
}

test('json-schema-validator: 100% boolean parity with Ajv across AddonManifest v1, v2, and v3 cases', () => {
  const suites = [
    {
      name: 'v1',
      schema: V1_SCHEMA,
      cases: [
        ['valid baseline', validV1Base(), true],
        ['missing required displayName', { ...validV1Base(), displayName: undefined }, false],
        ['extra root property', { ...validV1Base(), rogue: true }, false],
        ['wrong schemaVersion const', { ...validV1Base(), schemaVersion: 2 }, false],
        ['invalid pluginId pattern', { ...validV1Base(), pluginId: 'BAD_ID!' }, false],
        ['duplicate capabilities uniqueItems', { ...validV1Base(), capabilities: ['renderer', 'renderer'] }, false],
        ['empty capabilities minItems', { ...validV1Base(), capabilities: [] }, false],
        ['unknown capability enum', { ...validV1Base(), capabilities: ['unknown'] }, false],
        ['loadOrder below minimum', { ...validV1Base(), loadOrder: -1 }, false],
        ['loadOrder above maximum', { ...validV1Base(), loadOrder: 1001 }, false],
        ['loadOrder non-integer float', { ...validV1Base(), loadOrder: 10.5 }, false],
        ['displayName empty minLength', { ...validV1Base(), displayName: '' }, false],
        ['displayName too long maxLength', { ...validV1Base(), displayName: 'a'.repeat(121) }, false],
        ['displayName 120 astral emoji code points', { ...validV1Base(), displayName: '😀'.repeat(120) }, true],
        ['displayName 121 astral emoji code points', { ...validV1Base(), displayName: '😀'.repeat(121) }, false],
        ['nullable entry script', { ...validV1Base(), entry: { rendererScript: null } }, true],
        ['invalid non-object root', ['not-an-object'], false],
      ],
    },
    {
      name: 'v2',
      schema: V2_SCHEMA,
      cases: [
        ['valid baseline', validV2Base(), true],
        [
          'valid configBridge + integrity',
          {
            ...validV2Base(),
            integrity: { rendererSha256: 'a'.repeat(64), mainHookBundleSha256: null },
            configBridge: { scopes: [{ scopeId: 'host:prefs', access: 'rw', maxBytes: 4096 }] },
          },
          true,
        ],
        [
          'invalid integrity hash pattern',
          { ...validV2Base(), integrity: { rendererSha256: 'not-hex' } },
          false,
        ],
        [
          'invalid configBridge scope access enum',
          { ...validV2Base(), configBridge: { scopes: [{ scopeId: 'host:prefs', access: 'admin' }] } },
          false,
        ],
      ],
    },
    {
      name: 'v3',
      schema: V3_SCHEMA,
      cases: [
        ['valid baseline with oneOf localLoopback', validV3Base(), true],
        [
          'invalid oneOf localLoopback port out of range',
          { ...validV3Base(), permissions: { net: { localLoopback: [80] } } },
          false,
        ],
        [
          'invalid oneOf localLoopback boolean',
          { ...validV3Base(), permissions: { net: { localLoopback: [true] } } },
          false,
        ],
        [
          'too many surfaces maxItems',
          {
            ...validV3Base(),
            compatibility: { surfaces: ['desktop', 'remote-web', 'desktop', 'remote-web', 'desktop'] },
          },
          false,
        ],
        [
          'valid uiSlots with shadow flag',
          {
            ...validV3Base(),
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
  }
});

test('json-schema-validator: covers remaining keyword edges, deepEqual, pointer escaping, and invalid schema guard', () => {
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
});
