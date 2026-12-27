'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');

const {
  normalizeOrigin,
  normalizePublicUrl,
  encodePairingCode,
  decodePairingCode,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  createRemoteBridgeServer,
} = require('../../src/runtime/main/remote-bridge-server');
const {
  checkAncestorSymlinks,
  readFileScopeSnapshot,
  readPluginFilesScopeSnapshot,
  writeFileScopeSnapshot,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');
const {
  MAX_VAULT_FILE_BYTES,
  createSecretsVault,
} = require('../../src/runtime/main/secrets-vault');
const {
  loadRawManifestsFromDir,
  createHostRuntimeController,
  initMain,
} = require('../../src/runtime/main/init-main');
const {
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const {
  readSettingsFileSnapshot,
  writeSettingsFileSnapshot,
  createSettingsBridge,
} = require('../../src/runtime/main/settings-bridge');
const {
  HOST_CLI_META_FILENAME,
  isValidExternalNodeBinary,
  waitForAckFileSync,
  createUpdateSurvivalHook,
} = require('../../src/runtime/main/update-survival-hook');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
const {
  sha256Hex,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeInMemoryMainHookBundle,
  readVerifiedRendererBundle,
  loadVerifiedMainHookModule,
} = require('../../src/runtime/main/trust-verifier');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');
const { IPC_CHANNELS, MAIN_INIT_SYMBOL, LIFECYCLE_STATES } = require('../../src/runtime/shared/constants');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function createFakeHttpServerModule() {
  let activeHandler = null;
  let lastServer = null;
  let nextListenBehavior = 'ok';
  let nextAddress = { port: 19401 };
  let closeThrows = false;
  let doubleCloseCallback = false;

  const httpModule = {
    createServer(handler) {
      activeHandler = handler;
      const srv = new EventEmitter();
      srv.listen = (_port, _host, cb) => {
        if (nextListenBehavior === 'error') {
          const err = new Error('EADDRINUSE_FAKE');
          queueMicrotask(() => srv.emit('error', err));
          return;
        }
        queueMicrotask(() => {
          if (typeof cb === 'function') cb();
        });
      };
      srv.address = () => nextAddress;
      srv.close = (cb) => {
        if (closeThrows) {
          throw new Error('CLOSE_THROW_FAKE');
        }
        if (typeof cb === 'function') {
          cb();
          if (doubleCloseCallback) cb();
        }
      };
      srv.closeIdleConnections = () => {};
      srv.closeAllConnections = () => {};
      srv.unref = () => {};
      lastServer = srv;
      return srv;
    },
  };

  function dispatch(reqOpts = {}) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = reqOpts.method;
      req.url = reqOpts.url;
      req.headers = reqOpts.headers || {};
      req.destroyed = false;
      req.destroy = () => {
        req.destroyed = true;
      };

      const res = {
        statusCode: 0,
        headers: {},
        headersSent: Boolean(reqOpts.preSentHeaders),
        body: '',
        writeHead(status, headers) {
          this.statusCode = status;
          this.headers = headers || {};
          this.headersSent = true;
        },
        end(chunk) {
          if (chunk !== undefined && chunk !== null) {
            this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          }
          resolve(res);
        },
      };

      activeHandler(req, res);

      queueMicrotask(() => {
        if (reqOpts.emitError) {
          req.emit('error', new Error('FAKE_REQ_ERR'));
          return;
        }
        if (Array.isArray(reqOpts.chunks)) {
          for (const ch of reqOpts.chunks) {
            if (req.destroyed) break;
            req.emit('data', ch);
          }
        }
        if (!req.destroyed && reqOpts.skipEnd !== true) {
          req.emit('end');
        }
      });
    });
  }

  return {
    httpModule,
    dispatch,
    getLastServer: () => lastServer,
    setListenBehavior: (b) => {
      nextListenBehavior = b;
    },
    setNextAddress: (a) => {
      nextAddress = a;
    },
    setCloseThrows: (v) => {
      closeThrows = v;
    },
    setDoubleCloseCallback: (v) => {
      doubleCloseCallback = v;
    },
  };
}

// ============================================================================
// 1. remote-bridge-server.js
// ============================================================================

test('TC-COV95-RBS-01: remote-bridge-server origin, publicUrl, pairingCode, and config file edge cases', () => {
  const tmpDir = makeTmpDir('extenra-cov95-rbs-');
  try {
    // normalizeOrigin branches
    assert.equal(normalizeOrigin(null), null);
    assert.equal(normalizeOrigin('   '), null);
    assert.equal(normalizeOrigin('not a url'), null);
    assert.equal(normalizeOrigin('ftp://example.com'), null);
    assert.equal(normalizeOrigin('https://user:pass@example.com'), null);
    assert.equal(normalizeOrigin('http://example.com'), null);
    assert.equal(normalizeOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
    assert.equal(normalizeOrigin('http://localhost:3000'), 'http://localhost:3000');
    assert.equal(normalizeOrigin('http://[::1]:4000'), 'http://[::1]:4000');
    assert.equal(normalizeOrigin('https://app.example.com/path'), 'https://app.example.com');

    // normalizePublicUrl branches
    assert.deepEqual(normalizePublicUrl(null), { ok: true, value: '' });
    assert.deepEqual(normalizePublicUrl(undefined), { ok: true, value: '' });
    assert.deepEqual(normalizePublicUrl('   '), { ok: true, value: '' });
    assert.equal(normalizePublicUrl(123).reason, 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL');
    assert.equal(normalizePublicUrl(':::bad').reason, 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL');
    assert.equal(normalizePublicUrl('https://u:p@example.com').reason, 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL');
    assert.equal(normalizePublicUrl('https://example.com?q=1').reason, 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL');
    assert.equal(normalizePublicUrl('https://example.com#frag').reason, 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL');
    assert.equal(normalizePublicUrl('http://example.com').reason, 'ERR_REMOTE_BRIDGE_PUBLIC_URL_MUST_BE_HTTPS');
    assert.equal(normalizePublicUrl('ftp://example.com').reason, 'ERR_REMOTE_BRIDGE_PUBLIC_URL_MUST_BE_HTTPS');
    assert.deepEqual(normalizePublicUrl('http://[::1]:19384///'), { ok: true, value: 'http://[::1]:19384' });
    assert.deepEqual(normalizePublicUrl('https://bridge.example.com///'), {
      ok: true,
      value: 'https://bridge.example.com',
    });

    // encodePairingCode & decodePairingCode branches
    assert.equal(encodePairingCode({ url: '', token: 'a'.repeat(32) }), null);
    assert.equal(encodePairingCode({ url: 'https://a.example.com', token: 'short' }), null);
    const validToken = 'a'.repeat(64);
    const validCode = encodePairingCode({ url: 'https://a.example.com/', token: validToken });
    assert.ok(validCode.startsWith('ag-bridge-v1:'));
    assert.deepEqual(decodePairingCode(validCode), {
      ok: true,
      url: 'https://a.example.com',
      token: validToken,
    });

    assert.equal(decodePairingCode(123).reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode('wrong-prefix:abc').reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode('ag-bridge-v1:').reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode('ag-bridge-v1:' + 'a'.repeat(4100)).reason, 'ERR_INVALID_PAIRING_CODE');

    const b64 = (s) => `ag-bridge-v1:${Buffer.from(s, 'utf8').toString('base64url')}`;
    assert.equal(decodePairingCode(b64('not-json{')).reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode(b64('[]')).reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 2, url: 'https://a.com', token: validToken }))).reason, 'ERR_INVALID_PAIRING_CODE');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 1, url: 'http://bad.example.com', token: validToken }))).reason, 'ERR_INVALID_PAIRING_CODE_URL');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 1, url: '', token: validToken }))).reason, 'ERR_INVALID_PAIRING_CODE_URL');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 1, url: 'https://a.example.com', token: 'short' }))).reason, 'ERR_INVALID_PAIRING_CODE_TOKEN');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 1, url: 'https://a.example.com', token: 'a '.repeat(20) }))).reason, 'ERR_INVALID_PAIRING_CODE_TOKEN');
    assert.equal(decodePairingCode(b64(JSON.stringify({ v: 1, url: 'https://a.example.com', token: 999 }))).reason, 'ERR_INVALID_PAIRING_CODE_TOKEN');

    // readRemoteBridgeConfigFile edge cases
    const cfgPath = path.join(tmpDir, 'bridge.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        enabled: true,
        bindHost: '192.168.1.99',
        port: 80,
        publicUrl: 'http://not-loopback.example.com',
        token: 'short',
        allowedOrigins: ['https://a.example.com', 'https://a.example.com', 'invalid', 'http://localhost:5173'],
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      'utf8'
    );
    const loaded = readRemoteBridgeConfigFile(cfgPath);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.config.enabled, true);
    assert.equal(loaded.config.bindHost, '127.0.0.1');
    assert.equal(loaded.config.port, 19384);
    assert.equal(loaded.config.publicUrl, '');
    assert.equal(loaded.config.token.length, 64);
    assert.deepEqual(loaded.config.allowedOrigins, ['https://a.example.com', 'http://localhost:5173']);
    assert.equal(loaded.config.updatedAt, '2026-01-01T00:00:00.000Z');

    // writeRemoteBridgeConfigFileAtomic retry + non-retryable failure + cleanup
    const origRename = fs.renameSync;
    try {
      let calls = 0;
      fs.renameSync = (src, dst) => {
        calls += 1;
        if (calls === 1) {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        }
        return origRename(src, dst);
      };
      const w1 = writeRemoteBridgeConfigFileAtomic(cfgPath, { schemaVersion: 1, enabled: false });
      assert.equal(w1.ok, true);
      assert.equal(calls, 2);

      // Exhaust transient retries
      fs.renameSync = () => {
        const e = new Error('PERM_LOCK');
        e.code = 'EPERM';
        throw e;
      };
      const w2 = writeRemoteBridgeConfigFileAtomic(cfgPath, { schemaVersion: 1, enabled: false });
      assert.equal(w2.ok, false);
      assert.equal(w2.reason, 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED');
      assert.equal(w2.reason.includes('PERM_LOCK'), false);

      // Non-transient error
      fs.renameSync = () => {
        const e = new Error('EXDEV_FAIL');
        e.code = 'EXDEV';
        throw e;
      };
      const w3 = writeRemoteBridgeConfigFileAtomic(cfgPath, { schemaVersion: 1, enabled: false });
      assert.equal(w3.ok, false);
      assert.equal(w3.reason, 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED');
      assert.equal(w3.reason.includes('EXDEV_FAIL'), false);
    } finally {
      fs.renameSync = origRename;
    }
  } finally {
    rmDirSafe(tmpDir);
  }
});

test('TC-COV95-RBS-02: remote-bridge-server HTTP/CORS/body/plugin/lifecycle error and edge paths via mock httpModule', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-rbs2-');
  const diags = [];
  let bridge = null;
  let bridgeNoPath = null;
  let bridgeDirPath = null;
  try {
    // Corrupted initial config triggers REMOTE_BRIDGE_CONFIG_READ_ERR
    const badCfgPath = path.join(tmpDir, 'bad-bridge.json');
    fs.writeFileSync(badCfgPath, '[1,2,3]', 'utf8');

    const fake = createFakeHttpServerModule();
    let activePlan = { active: [] };
    let throwPlan = false;
    let throwSettingsRead = false;

    const okPluginDir = path.join(tmpDir, 'ok-plugin');
    const okBundleRoot = path.join(okPluginDir, 'src');
    fs.mkdirSync(okBundleRoot, { recursive: true });
    const rendererOkPath = path.join(okBundleRoot, 'index.js');
    fs.writeFileSync(rendererOkPath, 'module.exports = function () { console.log("ok"); };', 'utf8');
    const okBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const rendererBundleSha = snapshotRendererBundleInMemory(okPluginDir, okBundleSpec).bundleSha256;

    const settingsBridge = {
      readSnapshotForPlugin() {
        if (throwSettingsRead) throw new Error('SNAP_BOOM');
        return { status: 'ok', data: { sidecarPort: 19999 } };
      },
      writeSnapshotForPlugin() {
        return { ok: true, snapshot: { status: 'ok' } };
      },
    };
    const netFetchBroker = {
      async fetchForPlugin(binding, url) {
        return { ok: true, status: 200, url, pluginId: binding.pluginId };
      },
    };

    bridge = createRemoteBridgeServer({
      configPath: badCfgPath,
      allowedOrigins: ['https://allowed.example.com'],
      allowLoopbackOrigin: true,
      strictTrustPolicy: true,
      planCurrentAddons: () => {
        if (throwPlan) throw new Error('PLAN_BOOM');
        return activePlan;
      },
      readCurrentPolicy: () => ({
        schemaVersion: 2,
        approved: {
          'trusted-plugin': { rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
        },
      }),
      settingsBridge,
      netFetchBroker,
      httpModule: fake.httpModule,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    assert.ok(diags.some((d) => d.c === 'REMOTE_BRIDGE_CONFIG_READ_ERR'));

    // Startup error path (with close throwing too) enforces Zero-Raw-Echo closed code
    fake.setListenBehavior('error');
    fake.setCloseThrows(true);
    const failStart = await bridge.start();
    assert.equal(failStart.ok, false);
    assert.equal(failStart.reason, 'ERR_REMOTE_BRIDGE_LISTEN_FAILED');

    // Now start cleanly with address() returning null so port falls back to config.port
    fake.setListenBehavior('ok');
    fake.setCloseThrows(false);
    fake.setNextAddress(null);
    const okStart = await bridge.start();
    assert.equal(okStart.ok, true);

    // Runtime server error event after listen enforces Zero-Raw-Echo closed code
    fake.getLastServer().emit('error', new Error('RUNTIME_SRV_ERR'));
    assert.equal(bridge.getStatus().error, 'ERR_REMOTE_BRIDGE_SERVER_ERROR');

    const token = bridge.getStatus({ includeSecrets: true }).token;

    // Invalid Origin (not URL) -> 403
    const badOrigin = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { origin: 'not-a-valid-origin', authorization: `Bearer ${token}` },
    });
    assert.equal(badOrigin.statusCode, 403);

    // Loopback origin allowed via allowLoopbackOrigin: true
    const loopOrigin = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', origin: 'http://localhost:5173', authorization: `Bearer ${token}` },
    });
    assert.equal(loopOrigin.statusCode, 200);
    assert.equal(loopOrigin.headers['Access-Control-Allow-Origin'], 'http://localhost:5173');

    // Missing Host header rejected fail-closed with 403
    const noHost = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { origin: 'http://localhost:5173', authorization: `Bearer ${token}` },
    });
    assert.equal(noHost.statusCode, 403);

    // Wrong token length -> 401
    const shortAuth = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', authorization: 'Bearer short' },
    });
    assert.equal(shortAuth.statusCode, 401);

    // Missing method & null active plan on GET /v1/ping
    activePlan = null;
    const defaultMethodPing = await fake.dispatch({
      method: undefined,
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
    });
    assert.equal(defaultMethodPing.statusCode, 200);
    assert.deepEqual(JSON.parse(defaultMethodPing.body).activePlugins, []);

    // Bad req.url -> 400 ERR_REMOTE_BRIDGE_BAD_URL
    const badUrlRes = await fake.dispatch({
      method: 'GET',
      url: 'http://[bad',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
    });
    assert.equal(badUrlRes.statusCode, 400);
    assert.equal(JSON.parse(badUrlRes.body).reason, 'ERR_REMOTE_BRIDGE_BAD_URL');

    // readJsonBody: empty body -> {}, non-Buffer string chunk, oversized body (413), req error (400)
    const emptyBodyRes = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: [],
    });
    assert.equal(emptyBodyRes.statusCode, 403);
    assert.equal(JSON.parse(emptyBodyRes.body).reason, 'ERR_INVALID_PLUGIN_ID');

    const stringChunkRes = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: ['{"pluginId":"bad id!!"}'],
    });
    assert.equal(stringChunkRes.statusCode, 403);
    assert.equal(JSON.parse(stringChunkRes.body).reason, 'ERR_INVALID_PLUGIN_ID');

    const hugeRes = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: [Buffer.alloc(512 * 1024 + 10, 97)],
    });
    assert.equal(hugeRes.statusCode, 413);
    assert.equal(JSON.parse(hugeRes.body).reason, 'ERR_REMOTE_BRIDGE_BODY_TOO_LARGE');

    const errReadRes = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      emitError: true,
    });
    assert.equal(errReadRes.statusCode, 400);
    assert.equal(JSON.parse(errReadRes.body).reason, 'ERR_REMOTE_BRIDGE_READ_FAILED');

    // resolveVerifiedPlugin: missing rendererBundle & unapproved trusted plugin & net fetch with throwing settingsBridge
    const okResolvedEntries = {
      pluginRootDir: okPluginDir,
      rendererBundleRoot: okBundleRoot,
      rendererBundleEntryFile: rendererOkPath,
    };
    activePlan = {
      active: [
        { pluginId: 'missing-renderer', manifest: {}, resolvedEntries: {} },
        {
          pluginId: 'unapproved-trusted',
          manifest: {
            schemaVersion: 4,
            pluginId: 'unapproved-trusted',
            trustLevel: 'trusted',
            entry: { rendererBundle: okBundleSpec },
          },
          resolvedEntries: okResolvedEntries,
        },
        {
          pluginId: 'trusted-plugin',
          manifest: {
            schemaVersion: 4,
            pluginId: 'trusted-plugin',
            trustLevel: 'trusted',
            entry: { rendererBundle: okBundleSpec },
            settingsBridge: { fileName: 'my-settings.json' },
            permissions: { net: { httpsHosts: 'not-an-array', localLoopback: ['sidecar'] } },
          },
          resolvedEntries: okResolvedEntries,
        },
      ],
    };

    const missRend = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: [JSON.stringify({ pluginId: 'missing-renderer' })],
    });
    assert.equal(missRend.statusCode, 403);
    assert.equal(JSON.parse(missRend.body).reason, 'ERR_REMOTE_BRIDGE_RENDERER_MISSING');

    const unappRes = await fake.dispatch({
      method: 'POST',
      url: '/v1/settings/read',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: [JSON.stringify({ pluginId: 'unapproved-trusted' })],
    });
    assert.equal(unappRes.statusCode, 403);
    assert.equal(JSON.parse(unappRes.body).reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    // /v1/net/fetch with settingsBridge.readSnapshotForPlugin throwing (swallowed!)
    throwSettingsRead = true;
    const netOk = await fake.dispatch({
      method: 'POST',
      url: '/v1/net/fetch',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      chunks: [JSON.stringify({ pluginId: 'trusted-plugin', url: 'https://api.example.com' })],
    });
    assert.equal(netOk.statusCode, 200);
    assert.equal(JSON.parse(netOk.body).ok, true);
    throwSettingsRead = false;

    // Internal unhandled error inside handleRequest (headersSent false AND true)
    throwPlan = true;
    const internal500 = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
    });
    assert.equal(internal500.statusCode, 500);
    assert.equal(JSON.parse(internal500.body).reason, 'ERR_REMOTE_BRIDGE_INTERNAL');

    const internalPreSent = await fake.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', authorization: `Bearer ${token}` },
      preSentHeaders: true,
    });
    assert.equal(internalPreSent.body, '');
    throwPlan = false;

    // configure() validation errors, allowedOrigins, needsRestart, and port=0 status
    assert.equal((await bridge.configure(null)).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await bridge.configure([])).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await bridge.configure({ bindHost: '10.0.0.1' })).reason, 'ERR_REMOTE_BRIDGE_INVALID_BIND_HOST');
    assert.equal((await bridge.configure({ port: 80 })).reason, 'ERR_REMOTE_BRIDGE_INVALID_PORT');
    assert.equal((await bridge.configure({ publicUrl: 'http://public.example.com' })).reason, 'ERR_REMOTE_BRIDGE_PUBLIC_URL_MUST_BE_HTTPS');

    fake.setNextAddress({ port: 19455 });
    const reconf = await bridge.configure({
      enabled: true,
      bindHost: '0.0.0.0',
      port: 19455,
      allowedOrigins: ['https://extra.example.com'],
    });
    assert.equal(reconf.ok, true);
    assert.ok(reconf.status.allowedOrigins.includes('https://extra.example.com'));

    // stop() when close() throws + double callback
    fake.setCloseThrows(true);
    await bridge.stop();
    fake.setCloseThrows(false);
    fake.setDoubleCloseCallback(true);
    await bridge.start();
    await bridge.stop();
    fake.setDoubleCloseCallback(false);

    // startIfEnabled when enabled === true
    const autoStarted = await bridge.startIfEnabled();
    assert.equal(autoStarted.ok, true);

    // dispose() then configure & rotateToken fail with ERR_REMOTE_BRIDGE_DISPOSED
    await bridge.dispose();
    assert.equal((await bridge.configure({ enabled: false })).reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    assert.equal(bridge.rotateToken().reason, 'ERR_REMOTE_BRIDGE_DISPOSED');

    // configPath: null (in-memory persistConfig) + port: 0 status with no publicUrl
    const fake2 = createFakeHttpServerModule();
    bridgeNoPath = createRemoteBridgeServer({ configPath: null, httpModule: fake2.httpModule });
    const confNoPath = await bridgeNoPath.configure({ enabled: false, port: 0, publicUrl: '' });
    assert.equal(confNoPath.ok, true);
    const st0 = bridgeNoPath.getStatus({ includeSecrets: true });
    assert.equal(st0.localUrl, null);
    assert.equal(st0.connectUrl, '');
    assert.equal(st0.pairingCode, null);

    // persistConfig failure when configPath is a directory
    const dirAsCfg = path.join(tmpDir, 'cfg-is-dir');
    fs.mkdirSync(dirAsCfg, { recursive: true });
    bridgeDirPath = createRemoteBridgeServer({ configPath: dirAsCfg, httpModule: fake2.httpModule });
    const confFail = await bridgeDirPath.configure({ enabled: false });
    assert.equal(confFail.ok, false);
    assert.equal(confFail.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
    const rotFail = bridgeDirPath.rotateToken();
    assert.equal(rotFail.ok, false);
    assert.equal(rotFail.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
  } finally {
    if (bridge) await bridge.dispose();
    if (bridgeNoPath) await bridgeNoPath.dispose();
    if (bridgeDirPath) await bridgeDirPath.dispose();
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 2. config-bridge.js
// ============================================================================

test('TC-COV95-CB-01: config-bridge TOCTOU, ancestor non-dir, backup faults, CAS invalid sha, and catch blocks', () => {
  const tmpDir = makeTmpDir('extenra-cov95-cb-');
  try {
    const dataFile = path.join(tmpDir, 'scope.json');
    fs.writeFileSync(dataFile, JSON.stringify({ hello: 'world' }), 'utf8');

    // checkAncestorSymlinks: ancestor is not a directory -> ERR_CONFIG_NOT_DIRECTORY
    const nonDirAncestorFs = {
      ...fs,
      lstatSync() {
        return { isSymbolicLink: () => false, isDirectory: () => false };
      },
    };
    assert.equal(checkAncestorSymlinks(dataFile, 2, nonDirAncestorFs).reason, 'ERR_CONFIG_NOT_DIRECTORY');
    // checkAncestorSymlinks: depth large enough to reach filesystem root
    assert.equal(checkAncestorSymlinks(dataFile, 16, fs).ok, true);

    // readFileScopeSnapshot: realTarget is reserved even though resolvedTarget wasn't
    const reservedTarget = path.join(tmpDir, 'secret-target.json');
    fs.writeFileSync(reservedTarget, '{"s":1}', 'utf8');
    const realReservedTarget = fs.realpathSync(reservedTarget);
    const reservedKey = process.platform === 'win32' || process.platform === 'darwin'
      ? realReservedTarget.toLowerCase()
      : realReservedTarget;
    const reservedRealpathFs = {
      ...fs,
      realpathSync(p) {
        if (path.resolve(p) === path.resolve(dataFile)) return realReservedTarget;
        return fs.realpathSync(p);
      },
    };
    assert.equal(
      readFileScopeSnapshot('s1', { path: dataFile }, 4096, {
        reservedKeys: new Set([reservedKey]),
        fsImpl: reservedRealpathFs,
      }).reason,
      'ERR_CONFIG_RESERVED_PATH'
    );

    // readRegularFileBounded TOCTOU branches via 2nd lstatSync / fstatSync / readSync / openSync
    const realDataFile = fs.realpathSync(dataFile);
    const isDataFilePath = (p) => path.resolve(p) === path.resolve(dataFile) || path.resolve(p) === realDataFile;
    let lstatCalls = 0;
    const toctouSymlinkFs = {
      ...fs,
      lstatSync(p, opts) {
        if (isDataFilePath(p)) {
          lstatCalls += 1;
          if (lstatCalls === 2) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 10 };
          }
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 4096, { fsImpl: toctouSymlinkFs }).reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');

    lstatCalls = 0;
    const toctouNonFileFs = {
      ...fs,
      lstatSync(p, opts) {
        if (isDataFilePath(p)) {
          lstatCalls += 1;
          if (lstatCalls === 2) {
            return { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true, size: 10 };
          }
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 4096, { fsImpl: toctouNonFileFs }).reason, 'ERR_CONFIG_NOT_REGULAR_FILE');

    const fstatNonFileFs = {
      ...fs,
      fstatSync() {
        return { isFile: () => false, size: 10 };
      },
      closeSync(fd) {
        fs.closeSync(fd);
        throw new Error('CLOSE_IGNORE');
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 4096, { fsImpl: fstatNonFileFs }).reason, 'ERR_CONFIG_NOT_REGULAR_FILE');

    const realDataFd = fs.openSync(dataFile, 'r');
    let realDataStat;
    try {
      realDataStat = fs.fstatSync(realDataFd, { bigint: true });
    } finally {
      fs.closeSync(realDataFd);
    }
    const fstatTooLargeFs = {
      ...fs,
      fstatSync(_fd, opts) {
        return {
          isFile: () => true,
          dev: opts && opts.bigint ? realDataStat.dev : Number(realDataStat.dev),
          ino: opts && opts.bigint ? realDataStat.ino : Number(realDataStat.ino),
          nlink: opts && opts.bigint ? 1n : 1,
          size: opts && opts.bigint ? 999999n : 999999,
        };
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 1024, { fsImpl: fstatTooLargeFs }).reason, 'ERR_CONFIG_FILE_TOO_LARGE');

    const readOverflowFs = {
      ...fs,
      fstatSync(_fd, opts) {
        return {
          isFile: () => true,
          dev: opts && opts.bigint ? realDataStat.dev : Number(realDataStat.dev),
          ino: opts && opts.bigint ? realDataStat.ino : Number(realDataStat.ino),
          nlink: opts && opts.bigint ? 1n : 1,
          size: opts && opts.bigint ? 10n : 10,
        };
      },
      readSync(_fd, buf, offset, len) {
        buf.fill(65, offset, offset + len);
        return len;
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 1024, { fsImpl: readOverflowFs }).reason, 'ERR_CONFIG_FILE_TOO_LARGE');

    const openEnoentFs = {
      ...fs,
      openSync() {
        const e = new Error('GONE');
        e.code = 'ENOENT';
        throw e;
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 4096, { fsImpl: openEnoentFs }).status, 'missing');

    const openEioFs = {
      ...fs,
      openSync() {
        const e = new Error('IO');
        e.code = 'EIO';
        throw e;
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: dataFile }, 4096, { fsImpl: openEioFs }).reason, 'ERR_CONFIG_READ_FAILED');

    // readPluginFilesScopeSnapshot: lstat throw on dir, regular file in root, realpath throw on pluginDir, openSync ENOENT
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(path.join(pluginsDir, 'p-ok'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'p-err-lstat'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'p-err-rp'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'not-a-dir.txt'), 'hi', 'utf8');
    fs.writeFileSync(path.join(pluginsDir, 'p-ok', 'cfg.json'), '{"x":1}', 'utf8');

    const pluginScanFs = {
      ...fs,
      lstatSync(p, opts) {
        if (path.basename(p) === 'p-err-lstat') throw new Error('LSTAT_SKIP');
        return fs.lstatSync(p, opts);
      },
      realpathSync(p) {
        if (path.basename(p) === 'p-err-rp') throw new Error('RP_SKIP');
        return fs.realpathSync(p);
      },
      openSync(p, flags, mode) {
        if (path.basename(p) === 'cfg.json') {
          const e = new Error('GONE');
          e.code = 'ENOENT';
          throw e;
        }
        return fs.openSync(p, flags, mode);
      },
    };
    const scanRes = readPluginFilesScopeSnapshot('pf', { rootDir: pluginsDir, fileName: 'cfg.json' }, 4096, {
      fsImpl: pluginScanFs,
    });
    assert.equal(scanRes.ok, true);
    assert.equal(scanRes.items.length, 2);
    assert.equal(scanRes.items.some((it) => it.pluginId === 'p-err-lstat' && it.reason === 'ERR_CONFIG_STAT_FAILED'), true);
    assert.equal(scanRes.items.some((it) => it.pluginId === 'p-err-rp' && it.reason === 'ERR_CONFIG_REALPATH_FAILED'), true);

    // writeFileScopeSnapshot edge & error branches
    assert.equal(writeFileScopeSnapshot('s1', { path: dataFile }, 4096, 123).reason, 'ERR_CONFIG_INVALID_JSON');

    // Compact JSON <= 1024 bytes, formatted JSON > 1024 bytes
    const compactObj = {};
    for (let i = 0; i < 95; i += 1) compactObj[`k${i}`] = i;
    const compactJson = JSON.stringify(compactObj);
    assert.ok(Buffer.byteLength(compactJson, 'utf8') <= 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(compactObj, null, 2) + '\n', 'utf8') > 1024);
    assert.equal(writeFileScopeSnapshot('s1', { path: dataFile }, 1024, compactJson).reason, 'ERR_CONFIG_FILE_TOO_LARGE');

    // mkdirSync failure
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":1}', {}, {
        fsImpl: { ...fs, mkdirSync() { throw new Error('MKDIR_FAIL'); } },
      }).reason,
      'ERR_CONFIG_WRITE_FAILED'
    );

    // postAncestor failure after mkdirSync
    let ancCalls = 0;
    const postAncFs = {
      ...fs,
      lstatSync(p, opts) {
        ancCalls += 1;
        if (ancCalls >= 3) return { isSymbolicLink: () => true, isDirectory: () => false };
        return fs.lstatSync(p, opts);
      },
    };
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":1}', {}, { fsImpl: postAncFs }).reason,
      'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
    );

    // realpathSync(resolvedParent) failure
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":1}', {}, {
        fsImpl: { ...fs, realpathSync() { throw new Error('RP_FAIL'); } },
      }).reason,
      'ERR_CONFIG_REALPATH_FAILED'
    );

    // finalTarget reserved after realpathSync(resolvedParent)
    const otherDir = path.join(tmpDir, 'other');
    fs.mkdirSync(otherDir, { recursive: true });
    const otherReserved = path.join(otherDir, 'scope.json');
    const otherKey = process.platform === 'win32' || process.platform === 'darwin'
      ? path.resolve(otherReserved).toLowerCase()
      : path.resolve(otherReserved);
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":1}', {}, {
        reservedKeys: new Set([otherKey]),
        fsImpl: { ...fs, realpathSync: () => otherDir },
      }).reason,
      'ERR_CONFIG_RESERVED_PATH'
    );

    // acquireAdvisoryLock failure (non-EEXIST, non-transient -> ERR_CONFIG_LOCK_FAILED)
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":1}', {}, {
        fsImpl: {
          ...fs,
          openSync() {
            const e = new Error('EROFS');
            e.code = 'EROFS';
            throw e;
          },
        },
      }).reason,
      'ERR_CONFIG_LOCK_FAILED'
    );

    // currentSnap.status === 'error' inside lock (file > maxBytes)
    const bigScope = path.join(tmpDir, 'big-scope.json');
    fs.writeFileSync(bigScope, JSON.stringify({ x: 'a'.repeat(2000) }), 'utf8');
    const bigWriteRes = writeFileScopeSnapshot('s1', { path: bigScope }, 1024, '{"ok":1}');
    assert.equal(bigWriteRes.ok, false);
    assert.equal(bigWriteRes.reason, 'ERR_CONFIG_FILE_TOO_LARGE');

    // Invalid expectedSha256 type (number)
    const badCas = writeFileScopeSnapshot('s1', { path: dataFile }, 4096, '{"a":2}', { expectedSha256: 999 });
    assert.equal(badCas.ok, false);
    assert.equal(badCas.reason, 'ERR_INVALID_EXPECTED_SHA256');

    // writePrivateBackup error paths
    const backupFileAsDir = path.join(tmpDir, 'backup-is-file');
    fs.writeFileSync(backupFileAsDir, 'x', 'utf8');
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir: backupFileAsDir }, 4096, '{"a":2}').reason,
      'ERR_CONFIG_BACKUP_NOT_DIRECTORY'
    );

    const backupDir = path.join(tmpDir, 'backups');
    // Backup dir symlink
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir }, 4096, '{"a":2}', {}, {
        fsImpl: {
          ...fs,
          lstatSync(p, opts) {
            if (path.resolve(p) === path.resolve(backupDir)) {
              return { isSymbolicLink: () => true, isDirectory: () => false };
            }
            return fs.lstatSync(p, opts);
          },
        },
      }).reason,
      'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
    );

    // Backup dir mkdirSync fails
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir }, 4096, '{"a":2}', {}, {
        fsImpl: {
          ...fs,
          mkdirSync(p, opts) {
            if (path.resolve(p) === path.resolve(backupDir)) throw new Error('MK_BAK_FAIL');
            return fs.mkdirSync(p, opts);
          },
        },
      }).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );

    // Backup dir lstatSync non-ENOENT fails
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir }, 4096, '{"a":2}', {}, {
        fsImpl: {
          ...fs,
          lstatSync(p, opts) {
            if (path.resolve(p) === path.resolve(backupDir)) {
              const e = new Error('EACCES');
              e.code = 'EACCES';
              throw e;
            }
            return fs.lstatSync(p, opts);
          },
        },
      }).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );

    // Backup dir realpathSync fails
    fs.mkdirSync(backupDir, { recursive: true });
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir }, 4096, '{"a":2}', {}, {
        fsImpl: {
          ...fs,
          realpathSync(p) {
            if (path.resolve(p) === path.resolve(backupDir)) throw new Error('RP_BAK_FAIL');
            return fs.realpathSync(p);
          },
        },
      }).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );

    // Backup openSync fails
    assert.equal(
      writeFileScopeSnapshot('s1', { path: dataFile, backupDir }, 4096, '{"a":2}', {}, {
        fsImpl: {
          ...fs,
          openSync(p, flags, mode) {
            if (String(p).endsWith('.bak')) throw new Error('BAK_OPEN_FAIL');
            return fs.openSync(p, flags, mode);
          },
        },
      }).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );

    // Backup rotation + Atomics.wait fallback during transient rename retry
    const origAtomicsWait = Atomics.wait;
    try {
      Atomics.wait = () => {
        throw new Error('NO_SAB');
      };
      let renameAttempt = 0;
      const retryWriteFs = {
        ...fs,
        fsyncSync() {
          throw Object.assign(new Error('FSYNC_UNSUPPORTED'), { code: 'ENOSYS' });
        },
        renameSync(src, dst) {
          renameAttempt += 1;
          if (renameAttempt === 1) {
            const e = new Error('EBUSY');
            e.code = 'EBUSY';
            throw e;
          }
          return fs.renameSync(src, dst);
        },
      };
      // Write 3 times with maxBackups: 1 to trigger rotation + sorting
      const r1 = writeFileScopeSnapshot('s1', { path: dataFile, backupDir, maxBackups: 1 }, 4096, '{"v":1}', {}, { fsImpl: retryWriteFs });
      assert.equal(r1.ok, true);
      const r2 = writeFileScopeSnapshot('s1', { path: dataFile, backupDir, maxBackups: 1 }, 4096, '{"v":2}', {}, { fsImpl: fs });
      assert.equal(r2.ok, true);
      const r3 = writeFileScopeSnapshot('s1', { path: dataFile, backupDir, maxBackups: 1 }, 4096, '{"v":3}', {}, { fsImpl: fs });
      assert.equal(r3.ok, true);
      const remainingBaks = fs.readdirSync(backupDir).filter((n) => n.endsWith('.bak'));
      assert.equal(remainingBaks.length, 1);
    } finally {
      Atomics.wait = origAtomicsWait;
    }

    // createConfigBridge catch blocks (1094-1096 and 1123-1125) & clampMaxBytes branches
    const diags = [];
    const throwingReadBridge = createConfigBridge({
      configScopes: {
        s1: { kind: 'file', access: 'rw', path: dataFile, maxBytes: 1024 },
      },
      reservedFilePaths: 'not-an-array',
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(dataFile)) return {};
          return fs.lstatSync(p, opts);
        },
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    const throwingWriteBridge = createConfigBridge({
      configScopes: {
        s1: { kind: 'file', access: 'rw', path: dataFile, maxBytes: 1024 },
      },
      fsImpl: {
        ...fs,
        realpathSync() {
          return 123; // causes path.join(realParent, baseName) to throw TypeError -> caught by writeScopeForPlugin
        },
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    const binding = { scopes: [{ scopeId: 's1', access: 'rw', maxBytes: 10 }] };
    assert.equal(throwingReadBridge.readScopeForPlugin('p1', null, 's1').reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    const rdErr = throwingReadBridge.readScopeForPlugin('p1', binding, 's1');
    assert.equal(rdErr.ok, false);
    assert.equal(rdErr.reason, 'ERR_CONFIG_READ_FAILED');
    const wrErr = throwingWriteBridge.writeScopeForPlugin('p1', binding, 's1', '{"x":1}');
    assert.equal(wrErr.ok, false);
    assert.equal(wrErr.reason, 'ERR_CONFIG_WRITE_FAILED');
    assert.ok(diags.some((d) => d.c === 'CONFIG_BRIDGE_READ_ERR'));
    assert.ok(diags.some((d) => d.c === 'CONFIG_BRIDGE_WRITE_ERR'));
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 3. secrets-vault.js
// ============================================================================

test('TC-COV95-SV-01: secrets-vault encryption errors, FS faults, retry/cleanup, quotas, and API edge cases', () => {
  const tmpDir = makeTmpDir('extenra-cov95-sv-');
  try {
    const vaultPath = path.join(tmpDir, 'secrets-vault.json');
    const diags = [];

    const mockSafeStorage = {
      available: true,
      throwOnAvail: false,
      throwOnEncrypt: false,
      returnUint8: false,
      encryptOversize: false,
      throwOnDecrypt: false,
      decryptNonString: false,
      isEncryptionAvailable() {
        if (this.throwOnAvail) throw new Error('KEYCHAIN_CRASH');
        return this.available;
      },
      encryptString(str) {
        if (this.throwOnEncrypt) throw new Error('ENC_BOOM');
        if (this.encryptOversize) return Buffer.alloc(MAX_VAULT_FILE_BYTES + 1024, 65);
        const buf = Buffer.from(`ENC:${str}`, 'utf8');
        return this.returnUint8 ? new Uint8Array(buf) : buf;
      },
      decryptString(buf) {
        if (this.throwOnDecrypt) throw new Error('DEC_BOOM');
        if (this.decryptNonString) return 42;
        const s = Buffer.from(buf).toString('utf8');
        return s.startsWith('ENC:') ? s.slice(4) : s;
      },
    };

    // isAvailable throwing
    mockSafeStorage.throwOnAvail = true;
    const vThrowAvail = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage });
    assert.equal(vThrowAvail.isAvailable(), false);
    mockSafeStorage.throwOnAvail = false;

    // Missing vaultPath and '..' in basename
    const vNoPath = createSecretsVault({ vaultPath: null, safeStorage: mockSafeStorage });
    assert.equal(vNoPath.setSecret('p1', {}, 'api_key', 'val').reason, 'ERR_SECRETS_VAULT_PATH_UNAVAILABLE');
    assert.equal(vNoPath.getStatus().vaultFile, null);

    const vBadName = createSecretsVault({
      vaultPath: path.join(tmpDir, 'bad..vault.json'),
      safeStorage: mockSafeStorage,
    });
    assert.equal(vBadName.hasSecret('p1', {}, 'api_key').reason, 'ERR_SECRETS_VAULT_INVALID_PATH');

    // validateBinding & key validation across all methods
    const vault = createSecretsVault({
      vaultPath,
      safeStorage: mockSafeStorage,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    assert.equal(vault.setSecret('BAD ID', {}, 'k', 'v').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.setSecret('p1', null, 'k', 'v').reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal(vault.hasSecret('BAD ID', {}, 'k').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.hasSecret('p1', {}, 'bad key!').ok, false);
    assert.equal(vault.listSecretKeys('BAD ID', {}).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.deleteSecret('BAD ID', {}, 'k').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.deleteSecret('p1', {}, 'bad key!').ok, false);
    assert.equal(vault.getSecret('BAD ID', { allowRead: true }, 'k').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.getSecret('p1', { allowRead: true }, 'bad key!').ok, false);
    assert.equal(vault.resolveSecretForHost('BAD ID', {}, 'k').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(vault.resolveSecretForHost('p1', {}, 'bad key!').ok, false);

    // Uint8Array encrypt return + quota exceeded + encrypt error + decrypt error/non-string/unavailable
    mockSafeStorage.returnUint8 = true;
    const binding = { maxKeys: 5, maxBytes: 1024, allowRead: true };
    const s1 = vault.setSecret('p1', binding, 'b_key', 'x'.repeat(600));
    assert.equal(s1.ok, true);
    mockSafeStorage.returnUint8 = false;

    const s2 = vault.setSecret('p1', binding, 'a_key', 'y'.repeat(500));
    assert.equal(s2.ok, false);
    assert.equal(s2.reason, 'ERR_SECRETS_QUOTA_EXCEEDED');

    // Updating existing key fits inside quota
    assert.equal(vault.setSecret('p1', binding, 'b_key', 'updated').ok, true);
    assert.equal(vault.setSecret('p1', binding, 'a_key', 'alpha').ok, true);
    assert.deepEqual(vault.listSecretKeys('p1', binding).keys, ['a_key', 'b_key']);

    // getSecret missing key returns ok:true, exists:false
    const missGet = vault.getSecret('p1', binding, 'missing_key');
    assert.equal(missGet.ok, true);
    assert.equal(missGet.exists, false);

    // encryptString throws
    mockSafeStorage.throwOnEncrypt = true;
    assert.equal(vault.setSecret('p1', binding, 'c_key', 'val').reason, 'ERR_SECRETS_ENCRYPT_FAILED');
    assert.ok(diags.some((d) => d.c === 'SECRETS_ENCRYPT_FAILED'));
    mockSafeStorage.throwOnEncrypt = false;

    // writeVaultFileAtomic > MAX_VAULT_FILE_BYTES
    mockSafeStorage.encryptOversize = true;
    assert.equal(vault.setSecret('p1', binding, 'big_key', 'v').reason, 'ERR_SECRETS_VAULT_TOO_LARGE');
    mockSafeStorage.encryptOversize = false;

    // decryptString returns non-string, throws, or encryption unavailable
    mockSafeStorage.decryptNonString = true;
    assert.equal(vault.getSecret('p1', binding, 'a_key').reason, 'ERR_SECRETS_DECRYPT_FAILED');
    mockSafeStorage.decryptNonString = false;

    mockSafeStorage.throwOnDecrypt = true;
    const decErr = vault.getSecret('p1', binding, 'a_key');
    assert.equal(decErr.ok, false);
    assert.equal(decErr.exists, true);
    assert.equal(decErr.reason, 'ERR_SECRETS_DECRYPT_FAILED');
    assert.ok(diags.some((d) => d.c === 'SECRETS_DECRYPT_FAILED'));
    mockSafeStorage.throwOnDecrypt = false;

    mockSafeStorage.available = false;
    assert.equal(vault.getSecret('p1', binding, 'a_key').reason, 'ERR_SECRETS_ENCRYPTION_UNAVAILABLE');
    assert.equal(vault.hasSecret('p1', binding, 'a_key').persistence, 'unavailable');
    assert.equal(vault.listSecretKeys('p1', binding).persistence, 'unavailable');
    mockSafeStorage.available = true;

    // Delete all keys for p1 so empty bucket is omitted during write
    assert.equal(vault.deleteSecret('p1', binding, 'a_key').deleted, true);
    assert.equal(vault.deleteSecret('p1', binding, 'b_key').deleted, true);
    assert.equal(vault.getStatus().pluginCount, 0);

    // Corrupted schemaVersion / sanitized malformed entries in vault file
    fs.writeFileSync(vaultPath, JSON.stringify({ schemaVersion: 2, plugins: {} }), 'utf8');
    assert.equal(vault.hasSecret('p1', binding, 'a_key').reason, 'ERR_SECRETS_VAULT_CORRUPTED');

    fs.writeFileSync(
      vaultPath,
      JSON.stringify({
        schemaVersion: 1,
        plugins: {
          'BAD ID': { k: { enc: 'abc' } },
          p1: {
            'bad key!': { enc: 'abc' },
            empty_enc: { enc: '' },
            ok_key: { enc: Buffer.from('ENC:hi').toString('base64'), byteLen: 'bad', updatedAt: 123 },
          },
        },
      }),
      'utf8'
    );
    assert.equal(vault.getSecret('p1', binding, 'ok_key').reason, 'ERR_SECRETS_VAULT_CORRUPTED');

    fs.writeFileSync(
      vaultPath,
      JSON.stringify({
        schemaVersion: 1,
        plugins: {
          p1: {
            ok_key: { enc: Buffer.from('ENC:hi').toString('base64'), byteLen: 'bad', updatedAt: 123 },
          },
        },
      }),
      'utf8'
    );
    assert.equal(vault.getSecret('p1', binding, 'ok_key').value, 'hi');

    // readVaultFile FS faults: lstat EACCES, symlink, dir, >2MiB, realpath fail, path escape, readFileSync ENOENT & EIO
    const mkVaultWithFs = (overrides) =>
      createSecretsVault({ vaultPath, safeStorage: mockSafeStorage, fsImpl: { ...fs, ...overrides } });

    assert.equal(
      mkVaultWithFs({
        lstatSync() {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        },
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_STAT_FAILED'
    );
    assert.equal(
      mkVaultWithFs({
        lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 10 }),
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN'
    );
    assert.equal(
      mkVaultWithFs({
        lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => false, size: 10 }),
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_NOT_REGULAR_FILE'
    );
    assert.equal(
      mkVaultWithFs({
        lstatSync: () => ({ isSymbolicLink: () => false, isFile: () => true, size: MAX_VAULT_FILE_BYTES + 1 }),
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_TOO_LARGE'
    );
    assert.equal(
      mkVaultWithFs({
        realpathSync() {
          throw new Error('RP_FAIL');
        },
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_REALPATH_FAILED'
    );
    assert.equal(
      mkVaultWithFs({
        realpathSync(p) {
          if (path.resolve(p) === path.resolve(vaultPath)) return path.join(os.tmpdir(), 'outside', 'vault.json');
          return fs.realpathSync(p);
        },
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_PATH_ESCAPE'
    );
    assert.equal(
      mkVaultWithFs({
        openSync() {
          const e = new Error('GONE');
          e.code = 'ENOENT';
          throw e;
        },
      }).hasSecret('p1', binding, 'ok_key').exists,
      false
    );
    assert.equal(
      mkVaultWithFs({
        openSync() {
          const e = new Error('IO');
          e.code = 'EIO';
          throw e;
        },
      }).hasSecret('p1', binding, 'ok_key').reason,
      'ERR_SECRETS_VAULT_READ_FAILED'
    );

    // writeVaultFileAtomic FS faults: mkdir fail, realpath fail, 2nd-call symlink/non-file/escape/stat-fail, rename retry + fail + cleanup
    assert.equal(
      mkVaultWithFs({
        mkdirSync() {
          throw new Error('MK_FAIL');
        },
      }).setSecret('p1', binding, 'k1', 'v1').reason,
      'ERR_SECRETS_VAULT_WRITE_FAILED'
    );

    let rpCount = 0;
    assert.equal(
      mkVaultWithFs({
        realpathSync(p) {
          rpCount += 1;
          if (rpCount >= 3) throw new Error('RP_WRITE_FAIL');
          return fs.realpathSync(p);
        },
      }).setSecret('p1', binding, 'k1', 'v1').reason,
      'ERR_SECRETS_VAULT_REALPATH_FAILED'
    );

    for (const [mode, expectedReason] of [
      ['symlink', 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN'],
      ['dir', 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE'],
      ['statErr', 'ERR_SECRETS_VAULT_STAT_FAILED'],
      ['escape', 'ERR_SECRETS_VAULT_PATH_ESCAPE'],
    ]) {
      let lsCalls = 0;
      let rpCalls2 = 0;
      const vMode = mkVaultWithFs({
        lstatSync(p, opts) {
          lsCalls += 1;
          if (lsCalls >= 2) {
            if (mode === 'symlink') return { isSymbolicLink: () => true, isFile: () => false };
            if (mode === 'dir') return { isSymbolicLink: () => false, isFile: () => false };
            if (mode === 'statErr') {
              const e = new Error('EACCES');
              e.code = 'EACCES';
              throw e;
            }
          }
          return fs.lstatSync(p, opts);
        },
        realpathSync(p) {
          rpCalls2 += 1;
          if (mode === 'escape' && rpCalls2 >= 4) return path.join(os.tmpdir(), 'escaped', 'secrets-vault.json');
          return fs.realpathSync(p);
        },
      });
      assert.equal(vMode.setSecret('p1', binding, 'k1', 'v1').reason, expectedReason);
    }

    // Rename EBUSY retry with Atomics.wait fallback + chmodSync error + deleteSecret write fail
    const origWait = Atomics.wait;
    try {
      Atomics.wait = () => {
        throw new Error('NO_ATOMICS');
      };
      let rnCalls = 0;
      const vRetry = mkVaultWithFs({
        renameSync(src, dst) {
          rnCalls += 1;
          if (rnCalls === 1) {
            const e = new Error('EBUSY');
            e.code = 'EBUSY';
            throw e;
          }
          return fs.renameSync(src, dst);
        },
        chmodSync() {
          throw new Error('CHMOD_IGN');
        },
      });
      assert.equal(vRetry.setSecret('p1', binding, 'k_retry', 'val').ok, true);
      assert.equal(rnCalls, 2);
    } finally {
      Atomics.wait = origWait;
    }

    const vRenameFail = mkVaultWithFs({
      renameSync() {
        const e = new Error('EXDEV');
        e.code = 'EXDEV';
        throw e;
      },
      unlinkSync(p) {
        fs.unlinkSync(p);
        throw new Error('UNLINK_IGN');
      },
    });
    assert.equal(vRenameFail.deleteSecret('p1', binding, 'k_retry').reason, 'ERR_SECRETS_VAULT_WRITE_FAILED');
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 4. init-main.js
// ============================================================================

test('TC-COV95-IM-01: init-main IPC guards, dynamic net extractors, lifecycle events, and initMain idempotency', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-im-');
  const prevSym = globalThis[MAIN_INIT_SYMBOL];
  delete globalThis[MAIN_INIT_SYMBOL];
  let ctrl = null;
  let ctrl2 = null;
  let initCtrl = null;
  try {
    // loadRawManifestsFromDir on a file (readdirSync throws) + multiple json files sorting
    const fileNotDir = path.join(tmpDir, 'not-dir');
    fs.writeFileSync(fileNotDir, 'x', 'utf8');
    assert.deepEqual(loadRawManifestsFromDir(fileNotDir), []);

    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsDir = path.join(tmpDir, 'plugins');
    const settingsDir = path.join(tmpDir, 'settings');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'p-net', 'src'), { recursive: true });
    fs.mkdirSync(settingsDir, { recursive: true });

    const rendererScript = path.join(pluginsDir, 'p-net', 'src', 'index.js');
    fs.writeFileSync(rendererScript, 'module.exports = function () { console.log("p-net"); };', 'utf8');
    const pNetBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const rendererBundleSha = snapshotRendererBundleInMemory(path.join(pluginsDir, 'p-net'), pNetBundleSpec).bundleSha256;

    fs.writeFileSync(
      path.join(addonsDir, 'b-net.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'p-net',
        displayName: 'Net Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: pNetBundleSpec },
        settingsBridge: { fileName: 'p-net-settings.json' },
        permissions: {
          net: {
            httpsHosts: ['static.example.com'],
            userApprovedHttps: true,
            localLoopback: ['dynamic-sidecar'],
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(addonsDir, 'a-empty.json'), '{bad-json', 'utf8');

    // Settings data with dynamic loopback ports & dynamic HTTPS hosts
    fs.writeFileSync(
      path.join(settingsDir, 'p-net-settings.json'),
      JSON.stringify({
        sidecarPort: 18081,
        loopbackPort: 18082,
        port: 99999,
        baseUrl: 'http://127.0.0.1:18083/api',
        sidecarUrl: 'ftp://127.0.0.1:18084',
        sidecar: { port: 18085, baseUrl: 'https://localhost:18086' },
        cloudApiConfig: { baseUrl: 'https://cloud.example.com/v1' },
        llmConfig: { allowRemoteHttps: true, baseUrl: 'https://llm.example.com/v1' },
        approvedHttpsHosts: ['', 'https://extra.example.com', 'https://u:p@bad.example.com', 'https://port.example.com:8443', 'plain.example.com', '127.0.0.1'],
      }),
      'utf8'
    );

    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: { 'p-net': { rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha } },
      }),
      'utf8'
    );

    const ipcOnHandlers = new Map();
    const ipcHandleHandlers = new Map();
    const ipcMain = {
      on(ch, fn) {
        ipcOnHandlers.set(ch, fn);
      },
      handle(ch, fn) {
        ipcHandleHandlers.set(ch, fn);
      },
      removeHandler(ch) {
        ipcHandleHandlers.delete(ch);
      },
    };
    const appEmitter = new EventEmitter();
    appEmitter.isReady = () => true;
    appEmitter.whenReady = () => Promise.resolve();

    const defaultSession = {
      registerPreloadScript: () => {},
      getPreloadScripts: () => [],
      setPreloads: () => {},
      getPreloads: () => [],
    };
    const session = { defaultSession };

    const seenRequests = [];
    const fakeHttp = {
      request(opts, cb) {
        seenRequests.push({ proto: 'http', host: opts.host, port: opts.port, headers: opts.headers });
        const req = new EventEmitter();
        req.setTimeout = () => {};
        req.write = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.statusMessage = 'OK';
          res.headers = {};
          cb(res);
          queueMicrotask(() => {
            res.emit('data', Buffer.from('ok'));
            res.emit('end');
          });
        };
        return req;
      },
    };
    const fakeHttps = {
      request(opts, cb) {
        seenRequests.push({ proto: 'https', host: opts.host, port: opts.port, servername: opts.servername });
        const req = new EventEmitter();
        req.setTimeout = () => {};
        req.write = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.statusMessage = 'OK';
          res.headers = {};
          cb(res);
          queueMicrotask(() => {
            res.emit('data', Buffer.from('https-ok'));
            res.emit('end');
          });
        };
        return req;
      },
    };

    const fakeBridgeHttp = createFakeHttpServerModule();

    ctrl = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsDir,
        settingsDataDir: settingsDir,
        trustPolicyPath,
        isolatedWorldId: 997,
        kernelBundlePath: path.join(tmpDir, 'nonexistent-kernel.cjs'),
        profile: { id: 'test-host', forbiddenNetHosts: ['forbidden.example.com'] },
      },
      {
        app: appEmitter,
        session,
        ipcMain,
        httpModule: fakeHttp,
        httpsModule: fakeHttps,
        bridgeHttpModule: fakeBridgeHttp.httpModule,
        netLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        runBuildRemote: async () => ({ ok: true }),
      }
    );

    ctrl.start();
    // Idempotent second start
    assert.equal(ctrl.start(), ctrl);
    // Null webContents ignored
    ctrl.attachWebContents(null);

    // Emit web-contents-created with a mock webContents
    const wc = new EventEmitter();
    wc.id = 77;
    wc.session = defaultSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:4200/';
    wc.mainFrame = { url: 'http://127.0.0.1:4200/', origin: 'http://127.0.0.1:4200', parent: null, detached: false };
    let capturedNonce = null;
    wc.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const code = scripts[0].code;
      const m = code.match(/"claimNonce":"([^"]+)"/);
      if (m) capturedNonce = m[1];
      if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'rn-1' };
      if (code.includes('runStagedPlugin')) return { ok: true };
      return { ok: true, hasBridge: true };
    };
    appEmitter.emit('web-contents-created', {}, wc);

    // VERIFY_FRAME & CLAIM_NONCE error catch blocks via throwing getter
    const badEv = {
      get sender() {
        throw new Error('EV_THROW');
      },
      returnValue: null,
    };
    ipcOnHandlers.get(IPC_CHANNELS.VERIFY_FRAME)(badEv);
    assert.equal(badEv.returnValue.reason, 'ERR_VERIFY_FRAME_INTERNAL');
    ipcOnHandlers.get(IPC_CHANNELS.CLAIM_NONCE)(badEv, 'abc');
    assert.equal(badEv.returnValue.reason, 'ERR_CLAIM_NONCE_INTERNAL');

    // Valid verify + claim flow
    const frameEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOnHandlers.get(IPC_CHANNELS.VERIFY_FRAME)(frameEv);
    assert.equal(frameEv.returnValue.ok, true);
    assert.equal(frameEv.returnValue.worldId, 997);

    // Trigger kernel boot & plugin inject using a controller with kernelBundleSource
    // First test missing kernel source on ctrl (covers line 103!)
    const waitForCondition = async (predicate, { timeoutMs = 5000, intervalMs = 5, label = 'condition' } = {}) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((r) => setTimeout(r, intervalMs));
      }
      const detail = typeof label === 'function' ? label() : label;
      assert.fail(`Timed out after ${timeoutMs}ms waiting for ${detail}`);
    };
    wc.emit('dom-ready');
    await waitForCondition(
      () => ctrl.getDiagnostics().some((d) => d.code === 'KERNEL_BOOT_SKIPPED'),
      { label: 'ctrl KERNEL_BOOT_SKIPPED diagnostic' }
    );

    // Unclaimed IPC checks across all channels
    ipcOnHandlers.get(IPC_CHANNELS.REPORT_ERROR)(frameEv, null);
    ipcOnHandlers.get(IPC_CHANNELS.REPORT_ERROR)(frameEv, { docGenId: 999 });
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.PORTAL_CLAIM)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.PORTAL_CLAIM)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.SAVE_SETTINGS)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.SAVE_SETTINGS)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.CONFIG_READ)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.CONFIG_READ)(frameEv, { docGenId: 999, scopeId: 's1' }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.CONFIG_WRITE)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.CONFIG_WRITE)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_STATE)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_ROTATE_REMOTE_TOKEN)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE)(frameEv, { docGenId: 999 }).ok, false);
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.NET_FETCH)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandleHandlers.get(IPC_CHANNELS.NET_FETCH)(frameEv, { docGenId: 999 }).ok, false);
    for (const ch of [
      IPC_CHANNELS.SECRETS_SET,
      IPC_CHANNELS.SECRETS_GET,
      IPC_CHANNELS.SECRETS_HAS,
      IPC_CHANNELS.SECRETS_DELETE,
      IPC_CHANNELS.SECRETS_LIST,
    ]) {
      assert.equal(ipcHandleHandlers.get(ch)(frameEv, null).reason, 'ERR_INVALID_PAYLOAD');
      assert.equal(ipcHandleHandlers.get(ch)(frameEv, { docGenId: 999 }).ok, false);
    }

    // Second controller WITH kernelBundleSource to exercise claimed IPC + dynamic net fetch + secret resolution error
    const ipcOn2 = new Map();
    const ipcHandle2 = new Map();
    const app2 = new EventEmitter();
    app2.isReady = () => true;
    app2.whenReady = () => Promise.resolve();
    ctrl2 = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsDir,
        settingsDataDir: settingsDir,
        trustPolicyPath,
        kernelBundleSource: '/* kernel */',
        profile: { id: 'test-host', forbiddenNetHosts: ['forbidden.example.com'] },
      },
      {
        app: app2,
        session,
        ipcMain: {
          on: (c, f) => ipcOn2.set(c, f),
          handle: (c, f) => ipcHandle2.set(c, f),
          removeHandler: (c) => ipcHandle2.delete(c),
        },
        httpModule: fakeHttp,
        httpsModule: fakeHttps,
        bridgeHttpModule: fakeBridgeHttp.httpModule,
        netLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
        runBuildRemote: async () => ({ ok: true }),
      }
    );
    ctrl2.start();
    capturedNonce = null;
    ctrl2.attachWebContents(wc);
    wc.emit('dom-ready');
    await waitForCondition(
      () => {
        const states = ctrl2.getAddonLifecycleStates();
        if (states['p-net'] === 'FAILED') {
          assert.fail(`p-net entered FAILED state unexpectedly; diagnostics=${JSON.stringify(ctrl2.getDiagnostics())}`);
        }
        return Boolean(capturedNonce) && states['p-net'] === 'ACTIVE';
      },
      {
        label: () =>
          `ctrl2 nonce & p-net ACTIVE binding (capturedNonce=${Boolean(capturedNonce)}, states=${JSON.stringify(
            ctrl2.getAddonLifecycleStates()
          )}, diagnostics=${JSON.stringify(ctrl2.getDiagnostics())})`,
      }
    );

    const claimEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn2.get(IPC_CHANNELS.CLAIM_NONCE)(claimEv, capturedNonce);
    assert.equal(claimEv.returnValue.ok, true);
    const docGenId = claimEv.returnValue.docGenId;

    // Claimed IPC invalid payloads & unbound plugins
    assert.equal(ipcHandle2.get(IPC_CHANNELS.SAVE_SETTINGS)(claimEv, { docGenId, pluginId: '', rawJson: null }).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.SAVE_SETTINGS)(claimEv, { docGenId, pluginId: 'other', rawJson: '{}' }).reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.CONFIG_READ)(claimEv, { docGenId, pluginId: '', scopeId: '' }).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.CONFIG_READ)(claimEv, { docGenId, pluginId: 'p-net', scopeId: 's1' }).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.CONFIG_WRITE)(claimEv, { docGenId, pluginId: '', scopeId: '', rawJson: null }).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.CONFIG_WRITE)(claimEv, { docGenId, pluginId: 'p-net', scopeId: 's1', rawJson: '{}' }).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle2.get(IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE)(claimEv, { docGenId })).ok, true);
    assert.equal(ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, { docGenId, pluginId: '', url: '' }).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, { docGenId, pluginId: 'unbound', url: 'https://a.com' }).reason, 'ERR_NET_NOT_DECLARED');
    for (const ch of [
      IPC_CHANNELS.SECRETS_SET,
      IPC_CHANNELS.SECRETS_GET,
      IPC_CHANNELS.SECRETS_HAS,
      IPC_CHANNELS.SECRETS_DELETE,
      IPC_CHANNELS.SECRETS_LIST,
    ]) {
      assert.equal(ipcHandle2.get(ch)(claimEv, { docGenId, pluginId: 'p-net', key: 'k', value: 'v' }).reason, 'ERR_SECRETS_NOT_DECLARED');
    }

    // SECURITY: Plugin-writable settingsBridge MUST NOT self-approve dynamic loopback ports or HTTPS hosts
    const deniedLoopFetch = await ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, {
      docGenId,
      pluginId: 'p-net',
      url: 'http://127.0.0.1:18083/ping',
    });
    assert.equal(deniedLoopFetch.ok, false);
    assert.equal(deniedLoopFetch.reason, 'ERR_NET_LOOPBACK_PORT_NOT_ALLOWED:18083');

    const deniedDynHttps = await ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, {
      docGenId,
      pluginId: 'p-net',
      url: 'https://cloud.example.com/test',
    });
    assert.equal(deniedDynHttps.ok, false);
    assert.equal(deniedDynHttps.reason, 'ERR_NET_HOST_NOT_ALLOWED:cloud.example.com');

    // Host-owned host-preferences.json netApprovals grants dynamic loopback port & dynamic HTTPS host!
    fs.writeFileSync(
      path.join(settingsDir, 'host-preferences.json'),
      JSON.stringify({
        schemaVersion: 1,
        netApprovals: {
          'p-net': {
            loopbackPorts: [18083],
            approvedHttpsHosts: ['https://cloud.example.com/v1', 'plain.example.com'],
          },
        },
      }),
      'utf8'
    );
    const loopFetch = await ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, {
      docGenId,
      pluginId: 'p-net',
      url: 'http://127.0.0.1:18083/ping',
    });
    assert.equal(loopFetch.ok, true);

    const dynHttpsFetch = await ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, {
      docGenId,
      pluginId: 'p-net',
      url: 'https://cloud.example.com/test',
    });
    assert.equal(dynHttpsFetch.ok, true);

    // secretHeaders when plugin has no secretsBinding -> ERR_SECRETS_NOT_DECLARED (hits line 321-322)
    const noSecFetch = await ipcHandle2.get(IPC_CHANNELS.NET_FETCH)(claimEv, {
      docGenId,
      pluginId: 'p-net',
      url: 'https://static.example.com/test',
      secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
    });
    assert.equal(noSecFetch.ok, false);
    assert.equal(noSecFetch.reason, 'ERR_SECRETS_NOT_DECLARED');

    // Trigger will-quit on app2
    app2.emit('will-quit');
    await new Promise((r) => setTimeout(r, 15));

    // Corrupted trust policy + app.whenReady rejection (PRELOAD_SCHEDULE_ERR) + initMain idempotency
    fs.writeFileSync(trustPolicyPath, '{bad', 'utf8');
    const app3 = new EventEmitter();
    app3.isReady = () => false;
    let readyCalls = 0;
    app3.whenReady = () => {
      readyCalls += 1;
      return readyCalls === 1 ? Promise.reject(new Error('READY_REJECTED')) : Promise.resolve();
    };
    initCtrl = initMain(
      app3,
      { trustPolicyPath, kernelBundleSource: '' },
      {
        session: { defaultSession },
        ipcMain: { on() {}, handle() {}, removeHandler() {} },
        bridgeHttpModule: fakeBridgeHttp.httpModule,
      }
    );
    assert.equal(initMain(app3, {}), initCtrl);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(initCtrl.getDiagnostics().some((d) => d.code === 'PRELOAD_SCHEDULE_ERR'));
  } finally {
    if (ctrl) await ctrl.dispose();
    if (ctrl2) await ctrl2.dispose();
    if (initCtrl) await initCtrl.dispose();
    if (prevSym === undefined) delete globalThis[MAIN_INIT_SYMBOL];
    else globalThis[MAIN_INIT_SYMBOL] = prevSym;
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 5. host-admin-service.js
// ============================================================================

test('TC-COV95-HAS-01: host-admin-service PATH/CLI/prefs/bundle/rebuild edge cases', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-has-');
  try {
    // isCommandOnPath: linux platform, win32 PATHEXT edge cases, dir collision, empty PATH
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeLinuxBin = path.join(binDir, 'my-cli');
    fs.writeFileSync(fakeLinuxBin, '#!/bin/sh\n', { mode: 0o755 });
    const fakeWinEntry = path.join(binDir, 'my-cli-entry.js');
    fs.writeFileSync(fakeWinEntry, "'use strict';\n", 'utf8');
    const fakeWinBin = path.join(binDir, 'my-cli.cmd');
    fs.writeFileSync(fakeWinBin, '@echo off\r\n"%_prog%" "%dp0%\\my-cli-entry.js" %*\r\n', 'utf8');
    fs.mkdirSync(path.join(binDir, 'dir-as-cmd.cmd'), { recursive: true });

    if (process.platform === 'win32') {
      assert.equal(isCommandOnPath('package.json', { pathEnv: '.', platform: 'linux' }), false);
      assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, platform: 'linux' }), true);
    } else {
      fs.chmodSync(fakeLinuxBin, 0o755);
      assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, platform: 'linux' }), true);
    }
    assert.equal(isCommandOnPath('my-cli.cmd', { pathEnv: binDir, pathExtEnv: 'NODOT;.CMD;.cmd', platform: 'win32' }), true);
    assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, pathExtEnv: 'NODOT', platform: 'win32' }), true);
    assert.equal(isCommandOnPath('dir-as-cmd', { pathEnv: binDir, pathExtEnv: '.CMD', platform: 'win32' }), false);
    assert.equal(isCommandOnPath('my-cli', { pathEnv: ';;;', platform: 'win32' }), false);
    assert.equal(isCommandOnPath('bad;cmd', { pathEnv: binDir, platform: 'win32' }), false);

    // normalizeHostLocaleValue
    assert.equal(normalizeHostLocaleValue('ko-KR'), 'ko');
    assert.equal(normalizeHostLocaleValue('en-US'), 'en');
    assert.equal(normalizeHostLocaleValue('ja-JP'), 'ja-JP');
    assert.equal(normalizeHostLocaleValue('invalid locale!'), null);

    // readHostCliMetaFile edge cases
    const metaDir = path.join(tmpDir, 'meta-is-dir');
    fs.mkdirSync(metaDir, { recursive: true });
    assert.equal(readHostCliMetaFile(metaDir).error, 'ERR_HOST_CLI_META_NON_REGULAR_OR_SYMLINK');

    const bigMeta = path.join(tmpDir, 'big-meta.json');
    fs.writeFileSync(bigMeta, ' '.repeat(17000), 'utf8');
    assert.equal(readHostCliMetaFile(bigMeta).error, 'ERR_HOST_CLI_META_TOO_LARGE');

    const arrMeta = path.join(tmpDir, 'arr-meta.json');
    fs.writeFileSync(arrMeta, '[1,2]', 'utf8');
    assert.equal(readHostCliMetaFile(arrMeta).error, 'ERR_HOST_CLI_META_INVALID_ROOT');

    const dirCliMeta = path.join(tmpDir, 'dir-cli-meta.json');
    fs.writeFileSync(dirCliMeta, JSON.stringify({ cliEntryPath: metaDir }), 'utf8');
    assert.equal(readHostCliMetaFile(dirCliMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    const validCliFile = path.join(tmpDir, 'cli.js');
    fs.writeFileSync(validCliFile, 'console.log("hi");', 'utf8');
    const missingNodeMeta = path.join(tmpDir, 'missing-node-meta.json');
    fs.writeFileSync(
      missingNodeMeta,
      JSON.stringify({ cliEntryPath: validCliFile, nodeExecPath: path.join(tmpDir, 'no-node.exe') }),
      'utf8'
    );
    const metaRes = readHostCliMetaFile(missingNodeMeta);
    assert.equal(metaRes.ok, true);
    assert.equal(metaRes.nodeExecPath, null);

    // resolveBuildRemoteCommand & resolveServeRemoteCommand unsafe inputs
    const buildUnsafe = resolveBuildRemoteCommand({
      cliCommandName: 'bad;cmd',
      remoteDistDir: 'bad;dir',
      pathEnv: '',
    });
    assert.equal(buildUnsafe.command, 'addon-host --build-remote');
    const serveRes = resolveServeRemoteCommand({ remoteDistDir: null, pathEnv: '' });
    assert.equal(serveRes.command, 'addon-host --serve-remote');

    // readRemotePreferencesFile edge cases & isAddonEnabledInRemotePreferences
    const bigPrefs = path.join(tmpDir, 'big-prefs.json');
    fs.writeFileSync(bigPrefs, ' '.repeat(70000), 'utf8');
    assert.equal(readRemotePreferencesFile(bigPrefs).error, 'ERR_REMOTE_PREFS_TOO_LARGE');

    const arrPrefs = path.join(tmpDir, 'arr-prefs.json');
    fs.writeFileSync(arrPrefs, '[]', 'utf8');
    assert.equal(readRemotePreferencesFile(arrPrefs).error, 'ERR_REMOTE_PREFS_INVALID_ROOT');

    const mixedPrefs = path.join(tmpDir, 'mixed-prefs.json');
    fs.writeFileSync(
      mixedPrefs,
      JSON.stringify({
        updatedAt: 123,
        addons: {
          'bad id!': { enabled: false },
          'bool-off': false,
          'obj-on': { enabled: true, updatedAt: 99 },
        },
      }),
      'utf8'
    );
    const rp = readRemotePreferencesFile(mixedPrefs);
    assert.equal(rp.ok, true);
    assert.equal(rp.addons['bool-off'].enabled, false);
    assert.equal(rp.addons['obj-on'].updatedAt, null);
    assert.equal(isAddonEnabledInRemotePreferences(null, 'p1'), true);
    assert.equal(isAddonEnabledInRemotePreferences(rp, 'bool-off'), false);

    // writeJsonFileAtomic retry & error cleanup
    const origRename = fs.renameSync;
    try {
      let calls = 0;
      fs.renameSync = (s, d) => {
        calls += 1;
        if (calls === 1) {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        }
        return origRename(s, d);
      };
      assert.equal(writeRemotePreferencesFileAtomic(path.join(tmpDir, 'rp-out.json'), { schemaVersion: 1 }).ok, true);

      fs.renameSync = () => {
        const e = new Error('EXDEV_PREF');
        e.code = 'EXDEV';
        throw e;
      };
      const failW = writeHostPreferencesFileAtomic(path.join(tmpDir, 'hp-out.json'), { schemaVersion: 1 });
      assert.equal(failW.ok, false);
      assert.equal(failW.reason, 'ERR_HOST_PREFS_WRITE_FAILED');
      assert.equal(failW.reason.includes('EXDEV_PREF'), false);
    } finally {
      fs.renameSync = origRename;
    }

    // readHostPreferencesFile edge cases
    const badHostPrefs = path.join(tmpDir, 'bad-hp.json');
    fs.writeFileSync(badHostPrefs, JSON.stringify({ hostLocale: 'ko', updatedAt: 42 }), 'utf8');
    const hp = readHostPreferencesFile(badHostPrefs);
    assert.equal(hp.ok, true);
    assert.equal(hp.hostLocale, 'ko');
    assert.equal(hp.updatedAt, null);

    // readRemoteBundleStatus edge cases: missing manifest, empty manifest, unsafe file names, valid lib/meta/ext
    const emptyDist = path.join(tmpDir, 'empty-dist');
    fs.mkdirSync(emptyDist, { recursive: true });
    assert.equal(readRemoteBundleStatus(emptyDist).built, false);

    fs.writeFileSync(path.join(emptyDist, 'build-manifest.json'), JSON.stringify({}), 'utf8');
    assert.equal(readRemoteBundleStatus(emptyDist).built, false);

    const fullDist = path.join(tmpDir, 'full-dist');
    fs.mkdirSync(path.join(fullDist, 'ext'), { recursive: true });
    fs.writeFileSync(path.join(fullDist, 'host.user.js'), '// user', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'host.lib.js'), '// lib', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'host.meta.js'), '// meta', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'ext', 'manifest.json'), JSON.stringify({ manifest_version: 3 }), 'utf8');
    fs.writeFileSync(path.join(fullDist, 'ext', 'cs.js'), '// cs', 'utf8');
    fs.writeFileSync(
      path.join(fullDist, 'build-manifest.json'),
      JSON.stringify({
        buildSha8: '12345678',
        mode: 'modular',
        addons: [null, {}, { pluginId: 'p-a', version: '1.0.0', rendererSha256: 'abc' }],
        files: {
          '../escape.user.js': {},
          'host.lib.js': {},
          'host.meta.js': {},
        },
        extension: {
          dir: 'ext',
          manifestFile: 'ext/manifest.json',
          contentScriptFile: 'ext/cs.js',
        },
      }),
      'utf8'
    );
    const rbStatus = readRemoteBundleStatus(fullDist);
    assert.equal(rbStatus.built, true);
    assert.equal(rbStatus.hasUserscript, false); // '../escape.user.js' rejected by resolveSafeChildPath
    assert.equal(rbStatus.hasHostLib, true);
    assert.equal(rbStatus.hasUserscriptMeta, true);
    assert.equal(rbStatus.hasExtension, true);

    // createHostAdminService: getState offline configBridge vs remote opt-in, configure/rotate, execBuildRemoteCli, write failures
    const diags = [];
    const addonsDir = path.join(tmpDir, 'svc-addons');
    const pluginsDir = path.join(tmpDir, 'svc-plugins');
    fs.mkdirSync(path.join(pluginsDir, 'cb-local'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-remote'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-local', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-remote', 'src'), { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'cb-local', 'src', 'index.js'), 'module.exports = function () {};', 'utf8');
    fs.writeFileSync(path.join(pluginsDir, 'cb-remote', 'src', 'index.js'), 'module.exports = function () {};', 'utf8');

    const rawManifests = [
      {
        source: 'cb-local.json',
        manifest: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'cb-local',
          displayName: 'CB Local',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          isolation: { noTranslate: false, i18nSelfManaged: false },
          configBridge: { scopes: [{ scopeId: 'host:scope1', access: 'ro' }] },
        },
      },
      {
        source: 'cb-remote.json',
        manifest: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'cb-remote',
          displayName: 'CB Remote',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          compatibility: { hostProfiles: ['remote-web'] },
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          isolation: { noTranslate: false, i18nSelfManaged: false },
          configBridge: { scopes: [{ scopeId: 'host:scope1', access: 'ro' }] },
        },
      },
    ];

    const svc = createHostAdminService({
      profile: { remoteProfileId: 'remote-web' },
      addonsDir,
      pluginsRootDir: pluginsDir,
      remotePrefsPath: metaDir, // directory -> causes write failure
      hostPrefsPath: metaDir, // directory -> causes read/write failure
      remoteDistDir: fullDist,
      strictTrustPolicy: false,
      fsPort: createNodeFileSystemPort(),
      cliCommandName: 'my-cli',
      pathEnv: binDir,
      platform: 'win32',
      loadRawManifests: () => rawManifests,
      planDesktopAddons: () => ({}),
      getLifecycleStates: () => null,
      remoteBridgeServer: {
        getStatus: () => ({ enabled: false }),
        configure: async () => ({ ok: false, reason: 'ERR_CFG' }),
        rotateToken: () => ({ ok: false, reason: 'ERR_ROT' }),
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    const st = svc.getState();
    assert.equal(st.ok, true);
    const localItem = st.addons.find((a) => a.pluginId === 'cb-local');
    const remoteItem = st.addons.find((a) => a.pluginId === 'cb-remote');
    assert.equal(localItem.remoteBlockedReason, 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE');
    assert.equal(remoteItem.remoteEligible, true);

    assert.equal((await svc.configureRemoteBridge({})).reason, 'ERR_CFG');
    assert.equal(svc.rotateRemoteBridgeToken().reason, 'ERR_ROT');
    assert.equal(svc.setRemoteAddonPreference('cb-remote', false).ok, false);
    assert.equal(svc.getHostLocale(), null);
    assert.equal(svc.setHostLocale('ko').ok, false);

    // execBuildRemoteCli via PATH with mocked childProcess.execFile (both ok and err)
    const origExecFile = childProcess.execFile;
    try {
      childProcess.execFile = (_file, _args, _opts, cb) => cb(null, 'built ok', '');
      const rebOk = await svc.rebuildRemoteBundle();
      assert.equal(rebOk.ok, true);

      childProcess.execFile = (_file, _args, _opts, cb) => cb(new Error('CMD_FAIL'), '', 'stderr msg');
      const rebErr = await svc.rebuildRemoteBundle();
      assert.equal(rebErr.ok, false);
      assert.equal(rebErr.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
    } finally {
      childProcess.execFile = origExecFile;
    }

    // rebuildRemoteBundle when runBuildRemote throws enforces Zero-Raw-Echo closed code
    const svcThrow = createHostAdminService({
      runBuildRemote: async () => {
        throw new Error('REBUILD_BOOM');
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    const rebThrow = await svcThrow.rebuildRemoteBundle();
    assert.equal(rebThrow.ok, false);
    assert.equal(rebThrow.reason, 'ERR_BUILD_REMOTE_FAILED');
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 6. settings-bridge.js
// ============================================================================

test('TC-COV95-SB-01: settings-bridge FS/TOCTOU faults, rename retry, debounce, reconnect, and syncPlugins', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-sb-');
  let bridge = null;
  let bridge2 = null;
  try {
    const filePath = path.join(tmpDir, 'app-settings.json');
    fs.writeFileSync(filePath, JSON.stringify({ theme: 'dark' }), 'utf8');

    // readSettingsFileSnapshot edge cases
    assert.equal(readSettingsFileSnapshot(null, { fileName: 'app-settings.json' }).reason, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
    assert.equal(readSettingsFileSnapshot(tmpDir, { fileName: '' }).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal(readSettingsFileSnapshot(tmpDir, { fileName: 'trust-policy.json' }).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json', maxBytes: 9999999 }, { reservedFilePaths: 'not-arr' }).status,
      'ok'
    );

    // Symlink, realpath fail (transient), realpath escape, realTarget reserved, fstat non-file/too-large, readSync overflow
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, {
        fsImpl: { ...fs, lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 10 }) },
      }).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    const rpErr = readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, {
      fsImpl: {
        ...fs,
        realpathSync() {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        },
      },
    });
    assert.equal(rpErr.reason, 'ERR_SETTINGS_REALPATH_FAILED');
    assert.equal(rpErr.transient, true);

    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, {
        fsImpl: {
          ...fs,
          realpathSync(p) {
            if (path.resolve(p) === path.resolve(filePath)) return path.join(os.tmpdir(), 'outside', 'app-settings.json');
            return fs.realpathSync(p);
          },
        },
      }).reason,
      'ERR_SETTINGS_REALPATH_ESCAPE'
    );

    const reservedFile = path.join(tmpDir, 'reserved-extra.json');
    fs.writeFileSync(reservedFile, '{}', 'utf8');
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, {
        reservedFilePaths: ['', reservedFile],
        fsImpl: {
          ...fs,
          realpathSync(p) {
            if (path.resolve(p) === path.resolve(filePath)) return fs.realpathSync(reservedFile);
            return fs.realpathSync(p);
          },
        },
      }).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, {
        fsImpl: {
          ...fs,
          fstatSync: () => ({ isFile: () => false, size: 10 }),
          closeSync(fd) {
            fs.closeSync(fd);
            throw new Error('CLOSE_IGN');
          },
        },
      }).reason,
      'ERR_SETTINGS_NOT_REGULAR_FILE'
    );
    const realAppStat = fs.lstatSync(filePath, { bigint: true });
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json', maxBytes: 1024 }, {
        fsImpl: {
          ...fs,
          fstatSync: (_fd, opts) => ({
            isFile: () => true,
            dev: opts && opts.bigint ? realAppStat.dev : Number(realAppStat.dev),
            ino: opts && opts.bigint ? realAppStat.ino : Number(realAppStat.ino),
            nlink: opts && opts.bigint ? 1n : 1,
            size: opts && opts.bigint ? 2048n : 2048,
          }),
        },
      }).reason,
      'ERR_SETTINGS_FILE_TOO_LARGE'
    );
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json', maxBytes: 1024 }, {
        fsImpl: {
          ...fs,
          fstatSync: (_fd, opts) => ({
            isFile: () => true,
            dev: opts && opts.bigint ? realAppStat.dev : Number(realAppStat.dev),
            ino: opts && opts.bigint ? realAppStat.ino : Number(realAppStat.ino),
            nlink: opts && opts.bigint ? 1n : 1,
            size: opts && opts.bigint ? 10n : 10,
          }),
          readSync(_fd, buf, off, len) {
            buf.fill(65, off, off + len);
            return len;
          },
        },
      }).reason,
      'ERR_SETTINGS_FILE_TOO_LARGE'
    );

    // writeSettingsFileSnapshot edge cases
    assert.equal(writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, 42).reason, 'ERR_SETTINGS_INVALID_JSON');
    const compactObj = {};
    for (let i = 0; i < 95; i += 1) compactObj[`k${i}`] = i;
    assert.equal(
      writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json', maxBytes: 1024 }, JSON.stringify(compactObj)).reason,
      'ERR_SETTINGS_FILE_TOO_LARGE'
    );
    assert.equal(
      writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, '{"a":1}', {
        fsImpl: { ...fs, lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false }) },
      }).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    assert.equal(
      writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, '{"a":1}', {
        fsImpl: {
          ...fs,
          lstatSync() {
            const e = new Error('EACCES');
            e.code = 'EACCES';
            throw e;
          },
        },
      }).reason,
      'ERR_SETTINGS_STAT_FAILED'
    );

    // Rename EBUSY retry with Atomics.wait fallback + non-transient failure cleanup
    const origWait = Atomics.wait;
    try {
      Atomics.wait = () => {
        throw new Error('NO_SAB');
      };
      let rn = 0;
      const wOk = writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, '{"v":2}', {
        fsImpl: {
          ...fs,
          renameSync(s, d) {
            rn += 1;
            if (rn === 1) {
              const e = new Error('EBUSY');
              e.code = 'EBUSY';
              throw e;
            }
            return fs.renameSync(s, d);
          },
        },
      });
      assert.equal(wOk.ok, true);
      assert.equal(rn, 2);
    } finally {
      Atomics.wait = origWait;
    }

    const wFail = writeSettingsFileSnapshot(tmpDir, { fileName: 'app-settings.json' }, '{"v":3}', {
      fsImpl: {
        ...fs,
        renameSync() {
          const e = new Error('EXDEV');
          e.code = 'EXDEV';
          throw e;
        },
      },
    });
    assert.equal(wFail.ok, false);
    assert.equal(wFail.reason, 'ERR_SETTINGS_WRITE_FAILED');

    // createSettingsBridge: debounce watch refresh, watcher error + sync throw + missing dir reconnect & recovery, callback throw, syncPlugins rebind
    const diags = [];
    let dirExists = false;
    let watchMode = 'throw';
    let fakeWatcher = null;
    let fakeWatchListener = null;
    let transientRead = false;

    const fakeFs = {
      ...fs,
      existsSync(p) {
        if (path.resolve(p) === path.resolve(tmpDir)) return dirExists;
        return fs.existsSync(p);
      },
      lstatSync(p, opts) {
        if (!dirExists && path.resolve(p) === path.resolve(tmpDir)) {
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        }
        if (transientRead && path.resolve(p) === path.resolve(filePath)) {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        }
        return fs.lstatSync(p, opts);
      },
      watch(_dir, _opts, listener) {
        if (watchMode === 'throw') {
          throw new Error('WATCH_START_FAIL');
        }
        fakeWatchListener = listener;
        fakeWatcher = new EventEmitter();
        fakeWatcher.close = () => {};
        return fakeWatcher;
      },
    };

    bridge = createSettingsBridge({
      settingsDataDir: tmpDir,
      debounceMs: 15,
      transientRetryDelaysMs: [15],
      postErrorRetryDelaysMs: [15],
      watcherReconnectBaseMs: 15,
      watcherReconnectMaxMs: 30,
      onSnapshotChange: () => {
        throw new Error('CB_BOOM');
      },
      fsImpl: fakeFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    // Missing dir schedules reconnect
    bridge.readSnapshotForPlugin('p1', { fileName: 'app-settings.json' });
    assert.equal(bridge.getStatus().watcherReconnectPending, true);

    // Dir appears, but watch throws synchronously -> logs SETTINGS_BRIDGE_WATCH_START_ERR and reschedules
    dirExists = true;
    await new Promise((r) => setTimeout(r, 35));
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_WATCH_START_ERR'));

    // Next reconnect succeeds and recovers!
    watchMode = 'ok';
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(bridge.getStatus().watcherActive, true);

    // Trigger debounced watch event after modifying file -> onSnapshotChange throws (SETTINGS_BRIDGE_CALLBACK_ERR)
    fs.writeFileSync(filePath, JSON.stringify({ theme: 'light' }), 'utf8');
    fakeWatchListener('change', 'app-settings.json');
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_CALLBACK_ERR'));

    // Emit watcher 'error' -> closes and schedules reconnect
    fakeWatcher.emit('error', new Error('WATCH_RUNTIME_ERR'));
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_WATCH_ERR'));

    // Transient read arms retryTimer, then syncPlugins changes maxBytes -> clears retryTimer and re-evaluates!
    transientRead = true;
    bridge.refreshNow();
    transientRead = false;
    bridge.syncPlugins([{ pluginId: 'p1', fileName: 'app-settings.json', maxBytes: 8192 }]);
    assert.equal(bridge.getLastSnapshot('p1').status, 'ok');
    assert.equal(bridge.getLastSnapshot('missing'), null);
    assert.equal(bridge.writeSnapshotForPlugin('', { fileName: 'app-settings.json' }, '{}').reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');

    bridge.dispose();
    assert.equal(bridge.writeSnapshotForPlugin('p1', { fileName: 'app-settings.json' }, '{}').reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');
    assert.equal(bridge.getLastSnapshot('p1'), null);

    // Null settingsDataDir status branch
    bridge2 = createSettingsBridge({ settingsDataDir: null });
    assert.equal(bridge2.getStatus().settingsDataDir, null);
  } finally {
    if (bridge) bridge.dispose();
    if (bridge2) bridge2.dispose();
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 7. update-survival-hook.js
// ============================================================================

test('TC-COV95-USH-01: update-survival-hook validation, ACK wait, meta faults, readonly targets, and cache wrapping', () => {
  const tmpDir = makeTmpDir('extenra-cov95-ush-');
  const hooksToDispose = [];
  const trackedAckArtifacts = [];
  try {
    // isValidExternalNodeBinary edge cases
    assert.equal(isValidExternalNodeBinary('', { platform: 'win32' }), false);
    assert.equal(isValidExternalNodeBinary('relative/node.exe', { platform: 'win32' }), false);

    const linuxDir = path.join(tmpDir, 'linux-bin');
    fs.mkdirSync(linuxDir, { recursive: true });
    const fakeLinuxNode = path.join(linuxDir, 'node');
    fs.writeFileSync(fakeLinuxNode, 'bin', 'utf8');
    const dirNamedNode = path.join(tmpDir, 'node');
    fs.mkdirSync(dirNamedNode, { recursive: true });

    assert.equal(isValidExternalNodeBinary(fakeLinuxNode, { platform: 'linux' }), true);
    assert.equal(isValidExternalNodeBinary(dirNamedNode, { platform: 'linux' }), false);
    assert.equal(
      isValidExternalNodeBinary(fakeLinuxNode, { platform: 'linux', electronExecPath: path.join(linuxDir, 'electron') }),
      false
    );

    // waitForAckFileSync using real sleepSyncBounded (both normal & Atomics.wait fallback)
    const missingAck = path.join(tmpDir, 'never-ready.ack');
    assert.equal(waitForAckFileSync(missingAck, 15), false);
    const origWait = Atomics.wait;
    try {
      Atomics.wait = () => {
        throw new Error('NO_SAB');
      };
      assert.equal(waitForAckFileSync(missingAck, 12), false);
    } finally {
      Atomics.wait = origWait;
    }

    // Invalid updateSurvival config logs UPDATE_SURVIVAL_CONFIG_REJECTED
    const diags = [];
    const badCfgHook = createUpdateSurvivalHook({
      updateSurvival: { updaterModule: 123 },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    hooksToDispose.push(badCfgHook);
    assert.equal(badCfgHook.install(), false);
    assert.ok(diags.some((d) => d.c === 'UPDATE_SURVIVAL_CONFIG_REJECTED'));

    const validCfg = {
      updaterModule: 'fake-updater',
      method: 'quitAndInstall',
      platforms: ['win32', 'linux'],
      ackTimeoutMs: 25,
      waitTimeoutMs: 5000,
    };

    // Missing moduleApi._load -> install returns false
    const noLoadHook = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      platform: 'win32',
      moduleApi: {},
    });
    hooksToDispose.push(noLoadHook);
    assert.equal(noLoadHook.install(), false);

    // resolveHandoffMeta failure paths: null hostDataDir, array meta, relative cliEntry, missing cliEntry, no external node
    const noDirHook = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: null,
      platform: 'linux',
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    hooksToDispose.push(noDirHook);
    assert.equal(noDirHook.trySpawnHandoffHelper(), false);
    assert.equal(noDirHook.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    const hostDir = path.join(tmpDir, 'host-data');
    fs.mkdirSync(hostDir, { recursive: true });
    const metaPath = path.join(hostDir, HOST_CLI_META_FILENAME);

    const hMeta = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: hostDir,
      platform: 'linux',
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    hooksToDispose.push(hMeta);

    fs.writeFileSync(metaPath, '[]', 'utf8');
    assert.equal(hMeta.trySpawnHandoffHelper(), false);
    assert.equal(hMeta.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: 'relative/cli.js' }), 'utf8');
    assert.equal(hMeta.trySpawnHandoffHelper(), false);
    assert.equal(hMeta.getStatus().lastHandoff.reason, 'ERR_CLI_ENTRY_MISSING');

    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: path.join(tmpDir, 'does-not-exist.js') }), 'utf8');
    assert.equal(hMeta.trySpawnHandoffHelper(), false);
    assert.equal(hMeta.getStatus().lastHandoff.reason, 'ERR_CLI_ENTRY_NOT_FOUND');

    const cliFile = path.join(tmpDir, 'cli-entry.js');
    fs.writeFileSync(cliFile, '// cli', 'utf8');
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: path.join(tmpDir, 'bad-node') }), 'utf8');
    assert.equal(hMeta.trySpawnHandoffHelper(), false);
    assert.equal(hMeta.getStatus().lastHandoff.reason, 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR');

    // Valid meta: test spawn error with null err, ACK timeout with kill() throwing, and success with null pid
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: fakeLinuxNode }), 'utf8');

    const trackAckArgs = (args) => {
      const ackIdx = Array.isArray(args) ? args.indexOf('--ack-file') : -1;
      if (ackIdx >= 0 && typeof args[ackIdx + 1] === 'string') {
        trackedAckArtifacts.push(args[ackIdx + 1], `${args[ackIdx + 1]}.cancel`);
      }
    };
    const hSpawnNullErr = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: hostDir,
      platform: 'linux',
      sleepSyncFn: () => {},
      spawnFn: (_bin, args) => {
        trackAckArgs(args);
        const ch = new EventEmitter();
        ch.unref = () => {};
        // Emit synchronously before waitForAckFileSync checks
        ch.on = (ev, fn) => {
          if (ev === 'error') fn(null);
        };
        return ch;
      },
    });
    hooksToDispose.push(hSpawnNullErr);
    assert.equal(hSpawnNullErr.trySpawnHandoffHelper(), false);
    assert.equal(hSpawnNullErr.getStatus().lastHandoff.reason, 'ERR_RECONCILE_SPAWN_FAILED');

    const hTimeout = createUpdateSurvivalHook({
      updateSurvival: { ...validCfg, ackTimeoutMs: 10 },
      hostDataDir: hostDir,
      platform: 'linux',
      spawnFn: (_bin, args) => {
        trackAckArgs(args);
        const ackIdx = args.indexOf('--ack-file');
        if (ackIdx >= 0) fs.writeFileSync(args[ackIdx + 1], 'NOT_READY', 'utf8');
        const ch = new EventEmitter();
        ch.kill = () => {
          throw new Error('KILL_ERR');
        };
        return ch;
      },
    });
    hooksToDispose.push(hTimeout);
    assert.equal(hTimeout.trySpawnHandoffHelper(), false);
    assert.equal(hTimeout.getStatus().lastHandoff.reason, 'ERR_RECONCILE_ACK_TIMEOUT');

    // Clean up cancel file left in tmpdir if any
    const hSuccess = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: hostDir,
      platform: 'linux',
      spawnFn: (_bin, args) => {
        trackAckArgs(args);
        const ackIdx = args.indexOf('--ack-file');
        fs.writeFileSync(args[ackIdx + 1], 'READY:123', 'utf8');
        return new EventEmitter(); // no pid
      },
    });
    hooksToDispose.push(hSuccess);
    assert.equal(hSuccess.trySpawnHandoffHelper(), true);
    assert.equal(hSuccess.getStatus().lastHandoff.helperPid, null);

    // Module._load & _cache wrapping: null export, direct export, already wrapped, frozen readonly target, throwing cache getter
    const frozenTarget = Object.freeze({ quitAndInstall() {} });
    const directTarget = { quitAndInstall(a, b) { return [a, b]; } };
    const fakeModApi = {
      _load(req) {
        if (req === 'fake-updater') return frozenTarget;
        return null;
      },
      _cache: {
        '/app/node_modules/fake-updater.js': { exports: directTarget },
        '/app/node_modules/fake-updater/bad': {
          get exports() {
            throw new Error('GETTER_BOOM');
          },
        },
        '/app/node_modules/other/index.js': { exports: {} },
      },
    };
    const hWrap = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: hostDir,
      platform: 'linux',
      moduleApi: fakeModApi,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    hooksToDispose.push(hWrap);
    assert.equal(hWrap.install(), true);
    assert.equal(hWrap.install(), true); // idempotent
    // Trigger _load on frozen target -> UPDATE_SURVIVAL_WRAP_SKIPPED
    fakeModApi._load('fake-updater');
    assert.ok(diags.some((d) => d.c === 'UPDATE_SURVIVAL_WRAP_SKIPPED'));
    // Direct cached target was wrapped and invoking with isForceRunAfter=false passes through
    assert.deepEqual(directTarget.quitAndInstall(true, false), [true, false]);
    // Make property non-writable before dispose to cover dispose catch branch
    Object.defineProperty(directTarget, 'quitAndInstall', { value: directTarget.quitAndInstall, writable: false });
    hWrap.dispose();
  } finally {
    for (const h of hooksToDispose) h.dispose();
    for (const f of trackedAckArtifacts) {
      try { fs.rmSync(f, { force: true }); } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
    }
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 8. renderer-injector.js
// ============================================================================

test('TC-COV95-RI-01: renderer-injector timeout, kernel errors, settings/locale push edge cases, and bindings', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-ri-');
  try {
    const diags = [];
    const originResolver = createHostOriginResolver({
      profile: { allowedUrlHosts: ['127.0.0.1'], defaultSessionOnly: true },
      getDefaultSession: () => 'DEFAULT_SES',
    });

    const pSetDir = path.join(tmpDir, 'p-set');
    const pSetBundleRoot = path.join(pSetDir, 'src');
    fs.mkdirSync(pSetBundleRoot, { recursive: true });
    const scriptPath = path.join(pSetBundleRoot, 'index.js');
    fs.writeFileSync(scriptPath, 'module.exports = function () { console.log("p"); };', 'utf8');
    const pSetBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const scriptBundleSha = snapshotRendererBundleInMemory(pSetDir, pSetBundleSpec).bundleSha256;

    // Case 1: missing kernelBundleSource -> KERNEL_BOOT_SKIPPED
    const injNoKernel = createRendererInjector({
      kernelBundleSource: null,
      originResolver,
      planProvider: () => ({}),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    const wc1 = new EventEmitter();
    wc1.id = 1;
    wc1.session = 'DEFAULT_SES';
    wc1.isDestroyed = () => false;
    wc1.getURL = () => 'http://127.0.0.1:3000/';
    wc1.executeJavaScriptInIsolatedWorld = async () => ({ ok: true });
    injNoKernel.attachWebContents(null);
    injNoKernel.attachWebContents({ id: 2, on() {}, session: 'OTHER_SES' });
    await injNoKernel.scheduleSync(null);
    await injNoKernel.scheduleSync({ id: 2, session: 'OTHER_SES' });
    injNoKernel.attachWebContents(wc1);
    await injNoKernel.scheduleSync(wc1);
    assert.ok(diags.some((d) => d.c === 'KERNEL_BOOT_SKIPPED' && d.d.includes('ERR_KERNEL_SOURCE_MISSING')));

    // Case 2: hostLocaleProvider throws, kernel boot returns ok:false, mid-boot navigation rotation, timeout, enqueue catch
    let execBehavior = 'failBoot';
    let allowUrlThrow = false;
    const wrappedResolver = {
      ...originResolver,
      isAllowedUrl(u) {
        if (allowUrlThrow) throw new Error('ALLOW_URL_BOOM');
        return originResolver.isAllowedUrl(u);
      },
    };
    const inj2 = createRendererInjector({
      kernelBundleSource: '/* string kernel */',
      originResolver: wrappedResolver,
      rendererExecTimeoutMs: 25,
      hostLocaleProvider: () => {
        throw new Error('LOCALE_THROW');
      },
      planProvider: () => ({
        active: [
          {
            pluginId: 'p-set',
            manifest: {
              schemaVersion: 4,
              pluginId: 'p-set',
              version: '1.0.0',
              trustLevel: 'trusted',
              entry: { rendererBundle: pSetBundleSpec },
              settingsBridge: { fileName: 's.json' },
            },
            resolvedEntries: {
              pluginRootDir: pSetDir,
              rendererBundleRoot: pSetBundleRoot,
              rendererBundleEntryFile: scriptPath,
            },
          },
        ],
      }),
      policyProvider: () => ({
        schemaVersion: 2,
        approved: { 'p-set': { rendererMode: 'bundle', rendererBundleSha256: scriptBundleSha } },
      }),
      settingsBridge: {
        readSnapshotForPlugin: () => ({ status: 'ok', revision: 1, sha256: 'aaa', reason: null }),
        syncPlugins: () => {},
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    const wc2 = new EventEmitter();
    wc2.id = 20;
    wc2.session = 'DEFAULT_SES';
    let destroyed2 = false;
    wc2.isDestroyed = () => destroyed2;
    let url2 = 'http://127.0.0.1:3000/';
    wc2.getURL = () => url2;
    let wc2ExecCalls = 0;
    wc2.executeJavaScriptInIsolatedWorld = async (_w, scripts) => {
      wc2ExecCalls += 1;
      const code = scripts[0].code;
      if (execBehavior === 'failBoot') return { ok: false, reason: 'BOOT_DENIED' };
      if (execBehavior === 'rotateMidBoot') {
        originResolver.clearWebContents(20);
        return { ok: true, hasBridge: true };
      }
      if (execBehavior === 'timeout') {
        return new Promise((r) => setTimeout(() => r({ ok: true }), 80));
      }
      if (execBehavior === 'throwPush') {
        throw new Error('PUSH_FAIL');
      }
      if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'r1' };
      if (code.includes('runStagedModuleBundle')) return { ok: true };
      return { ok: true, hasBridge: true };
    };
    inj2.attachWebContents(wc2);

    // failBoot
    await inj2.scheduleSync(wc2);
    assert.ok(diags.some((d) => d.c === 'KERNEL_BOOT_SKIPPED' && d.d.includes('BOOT_DENIED')));

    // rotateMidBoot
    execBehavior = 'rotateMidBoot';
    await inj2.scheduleSync(wc2);
    assert.ok(diags.some((d) => d.c === 'KERNEL_BOOT_SKIPPED' && d.d.includes('ERR_NAVIGATION_ROTATED_MID_KERNEL_BOOT')));

    // timeout inside withExecTimeout (and promise resolves later!)
    execBehavior = 'timeout';
    await inj2.scheduleSync(wc2);
    assert.ok(diags.some((d) => d.c === 'RENDERER_INJECT_QUEUE_ERR' && d.d.includes('ERR_RENDERER_EXEC_TIMEOUT')));

    // enqueue catch from isAllowedUrl throwing
    const beforeAllowThrow = wc2ExecCalls;
    allowUrlThrow = true;
    await inj2.scheduleSync(wc2);
    allowUrlThrow = false;
    assert.equal(wc2ExecCalls - beforeAllowThrow, 0);
    assert.ok(diags.some((d) => d.c === 'RENDERER_INJECT_QUEUE_ERR' && d.d === 'ERR_RENDERER_INJECT_QUEUE_FAILED'));
    assert.equal(diags.some((d) => d.d.includes('ALLOW_URL_BOOM')), false);

    // Boot & inject cleanly
    execBehavior = 'ok';
    await inj2.scheduleSync(wc2);
    assert.equal(inj2.getTrustedSettingsBinding(20, 'p-set').fileName, 's.json');
    assert.equal(inj2.getTrustedSettingsBinding(20, ''), null);
    assert.equal(inj2.getTrustedSettingsBinding(20, 'unknown'), null);
    assert.equal(inj2.getTrustedConfigBinding(20, ''), null);
    assert.equal(inj2.getTrustedSecretsBinding(20, ''), null);
    assert.equal(inj2.getPluginNetBinding(20, ''), null);

    // pushSettingsUpdate: dedup same key, then error on new key, then disallowed URL, then rotated gen, then destroyed
    const beforeDedup = wc2ExecCalls;
    await inj2.pushSettingsUpdate('p-set', { status: 'ok', revision: 1, sha256: 'aaa', reason: null });
    assert.equal(wc2ExecCalls - beforeDedup, 0);

    execBehavior = 'throwPush';
    const beforeThrowSettings = wc2ExecCalls;
    await inj2.pushSettingsUpdate('p-set', { status: 'ok', revision: 2, sha256: 'bbb', reason: null });
    assert.equal(wc2ExecCalls - beforeThrowSettings, 1);
    assert.ok(diags.some((d) => d.c === 'SETTINGS_PUSH_ERR'));

    const beforeNoopLocale = wc2ExecCalls;
    await inj2.pushHostLocaleUpdate(''); // empty locale
    await inj2.pushHostLocaleUpdate('ko', { excludeWcId: 20 }); // excluded
    assert.equal(wc2ExecCalls - beforeNoopLocale, 0);

    const beforeThrowLocale = wc2ExecCalls;
    await inj2.pushHostLocaleUpdate('ko'); // throws HOST_LOCALE_PUSH_ERR
    assert.equal(wc2ExecCalls - beforeThrowLocale, 1);
    assert.ok(diags.some((d) => d.c === 'HOST_LOCALE_PUSH_ERR'));

    // Disallowed URL skips push (strictly 0 executeJavaScriptInIsolatedWorld calls)
    execBehavior = 'ok';
    const beforeEvilUrl = wc2ExecCalls;
    url2 = 'https://evil.example.com/';
    await inj2.pushSettingsUpdate('p-set', { status: 'ok', revision: 3, sha256: 'ccc', reason: null });
    await inj2.pushHostLocaleUpdate('en');
    assert.equal(wc2ExecCalls - beforeEvilUrl, 0);

    // Rotated docGenId skips push (strictly 0 executeJavaScriptInIsolatedWorld calls)
    const beforeRotatedGen = wc2ExecCalls;
    url2 = 'http://127.0.0.1:3000/';
    originResolver.rotateGeneration(20, 'http://127.0.0.1:3002/');
    await inj2.pushSettingsUpdate('p-set', { status: 'ok', revision: 4, sha256: 'ddd', reason: null });
    await inj2.pushHostLocaleUpdate('en');
    assert.equal(wc2ExecCalls - beforeRotatedGen, 0);

    // Destroyed webContents skips push & scheduleSync (strictly 0 executeJavaScriptInIsolatedWorld calls)
    const beforeDestroyed = wc2ExecCalls;
    destroyed2 = true;
    await inj2.pushSettingsUpdate('p-set', null);
    await inj2.pushHostLocaleUpdate('en');
    await inj2.scheduleSync(wc2);
    assert.equal(wc2ExecCalls - beforeDestroyed, 0);

    // recordRendererError cap (>200)
    for (let i = 0; i < 205; i += 1) {
      inj2.recordRendererError(i === 0 ? '' : `p${i}`, i === 0 ? '' : `err${i}`);
    }
    assert.equal(inj2.collectRendererErrors().length, 200);
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 9. trust-verifier.js
// ============================================================================

test('TC-COV95-TV-01: trust-verifier bundle limits, in-memory CJS require edge cases, and error paths', () => {
  const tmpDir = makeTmpDir('extenra-cov95-tv-');
  try {
    // Plugin bundle with node_modules, .git, .txt (ignored), nested dir, .json require, safe builtins
    const pluginDir = path.join(tmpDir, 'p-bundle');
    fs.mkdirSync(path.join(pluginDir, 'node_modules', 'dep'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(pluginDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'node_modules', 'dep', 'x.js'), 'module.exports=1;', 'utf8');
    fs.writeFileSync(path.join(pluginDir, '.git', 'HEAD'), 'ref', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'readme.txt'), 'ignored', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'data.json'), JSON.stringify({ answer: 42 }), 'utf8');
    fs.writeFileSync(
      path.join(pluginDir, 'sub', 'entry.js'),
      `
        const p = require('path');
        const data = require('../data.json');
        module.exports = {
          answer: data.answer,
          joined: p.posix.join('a', 'b'),
          badSpec: () => require(''),
          missingMod: () => require('./does-not-exist'),
        };
      `,
      'utf8'
    );

    const snap = snapshotPluginBundleInMemory(pluginDir);
    assert.equal(snap.files.has('readme.txt'), false);
    assert.equal(snap.files.has('node_modules/dep/x.js'), false);

    // Missing entry in snapshot
    assert.throws(() => executeInMemoryMainHookBundle(snap, 'missing.js'), /ERR_MAIN_HOOK_ENTRY_MISSING_IN_SNAPSHOT/);

    const exp = executeInMemoryMainHookBundle(snap, 'sub/entry.js');
    assert.equal(exp.answer, 42);
    assert.equal(exp.joined, 'a/b');
    assert.throws(() => exp.badSpec(), { code: 'ERR_INVALID_ARG_VALUE' });
    assert.throws(() => exp.missingMod(), { code: 'MODULE_NOT_FOUND' });

    // MAX_BUNDLE_FILES (>256) limit
    const manyFilesDir = path.join(tmpDir, 'many-files');
    fs.mkdirSync(manyFilesDir, { recursive: true });
    for (let i = 0; i < 257; i += 1) {
      fs.writeFileSync(path.join(manyFilesDir, `f${String(i).padStart(3, '0')}.js`), '1;', 'utf8');
    }
    assert.throws(() => snapshotPluginBundleInMemory(manyFilesDir), /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

    // readVerifiedRendererBundle when rendererBundle is missing or points to a non-directory file
    const missingBundleRes = readVerifiedRendererBundle(pluginDir, { pluginId: 'p1', trustLevel: 'restricted' }, {});
    assert.equal(missingBundleRes.ok, false);
    assert.equal(missingBundleRes.reason, 'ERR_MISSING_RENDERER_ENTRY');

    const fileAsRootRes = readVerifiedRendererBundle(
      pluginDir,
      {
        schemaVersion: 4,
        pluginId: 'p1',
        trustLevel: 'restricted',
        entry: { rendererBundle: { rootDir: 'data.json', entryFile: 'index.js', format: 'cjs' } },
      },
      {}
    );
    assert.equal(fileAsRootRes.ok, false);
    assert.equal(fileAsRootRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');

    // loadVerifiedMainHookModule with null policy & with nonexistent pluginRootDir (non-strict)
    const noPol = loadVerifiedMainHookModule(
      path.join(pluginDir, 'sub', 'entry.js'),
      pluginDir,
      { pluginId: 'p1', trustLevel: 'trusted' },
      null,
      { strictTrustPolicy: true }
    );
    assert.equal(noPol.ok, false);
    assert.equal(noPol.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    const badRoot = loadVerifiedMainHookModule(
      path.join(tmpDir, 'no-such-dir', 'entry.js'),
      path.join(tmpDir, 'no-such-dir'),
      { pluginId: 'p1', trustLevel: 'trusted' },
      { approved: {} },
      { strictTrustPolicy: false }
    );
    assert.equal(badRoot.ok, false);
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 10. main-hook-runner.js
// ============================================================================

test('TC-COV95-MHR-01: main-hook-runner export styles, broker disposal guards, timeouts, and trust rejection', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-mhr-');
  try {
    const diags = [];
    const states = new Map();

    // Plugin 1: direct function export returning cleanup fn, tests broker.log defaults & onDispose during disposing
    const p1Dir = path.join(tmpDir, 'p-fn');
    fs.mkdirSync(p1Dir, { recursive: true });
    const p1Entry = path.join(p1Dir, 'hook.js');
    fs.writeFileSync(
      p1Entry,
      `
        module.exports = function(broker) {
          broker.log();
          if (broker.isDisposed()) throw new Error('SHOULD_NOT_BE_DISPOSED');
          return function cleanup() {
            if (!broker.isDisposed()) throw new Error('SHOULD_BE_DISPOSING');
            broker.onDispose(() => {}); // throws ERR_MAIN_HOOK_BROKER_DISPOSED -> logged as MAIN_HOOK_DISPOSE_ERR
          };
        };
      `,
      'utf8'
    );

    // Plugin 2: { activate } export returning { dispose() {} }
    const p2Dir = path.join(tmpDir, 'p-act');
    fs.mkdirSync(p2Dir, { recursive: true });
    const p2Entry = path.join(p2Dir, 'hook.js');
    fs.writeFileSync(
      p2Entry,
      `
        exports.activate = async function(broker) {
          broker.log('info', 'activated');
          return { dispose() { throw new Error('DISPOSE_BOOM'); } };
        };
      `,
      'utf8'
    );

    // Plugin 3: { onMainReady } that times out
    const p3Dir = path.join(tmpDir, 'p-timeout');
    fs.mkdirSync(p3Dir, { recursive: true });
    const p3Entry = path.join(p3Dir, 'hook.js');
    fs.writeFileSync(
      p3Entry,
      `
        exports.onMainReady = function() {
          return new Promise(() => {});
        };
      `,
      'utf8'
    );

    // Plugin 4: empty module exports (no hookFn)
    const p4Dir = path.join(tmpDir, 'p-empty');
    fs.mkdirSync(p4Dir, { recursive: true });
    const p4Entry = path.join(p4Dir, 'hook.js');
    fs.writeFileSync(p4Entry, 'module.exports = {};', 'utf8');

    const runner = createMainHookRunner({
      pluginsRootDir: null, // tests fallback to path.dirname(entryPath)
      strictTrustPolicy: false,
      mainHookTimeoutMs: 25,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
      lifecycleStates: states,
    });

    const addons = [
      { pluginId: 'p-fn', manifest: { pluginId: 'p-fn', trustLevel: 'trusted' }, resolvedEntries: { mainHookScript: p1Entry } },
      { pluginId: 'p-act', manifest: { pluginId: 'p-act', trustLevel: 'trusted' }, resolvedEntries: { mainHookScript: p2Entry } },
      { pluginId: 'p-timeout', manifest: { pluginId: 'p-timeout', trustLevel: 'trusted' }, resolvedEntries: { mainHookScript: p3Entry } },
      { pluginId: 'p-empty', manifest: { pluginId: 'p-empty', trustLevel: 'trusted' }, resolvedEntries: { mainHookScript: p4Entry } },
    ];

    await runner.reconcile(addons, { approved: {} });
    assert.deepEqual(runner.getActivePluginIds().sort(), ['p-act', 'p-empty', 'p-fn']);
    assert.equal(states.get('p-timeout'), LIFECYCLE_STATES.FAILED);
    assert.ok(diags.some((d) => d.c === 'MAIN_HOOK_ACTIVATE_FAILED' && d.d.includes('ERR_MAIN_HOOK_TIMEOUT')));

    // Reconcile again with same addons (alreadyActive branch)
    await runner.reconcile(addons.slice(0, 2), { approved: {} });
    assert.deepEqual(runner.getActivePluginIds().sort(), ['p-act', 'p-fn']);

    // Reconcile with null (disposes remaining; both disposers throw -> MAIN_HOOK_DISPOSE_ERR)
    await runner.reconcile(null, { approved: {} });
    assert.equal(runner.getActivePluginIds().length, 0);
    assert.ok(diags.filter((d) => d.c === 'MAIN_HOOK_DISPOSE_ERR').length >= 2);

    // Reconcile unexpected error catch (173)
    const badAddon = {
      resolvedEntries: { mainHookScript: p1Entry },
      get pluginId() {
        throw new Error('BAD_ADDON_GETTER');
      },
    };
    await runner.reconcile([badAddon], { approved: {} });
    assert.ok(diags.some((d) => d.c === 'MAIN_HOOK_RECONCILE_ERR'));

    // Strict trust policy rejection (111-115)
    const strictRunner = createMainHookRunner({
      pluginsRootDir: tmpDir,
      strictTrustPolicy: true,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
      lifecycleStates: states,
    });
    await strictRunner.reconcile(
      [{ pluginId: 'p-fn', manifest: { pluginId: 'p-fn', trustLevel: 'trusted' }, resolvedEntries: { mainHookScript: p1Entry } }],
      { approved: {} }
    );
    assert.equal(states.get('p-fn'), LIFECYCLE_STATES.FAILED);
    assert.ok(diags.some((d) => d.c === 'MAIN_HOOK_TRUST_REJECTED'));
    await strictRunner.disposeAll();
  } finally {
    rmDirSafe(tmpDir);
  }
});

// ============================================================================
// 11. net-fetch-broker.js
// ============================================================================

test('TC-COV95-NFB-01: net-fetch-broker error, timeout, response size, 303 redirect, and dynamic hook faults', async () => {
  const scenarios = [];
  let seenMethods = [];
  let seenBodies = [];

  const fakeHttps = {
    request(opts, cb) {
      seenMethods.push(opts.method);
      let written = '';
      const scenario = scenarios.shift() || { type: 'ok' };
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = () => {
        req.destroyed = true;
      };
      let timeoutCb = null;
      req.setTimeout = (_ms, fn) => {
        timeoutCb = fn;
      };
      req.write = (b) => {
        written += b.toString('utf8');
      };
      req.end = () => {
        seenBodies.push(written);
        if (scenario.type === 'timeout') {
          timeoutCb();
          // Also emit error after timeout to cover `if (settled) return;`
          req.emit('error', new Error('AFTER_TIMEOUT'));
          return;
        }
        if (scenario.type === 'reqError') {
          req.emit('error', new Error('ECONNREFUSED_FAKE'));
          return;
        }
        const res = new EventEmitter();
        res.statusCode = scenario.statusCode;
        res.statusMessage = scenario.statusMessage;
        res.headers = scenario.headers || {};
        res.resume = () => {};
        cb(res);
        queueMicrotask(() => {
          if (scenario.type === 'resError') {
            res.emit('error', new Error('RES_STREAM_ERR'));
            return;
          }
          if (scenario.type === 'oversize') {
            res.emit('data', 'a'.repeat(1200)); // string chunk > 1024 maxResponseBytes
            return;
          }
          if (scenario.body !== undefined) {
            res.emit('data', scenario.body);
          }
          res.emit('end');
        });
      };
      return req;
    },
  };

  const broker = createNetFetchBroker({
    httpsModule: fakeHttps,
    lookupFn: async () => [{ address: '93.184.216.34' }], // no family property
    resolveDynamicLoopbackPorts: () => {
      throw new Error('DYN_PORT_ERR');
    },
    resolveDynamicHttpsHosts: () => {
      throw new Error('DYN_HOST_ERR');
    },
  });

  // Null pluginBinding -> ERR_NET_NOT_DECLARED
  assert.equal((await broker.fetchForPlugin(null, 'https://api.example.com')).reason, 'ERR_NET_NOT_DECLARED');

  const binding = {
    pluginId: 'p1',
    httpsHosts: ['api.example.com', 'other.example.com'],
    userApprovedHttps: true,
    allowLoopback: true,
  };

  // Response oversize with string chunk + explicit maxResponseBytes
  scenarios.push({ type: 'oversize', statusCode: 200, headers: { 'set-cookie': 'a=1', 'x-multi': ['1', '2'] } });
  const overRes = await broker.fetchForPlugin(binding, 'https://api.example.com/big', { maxResponseBytes: 1024 });
  assert.equal(overRes.ok, false);
  assert.equal(overRes.reason, 'ERR_NET_RESPONSE_TOO_LARGE');

  // Response stream error (Zero-Raw-Echo: closed code + structured diagnostic)
  scenarios.push({ type: 'resError', statusCode: 200 });
  const resErr = await broker.fetchForPlugin(binding, 'https://api.example.com/err');
  assert.equal(resErr.ok, false);
  assert.equal(resErr.reason, 'ERR_NET_RESPONSE_ERROR');
  assert.equal(resErr.diagnostic && resErr.diagnostic.code, 'ERR_NET_RESPONSE_ERROR');

  // Request timeout (and settled guard on follow-up error)
  scenarios.push({ type: 'timeout' });
  const toRes = await broker.fetchForPlugin(binding, 'https://api.example.com/slow', { timeoutMs: 500 });
  assert.equal(toRes.ok, false);
  assert.equal(toRes.reason, 'ERR_NET_TIMEOUT');

  // Request error (Zero-Raw-Echo: closed code + structured diagnostic)
  scenarios.push({ type: 'reqError' });
  const reqErr = await broker.fetchForPlugin(binding, 'https://api.example.com/down');
  assert.equal(reqErr.ok, false);
  assert.equal(reqErr.reason, 'ERR_NET_REQUEST_FAILED');
  assert.equal(reqErr.diagnostic && reqErr.diagnostic.code, 'ERR_NET_REQUEST_FAILED');

  // Invalid redirect URL
  scenarios.push({ type: 'ok', statusCode: 302, headers: { location: 'http://[invalid' } });
  const badRedir = await broker.fetchForPlugin(binding, 'https://api.example.com/redir-bad');
  assert.equal(badRedir.ok, false);
  assert.equal(badRedir.reason, 'ERR_NET_INVALID_REDIRECT_URL');

  // 303 See Other converts POST + body -> GET + empty body, strips Authorization on cross-host, joins array headers
  seenMethods = [];
  seenBodies = [];
  scenarios.push({ type: 'ok', statusCode: 303, headers: { location: 'https://other.example.com/done' } });
  scenarios.push({
    type: 'ok',
    statusCode: 0,
    statusMessage: '',
    headers: { 'set-cookie': 'secret=1', 'x-vals': ['a', 'b'] },
    body: 'done',
  });
  const redir303 = await broker.fetchForPlugin(binding, 'https://api.example.com/submit', {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'X-Keep': '1' },
    body: '{"x":1}',
  });
  assert.equal(redir303.ok, true);
  assert.deepEqual(seenMethods, ['POST', 'GET']);
  assert.deepEqual(seenBodies, ['{"x":1}', '']);
  assert.equal(redir303.headers['x-vals'], 'a, b');
  assert.equal(redir303.headers['set-cookie'], undefined);
});

// ============================================================================
// 12. Extra targeted branch & line gap closures across all 11 main runtime files
// ============================================================================

test('TC-COV95-EXTRA-01: remaining branch closures for remote-bridge, config-bridge, settings-bridge, host-admin, update-survival, renderer-injector, init-main', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-extra-');
  const bridgesToDispose = [];
  const controllersToDispose = [];
  const hooksToDispose = [];
  try {
    // --- remote-bridge-server extra branches ---
    const rbsCfg = path.join(tmpDir, 'rbs-extra.json');
    fs.writeFileSync(
      rbsCfg,
      JSON.stringify({
        enabled: false,
        bindHost: 123,
        port: 'not-a-number',
        allowedOrigins: 'not-an-array',
        token: 'x'.repeat(64),
      }),
      'utf8'
    );
    const loadedRbs = readRemoteBridgeConfigFile(rbsCfg);
    assert.equal(loadedRbs.ok, true);
    assert.equal(loadedRbs.config.bindHost, '127.0.0.1');
    assert.equal(loadedRbs.config.port, 19384);
    assert.deepEqual(loadedRbs.config.allowedOrigins, []);

    const fakeHttp = createFakeHttpServerModule();
    const rbs = createRemoteBridgeServer({
      configPath: rbsCfg,
      allowLoopbackOrigin: true,
      httpModule: fakeHttp.httpModule,
    });
    bridgesToDispose.push(rbs);
    await rbs.start();
    const tok = rbs.getStatus({ includeSecrets: true }).token;
    // Configure without changing host/port -> needsRestart === false branch
    const noRestartConf = await rbs.configure({ enabled: true, publicUrl: 'https://demo.example.com' });
    assert.equal(noRestartConf.ok, true);
    // req with null headers & undefined url (missing Host header -> 403)
    const nullHdrRes = await fakeHttp.dispatch({ method: 'GET', url: undefined, headers: null });
    assert.equal(nullHdrRes.statusCode, 403);
    // req with valid Host but missing auth -> 401
    const noAuthRes = await fakeHttp.dispatch({ method: 'GET', url: undefined, headers: { host: '127.0.0.1:19384' } });
    assert.equal(noAuthRes.statusCode, 401);
    // https loopback origin allowed, non-loopback origin rejected
    const httpsLoop = await fakeHttp.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', origin: 'https://127.0.0.1:8443', authorization: `Bearer ${tok}` },
    });
    assert.equal(httpsLoop.statusCode, 200);
    const nonLoop = await fakeHttp.dispatch({
      method: 'GET',
      url: '/v1/ping',
      headers: { host: '127.0.0.1:19384', origin: 'https://other.example.com', authorization: `Bearer ${tok}` },
    });
    assert.equal(nonLoop.statusCode, 403);
    // OPTIONS without Origin header
    const optNoOrigin = await fakeHttp.dispatch({ method: 'OPTIONS', url: '/v1/ping', headers: { host: '127.0.0.1:19384' } });
    assert.equal(optNoOrigin.statusCode, 204);

    // --- config-bridge extra branches (762-763, 776, 823, 843, 718, 721, 433-434, 59-62) ---
    assert.equal(readPluginFilesScopeSnapshot('pf', null, 4096).reason, 'ERR_CONFIG_SCOPE_INVALID');
    const cbFile = path.join(tmpDir, 'cb-extra.json');
    fs.writeFileSync(cbFile, JSON.stringify({ v: 1 }), 'utf8');
    const cbBakDir = path.join(tmpDir, 'cb-extra-bak');
    fs.mkdirSync(cbBakDir, { recursive: true });
    // Trigger writePrivateBackup existingRead failure (lines 762-763):
    // openSync call 1 = advisory lock, call 2 = readFileScopeSnapshot inside lock, call 3 = writePrivateBackup existingRead -> throw EIO!
    let cbOpenCount = 0;
    const bakReadFailRes = writeFileScopeSnapshot(
      's1',
      { path: cbFile, backupDir: cbBakDir },
      4096,
      '{"v":2}',
      {},
      {
        fsImpl: {
          ...fs,
          openSync(p, flags, mode) {
            cbOpenCount += 1;
            if (cbOpenCount === 3) {
              const e = new Error('BAK_READ_IO');
              e.code = 'EIO';
              throw e;
            }
            return fs.openSync(p, flags, mode);
          },
        },
      }
    );
    assert.equal(bakReadFailRes.ok, false);
    assert.equal(bakReadFailRes.reason, 'ERR_CONFIG_READ_FAILED');

    // Trigger writePrivateBackup ancestorCheck non-symlink failure (line 776)
    const bakAncNonDir = writeFileScopeSnapshot(
      's1',
      { path: cbFile, backupDir: path.join(tmpDir, 'cb-extra-bak', 'nested'), ancestorSymlinkDepth: 1 },
      4096,
      '{"v":2}',
      {},
      {
        fsImpl: {
          ...fs,
          lstatSync(p, opts) {
            if (path.resolve(p) === path.resolve(cbBakDir)) {
              return { isSymbolicLink: () => false, isDirectory: () => false };
            }
            return fs.lstatSync(p, opts);
          },
        },
      }
    );
    assert.equal(bakAncNonDir.ok, false);
    assert.equal(bakAncNonDir.reason, 'ERR_CONFIG_NOT_DIRECTORY');

    // Trigger closeSync throw during advisory lock acquire -> fail closed with ERR_CONFIG_LOCK_FAILED
    fs.writeFileSync(path.join(cbBakDir, 'cb-extra.json.2020-01-01.11111111.bak'), '{}', 'utf8');
    fs.writeFileSync(path.join(cbBakDir, 'cb-extra.json.2020-01-02.22222222.bak'), '{}', 'utf8');
    const cbLockCloseFail = writeFileScopeSnapshot(
      's1',
      { path: cbFile, backupDir: cbBakDir, maxBackups: 1 },
      4096,
      '{"v":3}',
      {},
      {
        fsImpl: {
          ...fs,
          closeSync(fd) {
            fs.closeSync(fd);
            throw new Error('CLOSE_NOISE');
          },
        },
      }
    );
    assert.equal(cbLockCloseFail.ok, false);
    assert.equal(cbLockCloseFail.reason, 'ERR_CONFIG_LOCK_FAILED');

    // Trigger closeSync/unlinkSync throws AFTER lock acquire during backup write/rotation -> ERR_CONFIG_BACKUP_FAILED
    let closeCalls = 0;
    const cbNoisyClose = writeFileScopeSnapshot(
      's1',
      { path: cbFile, backupDir: cbBakDir, maxBackups: 1 },
      4096,
      '{"v":3}',
      {},
      {
        fsImpl: {
          ...fs,
          closeSync(fd) {
            closeCalls += 1;
            fs.closeSync(fd);
            if (closeCalls > 1) throw new Error('CLOSE_NOISE');
          },
          unlinkSync(p) {
            fs.unlinkSync(p);
            throw new Error('UNLINK_NOISE');
          },
        },
      }
    );
    assert.equal(cbNoisyClose.ok, false);
    assert.equal(cbNoisyClose.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // clampMaxBytes non-int ceiling & > maxAllowed via createConfigBridge
    const cbClamp = createConfigBridge({
      configScopes: { s1: { kind: 'file', access: 'ro', path: cbFile, maxBytes: 'bad' } },
    });
    assert.equal(cbClamp.readScopeForPlugin('p1', { scopes: [{ scopeId: 's1', access: 'ro', maxBytes: 999999 }] }, 's1').status, 'ok');

    // --- settings-bridge extra branches ---
    assert.equal(writeSettingsFileSnapshot(tmpDir, null, '{}').reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    const sbExtra = createSettingsBridge({
      settingsDataDir: tmpDir,
      debounceMs: 1,
      transientRetryDelaysMs: 'bad',
      postErrorRetryDelaysMs: 'bad',
      watcherReconnectBaseMs: 1,
      watcherReconnectMaxMs: 1,
    });
    bridgesToDispose.push(sbExtra);
    assert.equal(sbExtra.readSnapshotForPlugin('p1', null).status, 'error');
    assert.equal(sbExtra.writeSnapshotForPlugin('p1', null, '{}').ok, false);
    sbExtra.syncPlugins([null, { pluginId: 'missing-file' }]);
    sbExtra.dispose();
    assert.equal(sbExtra.refreshNow(), 0);
    sbExtra.syncPlugins(null);

    // --- host-admin-service extra branches (execBuildRemoteCli via cliEntryPath + nodeExecPath) ---
    assert.equal(isCommandOnPath('my-cli', { platform: '' }), false);
    const cliFile = path.join(tmpDir, 'fake-cli.js');
    fs.writeFileSync(cliFile, '// cli', 'utf8');
    const nodeDir = path.join(tmpDir, 'node-as-dir');
    fs.mkdirSync(nodeDir, { recursive: true });
    const metaBadCli = path.join(tmpDir, 'meta-bad-cli.json');
    fs.writeFileSync(metaBadCli, JSON.stringify({ cliEntryPath: 123 }), 'utf8');
    assert.equal(readHostCliMetaFile(metaBadCli).error, 'ERR_HOST_CLI_ENTRY_INVALID');

    const metaNodeDir = path.join(tmpDir, 'meta-node-dir.json');
    fs.writeFileSync(metaNodeDir, JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: nodeDir }), 'utf8');
    assert.equal(readHostCliMetaFile(metaNodeDir).nodeExecPath, null);

    const metaWithNode = path.join(tmpDir, 'meta-with-node.json');
    fs.writeFileSync(metaWithNode, JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: process.execPath }), 'utf8');
    const origExecFile = childProcess.execFile;
    try {
      childProcess.execFile = (_bin, _args, _opts, cb) => cb(null, 'ok', '');
      const svcCli = createHostAdminService({
        cliEntryPath: cliFile,
        hostCliMetaPath: metaWithNode,
        remoteDistDir: path.join(tmpDir, 'no-dist'),
      });
      assert.equal((await svcCli.rebuildRemoteBundle()).ok, true);

      childProcess.execFile = (_bin, _args, _opts, cb) => cb(new Error('EXEC_ERR'), '', '');
      const failCli = await svcCli.rebuildRemoteBundle();
      assert.equal(failCli.ok, false);
      assert.equal(failCli.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
    } finally {
      childProcess.execFile = origExecFile;
    }

    // --- update-survival-hook extra branches (112-113, 155-156, 330, 332, 335-337) ---
    const ushDir = path.join(tmpDir, 'ush-corrupt');
    fs.mkdirSync(ushDir, { recursive: true });
    fs.writeFileSync(path.join(ushDir, HOST_CLI_META_FILENAME), '{corrupt', 'utf8');
    const autoUpdaterObj = { autoUpdater: { quitAndInstall() { return 'orig'; } } };
    const winModApi = {
      _load(req) {
        if (req === 'fake-updater') return autoUpdaterObj;
        if (req === 'null-updater') return null;
        return {};
      },
      _cache: {
        'C:\\App\\node_modules\\fake-updater\\index.js': { exports: autoUpdaterObj },
      },
    };
    const hWin = createUpdateSurvivalHook({
      updateSurvival: { updaterModule: 'fake-updater', method: 'quitAndInstall', platforms: ['win32'] },
      hostDataDir: ushDir,
      platform: 'win32',
      moduleApi: winModApi,
    });
    hooksToDispose.push(hWin);
    assert.equal(hWin.install(), true);
    // Calling _load again hits already-wrapped (335-337)
    winModApi._load('fake-updater');
    // Corrupt host-cli.json hits readHostCliMeta catch (112-113)
    assert.equal(hWin.trySpawnHandoffHelper(), false);
    assert.equal(hWin.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // --- renderer-injector extra branches (160-161, 560, 574, 602, 607, 630) ---
    const or2 = createHostOriginResolver({ profile: { defaultSessionOnly: false } });
    const riExtraDiags = [];
    const riExtra = createRendererInjector({
      kernelBundleSource: '/* k */',
      originResolver: or2,
      planProvider: () => ({ active: [] }),
      policyProvider: () => ({ approved: {} }),
      recordDiag: (l, c, d) => riExtraDiags.push({ l, c, d }),
    });
    let destroyToggleCalls = 0;
    let wcFlipExecCalls = 0;
    const wcFlip = new EventEmitter();
    wcFlip.id = 88;
    wcFlip.isDestroyed = () => {
      destroyToggleCalls += 1;
      // Returns false on scheduleSync check, then true inside execInWorld -> throws ERR_CONTENTS_DESTROYED (160-161)
      return destroyToggleCalls >= 2;
    };
    wcFlip.getURL = () => 'http://127.0.0.1:4000/';
    wcFlip.executeJavaScriptInIsolatedWorld = async () => {
      wcFlipExecCalls += 1;
      return { ok: true };
    };
    riExtra.attachWebContents(wcFlip);
    await riExtra.scheduleSync(wcFlip);
    assert.ok(destroyToggleCalls >= 2);
    assert.equal(wcFlipExecCalls, 0);
    assert.ok(
      riExtraDiags.some((d) => d.c === 'RENDERER_INJECT_QUEUE_ERR' && d.d.includes('ERR_CONTENTS_DESTROYED'))
    );

    // WebContents without getURL + pushHostLocaleUpdate with isDestroyed flipping inside queued task
    let flip2 = 0;
    const wcNoGetUrlExecs = [];
    const wcNoGetUrl = new EventEmitter();
    wcNoGetUrl.id = 89;
    wcNoGetUrl.isDestroyed = () => false;
    wcNoGetUrl.getURL = () => 'http://127.0.0.1:4000/';
    wcNoGetUrl.executeJavaScriptInIsolatedWorld = async (_w, scripts) => {
      wcNoGetUrlExecs.push(scripts && scripts[0] ? scripts[0].code : '');
      return { ok: true, hasBridge: true };
    };
    riExtra.attachWebContents(wcNoGetUrl);
    await riExtra.scheduleSync(wcNoGetUrl);
    assert.equal(wcNoGetUrlExecs.length, 1);

    delete wcNoGetUrl.getURL; // hits `typeof contents.getURL === 'function'` false branch (607) and falls back to pinnedUrl
    const beforeKoPush = wcNoGetUrlExecs.length;
    await riExtra.pushHostLocaleUpdate('ko');
    assert.equal(wcNoGetUrlExecs.length - beforeKoPush, 1);
    assert.ok(wcNoGetUrlExecs[wcNoGetUrlExecs.length - 1].includes('setHostLocale("ko"'));

    wcNoGetUrl.isDestroyed = () => {
      flip2 += 1;
      return flip2 >= 2; // passes outer loop check, caught inside queued task (602)
    };
    const beforeEnPush = wcNoGetUrlExecs.length;
    await riExtra.pushHostLocaleUpdate('en');
    assert.equal(flip2, 2);
    assert.equal(wcNoGetUrlExecs.length - beforeEnPush, 0);

    // --- init-main extra branches (75 diag cap, 732-733 reconcile throw, 737 bridge autostart reject) ---
    const imDir = path.join(tmpDir, 'im-extra');
    fs.mkdirSync(imDir, { recursive: true });
    const imAddons = path.join(imDir, 'addons');
    fs.mkdirSync(imAddons, { recursive: true });
    const imBridgeCfg = path.join(imDir, 'remote-bridge.json');
    fs.writeFileSync(imBridgeCfg, JSON.stringify({ enabled: true, port: 0, token: 'a'.repeat(64) }), 'utf8');

    const appErr = new EventEmitter();
    appErr.isReady = () => true;
    appErr.whenReady = () => Promise.resolve();
    const ipcOnErr = new Map();
    const ctrlErr = createHostRuntimeController(
      {
        addonsDir: imAddons,
        settingsDataDir: imDir,
        remoteBridgeConfigPath: imBridgeCfg,
        kernelBundleSource: '/* k */',
      },
      {
        app: appErr,
        session: { defaultSession: { registerPreloadScript() {}, getPreloadScripts: () => [], setPreloads() {}, getPreloads: () => [] } },
        ipcMain: { on: (c, f) => ipcOnErr.set(c, f), handle() {}, removeHandler() {} },
        fsPort: {
          existsSync() {
            throw new Error('FS_PORT_BOOM');
          },
        },
        bridgeHttpModule: {
          createServer() {
            throw new Error('BRIDGE_CREATE_BOOM');
          },
        },
      }
    );
    controllersToDispose.push(ctrlErr);
    ctrlErr.start();
    // Overflow diagnostics (>200) to hit line 75
    const throwEv = {
      get sender() {
        throw new Error('D');
      },
      returnValue: null,
    };
    for (let i = 0; i < 205; i += 1) {
      ipcOnErr.get(IPC_CHANNELS.VERIFY_FRAME)(throwEv);
    }
    const diagDeadline = Date.now() + 5000;
    let imDiags = ctrlErr.getDiagnostics();
    while (!imDiags.some((d) => d.code === 'REMOTE_BRIDGE_AUTOSTART_ERR') && Date.now() < diagDeadline) {
      await new Promise((r) => setTimeout(r, 15));
      imDiags = ctrlErr.getDiagnostics();
    }
    assert.equal(imDiags.length, 200);
    assert.ok(imDiags.some((d) => d.code === 'REMOTE_BRIDGE_AUTOSTART_ERR'));
  } finally {
    for (const c of controllersToDispose) await c.dispose();
    for (const b of bridgesToDispose) {
      if (typeof b.dispose === 'function') await b.dispose();
    }
    for (const h of hooksToDispose) h.dispose();
    rmDirSafe(tmpDir);
  }
});
