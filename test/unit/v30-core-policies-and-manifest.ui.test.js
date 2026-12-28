'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  ALLOWED_UI_NODE_TYPES,
  validateUiTree,
  evaluateUiCondition,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
} = require('./v30-core-policies-and-manifest.helpers');
veridgerKind('UI');

test('TC-V30-03: ui-schema-validator & service-bus-policy enforce closed primitives, static predicates, default-deny ACL, and proto stripping', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0032', () => {
  assert.equal(ALLOWED_UI_NODE_TYPES.length, 18);

  const validTree = {
    type: 'stack',
    id: 'root',
    children: [
      { type: 'select', id: 'engine', field: 'engine', options: ['google', 'local'] },
      {
        type: 'input',
        id: 'endpoint',
        field: 'endpoint',
        visibleWhen: { field: 'engine', eq: 'local' },
      },
    ],
  };
  assert.equal(validateUiTree(validTree).ok, true);
  assert.equal(evaluateUiCondition({ field: 'engine', eq: 'local' }, { engine: 'local' }), true);
  assert.equal(evaluateUiCondition({ field: 'engine', eq: 'local' }, { engine: 'google' }), false);
  assert.equal(evaluateUiCondition({ field: 'engine', in: ['google', 'deepl'] }, { engine: 'google' }), true);
  assert.equal(evaluateUiCondition({ field: 'enabled', truthy: true }, { enabled: 1 }), true);

  // Unknown HTML/script primitive rejected
  assert.equal(validateUiTree({ type: 'script', text: 'alert(1)' }).ok, false);

  // Service bus policy
  assert.equal(validateServiceName('alpha', 'alpha.translate').ok, true);
  assert.equal(validateServiceName('alpha', 'beta.translate').ok, false);
  assert.equal(validateServiceName('statusbar', 'host.statusbar', { allowWellKnownHostServices: true }).ok, true);

  // Default-deny allowedCallers
  assert.equal(isCallerAllowed('alpha', 'alpha', []), true);
  assert.equal(isCallerAllowed('alpha', 'beta', []), false);
  assert.equal(isCallerAllowed('alpha', 'beta', ['beta']), true);
  assert.equal(isCallerAllowed('alpha', 'gamma', ['*']), true);

  // Proto key stripping & function rejection
  const dirty = JSON.parse('{"ok":true,"__proto__":{"polluted":1},"nested":{"constructor":"bad","safe":42}}');
  const clean = sanitizeBusPayload(dirty);
  assert.equal(clean.ok, true);
  assert.equal(clean.nested.safe, 42);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(clean.nested, 'constructor'), false);
  assert.throws(() => sanitizeBusPayload({ fn: () => {} }), /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/);
}));
