'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
} = require('../../src/core/node-version-guard');
const { evaluateNetRequest } = require('../../src/core/net-policy');
const { isAllowedRendererUrl, createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { buildMv3ExtensionManifest } = require('../../src/adapters/remote-web/extension-manifest');
const { main: hostCliMain } = require('../../bin/addon-host');
const {
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  runSdkCli,
  scanUnsafeSinksAst,
} = require('../../packages/sdk/bin/ag-addon');
const sdkEntry = require('../../packages/sdk/src/index');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// ============================================================================
// TC-V400-01: Node.js >= 24.0.0 minimum-version policy & fail-fast CLI guards
// ============================================================================
test('TC-V400-01: node-version-guard and host/SDK CLIs enforce Node.js >= 24.0.0 fail-fast', async () => {
  assert.equal(MIN_NODE_MAJOR, 24);
  assert.equal(MIN_NODE_RANGE, '>=24.0.0');
  assert.equal(MIN_SDK_NODE_MAJOR, 24);

  // parseNodeMajor boundaries
  assert.equal(parseNodeMajor('24.0.0'), 24);
  assert.equal(parseNodeMajor('v24.19.0'), 24);
  assert.equal(parseNodeMajor('25.1.0-nightly'), 25);
  assert.equal(parseNodeMajor('22.18.0'), 22);
  assert.equal(parseNodeMajor(''), null);
  assert.equal(parseNodeMajor('invalid'), null);
  assert.equal(parseNodeMajor(null), null);
  assert.equal(parseNodeMajor(24), null);

  // checkNodeVersion boundaries
  for (const okVer of ['24.0.0', 'v24.19.0', '24.22.3', '25.0.0']) {
    const res = checkNodeVersion(okVer);
    assert.equal(res.ok, true, `Expected ${okVer} to pass`);
    assert.equal(res.reason, null);
    assert.equal(res.message, null);
    assert.equal(checkSdkNodeVersion(okVer).ok, true, `SDK guard expected ${okVer} to pass`);
  }
  for (const badVer of ['18.20.0', '20.19.0', '22.18.0', '23.11.0', '', 'not-a-semver', null]) {
    const res = checkNodeVersion(badVer);
    assert.equal(res.ok, false, `Expected ${String(badVer)} to fail`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
    assert.match(res.message, /Node\.js >= 24\.0\.0/);
    assert.throws(
      () => assertSupportedNodeVersion(badVer),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION' && /24\.0\.0/.test(err.message)
    );
    const sdkRes = checkSdkNodeVersion(badVer);
    assert.equal(sdkRes.ok, false);
    assert.match(sdkRes.error, /Node\.js >= 24\.0\.0/);
  }

  // Current active runtime must pass default guard
  assert.equal(assertSupportedNodeVersion().ok, true);

  // Host CLI fail-fast on Node < 24
  await assert.rejects(
    () => hostCliMain(['--help'], { nodeVersion: '22.18.0' }),
    (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
  );

  // SDK CLI fail-fast on Node < 24 and succeeds on Node >= 24
  const sdkBad = runSdkCli(['--help'], { nodeVersion: '20.19.0' });
  assert.equal(sdkBad.ok, false);
  assert.equal(sdkBad.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
  const sdkGood = runSdkCli(['--help'], { nodeVersion: '24.0.0' });
  assert.equal(sdkGood.ok, true);
});

// ============================================================================
// TC-V400-02: Node 24 native APIs (URL.parse, AbortSignal.any, crypto.hash,
//             Set.isSubsetOf, toReversed/toSorted, Object.hasOwn) equivalence
// ============================================================================
test('TC-V400-02: Node 24 modernized APIs preserve exact security, abort, hashing, and analyzer semantics', async () => {
  // 1) URL.parse fail-closed paths across net-policy, host-origin-resolver, extension-manifest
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

  // 2) AbortSignal.any() and duck-typed external signal cancellation in net-fetch-broker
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

    // Native AbortSignal instance -> AbortSignal.any() path
    const nativeCtrl = new AbortController();
    setTimeout(() => nativeCtrl.abort(), 30);
    const nativeRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: nativeCtrl.signal, requestId: 'v400-native-abort' }
    );
    assert.equal(nativeRes.ok, false);
    assert.equal(nativeRes.reason, 'ERR_NET_ABORTED');

    // Already-aborted native AbortSignal fast path
    const preAborted = AbortSignal.abort();
    const preRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: preAborted }
    );
    assert.equal(preRes.ok, false);
    assert.equal(preRes.reason, 'ERR_NET_ABORTED');

    // Duck-typed mock signal backward-compat fallback path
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

  // 3) crypto.hash + toSorted deterministic tar.gz & Set.isSubsetOf/toReversed analyzer parity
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
  const sinkFallback = scanUnsafeSinksAst('const a = ["HTML", "inner"]; a.reverse(); el[a.join("")] = x;', {
    forceFallback: true,
  });
  assert.equal(sinkFallback.ok, false);
});

// ============================================================================
// TC-V400-03: Node 24 policy alignment, JSDoc coverage, and SDK .d.ts 1:1 parity
// ============================================================================
test('TC-V400-03: Node >=24.0.0 metadata, workflows, docs, JSDoc coverage, and SDK index.d.ts stay aligned', () => {
  // Package manifests
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const lockPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const sdkPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'package.json'), 'utf8'));
  assert.equal(rootPkg.engines.node, '>=24.0.0');
  assert.equal(lockPkg.packages[''].engines.node, '>=24.0.0');
  assert.equal(sdkPkg.engines.node, '>=24.0.0');
  assert.equal(sdkPkg.version, rootPkg.version);

  // Workflows & template pinned to Node 24 with 40-char commit SHAs
  for (const rel of [
    '.github/workflows/ci.yml',
    '.github/workflows/sonarqube.yml',
    'packages/sdk/templates/addon-release.yml',
  ]) {
    const yml = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(yml, /node-version:\s*'24'/, `${rel} must pin node-version to '24'`);
    assert.doesNotMatch(yml, /node-version:\s*'(?:18|20|22)'/, `${rel} must not use legacy Node versions`);
  }

  // Primary user docs updated to Node 24 (no stale >=20 prerequisite)
  for (const rel of [
    'README.md',
    'README.ko.md',
    'docs/getting-started.md',
    'docs/getting-started.ko.md',
    'docs/installation-and-operations.md',
    'docs/installation-and-operations.ko.md',
  ]) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(doc, /24\.0\.0/, `${rel} must document Node.js 24.0.0+ requirement`);
    assert.doesNotMatch(doc, /Node\.js\s*`?(?:>=\s*)?20\.0\.0`?/i, `${rel} must not retain stale Node 20 prerequisite`);
  }

  // JSDoc coverage across all src/core, packages/sdk, scripts, bin, and src/cli modules
  const jsdocRequiredDirs = ['src/core', 'packages/sdk/src', 'scripts'];
  for (const dirRel of jsdocRequiredDirs) {
    const absDir = path.join(REPO_ROOT, dirRel);
    for (const name of fs.readdirSync(absDir).filter((f) => f.endsWith('.js'))) {
      const content = fs.readFileSync(path.join(absDir, name), 'utf8');
      assert.match(
        content,
        /@(?:param|returns|typedef)\b/,
        `${dirRel}/${name} must include JSDoc type annotations`
      );
    }
  }
  for (const singleRel of ['bin/addon-host.js', 'src/cli/main.js', 'packages/sdk/bin/ag-addon.js']) {
    const content = fs.readFileSync(path.join(REPO_ROOT, singleRel), 'utf8');
    assert.match(content, /@(?:param|returns|typedef)\b/, `${singleRel} must include JSDoc type annotations`);
  }

  // SDK runtime exports match packages/sdk/index.d.ts declarations 1:1
  const sdkDts = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'index.d.ts'), 'utf8');
  for (const exportedFn of Object.keys(sdkEntry)) {
    assert.match(
      sdkDts,
      new RegExp(`export\\s+(?:declare\\s+)?function\\s+${exportedFn}\\b`),
      `packages/sdk/index.d.ts must declare exported function ${exportedFn}`
    );
  }
});
