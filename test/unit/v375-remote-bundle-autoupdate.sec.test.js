'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  createRemoteBridgeServer,
  readRemoteBridgeConfigFile,
  resolveRemoteBundleDescriptor,
  httpRequestRaw,
  makeFakeBundleDir,
} = require('./v375-remote-bundle-autoupdate.helpers');
veridgerKind('SEC');

test('TC-V375-AUTOUPD-02: bridge serves GET/HEAD /bundle/<bundleToken> with token isolation, security headers, origin rules, and mtime version bump', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0068', async () => {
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
}));
