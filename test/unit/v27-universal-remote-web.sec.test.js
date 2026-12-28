'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  encodeQrMatrix,
  renderQrAscii,
  startRemoteLanServer,
  pickLanIpv4Address,
  buildDistRemote,
  makeTmpDir,
  httpRequest,
} = require('./v27-universal-remote-web.helpers');
veridgerKind('SEC');

test('TC-U5: 0-dep ISO/IEC 18004 QR encoder & ephemeral tokenized LAN HTTP server security + --once auto-close', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0009', async () => {
  // 1. QR matrix structure: finder patterns, timing patterns, versions 1..7, ASCII half-blocks
  for (const sample of [
    'http://192.168.0.5:8080/a',
    'http://192.168.1.42:54321/0123456789abcdef0123456789abcdef/',
    'https://example.com/' + 'x'.repeat(130),
  ]) {
    const qr = encodeQrMatrix(sample);
    const expectedSize = 21 + 4 * (qr.version - 1);
    assert.equal(qr.size, expectedSize);
    assert.equal(qr.modules.length, expectedSize);
    // Top-left, top-right, bottom-left finder centers (3x3 solid dark core)
    assert.equal(qr.modules[3][3], 1);
    assert.equal(qr.modules[3][expectedSize - 4], 1);
    assert.equal(qr.modules[expectedSize - 4][3], 1);
    // Timing pattern alternating on row 6 & col 6
    assert.equal(qr.modules[6][8], 1);
    assert.equal(qr.modules[6][9], 0);
    assert.equal(qr.modules[8][6], 1);
    assert.equal(qr.modules[9][6], 0);
    const ascii = renderQrAscii(qr);
    assert.ok(ascii.includes('█') && (ascii.includes('▀') || ascii.includes('▄')));
  }

  // LAN IP picker prefers physical private IPv4 over virtual WSL/Docker interfaces
  const picked = pickLanIpv4Address({
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.22.1.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.0.25' }],
  });
  assert.equal(picked, '192.168.0.25');

  // 2. Ephemeral LAN HTTP server security & --once auto-close
  const tmpDir = makeTmpDir('agy-v27-lan-');
  let srvHandle = null;
  try {
    const built = buildDistRemote({ targetDir: tmpDir, noAddons: true, hostVersion: '2.7.0' });
    assert.equal(built.ok, true);

    let closedReason = null;
    srvHandle = await startRemoteLanServer({
      distDir: tmpDir,
      bindHost: '127.0.0.1',
      advertiseHost: '127.0.0.1',
      port: 0,
      ttlSec: 30,
      once: true,
      onClose: (info) => {
        closedReason = info && info.reason ? info.reason : info;
      },
    });
    assert.match(srvHandle.token, /^[a-f0-9]{32}$/);
    assert.ok(srvHandle.qrAscii.length > 40);
    const baseOrigin = `http://127.0.0.1:${srvHandle.port}`;

    // 405 on POST
    const postRes = await httpRequest(srvHandle.installUrl, 'POST');
    assert.equal(postRes.statusCode, 405);
    assert.equal(postRes.headers['cache-control'], 'no-store');
    assert.equal(postRes.headers['x-content-type-options'], 'nosniff');

    // 404 on wrong token and traversal attempts
    const badTok = await httpRequest(`${baseOrigin}/00000000000000000000000000000000/antigravity-remote.user.js`);
    assert.equal(badTok.statusCode, 404);
    const trav1 = await httpRequest(`${baseOrigin}/${srvHandle.token}/..%2fpackage.json`);
    assert.equal(trav1.statusCode, 404);
    const trav2 = await httpRequest(`${baseOrigin}/${srvHandle.token}/%2e%2e/build-manifest.json`);
    assert.equal(trav2.statusCode, 404);

    // 200 on landing HTML, .meta.js, .lib.js
    const landing = await httpRequest(srvHandle.installUrl);
    assert.equal(landing.statusCode, 200);
    assert.equal(landing.headers['cache-control'], 'no-store');
    assert.equal(landing.headers['referrer-policy'], 'no-referrer');
    assert.ok(landing.body.includes('antigravity-remote.user.js'));

    const metaRes = await httpRequest(srvHandle.metaUrl);
    assert.equal(metaRes.statusCode, 200);
    assert.ok(metaRes.body.includes('// ==UserScript=='));

    const libRes = await httpRequest(srvHandle.hostLibUrl);
    assert.equal(libRes.statusCode, 200);
    assert.equal(libRes.body.includes('// ==UserScript=='), false);

    // 200 on .user.js triggers --once auto-close
    const userRes = await httpRequest(srvHandle.userscriptUrl);
    assert.equal(userRes.statusCode, 200);
    assert.ok(userRes.body.includes('// @inject-into  content'));

    await new Promise((r) => setTimeout(r, 300));
    assert.equal(closedReason, 'once_completed');
  } finally {
    if (srvHandle) await srvHandle.close('test-cleanup');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
