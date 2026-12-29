'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  buildRemote,
  createScopedTrustedTypesGuard,
  validateSafeCssText,
  scopeCssToOwner,
} = require('./v501-boundary-regression.helpers');
veridgerKind('UI');

test('build-remote AST verifier & trusted-types-guard & style-manager: enforce forbidden syntax, Trusted Types sinks, and CSS escaping', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0092', () => {
  // 1. build-remote verifyRemoteBundleAst forbidden constructs
  const importRes = buildRemote.verifyRemoteBundleAst('import foo from "bar";');
  assert.equal(importRes.ok, false);
  assert.ok(importRes.violations.some((v) => /FORBIDDEN_STATIC_IMPORT|PARSE/.test(v)));

  const withRes = buildRemote.verifyRemoteBundleAst('with (obj) { x = 1; }');
  assert.equal(withRes.ok, false);
  assert.ok(withRes.violations.includes('FORBIDDEN_WITH_STATEMENT'));

  const indirectEvalRes = buildRemote.verifyRemoteBundleAst('(0, eval)("1+1");');
  assert.equal(indirectEvalRes.ok, false);
  assert.ok(indirectEvalRes.violations.includes('FORBIDDEN_INDIRECT_EVAL'));

  const timerConcatRes = buildRemote.verifyRemoteBundleAst('const s = "a" + "b"; const o = { "k": 1 }; setTimeout(s, 10);');
  assert.equal(timerConcatRes.ok, false);

  const innerHtmlRes = buildRemote.verifyRemoteBundleAst('el.innerHTML = payload;');
  assert.equal(innerHtmlRes.ok, false);

  assert.throws(
    () => buildRemote.syncRemoteDistInPlace('\\\\server\\share\\remote', { 'a.js': '1' }),
    /ERR_UNSAFE_OUTPUT_PATH/
  );

  // 2. trusted-types-guard: forbids HTML & Script sinks and blocks cross-origin script URLs
  let createdRules = null;
  const mockWin = {
    location: { origin: 'https://app.example.com', href: 'https://app.example.com/main' },
    trustedTypes: {
      createPolicy(_name, rules) {
        createdRules = rules;
        return rules;
      },
    },
  };
  const guard = createScopedTrustedTypesGuard(mockWin, {
    policyName: 'extenra-test-policy',
    allowedOrigin: 'https://app.example.com',
  });
  assert.ok(guard && createdRules);
  assert.throws(() => createdRules.createHTML('<b>bad</b>'), { code: 'ERR_HTML_SINK_FORBIDDEN' });
  assert.throws(() => createdRules.createScript('alert(1)'), { code: 'ERR_DYNAMIC_SCRIPT_SINK_FORBIDDEN' });
  assert.throws(
    () => createdRules.createScriptURL('https://evil.example/a.js'),
    { code: 'ERR_UNTRUSTED_SCRIPT_URL' }
  );
  assert.equal(
    createdRules.createScriptURL('https://app.example.com/ok.js'),
    'https://app.example.com/ok.js'
  );

  // 3. style-manager: trailing CSS escape and quoted attribute escaping
  const trailingEscape = validateSafeCssText('.a { color: red; }\\');
  assert.equal(trailingEscape.ok, false);
  assert.equal(trailingEscape.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const scopedQuoted = scopeCssToOwner('.box { color: blue; }', 'plugin"quoted');
  assert.match(scopedQuoted, /plugin\\"quoted/);
}));
