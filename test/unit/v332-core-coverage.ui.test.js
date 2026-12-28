'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  validateUiTree,
} = require('./v332-core-coverage.helpers');
veridgerKind('UI');

test('TC-CORE-01: ui-schema-validator covers all condition combinators, depth/node DoS limits, and prototype guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0049', () => {
  // readStateField boundary & prototype pollution
  assert.equal(readStateField(null, 'a'), undefined);
  assert.equal(readStateField({ a: 1 }, ''), undefined);
  assert.equal(readStateField({ a: { b: 2 } }, 'a.b'), 2);
  assert.equal(readStateField({ a: { b: 2 } }, 'a.missing.c'), undefined);
  assert.equal(readStateField({ a: null }, 'a.b'), undefined);
  assert.equal(readStateField({}, '__proto__.polluted'), undefined);
  assert.equal(readStateField({}, 'constructor.prototype'), undefined);

  // validateUiCondition all valid & invalid paths
  assert.equal(validateUiCondition(null).ok, true);
  assert.equal(validateUiCondition('bad').reason, 'ERR_UI_CONDITION_INVALID');
  assert.equal(validateUiCondition([]).reason, 'ERR_UI_CONDITION_INVALID');
  assert.equal(validateUiCondition({ field: '' }).reason, 'ERR_UI_CONDITION_FIELD_REQUIRED');
  assert.equal(validateUiCondition({ field: 'x' }).reason, 'ERR_UI_CONDITION_SINGLE_OPERATOR_REQUIRED');
  assert.equal(validateUiCondition({ field: 'x', eq: 1, neq: 2 }).reason, 'ERR_UI_CONDITION_SINGLE_OPERATOR_REQUIRED');
  assert.equal(validateUiCondition({ field: 'x', in: 'not-array' }).reason, 'ERR_UI_CONDITION_IN_MUST_BE_ARRAY');
  assert.equal(validateUiCondition({ field: 'x', truthy: 'yes' }).reason, 'ERR_UI_CONDITION_TRUTHY_MUST_BE_BOOLEAN');
  assert.equal(validateUiCondition({ all: [{ field: 'x', eq: 1 }] }).ok, true);
  assert.equal(validateUiCondition({ all: [{ field: '' }] }).ok, false);
  assert.equal(validateUiCondition({ any: [{ field: 'x', neq: 2 }] }).ok, true);
  assert.equal(validateUiCondition({ any: [{ field: 'x', in: 'bad' }] }).ok, false);

  let deepCond = { field: 'x', eq: 1 };
  for (let i = 0; i < 6; i += 1) deepCond = { all: [deepCond] };
  assert.equal(validateUiCondition(deepCond).reason, 'ERR_UI_CONDITION_TOO_DEEP');

  // evaluateUiCondition all branches
  assert.equal(evaluateUiCondition(undefined, {}), true);
  assert.equal(evaluateUiCondition('bad', {}), false);
  assert.equal(evaluateUiCondition(deepCond, { x: 1 }), false);
  assert.equal(evaluateUiCondition({ all: [{ field: 'a', eq: 1 }, { field: 'b', neq: 2 }] }, { a: 1, b: 3 }), true);
  assert.equal(evaluateUiCondition({ all: [{ field: 'a', eq: 1 }, { field: 'b', neq: 2 }] }, { a: 1, b: 2 }), false);
  assert.equal(evaluateUiCondition({ any: [{ field: 'a', in: ['x', 'y'] }, { field: 'b', truthy: true }] }, { a: 'z', b: 1 }), true);
  assert.equal(evaluateUiCondition({ any: [{ field: 'a', in: ['x', 'y'] }, { field: 'b', truthy: true }] }, { a: 'z', b: 0 }), false);
  assert.equal(evaluateUiCondition({ field: 'a' }, { a: 1 }), false);

  // validateUiTree all error paths & limits
  assert.equal(validateUiTree(null).reason, 'ERR_UI_TREE_INVALID');
  assert.equal(validateUiTree([]).reason, 'ERR_UI_TREE_INVALID');
  assert.equal(validateUiTree({ type: 'unknown' }).ok, false);
  assert.equal(validateUiTree({ type: 'text', id: 'bad id!' }).ok, false);
  assert.equal(
    validateUiTree({
      type: 'stack',
      children: [
        null,
        { type: 'text', id: 'dup' },
        { type: 'text', id: 'dup', visibleWhen: { field: '' }, disabledWhen: { field: 'a', truthy: 1 } },
        { type: 'select' },
        { type: 'segmented', options: 'bad' },
        { type: 'list', items: 'bad' },
        { type: 'button', children: [] },
      ],
    }).ok,
    false
  );
  assert.equal(validateUiTree({ type: 'stack', children: 'not-array' }).ok, false);

  // Max tree depth & max nodes DoS bounds
  let deepTree = { type: 'text', text: 'leaf' };
  for (let i = 0; i < 14; i += 1) deepTree = { type: 'stack', children: [deepTree] };
  assert.equal(validateUiTree(deepTree).ok, false);

  const manyChildren = [];
  for (let i = 0; i < 260; i += 1) manyChildren.push({ type: 'text', text: String(i) });
  assert.equal(validateUiTree({ type: 'stack', children: manyChildren }).ok, false);
}));
