'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
  validateServicePermissions,
  normalizeManifest,
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
  validatePluginId,
  compareSemver,
  resolveConfinedScriptPath,
  validateAddonManifest,
} = require('./v332-core-coverage.helpers');
veridgerKind('SEC');

test('TC-CORE-02: secrets-policy covers UTF-8 sizing, permission bounds, forbidden headers, and injection rejection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0043', () => {
  assert.equal(utf8ByteLength('abc'), 3);
  assert.equal(utf8ByteLength('한글'), 6);
  assert.equal(utf8ByteLength('😀'), 4);

  // Manual fallback branch in utf8ByteLength when TextEncoder/Buffer absent
  const origTE = globalThis.TextEncoder;
  const origBuf = globalThis.Buffer;
  try {
    globalThis.TextEncoder = undefined;
    assert.equal(utf8ByteLength('한글'), 6);
    globalThis.Buffer = undefined;
    assert.equal(utf8ByteLength('aé한😀'), 1 + 2 + 3 + 4);
  } finally {
    globalThis.TextEncoder = origTE;
    globalThis.Buffer = origBuf;
  }

  // validateSecretKey & validateSecretValue
  assert.equal(validateSecretKey(123).reason, 'ERR_SECRETS_INVALID_KEY');
  assert.equal(validateSecretKey('__proto__').reason, 'ERR_SECRETS_INVALID_KEY');
  assert.equal(validateSecretKey('bad key!').reason, 'ERR_SECRETS_INVALID_KEY');
  assert.equal(validateSecretValue(123).reason, 'ERR_SECRETS_INVALID_VALUE');
  assert.equal(validateSecretValue('').reason, 'ERR_SECRETS_EMPTY_VALUE');
  assert.equal(validateSecretValue('abc\0def').reason, 'ERR_SECRETS_INVALID_VALUE');
  assert.equal(validateSecretValue('x'.repeat(100), { maxSingleBytes: 10 }).reason, 'ERR_SECRETS_VALUE_TOO_LARGE');

  // validateSecretsPermissions
  assert.deepEqual(validateSecretsPermissions(null), { ok: true, enabled: false, maxKeys: 0, maxBytes: 0, allowRead: false });
  assert.equal(validateSecretsPermissions([]).reason, 'ERR_INVALID_SECRETS_PERMISSIONS');
  assert.equal(validateSecretsPermissions({}, { trustLevel: 'restricted' }).reason, 'ERR_RESTRICTED_SECRETS_FORBIDDEN');
  const badPerm = validateSecretsPermissions({ maxKeys: 0, maxBytes: 512, allowRead: 'yes' }, { trustLevel: 'trusted' });
  assert.equal(badPerm.ok, false);
  assert.equal(badPerm.errors.length, 3);
  const okPerm = validateSecretsPermissions({ maxKeys: 8, maxBytes: 4096, allowRead: true }, { trustLevel: 'trusted' });
  assert.equal(okPerm.ok, true);
  assert.equal(okPerm.allowRead, true);

  // normalizeSecretHeadersSpec & resolveSecretHeaders
  assert.deepEqual(normalizeSecretHeadersSpec(null), { ok: true, entries: [] });
  assert.equal(normalizeSecretHeadersSpec('bad').reason, 'ERR_NET_INVALID_SECRET_HEADERS');
  const tooMany = {};
  for (let i = 0; i < 9; i += 1) tooMany[`X-Tok-${i}`] = 'k1';
  assert.equal(normalizeSecretHeadersSpec(tooMany).reason, 'ERR_NET_TOO_MANY_SECRET_HEADERS');
  assert.equal(normalizeSecretHeadersSpec({ Cookie: 'k1' }).ok, false);
  assert.equal(normalizeSecretHeadersSpec({ 'Sec-Fetch-Mode': 'k1' }).ok, false);
  assert.equal(normalizeSecretHeadersSpec({ 'X-Addon-Host-Token': 'k1' }).ok, false);
  assert.equal(normalizeSecretHeadersSpec({ '': 'k1' }).ok, false);
  assert.equal(normalizeSecretHeadersSpec({ 'X-Api-Key': 'k1', 'x-api-key': 'k2' }).ok, false);
  assert.equal(normalizeSecretHeadersSpec({ 'X-Api-Key': { secretKey: 'k1', prefix: 'bad\r\n' } }).reason, 'ERR_NET_INVALID_SECRET_HEADER_PREFIX');
  assert.equal(normalizeSecretHeadersSpec({ 'X-Api-Key': { secretKey: 'k1', suffix: 'bad\n' } }).reason, 'ERR_NET_INVALID_SECRET_HEADER_SUFFIX');
  assert.equal(normalizeSecretHeadersSpec({ 'X-Api-Key': 123 }).reason, 'ERR_NET_INVALID_SECRET_HEADERS');
  assert.equal(normalizeSecretHeadersSpec({ 'X-Api-Key': { secretKey: 'bad key!' } }).reason, 'ERR_SECRETS_INVALID_KEY');
  const okSpec = normalizeSecretHeadersSpec({ Authorization: { secretKey: 'k1', prefix: 'Bearer ', suffix: '!' } });
  assert.equal(okSpec.ok, true);

  assert.equal(resolveSecretHeaders(null, null).ok, true);
  assert.equal(resolveSecretHeaders({ Authorization: 'k1' }, null).reason, 'ERR_SECRETS_NOT_DECLARED');
  assert.equal(resolveSecretHeaders({ Authorization: 'k1' }, () => ({ ok: false })).reason, 'ERR_SECRET_NOT_FOUND:k1');
  assert.equal(
    resolveSecretHeaders({ Authorization: 'k1' }, () => ({ ok: true, value: 'bad\r\nval' })).reason,
    'ERR_SECRET_INVALID_HEADER_VALUE'
  );
}));

test('TC-CORE-04: service-bus-policy, manifest-normalizer, net-policy, and manifest-validator edge/security paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0044', () => {
  // service-bus-policy
  assert.equal(validateServiceName('', 'a.b').reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(validateServiceName('p1', 'BAD').reason, 'ERR_INVALID_SERVICE_NAME');
  assert.equal(validateServiceName('p1', 'other.svc').reason, 'ERR_SERVICE_NAMESPACE_MISMATCH');
  assert.equal(validateServiceName('p1', 'host.statusbar', { allowWellKnownHostServices: true }).isWellKnownHostService, true);
  assert.equal(isCallerAllowed('p1', '', ['*']), false);
  assert.equal(isCallerAllowed('p1', 'p1', []), true);
  assert.equal(isCallerAllowed('p1', 'p2', null), false);
  assert.equal(isCallerAllowed('p1', 'p2', ['*']), true);
  assert.equal(isCallerAllowed('p1', 'p2', ['p3']), false);

  assert.equal(sanitizeBusPayload(Infinity), null);
  assert.throws(() => sanitizeBusPayload(() => {}), /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/);
  assert.throws(() => sanitizeBusPayload(Symbol('s')), /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/);
  const circ = {};
  circ.self = circ;
  assert.throws(() => sanitizeBusPayload(circ), /ERR_BUS_PAYLOAD_CIRCULAR/);
  assert.throws(() => sanitizeBusPayload({ nodeType: 1, nodeName: 'DIV' }), /ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN/);
  let deepObj = { v: 1 };
  for (let i = 0; i < 14; i += 1) deepObj = { next: deepObj };
  assert.throws(() => sanitizeBusPayload(deepObj), /ERR_BUS_PAYLOAD_TOO_DEEP/);
  const dt = new Date('2026-01-01T00:00:00Z');
  const cloned = sanitizeBusPayload({ d: dt, arr: [1, undefined], ok: 'yes' });
  assert.equal(cloned.d.toISOString(), dt.toISOString());

  assert.deepEqual(validateServicePermissions('p1', null), { ok: true, provide: [], consume: [] });
  assert.equal(validateServicePermissions('p1', []).reason, 'ERR_INVALID_SERVICE_PERMISSIONS');
  const badSvc = validateServicePermissions('p1', {
    provide: [null, { name: 'p1.s1' }, { name: 'p1.s1' }],
    consume: ['BAD_NAME'],
  });
  assert.equal(badSvc.ok, false);
  assert.equal(badSvc.errors.length, 3);

  // manifest-normalizer
  assert.throws(() => normalizeManifest(null), /ERR_INVALID_MANIFEST_FOR_NORMALIZATION/);
  const normV4 = normalizeManifest({
    schemaVersion: 4,
    pluginId: 'p1',
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: { dom: { documentTransform: true, anchors: ['.x'] }, net: { httpsHosts: ['API.EXAMPLE.COM'], userApprovedHttps: true } },
    integrity: { rendererBundleSha256: 'a'.repeat(64) },
  });
  assert.equal(normV4.permissions.dom.documentTransform, true);
  assert.equal(normV4.integrity.rendererBundleSha256, 'a'.repeat(64));

  // net-policy
  assert.equal(normalizeLoopbackTarget(80), null);
  assert.deepEqual(normalizeLoopbackTarget(8080), { kind: 'port', port: 8080 });
  assert.deepEqual(normalizeLoopbackTarget('local-daemon'), { kind: 'named', name: 'local-daemon' });
  assert.equal(validateNetPermissions(null).ok, true);
  assert.equal(validateNetPermissions([]).reason, 'ERR_INVALID_NET_PERMISSIONS');
  assert.equal(validateNetPermissions({ httpsHosts: 'bad', userApprovedHttps: 'yes', localLoopback: 'bad' }).ok, false);
  assert.equal(validateNetPermissions({ localLoopback: [8080] }, { trustLevel: 'restricted' }).reason, 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN');
  assert.equal(validateNetPermissions({ localLoopback: [80] }, { trustLevel: 'trusted' }).ok, false);
  const sanitizedArr = sanitizeNetHeaders([
    ['X-Custom', 'ok'],
    ['Cookie', 'secret'],
    ['X-Bad', 'val\r\ninject'],
    ['Bad Name!', 'x'],
    'not-pair',
  ]);
  assert.equal(Object.getPrototypeOf(sanitizedArr), null);
  assert.deepEqual({ ...sanitizedArr }, { 'X-Custom': 'ok' });
  assert.equal(evaluateNetRequest('').reason, 'ERR_NET_INVALID_URL');
  assert.equal(evaluateNetRequest('not a url').reason, 'ERR_NET_INVALID_URL');
  assert.equal(evaluateNetRequest('https://user:pass@api.example.com').reason, 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN');
  assert.equal(evaluateNetRequest('https://api.example.com', { method: 'TRACE' }).reason, 'ERR_NET_METHOD_FORBIDDEN:TRACE');
  assert.equal(evaluateNetRequest('ftp://127.0.0.1:8080', {}, { allowLoopback: true }).reason, 'ERR_NET_SCHEME_FORBIDDEN');
  assert.equal(evaluateNetRequest('http://127.0.0.1:80', {}, { allowLoopback: true }).reason, 'ERR_NET_LOOPBACK_PORT_FORBIDDEN');
  assert.equal(evaluateNetRequest('http://api.example.com').reason, 'ERR_NET_HTTPS_REQUIRED');
  assert.equal(evaluateNetRequest('https://api.example.com:8443').reason, 'ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN');
  assert.equal(evaluateNetRequest('https://foo.local', {}, { httpsHosts: ['foo.local'] }).reason, 'ERR_NET_HOST_FORBIDDEN:foo.local');
  assert.equal(evaluateNetRequest('https://api.example.com', {}, { httpsHosts: ['other.example.com'] }).reason, 'ERR_NET_HOST_NOT_ALLOWED:api.example.com');

  // manifest-validator edge branches
  assert.equal(validatePluginId('').ok, false);
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(resolveConfinedScriptPath('', '/tmp/p', { checkExists: false }).reason, 'EMPTY_ENTRY_SCRIPT');
  assert.equal(resolveConfinedScriptPath('dist/a.js', '/tmp/p', { checkExists: true }).reason, 'ERR_FS_PORT_REQUIRED');
  assert.equal(resolveConfinedScriptPath('../escape.js', '/tmp/p', { checkExists: false }).reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');
  assert.equal(validateAddonManifest(null).ok, false);
}));
