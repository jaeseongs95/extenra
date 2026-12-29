'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
  detectManifestPermissionExpansion,
  normalizeManifest,
  scanUnsafeSinksAst,
} = require('./v384-analyzer-and-fs-hardening.helpers');
veridgerKind('UNIT');

test('TC-V384-FS-01: isUnsafePlatformPath blocks UNC, mixed-slash UNC, device paths, and NUL with zero syscalls', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0201', () => {
  let lstatCalls = 0;
  let mkdirCalls = 0;
  const spyFs = {
    lstatSync() {
      lstatCalls += 1;
      return null;
    },
    mkdirSync() {
      mkdirCalls += 1;
    },
  };

  const badPaths = [
    '',
    '   ',
    null,
    'foo\0bar',
    '\\\\127.0.0.1\\share\\policy.json',
    '//127.0.0.1/share/policy.json',
    '\\/127.0.0.1/invalid-share-w16/trust-policy.json',
    '/\\127.0.0.1\\share\\policy.json',
    '  \\/127.0.0.1/share/policy.json  ',
    '\\\\?\\C:\\temp\\a.json',
    '\\\\.\\pipe\\foo',
    '//?/C:/temp/a.json',
    '//./pipe/foo',
    '\\??\\C:\\temp\\a.json',
  ];

  for (const p of badPaths) {
    assert.equal(isUnsafePlatformPath(p), true, `Expected unsafe path: ${String(p)}`);
    assert.equal(hasUnsafeAncestorDirectory(p, { fsImpl: spyFs }), true);
    if (typeof p === 'string') {
      assert.throws(() => lstatSafeNoFollow(p, spyFs), /ERR_UNSAFE_PLATFORM_PATH/);
    }
    const wRes = writeAtomicUtf8FileSafe(p, '{}', { fsImpl: spyFs, errPrefix: 'ERR_TEST' });
    assert.equal(wRes.ok, false);
  }

  assert.equal(lstatCalls, 0, 'No fs.lstatSync syscall must happen for unsafe paths');
  assert.equal(mkdirCalls, 0, 'No fs.mkdirSync syscall must happen for unsafe paths');

  // Normal paths remain allowed
  assert.equal(isUnsafePlatformPath('/tmp/extenra/trust-policy.json'), false);
  assert.equal(isUnsafePlatformPath('C:\\Users\\demo\\trust-policy.json'), false);
  assert.equal(isUnsafePlatformPath('./trust-policy.json'), false);
}));

test('TC-V384-MANIFEST-01: manifest-normalizer preserves isolation.storageNamespace parity and detects update.channel expansion', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0202', () => {
  const rawBase = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'plug-a',
    displayName: 'Plug A',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    isolation: { storageNamespace: 'shared-ns' },
    update: { github: 'owner/repo', channel: 'stable' },
  };
  const normalizedSame = normalizeManifest(JSON.parse(JSON.stringify(rawBase)));
  assert.equal(normalizedSame.permissions.storage.namespace, 'shared-ns');
  assert.deepEqual(detectManifestPermissionExpansion(rawBase, normalizedSame), { expanded: false, details: [] });

  const prereleaseUpgrade = normalizeManifest({
    ...JSON.parse(JSON.stringify(rawBase)),
    update: { github: 'owner/repo', channel: 'prerelease' },
  });
  const expRes = detectManifestPermissionExpansion(rawBase, prereleaseUpgrade);
  assert.equal(expRes.expanded, true);
  assert.ok(expRes.details.includes('update.channel:prerelease'));
}));

test('TC-V384-SDK-01: unified Acorn AST catches all Hardening obfuscated sinks without false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0203', () => {
  const forbiddenPatternInputs = [
    'setTimeout.bind(null)("alert(1)", 0);',
    'document.createElement.bind(document)("script");',
    'el.setAttribute.bind(el)("onclick", "1");',
    'setTimeout`alert(1)`;',
    'document.createElement`script`;',
    'const { setAttribute: sa } = el;',
    'const { setAttributeNS: sans } = el;',
    'Document.prototype.write.call(document, "<b>x</b>");',
    'Document.prototype.writeln.apply(document, ["<b>x</b>"]);',
    'Reflect.get(globalThis, "eval");',
    'Reflect.set(el, "innerHTML", "<img onerror=1>");',
    'setTimeout.apply(null, [...["alert(1)", 0]]);',
    'Reflect.apply(setTimeout, null, [...["alert(1)", 0]]);',
    'Function.prototype.call.call(setTimeout, null, "alert(1)", 0);',
    'setTimeout?.["call"](null, "alert(1)", 0);',
    'const { ["set" + "Timeout"]: st } = globalThis;',
    'const { ["ev" + "al"]: ev } = globalThis;',
    'Reflect.apply(globalThis["setTimeout"], null, ["alert(1)", 0]);',
    'const { a: { b: { c: { d: { e: { f: { g: { h: { i: { eval: e } } } } } } } } } } = globalThis;',
  ];

  for (const code of forbiddenPatternInputs) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `AST must reject: ${code}`);
  }

  const allowedPatternInputs = [
    'setTimeout.bind(null)(() => console.log("ok"), 0);',
    'document.createElement.bind(document)("div");',
    'el.setAttribute.bind(el)("data-id", "123");',
    'Reflect.get(obj, "displayName");',
    'Reflect.apply(Math.max, null, [...[1, 2, 3]]);',
    'const { a: { b: { c: { d: { e: { f: { g: { h: { i: { label: l } } } } } } } } } } = config;',
  ];

  for (const code of allowedPatternInputs) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, true, `AST false positive: ${code}`);
    assert.deepEqual(astRes.violations, [], `AST violations: ${code}`);
    assert.deepEqual(astRes.diagnostics, [], `AST diagnostics: ${code}`);
    assert.equal(astRes.policyVersion, 1);
  }
}));
