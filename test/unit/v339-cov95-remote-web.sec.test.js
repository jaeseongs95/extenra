'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, buildRemoteMod } = require('./v339-cov95-remote-web.helpers');
veridgerKind('SEC');

test('BUILD-REMOTE: URL/connect normalization, AST security verifier, and CLI parser', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0046', () => {
  // normalizeUpdateBaseUrl
  assert.equal(buildRemoteMod.normalizeUpdateBaseUrl(null), null);
  assert.equal(buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/dist///'), 'https://cdn.example.com/dist');
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('not-a-url'), /ERR_INVALID_UPDATE_BASE_URL/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('http://cdn.example.com'), /ERR_UPDATE_BASE_URL_MUST_BE_HTTPS/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://u:p@cdn.example.com'), /ERR_UPDATE_BASE_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/?a=1'), /ERR_UPDATE_BASE_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeUpdateBaseUrl('https://cdn.example.com/#frag'), /ERR_UPDATE_BASE_URL_UNSAFE/);

  // normalizeHostLibUrl
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('not-a-url'), /ERR_INVALID_HOST_LIB_URL/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('http://cdn.example.com/lib.js'), /ERR_HOST_LIB_URL_MUST_BE_HTTPS/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://u:p@cdn.example.com/lib.js'), /ERR_HOST_LIB_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js?x=1'), /ERR_HOST_LIB_URL_UNSAFE/);
  assert.throws(() => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js#bad'), /ERR_HOST_LIB_URL_UNSAFE/);
  const shaA = 'a'.repeat(64);
  assert.equal(
    buildRemoteMod.normalizeHostLibUrl(`https://cdn.example.com/lib.js#sha256=${shaA}`),
    `https://cdn.example.com/lib.js#sha256=${shaA}`
  );

  // normalizeConnectHosts
  assert.deepEqual(buildRemoteMod.normalizeConnectHosts(['', '  ', 'API.Example.com', 'api.example.com']), ['api.example.com']);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['bad host']), /ERR_INVALID_CONNECT_HOST/);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['accounts.google.com']), /ERR_FORBIDDEN_CONNECT_HOST/);
  assert.throws(() => buildRemoteMod.normalizeConnectHosts(['my.local']), /ERR_FORBIDDEN_CONNECT_HOST/);

  // verifyRemoteBundleAst: syntax error & all forbidden patterns
  const parseErr = buildRemoteMod.verifyRemoteBundleAst('function ( {');
  assert.equal(parseErr.ok, false);
  assert.ok(parseErr.violations[0].startsWith('AST_PARSE_ERROR:'));

  const badSnippets = [
    ["import('./x.js');", 'FORBIDDEN_DYNAMIC_IMPORT'],
    ["Function('return 1');", 'FORBIDDEN_FUNCTION_CONSTRUCTOR'],
    ["new window.Function('return 1');", 'FORBIDDEN_NEW_FUNCTION'],
    ["new Worker('w.js');", 'FORBIDDEN_WORKER_CONSTRUCTOR:Worker'],
    ["new window.SharedWorker('sw.js');", 'FORBIDDEN_WORKER_CONSTRUCTOR:SharedWorker'],
    ['el[`innerHTML`] = "x";', 'FORBIDDEN_HTML_SINK:innerHTML'],
    ["Reflect.apply(window.eval, null, ['1']);", 'FORBIDDEN_REFLECT_APPLY_EVAL'],
    ["Reflect.construct(Function, ['1']);", 'FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION'],
    ["document.createElement('script');", 'FORBIDDEN_SCRIPT_ELEMENT_CREATE'],
    ["document.createElementNS('http://www.w3.org/1999/xhtml', 'script');", 'FORBIDDEN_SCRIPT_ELEMENT_CREATE'],
    ['el.setAttribute(`onclick`, "1");', 'FORBIDDEN_INLINE_EVENT_ATTR'],
    ["el.setAttributeNS(null, 'onload', '1');", 'FORBIDDEN_INLINE_EVENT_ATTR'],
    ["trustedTypes.createPolicy('default', {});", 'FORBIDDEN_DEFAULT_TRUSTED_TYPES_POLICY'],
    ["setTimeout('alert(1)', 1);", 'FORBIDDEN_STRING_TIMER:setTimeout'],
    ["window.setInterval(`alert(1)`, 1);", 'FORBIDDEN_STRING_TIMER:setInterval'],
    ["window.eval('1');", 'FORBIDDEN_GLOBAL_CALL:eval'],
    ["window.Function('1');", 'FORBIDDEN_FUNCTION_CONSTRUCTOR'],
    ["require('node:fs');", 'FORBIDDEN_EXTERNAL_REQUIRE:node:fs'],
    ['require(dynVar);', 'FORBIDDEN_DYNAMIC_REQUIRE'],
    ['mod.createRequire();', 'FORBIDDEN_NODE_CAPABILITY:createRequire'],
    ['new DOMParser().parseFromString("a", "text/html");', 'FORBIDDEN_DOM_PARSER_SINK:parseFromString'],
  ];
  for (const [code, expected] of badSnippets) {
    const res = buildRemoteMod.verifyRemoteBundleAst(code);
    assert.equal(res.ok, false, `Expected violation for: ${code}`);
    assert.ok(res.violations.includes(expected), `Expected ${expected} in ${JSON.stringify(res.violations)}`);
  }

  // Safe code covering non-document write, non-eval Reflect.apply, non-worker new, static setAttribute
  // while dynamic setAttribute(attrVar, ...) fails closed for addons and is allowed only for host bundles
  const safeRes = buildRemoteMod.verifyRemoteBundleAst(
    'other.write("x"); Reflect.apply(other.fn, null, []); new Date(); el.setAttribute("data-safe", "1");'
  );
  assert.equal(safeRes.ok, true);
  const dynAttrAddonRes = buildRemoteMod.verifyRemoteBundleAst('el.setAttribute(attrVar, "1");');
  assert.equal(dynAttrAddonRes.ok, false);
  const dynAttrHostRes = buildRemoteMod.verifyRemoteBundleAst('el.setAttribute(attrVar, "1");', { isHostBundle: true });
  assert.equal(dynAttrHostRes.ok, true);

  // buildRemoteRuntimeBundleSource with packedAddons: null & closed shadow mode
  const closedBundle = buildRemoteMod.buildRemoteRuntimeBundleSource({
    packedAddons: null,
    drawerShadowMode: 'closed',
  });
  assert.ok(closedBundle.includes('"closed"'));

  // buildModularAddonUserscriptMetaHeader with minimal manifest fields
  const minMeta = buildRemoteMod.buildModularAddonUserscriptMetaHeader({
    manifest: { schemaVersion: 4, pluginId: 'min-p' },
    hostLibUrl: 'https://cdn.example.com/lib.js',
  });
  assert.ok(minMeta.includes('@version      1.0.0'));
  assert.ok(minMeta.includes('min-p'));

  // parseCliArgs covering every flag
  const parsedArgs = buildRemoteMod.parseCliArgs([
    '--build-addon-userscript',
    '--manifest', 'm.json',
    '--plugin-dir', 'pdir',
    '--host-lib-url', 'https://cdn.example.com/lib.js',
    '--host-lib-sha256', shaA,
    '--host-lib-file', 'lib.js',
    '--allow-unpinned-trusted',
    '--connect', 'api.example.com',
    '--grant-xhr',
    '--namespace', 'https://ns.example.com',
    '--check',
    '--no-addons',
    '--include-settings-snapshots',
    '--include-offline-config-bridge',
    '--allow-untrusted-dev',
    '--update-base-url', 'https://upd.example.com',
    '--out-dir', 'out',
    '--addons-dir', 'ad',
    '--plugins-root', 'pr',
    '--config-json', 'cfg.json',
    '--trust-policy', 'tp.json',
    '--remote-prefs', 'rp.json',
  ]);
  assert.equal(parsedArgs.buildAddonUserscript, true);
  assert.equal(parsedArgs.allowUnpinnedTrusted, true);
  assert.equal(parsedArgs.grantXhr, true);
  assert.equal(parsedArgs.check, true);
  assert.equal(parsedArgs.noAddons, true);
  assert.equal(parsedArgs.includeSettingsSnapshots, true);
  assert.equal(parsedArgs.includeOfflineConfigBridge, true);
  assert.equal(parsedArgs.strictTrustPolicy, false);
  assert.deepEqual(parsedArgs.connectHosts, ['api.example.com']);
  assert.equal(parsedArgs.namespace, 'https://ns.example.com');
}));
