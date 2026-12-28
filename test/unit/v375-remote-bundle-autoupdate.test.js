'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  createRemoteBridgeServer,
  rewriteUserscriptForAutoUpdate,
  createHostAdminService,
  httpRequestRaw,
  makeFakeBundleDir,
} = require('./v375-remote-bundle-autoupdate.helpers');
veridgerKind('UNIT');

test('TC-V375-AUTOUPD-01: rewriteUserscriptForAutoUpdate normalizes version epoch, replaces stale URLs, and rejects malformed headers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0185', () => {
  const tok = 'a'.repeat(64);
  const srcWithOld = [
    '// ==UserScript==',
    '// @name         Test Host',
    '// @version      3.7.4.1700000000',
    '// @updateURL    https://stale.example.com/old.meta.js',
    '// @downloadURL  https://stale.example.com/old.user.js',
    '// ==/UserScript==',
    '',
    '(() => 42)();',
  ].join('\r\n');

  const out = rewriteUserscriptForAutoUpdate(srcWithOld, {
    baseUrl: 'https://bridge.example.test///',
    bundleToken: tok,
    userscriptFile: 'app.user.js',
    metaFile: 'app.meta.js',
    buildEpochSec: 1796126800,
  });
  assert.ok(out);
  assert.equal(out.version, '3.7.4.1796126800');
  assert.match(out.metaSource, /^\/\/ ==UserScript==/);
  assert.match(out.metaSource, /@version\s+3\.7\.4\.1796126800/);
  assert.match(out.metaSource, new RegExp(`@updateURL\\s+https://bridge\\.example\\.test/bundle/${tok}/app\\.meta\\.js`));
  assert.match(out.metaSource, new RegExp(`@downloadURL\\s+https://bridge\\.example\\.test/bundle/${tok}/app\\.user\\.js`));
  assert.equal(out.metaSource.includes('stale.example.com'), false);
  assert.equal(out.userscriptSource.endsWith('(() => 42)();'), true);

  // Source without @version injects 1.0.0.<epoch>
  const noVer = '// ==UserScript==\n// @name NoVer\n// ==/UserScript==\nconsole.log(1);';
  const outNoVer = rewriteUserscriptForAutoUpdate(noVer, {
    baseUrl: 'http://127.0.0.1:19384',
    bundleToken: tok,
    userscriptFile: 'app.user.js',
    metaFile: 'app.meta.js',
    buildEpochSec: 12345,
  });
  assert.equal(outNoVer.version, '1.0.0.12345');

  // Invalid inputs fail closed (null)
  assert.equal(rewriteUserscriptForAutoUpdate('console.log(1)', { baseUrl: 'https://x.test', bundleToken: tok, userscriptFile: 'a.user.js', metaFile: 'a.meta.js', buildEpochSec: 1 }), null);
  assert.equal(rewriteUserscriptForAutoUpdate('// ==UserScript==\n// @name x', { baseUrl: 'https://x.test', bundleToken: tok, userscriptFile: 'a.user.js', metaFile: 'a.meta.js', buildEpochSec: 1 }), null);
  assert.equal(rewriteUserscriptForAutoUpdate(noVer, { baseUrl: 'http://evil.example.com', bundleToken: tok, userscriptFile: 'a.user.js', metaFile: 'a.meta.js', buildEpochSec: 1 }), null);
  assert.equal(rewriteUserscriptForAutoUpdate(noVer, { baseUrl: 'https://x.test', bundleToken: 'short', userscriptFile: 'a.user.js', metaFile: 'a.meta.js', buildEpochSec: 1 }), null);
  assert.equal(rewriteUserscriptForAutoUpdate(noVer, { baseUrl: 'https://x.test', bundleToken: tok, userscriptFile: '../evil.user.js', metaFile: 'a.meta.js', buildEpochSec: 1 }), null);
}));

test('TC-V375-AUTOUPD-03: rotateToken revokes previous bundleToken and copyRemoteBundleUpdateUrl enforces fail-closed guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0186', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-rot-'));
  try {
    const remoteDistDir = path.join(tmpDir, 'remote-dist');
    const addonsDir = path.join(tmpDir, 'addons.d');
    fs.mkdirSync(addonsDir, { recursive: true });
    makeFakeBundleDir(remoteDistDir);

    const server = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'remote-bridge.json'),
      remoteDistDir,
      allowedOrigins: ['https://allowed.example.test'],
    });
    await server.configure({ enabled: true, port: 0, publicUrl: '' });

    try {
      const sanitized = server.getStatus({ includeSecrets: false });
      assert.equal(sanitized.bundleToken, undefined);
      assert.equal(sanitized.bundleUpdateUrl, undefined);
      assert.equal(sanitized.hasBundleUpdateUrl, true);
      assert.ok(sanitized.bundleTokenHint);

      const beforeSecrets = server.getStatus({ includeSecrets: true });
      const copied = [];
      const admin = createHostAdminService({
        addonsDir,
        pluginsRootDir: path.join(tmpDir, 'plugins'),
        remoteDistDir,
        remoteBridgeServer: server,
        writeClipboardText: (txt) => copied.push(txt),
      });

      const copyOk = admin.copyRemoteBundleUpdateUrl();
      assert.deepEqual(copyOk, { ok: true, reason: null });
      assert.equal(copied[0], beforeSecrets.bundleUpdateUrl);

      // Rotate revokes old URL immediately and serves new URL
      const rot = server.rotateToken();
      assert.equal(rot.ok, true);
      const afterSecrets = server.getStatus({ includeSecrets: true });
      assert.notEqual(afterSecrets.bundleToken, beforeSecrets.bundleToken);

      const oldRes = await httpRequestRaw(beforeSecrets.bundleMetaUrl);
      assert.equal(oldRes.status, 404);
      const newRes = await httpRequestRaw(afterSecrets.bundleMetaUrl);
      assert.equal(newRes.status, 200);

      // Fail-closed copyRemoteBundleUpdateUrl error paths
      const noBridge = createHostAdminService({ addonsDir, writeClipboardText: () => {} });
      assert.equal(noBridge.copyRemoteBundleUpdateUrl().reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');

      const noClip = createHostAdminService({ addonsDir, remoteBridgeServer: server });
      assert.equal(noClip.copyRemoteBundleUpdateUrl().reason, 'ERR_CLIPBOARD_UNAVAILABLE');

      const throwClip = createHostAdminService({
        addonsDir,
        remoteBridgeServer: server,
        writeClipboardText: () => {
          throw new Error('CLIP_FAIL');
        },
      });
      assert.equal(throwClip.copyRemoteBundleUpdateUrl().reason, 'ERR_CLIPBOARD_WRITE_FAILED');

      const noBundleServer = createRemoteBridgeServer({
        configPath: path.join(tmpDir, 'empty-bridge.json'),
        remoteDistDir: path.join(tmpDir, 'nonexistent-dist'),
      });
      const noBundleAdmin = createHostAdminService({
        addonsDir,
        remoteBridgeServer: noBundleServer,
        writeClipboardText: () => {},
      });
      assert.equal(noBundleAdmin.copyRemoteBundleUpdateUrl().reason, 'ERR_REMOTE_BUNDLE_URL_UNAVAILABLE');
    } finally {
      await server.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
