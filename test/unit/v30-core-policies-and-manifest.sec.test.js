'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
} = require('./v30-core-policies-and-manifest.helpers');
veridgerKind('SEC');

test('TC-V30-02: net-policy blocks SSRF, RFC1918, IMDS, IPv4-mapped IPv6, forbidden headers, and Remote Web loopback', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0017', () => {
  assert.equal(isPublicFqdnHost('api.github.com'), true);
  assert.equal(isPublicFqdnHost('localhost'), false);
  assert.equal(isPublicFqdnHost('127.0.0.1'), false);
  assert.equal(isPublicFqdnHost('*.github.com'), false);
  assert.equal(isPublicFqdnHost('printer.local'), false);
  assert.equal(isPublicFqdnHost('corp.internal'), false);
  assert.equal(isPublicFqdnHost('a'.repeat(250) + '.com'), false);

  // Private / reserved IP classification
  for (const blocked of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.5',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:1',
    'not-an-ip',
  ]) {
    assert.equal(isPrivateOrReservedIp(blocked), true, `Expected ${blocked} to be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

  // Header sanitization strips Cookie, Host, Origin, Referer, sec-fetch-*
  const cleanHeaders = sanitizeNetHeaders({
    Accept: 'application/json',
    Cookie: 'sid=secret',
    Host: 'evil.com',
    Origin: 'https://antigravity.google.com',
    Referer: 'https://antigravity.google.com/chat',
    'Sec-Fetch-Site': 'same-origin',
    'X-Custom': 'ok',
  });
  assert.equal(Object.getPrototypeOf(cleanHeaders), null);
  assert.deepEqual({ ...cleanHeaders }, { Accept: 'application/json', 'X-Custom': 'ok' });

  // Dual-key evaluation: localhost normalizes to 127.0.0.1 with 0 redirects on Desktop
  const loopPlan = evaluateNetRequest(
    'http://localhost:11434/api/tags',
    { method: 'GET' },
    { localLoopback: [11434], allowLoopback: true }
  );
  assert.equal(loopPlan.ok, true);
  assert.equal(loopPlan.channel, 'localLoopback');
  assert.equal(loopPlan.hostname, '127.0.0.1');
  assert.equal(loopPlan.maxRedirects, 0);

  // Named loopback target resolved from profile
  const namedPlan = evaluateNetRequest(
    'http://127.0.0.1:18910/health',
    { method: 'GET' },
    { localLoopback: ['antigravity-sidecar'], namedLoopbackPorts: { 'antigravity-sidecar': 18910 }, allowLoopback: true }
  );
  assert.equal(namedPlan.ok, true);
  assert.equal(namedPlan.port, 18910);

  // Remote Web strictly rejects loopback
  const remoteLoop = evaluateNetRequest(
    'http://127.0.0.1:11434/api/tags',
    { method: 'GET' },
    { localLoopback: [11434], allowLoopback: false }
  );
  assert.equal(remoteLoop.ok, false);
  assert.equal(remoteLoop.reason, 'ERR_NET_LOOPBACK_NOT_SUPPORTED');

  // validateNetPermissions sanity
  const vp = validateNetPermissions({ httpsHosts: ['api.openai.com'] }, { trustLevel: 'restricted' });
  assert.equal(vp.ok, true);
}));
