'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const {
  createRemoteBridgeServer,
  readRemoteBridgeConfigFile,
  resolveRemoteBundleDescriptor,
  rewriteUserscriptForAutoUpdate,
} = require('../../src/runtime/main/remote-bridge-server');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { createTestHost } = require('../../packages/sdk/src');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

function httpRequestRaw(urlStr, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function makeFakeBundleDir(rootDir, { version = '3.7.4', body = 'console.log("REMOTE_BODY_V1");\n' } = {}) {
  fs.mkdirSync(rootDir, { recursive: true });
  const userscriptFile = 'sample-remote.user.js';
  const metaFile = 'sample-remote.meta.js';
  const userscriptPath = path.join(rootDir, userscriptFile);
  const metaPath = path.join(rootDir, metaFile);
  const metaHeader = [
    '// ==UserScript==',
    '// @name         Sample Remote Bundle',
    '// @namespace    https://example.invalid/ns',
    `// @version      ${version}`,
    '// @description  Bundle test fixture',
    '// @match        https://example.invalid/*',
    '// ==/UserScript==',
    '',
  ].join('\n');
  fs.writeFileSync(metaPath, metaHeader, 'utf8');
  fs.writeFileSync(userscriptPath, `${metaHeader}\n${body}`, 'utf8');
  fs.writeFileSync(
    path.join(rootDir, 'build-manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      mode: 'packed',
      buildSha8: 'cafebabe',
      buildSha256: 'cafebabe'.repeat(8),
      userscript: {
        file: userscriptFile,
        metaFile,
      },
      files: {
        [userscriptFile]: '111',
        [metaFile]: '222',
      },
    }),
    'utf8'
  );
  return { userscriptFile, metaFile, userscriptPath, metaPath };
}

function findByAttr(rootEl, attr, val) {
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.getAttribute === 'function' && n.getAttribute(attr) === val) return n;
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return null;
}

test('TC-V375-AUTOUPD-01: rewriteUserscriptForAutoUpdate normalizes version epoch, replaces stale URLs, and rejects malformed headers', () => {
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
});

test('TC-V375-AUTOUPD-02: bridge serves GET/HEAD /bundle/<bundleToken> with token isolation, security headers, origin rules, and mtime version bump', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-autoupd-'));
  try {
    const remoteDistDir = path.join(tmpDir, 'remote-dist');
    const configPath = path.join(tmpDir, 'remote-bridge.json');
    const bundle = makeFakeBundleDir(remoteDistDir, { version: '3.7.4' });
    const t0 = new Date(1796126000 * 1000);
    fs.utimesSync(bundle.userscriptPath, t0, t0);

    // Pre-existing v3.1 config without bundleToken migrates cleanly when server starts
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        bindHost: '127.0.0.1',
        port: 0,
        publicUrl: '',
        token: 'b'.repeat(64),
        allowedOrigins: ['https://allowed.example.test'],
      }),
      'utf8'
    );

    const server = createRemoteBridgeServer({
      configPath,
      remoteDistDir,
      hostVersion: '3.7.5',
      buildSha8: '12345678',
      allowedOrigins: ['https://allowed.example.test'],
    });
    const started = await server.start();
    assert.equal(started.ok, true);

    try {
      const secrets = server.getStatus({ includeSecrets: true });
      assert.equal(secrets.bundleAvailable, true);
      assert.equal(secrets.bundleFileName, bundle.userscriptFile);
      assert.equal(secrets.hasBundleUpdateUrl, true);
      assert.ok(secrets.bundleToken && secrets.bundleToken.length >= 64);
      assert.notEqual(secrets.bundleToken, secrets.token);
      assert.match(secrets.bundleUpdateUrl, new RegExp(`^http://127\\.0\\.0\\.1:${started.port}/bundle/${secrets.bundleToken}/${bundle.userscriptFile}$`));
      assert.match(secrets.bundleMetaUrl, new RegExp(`^http://127\\.0\\.0\\.1:${started.port}/bundle/${secrets.bundleToken}/${bundle.metaFile}$`));

      // Verify bundleToken was persisted across restart
      const persisted = readRemoteBridgeConfigFile(configPath);
      assert.equal(persisted.config.bundleToken, secrets.bundleToken);

      // 1. GET .meta.js & .user.js succeed with strict headers and zero ACAO
      const metaRes = await httpRequestRaw(secrets.bundleMetaUrl);
      assert.equal(metaRes.status, 200);
      assert.equal(metaRes.headers['cache-control'], 'no-store');
      assert.equal(metaRes.headers['x-content-type-options'], 'nosniff');
      assert.equal(metaRes.headers['referrer-policy'], 'no-referrer');
      assert.equal(metaRes.headers['access-control-allow-origin'], undefined);
      assert.match(metaRes.body, /@version\s+3\.7\.4\.1796126000/);
      assert.ok(metaRes.body.includes(secrets.bundleMetaUrl));
      assert.ok(metaRes.body.includes(secrets.bundleUpdateUrl));

      const scriptRes = await httpRequestRaw(secrets.bundleUpdateUrl);
      assert.equal(scriptRes.status, 200);
      assert.match(scriptRes.body, /@version\s+3\.7\.4\.1796126000/);
      assert.ok(scriptRes.body.includes('REMOTE_BODY_V1'));

      // 2. Arbitrary unconfigured extension origins are rejected with 403 (explicit allowlist only)
      const mozOrigin = 'moz-extension://11112222-3333-4444-5555-666677778888';
      const headRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        method: 'HEAD',
        headers: { Origin: mozOrigin },
      });
      assert.equal(headRes.status, 403);
      assert.equal(headRes.body, '');
      assert.equal(headRes.headers['access-control-allow-origin'], undefined);

      // Edge Android Violentmonkey extension:// unconfigured origin also fails closed with 403
      const edgeExtOrigin = 'extension://eeagobfjdenkkddmbclomhibb';
      const optRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        method: 'OPTIONS',
        headers: {
          Origin: edgeExtOrigin,
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'accept, cache-control, pragma',
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      assert.equal(optRes.status, 403);
      assert.equal(optRes.headers['access-control-allow-origin'], undefined);

      const edgeGetRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        headers: { Origin: edgeExtOrigin, Accept: 'text/x-userscript-meta, */*', 'Cache-Control': 'no-cache' },
      });
      assert.equal(edgeGetRes.status, 403);
      assert.equal(edgeGetRes.headers['access-control-allow-origin'], undefined);

      const allowedWebHeadRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        method: 'HEAD',
        headers: { Origin: 'https://allowed.example.test' },
      });
      assert.equal(allowedWebHeadRes.status, 200);
      assert.equal(allowedWebHeadRes.body, '');
      assert.equal(allowedWebHeadRes.headers['access-control-allow-origin'], 'https://allowed.example.test');
      assert.equal(allowedWebHeadRes.headers.vary, 'Origin, Access-Control-Request-Private-Network');

      const allowedWebOptRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://allowed.example.test',
          'Access-Control-Request-Method': 'GET',
          'Access-Control-Request-Headers': 'accept, cache-control, pragma',
          'Access-Control-Request-Private-Network': 'true',
        },
      });
      assert.equal(allowedWebOptRes.status, 204);
      assert.equal(allowedWebOptRes.headers['access-control-allow-origin'], 'https://allowed.example.test');
      assert.equal(allowedWebOptRes.headers['access-control-allow-methods'], 'GET, HEAD, OPTIONS');
      assert.match(allowedWebOptRes.headers['access-control-allow-headers'], /Cache-Control/i);
      assert.equal(allowedWebOptRes.headers['access-control-allow-private-network'], 'true');

      const allowedWebGetRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        headers: { Origin: 'https://allowed.example.test' },
      });
      assert.equal(allowedWebGetRes.status, 200);
      assert.equal(allowedWebGetRes.headers['access-control-allow-origin'], 'https://allowed.example.test');

      // OPTIONS with wrong bundleToken fails closed with 404
      const badOptTokRes = await httpRequestRaw(
        `http://127.0.0.1:${started.port}/bundle/${'f'.repeat(64)}/${bundle.metaFile}`,
        { method: 'OPTIONS', headers: { Origin: 'https://allowed.example.test' } }
      );
      assert.equal(badOptTokRes.status, 404);

      // Disallowed / malformed / null origins rejected with 403 on both OPTIONS and GET
      for (const badOrig of ['null', 'extension://bad origin', 'https://attacker.example.com']) {
        const rejOpt = await httpRequestRaw(secrets.bundleMetaUrl, { method: 'OPTIONS', headers: { Origin: badOrig } });
        assert.equal(rejOpt.status, 403);
      }

      // 3. Rebuilding bundle bumps mtime -> monotonic @version bump automatically
      makeFakeBundleDir(remoteDistDir, { version: '3.7.4', body: 'console.log("REMOTE_BODY_V2");\n' });
      const t1 = new Date(1796126123 * 1000);
      fs.utimesSync(bundle.userscriptPath, t1, t1);
      const updatedMeta = await httpRequestRaw(secrets.bundleMetaUrl);
      assert.equal(updatedMeta.status, 200);
      assert.match(updatedMeta.body, /@version\s+3\.7\.4\.1796126123/);

      // 4. Token isolation: API Bearer token cannot fetch /bundle/; bundleToken cannot call /v1/ping
      const apiTokOnBundle = await httpRequestRaw(
        `http://127.0.0.1:${started.port}/bundle/${secrets.token}/${bundle.metaFile}`
      );
      assert.equal(apiTokOnBundle.status, 404);

      const bundleTokOnApi = await httpRequestRaw(`http://127.0.0.1:${started.port}/v1/ping`, {
        headers: { Authorization: `Bearer ${secrets.bundleToken}` },
      });
      assert.equal(bundleTokOnApi.status, 401);

      // 5. Method/Origin/Filename guards on /bundle/
      const postRes = await httpRequestRaw(secrets.bundleMetaUrl, { method: 'POST' });
      assert.equal(postRes.status, 405);

      const badOriginRes = await httpRequestRaw(secrets.bundleMetaUrl, {
        headers: { Origin: 'https://attacker.example.com' },
      });
      assert.equal(badOriginRes.status, 403);

      const otherFileRes = await httpRequestRaw(
        `http://127.0.0.1:${started.port}/bundle/${secrets.bundleToken}/other-file.user.js`
      );
      assert.equal(otherFileRes.status, 404);
      // 6. Malformed .user.js without header -> 500 ERR_REMOTE_BUNDLE_INVALID
      fs.writeFileSync(bundle.userscriptPath, 'console.log("NO_HEADER");\n', 'utf8');
      const malformedRes = await httpRequestRaw(secrets.bundleMetaUrl);
      assert.equal(malformedRes.status, 500);
      assert.equal(JSON.parse(malformedRes.body).reason, 'ERR_REMOTE_BUNDLE_INVALID');
    } finally {
      await server.dispose();
    }

    // Descriptor security/integrity guard cases
    assert.equal(resolveRemoteBundleDescriptor(null).ok, false);
    assert.equal(resolveRemoteBundleDescriptor(path.join(tmpDir, 'missing')).ok, false);
    const fileInsteadOfDir = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileInsteadOfDir, 'x', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(fileInsteadOfDir).reason, 'ERR_REMOTE_BUNDLE_UNSAFE_DIR');

    const badManDir = path.join(tmpDir, 'bad-manifest-dir');
    fs.mkdirSync(badManDir, { recursive: true });
    fs.writeFileSync(path.join(badManDir, 'build-manifest.json'), '', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(badManDir).reason, 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID');
    fs.writeFileSync(path.join(badManDir, 'build-manifest.json'), '[]', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(badManDir).reason, 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID');
    fs.writeFileSync(
      path.join(badManDir, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: '../escape.user.js', metaFile: 'ok.meta.js' } }),
      'utf8'
    );
    assert.equal(resolveRemoteBundleDescriptor(badManDir).reason, 'ERR_REMOTE_BUNDLE_FILENAME_INVALID');
    fs.writeFileSync(
      path.join(badManDir, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: 'empty.user.js', metaFile: 'empty.meta.js' } }),
      'utf8'
    );
    fs.writeFileSync(path.join(badManDir, 'empty.user.js'), '', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(badManDir).reason, 'ERR_REMOTE_BUNDLE_FILE_INVALID');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V375-AUTOUPD-03: rotateToken revokes previous bundleToken and copyRemoteBundleUpdateUrl enforces fail-closed guards', async () => {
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
});

test('TC-V375-AUTOUPD-04: host-settings-ui renders auto-update URL copy button when available and hides when absent', async () => {
  const copiedCalls = [];
  let hasBundleUpdateUrl = true;

  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.5' });
  const { doc, win } = th;
  if (doc.documentElement) doc.documentElement.lang = 'ko';

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.scrollTop = 0;
    el.scrollLeft = 0;
    return el;
  };

  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const b1 = doc.createElement('button');
  b1.textContent = '계정';
  const b2 = doc.createElement('button');
  b2.textContent = '일반';
  sNav.appendChild(b1);
  sNav.appendChild(b2);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 40, width: 700, height: 600, right: 900, bottom: 640 });
  doc.body.appendChild(sModal);

  const makeState = () => ({
    ok: true,
    host: { version: '3.7.5', buildSha8: '031637eb', profileId: 'antigravity-desktop' },
    summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    hostVersion: '3.7.5',
    buildSha8: '031637eb',
    hostProfileId: 'antigravity-desktop',
    hostLocale: 'ko',
    addons: [],
    remoteBundle: {
      built: hasBundleUpdateUrl,
      needsRebuild: false,
      buildSha8: '031637eb',
      packedCount: 3,
      desktopCount: 3,
      buildCommand: 'addon-host --build-remote',
      serveCommand: 'addon-host --serve-remote',
    },
    remoteBridge: {
      enabled: true,
      running: true,
      bindHost: '127.0.0.1',
      port: 19384,
      listeningPort: 19384,
      publicUrl: 'https://remote.example.com',
      connectUrl: 'https://remote.example.com',
      tokenHint: '112233...4455',
      hasPairingCode: true,
      hasBundleUpdateUrl,
      bundleAvailable: hasBundleUpdateUrl,
      bundleFileName: 'antigravity-remote.user.js',
    },
    updates: {
      host: { status: 'idle' },
      plugins: {},
    },
  });

  const ui = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: () => Promise.resolve(makeState()),
      configureRemoteBridge: () => Promise.resolve({ ok: true, state: makeState() }),
      rotateRemoteBridgeToken: () => Promise.resolve({ ok: true, state: makeState() }),
      copyRemotePairingCode: () => Promise.resolve({ ok: true }),
      copyRemoteBundleUpdateUrl: () => {
        copiedCalls.push(1);
        return Promise.resolve({ ok: true, reason: null });
      },
    },
  });

  try {
    assert.equal(ui.start(), true);
    const navBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(navBtn, 'Addon Manager nav button must be mounted');
    navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const shadow = ui.getClosedShadowRoots()[0];
    assert.ok(shadow);
    const copyBundleBtn = findByAttr(shadow, 'data-ah-bridge-copy-bundle-url', '1');
    assert.ok(copyBundleBtn, 'Expected Copy Auto-Update Install URL button when hasBundleUpdateUrl === true');
    copyBundleBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(copiedCalls.length, 1);

    // Hide button when bundle URL is unavailable
    hasBundleUpdateUrl = false;
    b1.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 10));
    navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const hiddenBtn = findByAttr(ui.getClosedShadowRoots()[0], 'data-ah-bridge-copy-bundle-url', '1');
    assert.equal(hiddenBtn, null, 'Copy Auto-Update URL button must hide when hasBundleUpdateUrl === false');
  } finally {
    ui.dispose();
  }
});
