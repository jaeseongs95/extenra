'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const {
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');
const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startMockRpcServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('TC-V3311-01: config-post-write-rpc validates specs, resolves cached host module, and executes loopback ConnectRPC', async () => {
  // Invalid / non-loopback specs fail closed
  assert.equal(validatePostWriteRpcSpec(null), null);
  assert.equal(validatePostWriteRpcSpec({ kind: 'other' }), null);
  assert.equal(
    validatePostWriteRpcSpec({
      kind: 'loopback-connect-rpc',
      protocol: 'https:',
      hostname: 'evil.example.com',
      rpcPath: '/svc/Refresh',
      csrfHeader: 'x-token',
      moduleSiblingNames: ['ls.js'],
      portGetters: ['getPort'],
      csrfGetters: ['getToken'],
    }),
    null
  );
  assert.equal(
    validatePostWriteRpcSpec({
      kind: 'loopback-connect-rpc',
      protocol: 'https:',
      hostname: '127.0.0.1',
      rpcPath: '/../escape',
      csrfHeader: 'x-token',
      moduleSiblingNames: ['ls.js'],
      portGetters: ['getPort'],
      csrfGetters: ['getToken'],
    }),
    null
  );
  const invalidRes = await invokePostWriteRpc({ kind: 'bad' });
  assert.deepEqual(invalidRes, {
    ok: false,
    hostRefreshed: false,
    hostRefreshReason: 'ERR_HOST_REFRESH_INVALID_SPEC',
  });

  // Real local HTTP server verifying exact ConnectRPC headers and body
  const seen = [];
  let mode = 'ok';
  const srv = await startMockRpcServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        connectVersion: req.headers['connect-protocol-version'],
        csrf: req.headers['x-codeium-csrf-token'],
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (mode === 'ok') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      } else if (mode === 'http401') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"code":"unauthenticated"}');
      } else if (mode === 'overflow') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('x'.repeat(300000));
      } else if (mode === 'slow') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('{}');
          }
        }, 1200);
      }
    });
  });

  try {
    const baseSpec = {
      kind: 'loopback-connect-rpc',
      moduleSiblingNames: ['languageServer.js', 'authBootstrap.js'],
      portGetters: ['getLsPort', 'getActiveLsPort'],
      csrfGetters: ['getLsCsrfToken', 'getActiveLsCsrfToken'],
      csrfHeader: 'x-codeium-csrf-token',
      protocol: 'http:',
      hostname: '127.0.0.1',
      rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
      body: { shallow: false },
      timeoutMs: 600,
    };

    const mainFile = path.join(os.tmpdir(), 'ag-app', 'dist', 'main.js');
    const siblingFile = path.join(os.tmpdir(), 'ag-app', 'dist', 'languageServer.js');
    const otherFile = path.join(os.tmpdir(), 'other-dir', 'authBootstrap.js');
    const fakeCache = {
      [otherFile]: {
        exports: {
          getActiveLsPort: () => 1,
          getActiveLsCsrfToken: () => 'wrong-dir-token',
        },
      },
      [siblingFile]: {
        exports: {
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'live-csrf-token-1234',
        },
      },
    };

    // Main sibling takes precedence over other directory match
    const resolved = resolveCachedHostModule(validatePostWriteRpcSpec(baseSpec), fakeCache, mainFile);
    assert.equal(resolved.portFn(), srv.port);
    assert.equal(resolved.csrfFn(), 'live-csrf-token-1234');

    const okRes = await invokePostWriteRpc(baseSpec, { requireCache: fakeCache, mainFilename: mainFile });
    assert.deepEqual(okRes, { ok: true, hostRefreshed: true, hostRefreshReason: null });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], {
      method: 'POST',
      url: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
      contentType: 'application/json',
      connectVersion: '1',
      csrf: 'live-csrf-token-1234',
      body: '{"shallow":false}',
    });

    // Different-directory basename fallback is confined when mainFilename is set; resolves only without mainFilename or matching dir
    const fallbackCache = {
      [otherFile]: {
        exports: {
          getActiveLsPort: () => srv.port,
          getActiveLsCsrfToken: () => 'fallback-csrf-token',
        },
      },
    };
    const deniedCrossDir = await invokePostWriteRpc(baseSpec, { requireCache: fallbackCache, mainFilename: mainFile });
    assert.equal(deniedCrossDir.ok, false);
    const fbRes = await invokePostWriteRpc(baseSpec, { requireCache: fallbackCache, mainFilename: path.join(os.tmpdir(), 'other-dir', 'main.js') });
    assert.deepEqual(fbRes, { ok: true, hostRefreshed: true, hostRefreshReason: null });
    assert.equal(seen[1].csrf, 'fallback-csrf-token');
    const fbNoMain = await invokePostWriteRpc(baseSpec, { requireCache: fallbackCache, mainFilename: '' });
    assert.deepEqual(fbNoMain, { ok: true, hostRefreshed: true, hostRefreshReason: null });

    // Non-200 HTTP
    mode = 'http401';
    const res401 = await invokePostWriteRpc(baseSpec, { requireCache: fakeCache, mainFilename: mainFile });
    assert.deepEqual(res401, { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_HTTP_401' });

    // Response overflow
    mode = 'overflow';
    const resOverflow = await invokePostWriteRpc(baseSpec, { requireCache: fakeCache, mainFilename: mainFile });
    assert.deepEqual(resOverflow, {
      ok: false,
      hostRefreshed: false,
      hostRefreshReason: 'ERR_HOST_REFRESH_RESPONSE_TOO_LARGE',
    });

    // Timeout
    mode = 'slow';
    const resTimeout = await invokePostWriteRpc(
      { ...baseSpec, timeoutMs: 500 },
      { requireCache: fakeCache, mainFilename: mainFile }
    );
    assert.deepEqual(resTimeout, { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT' });

    // Missing module
    const resMissing = await invokePostWriteRpc(baseSpec, { requireCache: {}, mainFilename: mainFile });
    assert.deepEqual(resMissing, {
      ok: false,
      hostRefreshed: false,
      hostRefreshReason: 'ERR_HOST_REFRESH_MODULE_NOT_FOUND',
    });

    // LS unavailable (port=0, empty token, throwing getter)
    const zeroPortCache = {
      [siblingFile]: { exports: { getLsPort: () => 0, getLsCsrfToken: () => 'tok' } },
    };
    assert.deepEqual(
      await invokePostWriteRpc(baseSpec, { requireCache: zeroPortCache, mainFilename: mainFile }),
      { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_LS_UNAVAILABLE' }
    );
    const throwCache = {
      [siblingFile]: {
        exports: {
          getLsPort: () => {
            throw new Error('boom');
          },
          getLsCsrfToken: () => 'tok',
        },
      },
    };
    assert.deepEqual(
      await invokePostWriteRpc(baseSpec, { requireCache: throwCache, mainFilename: mainFile }),
      { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_LS_UNAVAILABLE' }
    );

    // HTTPS options pass rejectUnauthorized: false when allowSelfSignedLoopback=true, and handle request error
    let capturedHttpsOpts = null;
    const httpsSpec = { ...baseSpec, protocol: 'https:', allowSelfSignedLoopback: true };
    const httpsRes = await invokePostWriteRpc(httpsSpec, {
      requireCache: fakeCache,
      mainFilename: mainFile,
      requestImpl: (opts, cb) => {
        capturedHttpsOpts = opts;
        const req = new EventEmitter();
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.complete = true;
          cb(res);
          res.emit('data', Buffer.from('{}'));
          res.emit('end');
        };
        req.destroy = () => {};
        return req;
      },
    });
    assert.equal(httpsRes.hostRefreshed, true);
    assert.equal(capturedHttpsOpts.rejectUnauthorized, false);
    assert.equal(capturedHttpsOpts.agent, false);

    // Request error path
    const errRes = await invokePostWriteRpc(httpsSpec, {
      requireCache: fakeCache,
      mainFilename: mainFile,
      requestImpl: () => {
        const req = new EventEmitter();
        req.end = () => req.emit('error', new Error('ECONNREFUSED'));
        req.destroy = () => {};
        return req;
      },
    });
    assert.deepEqual(errRes, {
      ok: false,
      hostRefreshed: false,
      hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
    });
  } finally {
    await srv.close();
  }
});

test('TC-V3311-02: config-bridge writeScopeForPluginWithRefresh & refreshScopeForPlugin enforce permissions and preserve write ok', async () => {
  const tmpDir = makeTempDir('extenra-v3311-cb-');
  try {
    const mcpPath = path.join(tmpDir, 'mcp_config.json');
    const plainPath = path.join(tmpDir, 'plain.json');
    fs.writeFileSync(mcpPath, '{"mcpServers":{}}\n', 'utf8');
    fs.writeFileSync(plainPath, '{"a":1}\n', 'utf8');

    const diags = [];
    let rpcCalls = 0;
    let nextRpc = { ok: true, hostRefreshed: true, hostRefreshReason: null };
    const fakePostWriteRpc = {
      kind: 'loopback-connect-rpc',
      moduleSiblingNames: ['languageServer.js'],
      portGetters: ['getLsPort'],
      csrfGetters: ['getLsCsrfToken'],
      csrfHeader: 'x-codeium-csrf-token',
      protocol: 'https:',
      hostname: '127.0.0.1',
      rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
      body: { shallow: false },
    };

    const bridge = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: mcpPath,
          backupDir: path.join(tmpDir, '.backups'),
          maxBackups: 3,
          postWriteRpc: fakePostWriteRpc,
        },
        'plain:rw': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: plainPath,
        },
        'plain:ro': {
          kind: 'file',
          access: 'ro',
          maxBytes: 65536,
          path: plainPath,
        },
      },
      postWriteRpcRunner: async () => {
        rpcCalls += 1;
        if (nextRpc instanceof Error) throw nextRpc;
        return nextRpc;
      },
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
    });

    const rwBinding = {
      pluginId: 'mcp-mgr',
      scopes: [
        { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 },
        { scopeId: 'plain:rw', access: 'rw', maxBytes: 65536 },
        { scopeId: 'plain:ro', access: 'ro', maxBytes: 65536 },
      ],
    };

    // 1. Write succeeds and post-write refresh succeeds
    const r1 = await bridge.writeScopeForPluginWithRefresh(
      'mcp-mgr',
      rwBinding,
      'antigravity:mcp-config',
      JSON.stringify({ mcpServers: { veridger: { url: 'https://example.test/mcp' } } })
    );
    assert.equal(r1.ok, true);
    assert.equal(r1.hostRefreshed, true);
    assert.equal(r1.hostRefreshReason, null);
    assert.equal(rpcCalls, 1);
    assert.equal(JSON.parse(fs.readFileSync(mcpPath, 'utf8')).mcpServers.veridger.url, 'https://example.test/mcp');

    // 2. Write succeeds but RPC fails -> write ok stays true, hostRefreshed=false
    nextRpc = { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT' };
    const r2 = await bridge.writeScopeForPluginWithRefresh(
      'mcp-mgr',
      rwBinding,
      'antigravity:mcp-config',
      JSON.stringify({ mcpServers: { veridger: { url: 'https://example.test/mcp2' } } })
    );
    assert.equal(r2.ok, true);
    assert.equal(r2.hostRefreshed, false);
    assert.equal(r2.hostRefreshReason, 'ERR_HOST_REFRESH_TIMEOUT');
    assert.equal(rpcCalls, 2);
    assert.ok(diags.some((d) => d.code === 'CONFIG_BRIDGE_POST_WRITE_REFRESH_FAILED' && d.detail.includes('ERR_HOST_REFRESH_TIMEOUT')));

    // 3. RPC throws -> write ok stays true, hostRefreshed=false
    nextRpc = new Error('unexpected-throw');
    const r3 = await bridge.writeScopeForPluginWithRefresh(
      'mcp-mgr',
      rwBinding,
      'antigravity:mcp-config',
      JSON.stringify({ mcpServers: {} })
    );
    assert.equal(r3.ok, true);
    assert.equal(r3.hostRefreshed, false);
    assert.equal(r3.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
    assert.equal(rpcCalls, 3);

    // 4. Failed write (CAS conflict) -> RPC is NOT called and hostRefreshed is undefined
    const r4 = await bridge.writeScopeForPluginWithRefresh(
      'mcp-mgr',
      rwBinding,
      'antigravity:mcp-config',
      JSON.stringify({ mcpServers: {} }),
      { expectedSha256: 'deadbeef' }
    );
    assert.equal(r4.ok, false);
    assert.equal(r4.reason, 'ERR_CONFIG_CAS_CONFLICT');
    assert.equal(r4.hostRefreshed, undefined);
    assert.equal(rpcCalls, 3);

    // 5. Scope without postWriteRpc -> hostRefreshed omitted, RPC not called
    const r5 = await bridge.writeScopeForPluginWithRefresh('mcp-mgr', rwBinding, 'plain:rw', JSON.stringify({ a: 2 }));
    assert.equal(r5.ok, true);
    assert.equal(r5.hostRefreshed, undefined);
    assert.equal(rpcCalls, 3);

    // 6. refreshScopeForPlugin permission guards + success/failure
    assert.equal((await bridge.refreshScopeForPlugin('mcp-mgr', rwBinding, '')).reason, 'ERR_INVALID_CONFIG_SCOPE_ID');
    assert.equal((await bridge.refreshScopeForPlugin('mcp-mgr', rwBinding, 'undeclared')).reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    assert.equal((await bridge.refreshScopeForPlugin('mcp-mgr', rwBinding, 'plain:ro')).reason, 'ERR_CONFIG_SCOPE_READ_ONLY');
    assert.equal(
      (await bridge.refreshScopeForPlugin('mcp-mgr', { scopes: [{ scopeId: 'missing-host', access: 'rw' }] }, 'missing-host')).reason,
      'ERR_CONFIG_SCOPE_NOT_SUPPORTED'
    );
    assert.equal(
      (await bridge.refreshScopeForPlugin('mcp-mgr', { scopes: [{ scopeId: 'plain:ro', access: 'rw' }] }, 'plain:ro')).reason,
      'ERR_CONFIG_SCOPE_READ_ONLY'
    );
    const unsup = await bridge.refreshScopeForPlugin('mcp-mgr', rwBinding, 'plain:rw');
    assert.equal(unsup.ok, false);
    assert.equal(unsup.scopeId, 'plain:rw');
    assert.equal(unsup.hostRefreshed, false);
    assert.equal(unsup.hostRefreshReason, 'ERR_HOST_REFRESH_UNSUPPORTED');
    assert.equal(unsup.reason, 'ERR_HOST_REFRESH_UNSUPPORTED');
    assert.equal(unsup.diagnostic && unsup.diagnostic.code, 'ERR_HOST_REFRESH_UNSUPPORTED');
    assert.equal(unsup.hostRefreshDiagnostic && unsup.hostRefreshDiagnostic.code, 'ERR_HOST_REFRESH_UNSUPPORTED');

    nextRpc = { ok: true, hostRefreshed: true, hostRefreshReason: null };
    const refOk = await bridge.refreshScopeForPlugin('mcp-mgr', rwBinding, 'antigravity:mcp-config');
    assert.deepEqual(refOk, {
      ok: true,
      scopeId: 'antigravity:mcp-config',
      hostRefreshed: true,
      hostRefreshReason: null,
      reason: null,
    });
    assert.equal(rpcCalls, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V3311-03: Remote Bridge Server + RemoteHostTransport + RemoteHostBridge propagate hostRefreshed and support /v1/config/refresh', async () => {
  const tmpDir = makeTempDir('extenra-v3311-rb-');
  let srv = null;
  try {
    const mcpPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(mcpPath, '{"mcpServers":{}}\n', 'utf8');
    let rpcCalls = 0;
    const configBridge = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: mcpPath,
          postWriteRpc: {
            kind: 'loopback-connect-rpc',
            moduleSiblingNames: ['languageServer.js'],
            portGetters: ['getLsPort'],
            csrfGetters: ['getLsCsrfToken'],
            csrfHeader: 'x-codeium-csrf-token',
            protocol: 'https:',
            hostname: '127.0.0.1',
            rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
            body: { shallow: false },
          },
        },
      },
      postWriteRpcRunner: async () => {
        rpcCalls += 1;
        return { ok: true, hostRefreshed: true, hostRefreshReason: null };
      },
    });

    const configPath = path.join(tmpDir, 'remote-bridge.json');
    const pluginDir = path.join(tmpDir, 'plugin');
    const bundleRoot = path.join(pluginDir, 'src');
    fs.mkdirSync(bundleRoot, { recursive: true });
    const rendererFile = path.join(bundleRoot, 'renderer.js');
    fs.writeFileSync(rendererFile, 'module.exports = () => {};\n', 'utf8');
    const bundleSpec = { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' };
    const rendererBundleSha256 = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;
    const manifest = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'antigravity-mcp-manager',
      displayName: 'MCP Manager',
      version: '4.3.5',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
      configBridge: {
        scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 }],
      },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 }],
        },
      },
    };
    const policy = {
      schemaVersion: 2,
      approved: {
        'antigravity-mcp-manager': {
          version: '4.3.5',
          rendererMode: 'bundle',
          rendererBundleSha256,
          mainHookBundleSha256: null,
        },
      },
    };
    srv = createRemoteBridgeServer({
      configPath,
      hostVersion: '3.3.11',
      buildSha8: 'testsha8',
      profileId: 'antigravity-desktop',
      allowedOrigins: ['https://antigravity.google.com'],
      planCurrentAddons: () => ({
        active: [
          {
            pluginId: 'antigravity-mcp-manager',
            manifest,
            resolvedEntries: {
              pluginRootDir: pluginDir,
              rendererBundleRoot: bundleRoot,
              rendererBundleEntry: rendererFile,
            },
          },
        ],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => policy,
      configBridge,
    });
    const started = await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(started.ok, true);

    const transport = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) =>
        fetch(url, {
          ...opts,
          headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://antigravity.google.com' },
        }),
    });

    // Offline guard on refreshConfigScope
    const offlineRef = await transport.refreshConfigScope('antigravity-mcp-manager', 'antigravity:mcp-config');
    assert.equal(offlineRef.ok, false);
    assert.equal(offlineRef.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');

    const conn = await transport.connectWithPairingCode(started.status.pairingCode);
    assert.equal(conn.ok, true);

    const rhb = createRemoteHostBridge({
      doc: null,
      win: null,
      remoteTransport: transport,
    });

    // Remote write triggers postWriteRpc on Main Process
    const wRes = await rhb.port.writeConfigScope(
      'antigravity-mcp-manager',
      'antigravity:mcp-config',
      JSON.stringify({ mcpServers: { remoteSrv: { url: 'https://remote.test/mcp' } } })
    );
    assert.equal(wRes.ok, true);
    assert.equal(wRes.hostRefreshed, true);
    assert.equal(wRes.hostRefreshReason, null);
    assert.equal(rpcCalls, 1);

    // Remote manual refresh invokes POST /v1/config/refresh
    const rRes = await rhb.port.refreshConfigScope('antigravity-mcp-manager', 'antigravity:mcp-config');
    assert.deepEqual(rRes, {
      ok: true,
      scopeId: 'antigravity:mcp-config',
      hostRefreshed: true,
      hostRefreshReason: null,
      reason: null,
    });
    assert.equal(rpcCalls, 2);

    // Disconnected RemoteHostBridge returns offline reason
    transport.disconnect();
    const offBridge = await rhb.port.refreshConfigScope('antigravity-mcp-manager', 'antigravity:mcp-config');
    assert.equal(offBridge.ok, false);
    assert.equal(offBridge.hostRefreshed, false);
    assert.equal(offBridge.reason, 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE');
  } finally {
    if (srv) await srv.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V3311-04: @extenra/sdk createTestHost & kernel ctx.configBridge expose hostRefreshed, hostRefreshReason, and refresh()', async () => {
  const manifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'test-mcp-plugin',
    displayName: 'Test MCP',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'dist/renderer.js' },
    permissions: {
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 },
          { scopeId: 'antigravity:mcp-config-legacy', access: 'ro', maxBytes: 65536 },
        ],
      },
    },
  };

  // Mode 1: hostRefreshed === true
  let mode = 'ok';
  const refreshCalls = [];
  const host = createTestHost({
    surface: 'desktop',
    configScopes: {
      'antigravity:mcp-config': { data: { mcpServers: {} }, sha256: 'init-sha' },
      'antigravity:mcp-config-legacy': { data: { mcpServers: {} }, sha256: 'leg-sha' },
    },
    onConfigScopeRefresh: (scopeId, meta) => {
      refreshCalls.push({ scopeId, ...meta });
      if (mode === 'ok') return { hostRefreshed: true, hostRefreshReason: null };
      if (mode === 'fail') return { hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT' };
      return null; // simulate legacy host omitting hostRefreshed
    },
  });

  const ctx = await host.mountPlugin(manifest, () => {});
  assert.equal(typeof ctx.configBridge.refresh, 'function');

  const wOk = await ctx.configBridge.write('antigravity:mcp-config', { mcpServers: { a: { url: 'https://a.test' } } });
  assert.equal(wOk.ok, true);
  assert.equal(wOk.hostRefreshed, true);
  assert.equal(wOk.hostRefreshReason, null);

  // Mode 2: hostRefreshed === false + reason
  mode = 'fail';
  const wFail = await ctx.configBridge.write('antigravity:mcp-config', { mcpServers: { b: { url: 'https://b.test' } } });
  assert.equal(wFail.ok, true);
  assert.equal(wFail.hostRefreshed, false);
  assert.equal(wFail.hostRefreshReason, 'ERR_HOST_REFRESH_TIMEOUT');

  const refFail = await ctx.configBridge.refresh('antigravity:mcp-config');
  assert.equal(refFail.ok, false);
  assert.equal(refFail.scopeId, 'antigravity:mcp-config');
  assert.equal(refFail.hostRefreshed, false);
  assert.equal(refFail.hostRefreshReason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(refFail.reason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(refFail.diagnostic && refFail.diagnostic.code, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(refFail.diagnostic && refFail.diagnostic.category, 'timeout');
  assert.equal(refFail.hostRefreshDiagnostic && refFail.hostRefreshDiagnostic.code, 'ERR_HOST_REFRESH_TIMEOUT');

  // Mode 3: legacy host (hostRefreshed === undefined)
  mode = 'legacy';
  const wLegacy = await ctx.configBridge.write('antigravity:mcp-config', { mcpServers: {} });
  assert.equal(wLegacy.ok, true);
  assert.equal(wLegacy.hostRefreshed, undefined);

  // Guard checks on refresh()
  await assert.rejects(() => ctx.configBridge.refresh(''), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => ctx.configBridge.refresh('undeclared:scope'), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  await assert.rejects(() => ctx.configBridge.refresh('antigravity:mcp-config-legacy'), /ERR_CONFIG_SCOPE_READ_ONLY/);
  assert.equal(refreshCalls.length, 4);
});

test('TC-V3311-05: ANTIGRAVITY_HOST_PROFILE declares valid postWriteRpc for antigravity:mcp-config and survives loader shim build', () => {
  const scopes = ANTIGRAVITY_HOST_PROFILE.resolveConfigScopes({});
  const mcpScope = scopes['antigravity:mcp-config'];
  assert.ok(mcpScope && mcpScope.postWriteRpc, 'antigravity:mcp-config must declare postWriteRpc');
  const validated = validatePostWriteRpcSpec(mcpScope.postWriteRpc);
  assert.ok(validated, 'antigravity:mcp-config postWriteRpc must pass spec validator');
  assert.equal(validated.protocol, 'https:');
  assert.equal(validated.hostname, '127.0.0.1');
  assert.equal(validated.rpcPath, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
  assert.deepEqual(validated.body, { shallow: false });
  assert.equal(validated.allowSelfSignedLoopback, true);

  // Confirm shim builder serializes postWriteRpc cleanly with zero functions
  const tmpDir = makeTempDir('extenra-v3311-shim-');
  try {
    const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ USERPROFILE: tmpDir, LOCALAPPDATA: tmpDir });
    const shimSrc = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '3.3.11',
      buildSha8: '01234567',
      runtimeEntryDir: path.join(paths.RUNTIME_DIR, '01234567'),
    });
    assert.ok(shimSrc.includes('RefreshMcpServers'), 'loader shim must serialize postWriteRpc.rpcPath');
    assert.ok(shimSrc.includes('x-codeium-csrf-token'), 'loader shim must serialize postWriteRpc.csrfHeader');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V3311-06: init-main IPC CONFIG_REFRESH enforces claimed origin, payload, and plugin binding', async () => {
  const tmpDir = makeTempDir('extenra-v3311-ipc-');
  let controller = null;
  try {
    const handlers = new Map();
    const fakeApp = new EventEmitter();
    fakeApp.isReady = () => false;
    fakeApp.whenReady = () => new Promise(() => {});
    const fakeIpcMain = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: () => {},
      removeHandler: (ch) => handlers.delete(ch),
    };
    const fakeSession = {
      defaultSession: {
        registerPreloadScript: () => {},
        unregisterPreloadScript: () => {},
      },
    };
    controller = createHostRuntimeController(
      {
        hostVersion: '3.3.11',
        addonsDir: path.join(tmpDir, 'addons.d'),
        settingsDataDir: tmpDir,
        pluginsRootDir: path.join(tmpDir, 'plugins'),
        configJsonPath: path.join(tmpDir, 'config.json'),
        trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
        configScopes: {
          'antigravity:mcp-config': {
            kind: 'file',
            access: 'rw',
            maxBytes: 65536,
            path: path.join(tmpDir, 'mcp_config.json'),
          },
        },
        profile: { id: 'antigravity-desktop', allowedUrlProtocols: ['https:'], allowedUrlHosts: ['127.0.0.1'] },
      },
      {
        electron: { app: fakeApp, ipcMain: fakeIpcMain, session: fakeSession, BrowserWindow: { getAllWindows: () => [] } },
        app: fakeApp,
        ipcMain: fakeIpcMain,
        session: fakeSession,
      }
    );
    controller.start();
    const refreshHandler = handlers.get(IPC_CHANNELS.CONFIG_REFRESH);
    assert.equal(typeof refreshHandler, 'function');

    // Invalid payload
    const rBad = await refreshHandler({}, null);
    assert.equal(rBad.ok, false);
    assert.equal(rBad.reason, 'ERR_INVALID_PAYLOAD');

    // Unclaimed frame fails origin verification
    const rUnclaimed = await refreshHandler(
      { sender: { id: 99, session: fakeSession.defaultSession }, senderFrame: { url: 'https://127.0.0.1:443/', top: null } },
      { docGenId: 1, pluginId: 'p1', scopeId: 'antigravity:mcp-config' }
    );
    assert.equal(rUnclaimed.ok, false);
    assert.equal(rUnclaimed.hostRefreshed, false);
    assert.ok(typeof rUnclaimed.reason === 'string' && rUnclaimed.reason.length > 0);
  } finally {
    if (controller && typeof controller.dispose === 'function') {
      await controller.dispose();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
