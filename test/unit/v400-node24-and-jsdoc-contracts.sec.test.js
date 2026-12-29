'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  http,
  crypto,
  evaluateNetRequest,
  isAllowedRendererUrl,
  createHostOriginResolver,
  createNetFetchBroker,
  buildMv3ExtensionManifest,
  scanUnsafeSinksAst,
  buildDeterministicTarGz,
} = require('./v400-node24-and-jsdoc-contracts.helpers');
veridgerKind('SEC');

test('TC-V400-02: Node 24 modernized APIs preserve exact security, abort, hashing, and analyzer semantics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0113', async () => {
  const badNet = evaluateNetRequest('http://[invalid-url', { method: 'GET' }, { httpsHosts: ['example.com'] });
  assert.equal(badNet.ok, false);
  assert.equal(badNet.reason, 'ERR_NET_INVALID_URL');

  assert.equal(isAllowedRendererUrl('not-a-valid-url'), false);
  assert.equal(
    isAllowedRendererUrl('https://127.0.0.1:8443/app', {
      strictWindowOrigin: true,
      windowOrigin: ':::bad-origin',
    }),
    false
  );
  assert.equal(
    isAllowedRendererUrl('https://127.0.0.1:8443/app', {
      strictWindowOrigin: true,
      windowOrigin: 'https://127.0.0.1',
      devUrlOrigin: ':::bad-dev',
    }),
    false
  );
  const resolver = createHostOriginResolver({ devUrl: ':::invalid-dev-url' });
  assert.equal(resolver.verifyFrameEvent({ sender: { id: 1 }, senderFrame: { url: ':::bad' } }).ok, false);

  assert.throws(
    () => buildMv3ExtensionManifest({ profile: { id: 'test-remote', allowedOrigins: [':::bad-origin'] }, version: '4.0.0' }),
    (err) => err && err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );

  // AbortSignal.any() and duck-typed external signal cancellation in net-fetch-broker
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('late');
      }
    }, 5000).unref();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const broker = createNetFetchBroker({ allowedLoopbackPorts: [port] });
    const pluginBinding = { pluginId: 'v400-test', allowLoopback: true, localLoopback: [port] };

    const nativeCtrl = new AbortController();
    setTimeout(() => nativeCtrl.abort(), 30);
    const nativeRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: nativeCtrl.signal, requestId: 'v400-native-abort' }
    );
    assert.equal(nativeRes.ok, false);
    assert.equal(nativeRes.reason, 'ERR_NET_ABORTED');

    const preAborted = AbortSignal.abort();
    const preRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: preAborted }
    );
    assert.equal(preRes.ok, false);
    assert.equal(preRes.reason, 'ERR_NET_ABORTED');

    let listener = null;
    const mockSignal = {
      aborted: false,
      addEventListener(_ev, fn) {
        listener = fn;
      },
      removeEventListener() {
        listener = null;
      },
    };
    setTimeout(() => {
      mockSignal.aborted = true;
      if (listener) listener();
    }, 30);
    const mockRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: mockSignal, requestId: 'v400-mock-abort' }
    );
    assert.equal(mockRes.ok, false);
    assert.equal(mockRes.reason, 'ERR_NET_ABORTED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const tar1 = buildDeterministicTarGz([
    { name: 'b.txt', content: 'beta' },
    { name: 'a.txt', content: 'alpha' },
  ]);
  const tar2 = buildDeterministicTarGz([
    { name: 'a.txt', content: 'alpha' },
    { name: 'b.txt', content: 'beta' },
  ]);
  assert.equal(crypto.hash('sha256', tar1, 'hex'), crypto.hash('sha256', tar2, 'hex'));

  const sinkCheck = scanUnsafeSinksAst('const a = ["HTML", "inner"]; a.reverse(); el[a.join("")] = x;');
  assert.equal(sinkCheck.ok, false);
}));
