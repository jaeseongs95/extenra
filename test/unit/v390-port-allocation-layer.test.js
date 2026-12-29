'use strict';

/**
 * Extenra v3.9.0 — Host-Owned Loopback Port Allocation Layer & API Suite.
 *
 * Verifies every layer of the port allocation stack:
 * 1. Core policy (`port-allocation-policy.js`, `manifest-validator.js`)
 * 2. Main allocator (`loopback-port-allocator.js`: mutex, busy-port fallback, quotas,
 *    rotate cooldown, deny-list, `fs-safety`, public/private lease file split)
 * 3. `net-fetch-broker.js` (dynamic allocated port routing + lease header injection)
 * 4. `main-hook-runner.js` (`broker.ports` scoped API + auto-release on unload)
 * 5. `init-main.js` IPC handlers, lifecycle reconcile, & dispose
 * 6. `remote-bridge-server.js` authenticated read-only `/v1/net/port-{resolve,list}`
 * 7. Renderer `host-bridge-port.js`, `context-v3.js` (Desktop & Remote Web)
 * 8. Remote Web `remote-host-transport.js` & `remote-host-bridge.js`
 * 9. `@extenra/sdk` `createTestHost` parity
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {
  MIN_ALLOCATABLE_PORT,
  MAX_ALLOCATABLE_PORT,
  DEFAULT_RESERVED_DENY_PORTS,
  PORT_ALLOCATIONS_FILENAME,
  PORT_LEASES_DIRNAME,
  PORT_HEADER_TARGET,
  PORT_HEADER_LEASE_ID,
  PORT_HEADER_LEASE_TOKEN,
  isValidPortNumber,
  isValidPortTargetName,
  isPortDenied,
  authorizePluginPortTarget,
  sanitizePublicLeaseView,
} = require('../../src/core/port-allocation-policy');
const { isReservedSettingsFileName, validateAddonManifest } = require('../../src/core/manifest-validator');
const {
  MAX_EPHEMERAL_PROBE_ATTEMPTS,
  defaultProbeLoopbackPort,
  acquireFreePort,
  createLoopbackPortAllocator,
} = require('../../src/runtime/main/loopback-port-allocator');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { createRemoteBridgeServer, writeRemoteBridgeConfigFileAtomic } = require('../../src/runtime/main/remote-bridge-server');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function listenLoopbackServer(handler) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer(handler);
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ server: srv, port: addr.port });
    });
  });
}

function listenHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handler);
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ server: srv, port: addr.port });
    });
  });
}

function createTrustedLoopbackPluginFixture(rootDir, { pluginId = 'loopback-addon', target = 'antigravity-sidecar' } = {}) {
  const addonsDir = path.join(rootDir, 'addons');
  const pluginsRootDir = path.join(rootDir, 'plugins');
  const dataDir = path.join(rootDir, 'data');
  const pluginDir = path.join(pluginsRootDir, pluginId);
  const rendererBundleRoot = path.join(pluginDir, 'src');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(rendererBundleRoot, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const rendererPath = path.join(rendererBundleRoot, 'index.js');
  const rendererCode = `'use strict'; module.exports = function activate() {};\n`;
  fs.writeFileSync(rendererPath, rendererCode, 'utf8');

  const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId,
    displayName: 'Loopback Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: bundleSpec },
    permissions: {
      net: {
        localLoopback: [target],
      },
    },
  };
  fs.writeFileSync(path.join(addonsDir, `${pluginId}.addon.json`), JSON.stringify(manifest, null, 2), 'utf8');

  const rendererBundleSha256 = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;
  const trustPolicyPath = path.join(dataDir, 'trust-policy.json');
  const policy = {
    schemaVersion: 2,
    approved: {
      [pluginId]: {
        trustLevel: 'trusted',
        rendererMode: 'bundle',
        rendererBundleSha256,
      },
    },
  };
  fs.writeFileSync(trustPolicyPath, JSON.stringify(policy, null, 2), 'utf8');

  const configJsonPath = path.join(dataDir, 'mcp_config.json');
  fs.writeFileSync(configJsonPath, JSON.stringify({ plugins: { [pluginId]: { enabled: true } } }, null, 2), 'utf8');

  return { addonsDir, pluginsRootDir, pluginDir, rendererBundleRoot, dataDir, trustPolicyPath, configJsonPath, rendererPath, manifest, policy };
}

test('TC-V390-POLICY-01: port-allocation-policy & manifest-validator enforce boundaries and strip leaseToken', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0204', () => {
  assert.equal(isValidPortNumber(1024), true);
  assert.equal(isValidPortNumber(65535), true);
  assert.equal(isValidPortNumber(1023), false);
  assert.equal(isValidPortNumber(65536), false);
  assert.equal(isValidPortNumber(18910.5), false);

  assert.equal(isValidPortTargetName('antigravity-sidecar'), true);
  assert.equal(isValidPortTargetName('__proto__'), false);
  assert.equal(isValidPortTargetName('constructor'), false);
  assert.equal(isValidPortTargetName('bad target!'), false);

  for (const denied of DEFAULT_RESERVED_DENY_PORTS) {
    assert.equal(isPortDenied(denied), true);
  }
  assert.equal(isPortDenied(19384), true);
  assert.equal(isPortDenied(42000, [42000]), true);
  assert.equal(isPortDenied(42001, new Set([42001])), true);
  assert.equal(isPortDenied(42002, new Set([42001])), false);

  assert.equal(authorizePluginPortTarget(null, 'antigravity-sidecar').reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal(
    authorizePluginPortTarget({ pluginId: ' ', allowLoopback: true, localLoopback: ['target-a'] }, 'target-a').reason,
    'ERR_PORT_ALLOC_NOT_DECLARED'
  );
  assert.equal(
    authorizePluginPortTarget({ pluginId: 'p1', allowLoopback: false, localLoopback: ['target-a'] }, 'target-a').reason,
    'ERR_PORT_ALLOC_TRUSTED_REQUIRED'
  );
  assert.equal(
    authorizePluginPortTarget({ pluginId: 'p1', allowLoopback: true, localLoopback: ['target-a'] }, 'bad!').reason,
    'ERR_PORT_TARGET_INVALID'
  );
  assert.equal(
    authorizePluginPortTarget({ pluginId: 'p1', allowLoopback: true, localLoopback: ['target-a'] }, 'target-beta').reason,
    'ERR_PORT_TARGET_NOT_DECLARED'
  );

  const pub = sanitizePublicLeaseView({
    pluginId: 'p1',
    target: 'antigravity-sidecar',
    port: 18910,
    leaseId: 'lease-1',
    leaseToken: 'TOP_SECRET_TOKEN',
    preferredPort: 18910,
    fallbackUsed: false,
    allocatedAt: '2026-12-02T00:00:00.000Z',
    hostPid: 1234,
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.origin, 'http://127.0.0.1:18910');
  assert.equal('leaseToken' in pub, false);
  assert.equal(sanitizePublicLeaseView(null).ok, false);

  assert.equal(isReservedSettingsFileName(PORT_ALLOCATIONS_FILENAME), true);
  const mv = validateAddonManifest({
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'test-plugin',
    displayName: 'Test Plugin',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    settingsBridge: { fileName: PORT_ALLOCATIONS_FILENAME },
  });
  assert.equal(mv.ok, false);
}));

test('TC-V390-PROBE-01: acquireFreePort prefers idle preferredPort, falls back when busy or denied, and fails closed when exhausted', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0205', async (t) => {
  const occupied = await listenLoopbackServer();
  t.after(() => occupied.server.close());

  const occupiedCheck = await defaultProbeLoopbackPort(occupied.port);
  assert.equal(occupiedCheck.ok, false);
  const idleCheck = await defaultProbeLoopbackPort(0);
  assert.equal(idleCheck.ok, true);
  assert.equal(isValidPortNumber(idleCheck.port), true);

  // Busy preferredPort -> real OS ephemeral fallback
  const fallback = await acquireFreePort({ preferredPort: occupied.port });
  assert.equal(fallback.ok, true);
  assert.notEqual(fallback.port, occupied.port);
  assert.equal(fallback.fallbackUsed, true);
  assert.equal(fallback.port >= MIN_ALLOCATABLE_PORT && fallback.port <= MAX_ALLOCATABLE_PORT, true);

  // Denied preferredPort -> fallback
  const fromDenied = await acquireFreePort({ preferredPort: 9222 });
  assert.equal(fromDenied.ok, true);
  assert.notEqual(fromDenied.port, 9222);
  assert.equal(fromDenied.fallbackUsed, true);

  // Exhausted probe retries when probePortFn keeps failing or returning denied port
  let probeCalls = 0;
  const exhausted = await acquireFreePort({
    preferredPort: 45123,
    probePortFn: async () => {
      probeCalls += 1;
      return { ok: false, code: 'EADDRINUSE' };
    },
  });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.reason, 'ERR_PORT_ALLOCATION_EXHAUSTED');
  assert.equal(probeCalls, 1 + MAX_EPHEMERAL_PROBE_ATTEMPTS);

  const alwaysDeniedEphemeral = await acquireFreePort({
    probePortFn: async (port) => (port === 0 ? { ok: true, port: 5900 } : { ok: false }),
  });
  assert.equal(alwaysDeniedEphemeral.ok, false);
  assert.equal(alwaysDeniedEphemeral.reason, 'ERR_PORT_ALLOCATION_EXHAUSTED');
}));

test('TC-V390-ALLOC-01: allocator handles busy preferred port, token separation on disk, quotas, rotate cooldown, mutex, reconcile, & dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0206', async (t) => {
  const tmpDir = makeTmp('extenra-v390-alloc-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const occupied = await listenLoopbackServer();
  t.after(() => occupied.server.close());

  let fakeNow = 10000;
  const extraDenied = [44111];
  const allocator = createLoopbackPortAllocator({
    hostDataDir: tmpDir,
    namedLoopbackTargets: {
      'antigravity-sidecar': occupied.port,
      'worker-b': 44111,
      'worker-c': 44112,
    },
    getExtraDeniedPorts: () => extraDenied,
    maxLeasesPerPlugin: 2,
    maxGlobalLeases: 3,
    rotateCooldownMs: 2000,
    nowFn: () => fakeNow,
  });

  const bindingA = {
    pluginId: 'plugin-alpha',
    allowLoopback: true,
    localLoopback: ['antigravity-sidecar', 'worker-b', 'worker-c'],
  };
  const bindingB = {
    pluginId: 'plugin-beta',
    allowLoopback: true,
    localLoopback: ['worker-c'],
  };

  // Concurrent resolve/allocate calls serialize and share the exact same lease
  const [r1, r2] = await Promise.all([
    allocator.allocateForPlugin(bindingA, 'antigravity-sidecar', { includeToken: false }),
    allocator.resolveForPlugin(bindingA, 'antigravity-sidecar', { includeToken: true }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.port, r2.port);
  assert.notEqual(r1.port, occupied.port);
  assert.equal(r1.fallbackUsed, true);
  assert.equal('leaseToken' in r1, false);
  assert.equal(typeof r2.leaseToken, 'string');
  assert.equal(r2.leaseToken.length >= 32, true);

  // Public allocations file has NO leaseToken; private plugin lease file HAS leaseToken
  const publicJson = JSON.parse(fs.readFileSync(path.join(tmpDir, PORT_ALLOCATIONS_FILENAME), 'utf8'));
  const privateJson = JSON.parse(fs.readFileSync(path.join(tmpDir, PORT_LEASES_DIRNAME, 'plugin-alpha.json'), 'utf8'));
  assert.equal(publicJson.allocations['plugin-alpha']['antigravity-sidecar'].port, r1.port);
  assert.equal('leaseToken' in publicJson.allocations['plugin-alpha']['antigravity-sidecar'], false);
  assert.equal(privateJson.targets['antigravity-sidecar'].leaseToken, r2.leaseToken);

  // peekForPlugin & listForPlugin
  const peeked = allocator.peekForPlugin(bindingA, 'antigravity-sidecar');
  assert.equal(peeked.ok, true);
  assert.equal(peeked.port, r1.port);
  assert.equal('leaseToken' in peeked, false);
  assert.equal(allocator.peekForPlugin(bindingA, 'bad!').reason, 'ERR_PORT_TARGET_INVALID');
  assert.equal(allocator.peekForPlugin(bindingA, 'worker-b').reason, 'ERR_PORT_NOT_ALLOCATED');

  const listedA = await allocator.listForPlugin(bindingA, { includeToken: true });
  assert.equal(listedA.ok, true);
  assert.equal(listedA.ports[0].target, 'antigravity-sidecar');
  assert.equal(listedA.ports[0].leaseToken, r2.leaseToken);
  assert.equal(allocator.listForPlugin(null).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal(allocator.listForPlugin({ pluginId: 'x', allowLoopback: false }).reason, 'ERR_PORT_ALLOC_TRUSTED_REQUIRED');
  assert.deepEqual(allocator.getNamedTargetPortMapForPlugin(null), {});
  assert.equal(allocator.resolveLeaseForPort(null, 18910), null);
  assert.equal((await allocator.releaseForPlugin(null, 'worker-b')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  // Denied extra port on worker-b triggers fallback away from 44111
  const wb = await allocator.allocateForPlugin(bindingA, 'worker-b');
  assert.equal(wb.ok, true);
  assert.notEqual(wb.port, 44111);

  // Per-plugin quota (2) blocks 3rd target for plugin-alpha
  const wcOverQuota = await allocator.allocateForPlugin(bindingA, 'worker-c');
  assert.equal(wcOverQuota.ok, false);
  assert.equal(wcOverQuota.reason, 'ERR_PORT_PLUGIN_QUOTA_EXCEEDED');

  // Force rotate sets timestamp; immediate second rotate -> ERR_PORT_ROTATE_RATE_LIMITED; after cooldown -> rotates
  const rotFirst = await allocator.allocateForPlugin(bindingA, 'antigravity-sidecar', { forceRotate: true });
  assert.equal(rotFirst.ok, true);
  const rotEarly = await allocator.allocateForPlugin(bindingA, 'antigravity-sidecar', { forceRotate: true });
  assert.equal(rotEarly.ok, false);
  assert.equal(rotEarly.reason, 'ERR_PORT_ROTATE_RATE_LIMITED');
  fakeNow += 2500;
  const rotAfter = await allocator.allocateForPlugin(bindingA, 'antigravity-sidecar', { forceRotate: true });
  assert.equal(rotAfter.ok, true);

  // Global quota (3): plugin-beta takes slot #3, plugin-gamma exceeds global quota
  const b1 = await allocator.allocateForPlugin(bindingB, 'worker-c');
  assert.equal(b1.ok, true);
  const g1 = await allocator.allocateForPlugin(
    { pluginId: 'plugin-gamma', allowLoopback: true, localLoopback: ['worker-c'] },
    'worker-c'
  );
  assert.equal(g1.ok, false);
  assert.equal(g1.reason, 'ERR_PORT_GLOBAL_QUOTA_EXCEEDED');

  // getNamedTargetPortMapForPlugin & resolveLeaseForPort
  const mapA = allocator.getNamedTargetPortMapForPlugin(bindingA);
  assert.equal(mapA['antigravity-sidecar'], rotAfter.port);
  const resolvedLease = allocator.resolveLeaseForPort(bindingA, rotAfter.port);
  assert.equal(resolvedLease.target, 'antigravity-sidecar');
  assert.equal(typeof resolvedLease.leaseToken, 'string');
  assert.equal(allocator.resolveLeaseForPort(bindingA, 59999), null);

  // reconcileActiveAddons prunes removed plugin & keeps active trusted plugins (verified on disk)
  const betaPluginDir = path.join(tmpDir, 'plugins', 'plugin-beta');
  const betaBundleRoot = path.join(betaPluginDir, 'src');
  fs.mkdirSync(betaBundleRoot, { recursive: true });
  const betaScriptPath = path.join(betaBundleRoot, 'index.js');
  const betaScriptSrc = 'module.exports = function activate() {};\n';
  fs.writeFileSync(betaScriptPath, betaScriptSrc, 'utf8');
  const betaBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
  const betaBundleSha = snapshotRendererBundleInMemory(betaPluginDir, betaBundleSpec).bundleSha256;
  const rec = await allocator.reconcileActiveAddons(
    [
      {
        pluginId: 'plugin-beta',
        resolvedEntries: { pluginRootDir: betaPluginDir, rendererBundleRoot: betaBundleRoot },
        manifest: {
          schemaVersion: 4,
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererBundle: betaBundleSpec },
          permissions: { net: { localLoopback: ['worker-c'] } },
        },
      },
      {
        pluginId: 'restricted-ignored',
        manifest: {
          schemaVersion: 4,
          trustLevel: 'restricted',
          permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
        },
      },
    ],
    {
      schemaVersion: 2,
      approved: {
        'plugin-beta': { trustLevel: 'trusted', rendererMode: 'bundle', rendererBundleSha256: betaBundleSha },
      },
    },
    { strictTrustPolicy: true }
  );
  assert.equal(rec.ok, true);
  assert.equal(rec.leaseCount, 1);
  assert.equal(fs.existsSync(path.join(tmpDir, PORT_LEASES_DIRNAME, 'plugin-alpha.json')), false);
  assert.equal(fs.existsSync(path.join(tmpDir, PORT_LEASES_DIRNAME, 'plugin-beta.json')), true);

  // Release & dispose clear disk state
  const rel = await allocator.releaseForPlugin(bindingB, 'worker-c');
  assert.equal(rel.ok, true);
  assert.equal(rel.released, true);
  await allocator.dispose();
  assert.equal(fs.existsSync(path.join(tmpDir, PORT_LEASES_DIRNAME, 'plugin-beta.json')), false);
  const afterDispose = await allocator.resolveForPlugin(bindingB, 'worker-c');
  assert.equal(afterDispose.ok, false);
  assert.equal(afterDispose.reason, 'ERR_PORT_ALLOCATOR_DISPOSED');
}));

test('TC-V390-ALLOC-FS: allocator refuses junction/symlinked port-leases directory via fs-safety & rolls back memory', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0207', async (t) => {
  const tmpDir = makeTmp('extenra-v390-junc-');
  const outsideDir = makeTmp('extenra-v390-out-');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const leasesLink = path.join(tmpDir, PORT_LEASES_DIRNAME);
  fs.symlinkSync(outsideDir, leasesLink, LINK_DIR_TYPE);

  const allocator = createLoopbackPortAllocator({
    hostDataDir: tmpDir,
    namedLoopbackTargets: { 'antigravity-sidecar': 46123 },
  });
  const juncBinding = { pluginId: 'junc-plugin', allowLoopback: true, localLoopback: ['antigravity-sidecar'] };
  const res = await allocator.allocateForPlugin(juncBinding, 'antigravity-sidecar');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_PORT_LEASE_NON_REGULAR_OR_SYMLINK');
  assert.equal(allocator.peekForPlugin(juncBinding, 'antigravity-sidecar').ok, false);
  assert.deepEqual(fs.readdirSync(outsideDir), []);
  await allocator.dispose();
}));

test('TC-V390-BROKER-01: netFetchBroker routes via allocated fallback port and injects host-owned lease headers while stripping spoofed headers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0208', async (t) => {
  let receivedHeaders = null;
  const sidecarSrv = await listenHttpServer((req, res) => {
    receivedHeaders = req.headers;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ alive: true }));
  });
  t.after(() => sidecarSrv.server.close());

  const tmpDir = makeTmp('extenra-v390-broker-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const allocator = createLoopbackPortAllocator({
    hostDataDir: tmpDir,
    namedLoopbackTargets: { 'antigravity-sidecar': 18910 },
    // Simulate hardcoded 18910 busy and OS selecting our live sidecarSrv.port
    probePortFn: async (port) => {
      if (port === 18910) return { ok: false, code: 'EADDRINUSE' };
      return { ok: true, port: port === 0 ? sidecarSrv.port : port };
    },
  });
  t.after(async () => {
    await allocator.dispose();
  });

  const binding = {
    pluginId: 'antigravity-statusbar',
    allowLoopback: true,
    localLoopback: ['antigravity-sidecar'],
    httpsHosts: [],
  };
  const lease = await allocator.allocateForPlugin(binding, 'antigravity-sidecar', { includeToken: true });
  assert.equal(lease.ok, true);
  assert.equal(lease.port, sidecarSrv.port);

  const broker = createNetFetchBroker({
    namedLoopbackTargets: { 'antigravity-sidecar': 18910 },
    resolveNamedLoopbackTargets: (b) => allocator.getNamedTargetPortMapForPlugin(b),
    resolveLoopbackLeaseHeaders: (b, port) => {
      const match = allocator.resolveLeaseForPort(b, port);
      if (!match) return null;
      return {
        [PORT_HEADER_TARGET]: match.target,
        [PORT_HEADER_LEASE_ID]: match.leaseId,
        [PORT_HEADER_LEASE_TOKEN]: match.leaseToken,
      };
    },
  });

  // Old stale port 18910 is denied once allocator moved 'antigravity-sidecar' to sidecarSrv.port
  const blockedStale = await broker.fetchForPlugin(binding, 'http://127.0.0.1:18910/health');
  assert.equal(blockedStale.ok, false);
  assert.equal(blockedStale.reason, 'ERR_NET_LOOPBACK_PORT_NOT_ALLOWED:18910');

  // Allocated fallback port works + host injects real lease headers & strips spoofed X-Addon-Host-* headers
  const okRes = await broker.fetchForPlugin(binding, `${lease.origin}/health`, {
    headers: {
      'X-Addon-Host-Lease-Token': 'SPOOFED_TOKEN',
      'X-Addon-Host-Plugin': 'evil-plugin',
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.status, 200);
  assert.equal(receivedHeaders['x-addon-host-broker'], '1');
  assert.equal(receivedHeaders['x-addon-host-plugin'], 'antigravity-statusbar');
  assert.equal(receivedHeaders['x-addon-host-port-target'], 'antigravity-sidecar');
  assert.equal(receivedHeaders['x-addon-host-lease-id'], lease.leaseId);
  assert.equal(receivedHeaders['x-addon-host-lease-token'], lease.leaseToken);
}));

test('TC-V390-MAINHOOK-01: main-hook-runner exposes scoped broker.ports (with token) and auto-releases leases on unload', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0209', async (t) => {
  const tmpDir = makeTmp('extenra-v390-hook-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const pluginsRootDir = path.join(tmpDir, 'plugins');
  const pluginDir = path.join(pluginsRootDir, 'hook-plugin');
  fs.mkdirSync(pluginDir, { recursive: true });
  const mainPath = path.join(pluginDir, 'main.js');
  const mainCode = `
    'use strict';
    async function onMainReady(broker) {
      const allocatedLease = await broker.ports.allocate('antigravity-sidecar');
      const resolvedLease = await broker.ports.resolve('antigravity-sidecar');
      const listed = await broker.ports.list();
      const allocatedB = await broker.ports.allocate('worker-two');
      const releasedB = await broker.ports.release('worker-two');
      globalThis.__v390HookTestResult = { allocatedLease, resolvedLease, listed, allocatedB, releasedB };
      return () => {};
    }
    module.exports = { onMainReady };
  `;
  fs.writeFileSync(mainPath, mainCode, 'utf8');

  const dataDir = path.join(tmpDir, 'data');
  const allocator = createLoopbackPortAllocator({
    hostDataDir: dataDir,
    namedLoopbackTargets: { 'antigravity-sidecar': 47120, 'worker-two': 47121 },
  });
  t.after(async () => {
    delete globalThis.__v390HookTestResult;
    await allocator.dispose();
  });

  const runner = createMainHookRunner({
    pluginsRootDir,
    strictTrustPolicy: false,
    portAllocator: allocator,
  });

  const addon = {
    pluginId: 'hook-plugin',
    resolvedEntries: { mainHookScript: mainPath },
    manifest: {
      pluginId: 'hook-plugin',
      trustLevel: 'trusted',
      permissions: { net: { localLoopback: ['antigravity-sidecar', 'worker-two'] } },
    },
  };
  await runner.reconcile([addon], {});
  const res = globalThis.__v390HookTestResult;
  assert.equal(res.allocatedLease.ok, true);
  assert.equal(typeof res.allocatedLease.leaseToken, 'string');
  assert.equal(res.resolvedLease.port, res.allocatedLease.port);
  assert.equal(res.listed.ok, true);
  assert.equal(res.allocatedB.ok, true);
  assert.equal(res.releasedB.ok, true);
  assert.equal(res.releasedB.released, true);
  assert.equal(allocator.getStatus().leaseCount, 1);

  await runner.disposeAll();
  assert.equal(allocator.getStatus().leaseCount, 0);
}));

test('TC-V390-INITMAIN-IPC-01: init-main wires portAllocator, IPC port channels without leaking leaseToken, reconcile, and dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0210', async (t) => {
  const rootDir = makeTmp('extenra-v390-init-');
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const fixture = createTrustedLoopbackPluginFixture(rootDir);
  const ipcHandlers = new Map();
  let whenReadyPromise = null;
  let willQuitFn = null;

  const mockElectron = {
    app: {
      on(evName, fn) {
        if (evName === 'will-quit') willQuitFn = fn;
      },
      whenReady() {
        whenReadyPromise = Promise.resolve();
        return whenReadyPromise;
      },
    },
    ipcMain: {
      handle(channel, handler) {
        ipcHandlers.set(channel, handler);
      },
    },
    session: {
      defaultSession: {
        setPreloads() {},
      },
    },
    BrowserWindow: { getAllWindows: () => [] },
    webContents: { getAllWebContents: () => [] },
  };

  const controller = createHostRuntimeController(
    {
      hostVersion: '3.9.0',
      buildSha8: 'testsha8',
      addonsDir: fixture.addonsDir,
      pluginsRootDir: fixture.pluginsRootDir,
      settingsDataDir: fixture.dataDir,
      trustPolicyPath: fixture.trustPolicyPath,
      configJsonPath: fixture.configJsonPath,
      strictTrustPolicy: true,
      profile: {
        id: 'antigravity',
        namedLoopbackTargets: { 'antigravity-sidecar': 48110 },
      },
    },
    { electron: mockElectron }
  );

  controller.start();
  await whenReadyPromise;
  await controller.reconcileMainHooks();

  // Verify reconcile pre-allocated declared target on disk & controller status
  const status = controller.getPortAllocatorStatus();
  assert.equal(status.leaseCount, 1);
  assert.equal(fs.existsSync(path.join(fixture.dataDir, PORT_ALLOCATIONS_FILENAME)), true);

  const sender = { id: 77, getURL: () => 'https://app.example/index.html', executeJavaScript: async () => ({ ok: true }) };
  const unverifiedResolve = await ipcHandlers.get(IPC_CHANNELS.NET_PORT_RESOLVE)(
    { sender },
    { docGenId: 99, pluginId: 'loopback-addon', target: 'antigravity-sidecar' }
  );
  assert.equal(unverifiedResolve.ok, false);

  const resolveH = ipcHandlers.get(IPC_CHANNELS.NET_PORT_RESOLVE);
  const allocateH = ipcHandlers.get(IPC_CHANNELS.NET_PORT_ALLOCATE);
  const listH = ipcHandlers.get(IPC_CHANNELS.NET_PORT_LIST);
  const releaseH = ipcHandlers.get(IPC_CHANNELS.NET_PORT_RELEASE);
  assert.equal(typeof resolveH, 'function');
  assert.equal(typeof allocateH, 'function');
  assert.equal(typeof releaseH, 'function');
  assert.equal(typeof listH, 'function');

  // Verify fail-closed shapes across all 4 port IPC channels
  const badRes = await resolveH({ sender }, { docGenId: 999, pluginId: 'loopback-addon', target: 'antigravity-sidecar' });
  assert.equal(badRes.ok, false);
  const badAlloc = await allocateH({ sender }, null);
  assert.equal(badAlloc.ok, false);
  const badList = await listH({ sender }, null);
  assert.equal(badList.ok, false);
  assert.deepEqual(badList.ports, []);
  const badRel = await releaseH({ sender }, null);
  assert.equal(badRel.ok, false);
  assert.equal(badRel.released, false);

  if (willQuitFn) willQuitFn();
  await controller.dispose();
  assert.equal(controller.getPortAllocatorStatus().leaseCount, 0);
}));

test('TC-V390-REMOTE-01: remote-bridge-server, remote-host-transport, and remote-host-bridge expose read-only port APIs without leaseToken', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0211', async (t) => {
  const rootDir = makeTmp('extenra-v390-remote-');
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const fixture = createTrustedLoopbackPluginFixture(rootDir);
  const configPath = path.join(fixture.dataDir, 'remote-bridge.json');
  const token = 'a'.repeat(48);
  writeRemoteBridgeConfigFileAtomic(configPath, {
    enabled: true,
    bindHost: '127.0.0.1',
    port: 0,
    token,
    allowedOrigins: ['https://remote.example'],
  });

  const allocator = createLoopbackPortAllocator({
    hostDataDir: fixture.dataDir,
    namedLoopbackTargets: { 'antigravity-sidecar': 48220 },
  });
  const lease = await allocator.allocateForPlugin(
    { pluginId: 'loopback-addon', allowLoopback: true, localLoopback: ['antigravity-sidecar'] },
    'antigravity-sidecar',
    { includeToken: true }
  );
  assert.equal(lease.ok, true);

  const bridgeSrv = createRemoteBridgeServer({
    configPath,
    hostVersion: '3.9.0',
    strictTrustPolicy: true,
    planCurrentAddons: () => ({
      active: [
        {
          pluginId: 'loopback-addon',
          manifest: fixture.manifest,
          resolvedEntries: { pluginRootDir: fixture.pluginDir, rendererBundleRoot: fixture.rendererBundleRoot },
        },
      ],
    }),
    readCurrentPolicy: () => fixture.policy,
    portAllocator: allocator,
  });
  const started = await bridgeSrv.start();
  assert.equal(started.ok, true);
  t.after(async () => {
    await bridgeSrv.dispose();
    await allocator.dispose();
  });

  const baseUrl = `http://127.0.0.1:${started.port}`;
  const transport = createRemoteHostTransport({ baseUrl, token });
  const conn = await transport.connect({ baseUrl, token });
  assert.equal(conn.ok, true);

  const resolved = await transport.resolveNetPort('loopback-addon', 'antigravity-sidecar');
  assert.equal(resolved.ok, true);
  assert.equal(resolved.port, lease.port);
  assert.equal('leaseToken' in resolved, false);

  const listed = await transport.listNetPorts('loopback-addon');
  assert.equal(listed.ok, true);
  assert.equal(listed.ports[0].port, lease.port);
  assert.equal('leaseToken' in listed.ports[0], false);

  // Invalid target -> 400 ERR_PORT_TARGET_INVALID
  const emptyTarget = await transport.resolveNetPort('loopback-addon', '');
  assert.equal(emptyTarget.ok, false);

  const remoteBridge = createRemoteHostBridge({
    doc: null,
    win: null,
    remoteTransport: transport,
  });
  remoteBridge.bindNetPlugin('loopback-addon', { localLoopback: ['antigravity-sidecar'] });

  const brResolve = await remoteBridge.port.resolveNetPort('loopback-addon', 'antigravity-sidecar');
  assert.equal(brResolve.ok, true);
  assert.equal(brResolve.port, lease.port);
  const brList = await remoteBridge.port.listNetPorts('loopback-addon');
  assert.equal(brList.ok, true);

  // Unknown target rejected locally on remote bridge
  const badTarget = await remoteBridge.port.resolveNetPort('loopback-addon', 'undeclared-target');
  assert.equal(badTarget.ok, false);
  assert.equal(badTarget.reason, 'ERR_PORT_TARGET_NOT_DECLARED');

  // Verify offline remote transport returns ERR_REMOTE_HOST_NOT_CONNECTED
  transport.disconnect();
  const offlineRes = await remoteBridge.port.resolveNetPort('loopback-addon', 'antigravity-sidecar');
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
  const offlineList = await remoteBridge.port.listNetPorts('loopback-addon');
  assert.equal(offlineList.ok, false);
  assert.equal(offlineList.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
}));

test('TC-V390-RENDERER-SDK-01: host-bridge-port, context-v3, and @extenra/sdk test-host enforce Desktop vs Remote Web port API', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0212', async () => {
  // 1. Desktop test-host
  const desktopHost = createTestHost({
    surface: 'desktop',
    hostVersion: '3.9.0',
    initialPortAllocations: {
      'sb-addon': { 'antigravity-sidecar': 49201 },
    },
  });
  const desktopCtx = await desktopHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'sb-addon',
    displayName: 'Statusbar',
    version: '1.0.0',
    trustLevel: 'trusted',
    permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
  });

  const dResolve = await desktopCtx.net.resolvePort('antigravity-sidecar');
  assert.equal(dResolve.ok, true);
  assert.equal(dResolve.port, 49201);
  const dList = await desktopCtx.net.listPorts();
  assert.equal(dList.ok, true);
  assert.equal(dList.ports[0].port, 49201);
  const dRot = await desktopCtx.net.allocatePort('antigravity-sidecar', { forceRotate: true });
  assert.equal(dRot.ok, true);
  assert.notEqual(dRot.port, 49201);
  assert.equal((await desktopCtx.net.allocatePort('   ')).reason, 'ERR_PORT_TARGET_INVALID');
  assert.equal((await desktopCtx.net.releasePort('   ')).reason, 'ERR_PORT_TARGET_INVALID');
  const dRel = await desktopCtx.net.releasePort('antigravity-sidecar');
  assert.equal(dRel.ok, true);
  assert.equal(dRel.released, true);

  // 2. Remote Web test-host (connected -> read-only resolve/list, mutations fail closed)
  const remoteHost = createTestHost({
    surface: 'remote-web',
    remoteBridgeConnected: true,
    hostVersion: '3.9.0',
    initialPortAllocations: {
      'sb-addon': { 'antigravity-sidecar': 49201 },
    },
  });
  const remoteCtx = await remoteHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'sb-addon',
    displayName: 'Statusbar',
    version: '1.0.0',
    trustLevel: 'trusted',
    permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
  });
  assert.equal((await remoteCtx.net.resolvePort('antigravity-sidecar')).port, 49201);
  assert.equal((await remoteCtx.net.listPorts()).ok, true);
  assert.equal((await remoteCtx.net.allocatePort('antigravity-sidecar')).reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
  assert.equal((await remoteCtx.net.releasePort('antigravity-sidecar')).reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');

  // 3. Direct wrapHostBridgePort + createAddonContextV3 missing bridge method fallback
  const wrappedPort = wrapHostBridgePort({
    docGenId: 1,
    profileId: 'antigravity',
    setPortalClaim() {},
    saveSettings: async () => ({ ok: true }),
    reportError() {},
    ping: async () => ({ ok: true }),
    netFetch: async () => ({ ok: true }),
    resolveNetPort: async () => ({ ok: true, port: 49333 }),
    allocateNetPort: async () => ({ ok: true, port: 49333 }),
    releaseNetPort: async () => ({ ok: true, released: true }),
    listNetPorts: async () => ({ ok: true, targets: {} }),
  });
  assert.equal(typeof wrappedPort.resolveNetPort, 'function');
  assert.equal((await wrappedPort.resolveNetPort('p', 't')).port, 49333);
  assert.equal((await wrappedPort.allocateNetPort('p', 't', { forceRotate: true })).port, 49333);
  assert.equal((await wrappedPort.releaseNetPort('p', 't')).released, true);
  assert.equal((await wrappedPort.listNetPorts('p')).ok, true);

  const barePort = wrapHostBridgePort({
    docGenId: 1,
    profileId: 'antigravity',
    setPortalClaim() {},
    saveSettings: async () => ({ ok: true }),
    reportError() {},
    ping: async () => ({ ok: true }),
    netFetch: async () => ({ ok: true }),
  });
  const mockStorageV3 = { createPluginStorage: () => ({ get: () => null, set() {}, remove() {}, clear() {} }) };
  const mockThemeI18n = { createThemeHandle: () => ({}), createI18nHandle: () => ({}) };
  const restrictedCtx = createAddonContextV3({
    doc: null,
    win: null,
    pluginMeta: {
      pluginId: 'https-only',
      displayName: 'HTTPS',
      trustLevel: 'restricted',
      permissions: { net: { httpsHosts: ['api.example.com'] } },
    },
    surface: 'desktop',
    hostBridge: barePort,
    storageV3: mockStorageV3,
    themeAndI18n: mockThemeI18n,
    assertActive() {},
    addDisposer() {},
    disposeSelf() {},
    runSafe: (fn) => fn(),
    addManagedListener() {},
  });
  assert.equal((await restrictedCtx.net.resolvePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await restrictedCtx.net.allocatePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await restrictedCtx.net.releasePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await restrictedCtx.net.listPorts()).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  const unavailCtx = createAddonContextV3({
    doc: null,
    win: null,
    pluginMeta: {
      pluginId: 'trusted-bare',
      displayName: 'TrustedBare',
      trustLevel: 'trusted',
      permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
    },
    surface: 'desktop',
    hostBridge: barePort,
    storageV3: mockStorageV3,
    themeAndI18n: mockThemeI18n,
    assertActive() {},
    addDisposer() {},
    disposeSelf() {},
    runSafe: (fn) => fn(),
    addManagedListener() {},
  });
  assert.equal((await unavailCtx.net.resolvePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await unavailCtx.net.allocatePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await unavailCtx.net.releasePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await unavailCtx.net.listPorts()).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
}));

test('TC-V390-PRELOAD-01: preload-bridge forwards NET_PORT_* channels with docGenId and strips unexpected args', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0213', async () => {
  const preloadPath = require.resolve('../../src/runtime/preload/preload-bridge.js');
  const origLoad = Module._load;
  const origMain = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
  const origIso = Object.getOwnPropertyDescriptor(process, 'contextIsolated');
  const invoked = [];
  let exposedApi = null;

  Module._load = function (req, parent, isMain) {
    if (req === 'electron') {
      return {
        contextBridge: {
          exposeInIsolatedWorld: (_wid, _key, api) => {
            exposedApi = api;
          },
        },
        ipcRenderer: {
          sendSync: (ch) => (ch.includes('verify') ? { ok: true, worldId: 998 } : { ok: true, docGenId: 12 }),
          invokeSync: (ch) => (ch.includes('verify') ? { ok: true, worldId: 998 } : { ok: true, docGenId: 12 }),
          invoke: (ch, payload) => {
            invoked.push({ ch, payload });
            return Promise.resolve({ ok: true });
          },
          send() {},
        },
      };
    }
    return origLoad.call(this, req, parent, isMain);
  };
  Object.defineProperty(process, 'isMainFrame', { configurable: true, value: true });
  Object.defineProperty(process, 'contextIsolated', { configurable: true, value: true });

  try {
    delete require.cache[preloadPath];
    require(preloadPath);
    assert.ok(exposedApi && typeof exposedApi.claim === 'function');
    const bridge = exposedApi.claim('0123456789abcdef0123');
    await bridge.resolveNetPort('sb-addon', 'antigravity-sidecar');
    await bridge.allocateNetPort('sb-addon', 'antigravity-sidecar', { forceRotate: true });
    await bridge.releaseNetPort('sb-addon', 'antigravity-sidecar');
    await bridge.listNetPorts('sb-addon');

    assert.equal(invoked.length, 4);
    assert.deepEqual(invoked[0], {
      ch: IPC_CHANNELS.NET_PORT_RESOLVE,
      payload: { docGenId: 12, pluginId: 'sb-addon', target: 'antigravity-sidecar' },
    });
    assert.deepEqual(invoked[1], {
      ch: IPC_CHANNELS.NET_PORT_ALLOCATE,
      payload: { docGenId: 12, pluginId: 'sb-addon', target: 'antigravity-sidecar', forceRotate: true },
    });
    assert.deepEqual(invoked[2], {
      ch: IPC_CHANNELS.NET_PORT_RELEASE,
      payload: { docGenId: 12, pluginId: 'sb-addon', target: 'antigravity-sidecar' },
    });
    assert.deepEqual(invoked[3], {
      ch: IPC_CHANNELS.NET_PORT_LIST,
      payload: { docGenId: 12, pluginId: 'sb-addon' },
    });
  } finally {
    delete require.cache[preloadPath];
    Module._load = origLoad;
    if (origMain) Object.defineProperty(process, 'isMainFrame', origMain);
    if (origIso) Object.defineProperty(process, 'contextIsolated', origIso);
  }
}));

test('TC-V390-EDGE-02: SDK test-host offline/unallocated remote edges & remote-host-bridge validation branches', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0214', async () => {
  // Desktop test-host auto-allocates when target has no initialPortAllocations entry
  const desktopHost = createTestHost({ surface: 'desktop', hostVersion: '3.9.0' });
  const dCtx = await desktopHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'auto-addon',
    displayName: 'Auto',
    version: '1.0.0',
    trustLevel: 'trusted',
    permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
  });
  const autoLease = await dCtx.net.resolvePort('antigravity-sidecar');
  assert.equal(autoLease.ok, true);
  assert.equal(isValidPortNumber(autoLease.port), true);

  // Remote Web connected unallocated target -> ERR_PORT_LEASE_NOT_FOUND
  const remoteConn = createTestHost({ surface: 'remote-web', remoteBridgeConnected: true, hostVersion: '3.9.0' });
  const rConnCtx = await remoteConn.mountPlugin({
    schemaVersion: 3,
    pluginId: 'auto-addon',
    displayName: 'Auto',
    version: '1.0.0',
    trustLevel: 'trusted',
    permissions: { net: { localLoopback: ['antigravity-sidecar'] } },
  });
  assert.equal((await rConnCtx.net.resolvePort('antigravity-sidecar')).reason, 'ERR_PORT_LEASE_NOT_FOUND');

  // Remote Web offline with httpsHosts -> ERR_PORT_ALLOC_NOT_DECLARED when bridge disconnected
  const remoteOffline = createTestHost({ surface: 'remote-web', remoteBridgeConnected: false, hostVersion: '3.9.0' });
  const rOffCtx = await remoteOffline.mountPlugin({
    schemaVersion: 3,
    pluginId: 'auto-addon',
    displayName: 'Auto',
    version: '1.0.0',
    trustLevel: 'trusted',
    permissions: { net: { httpsHosts: ['api.example.com'], localLoopback: ['antigravity-sidecar'] } },
  });
  assert.equal((await rOffCtx.net.resolvePort('antigravity-sidecar')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await rOffCtx.net.listPorts()).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  // remote-host-bridge invalid pluginId & undeclared loopback checks
  const br = createRemoteHostBridge({ doc: null, win: null });
  assert.equal((await br.port.resolveNetPort('BAD ID!', 'antigravity-sidecar')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await br.port.listNetPorts('BAD ID!')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await br.port.resolveNetPort('valid-id', 'antigravity-sidecar')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await br.port.listNetPorts('valid-id')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
}));
