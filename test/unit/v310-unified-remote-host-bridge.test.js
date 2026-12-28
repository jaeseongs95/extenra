'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  http,
  normalizeManifest,
  validateAddonManifest,
  isReservedSettingsFileName,
  createSettingsBridge,
  createConfigBridge,
  createNetFetchBroker,
  createRemoteBridgeServer,
  decodePairingCode,
  createRemoteHostTransport,
  parsePairingCode,
  bootRemoteWebHost,
  DRAWER_HOST_ID,
  createRendererKernel,
  createTestHost,
  snapshotRendererBundleInMemory,
  makeFakeDom,
} = require('./v310-unified-remote-host-bridge.helpers');
veridgerKind('UNIT');

test('TC-V310-01: manifest-normalizer preserves permissions.net.userApprovedHttps: true', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0077', () => {
  const raw = {
    schemaVersion: 4,
    pluginId: 'demo-user-https',
    displayName: 'Demo User HTTPS',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
    permissions: {
      net: {
        httpsHosts: ['api.example.com'],
        userApprovedHttps: true,
      },
    },
  };
  const normalized = normalizeManifest(raw);
  assert.equal(normalized.permissions.net.userApprovedHttps, true);
  assert.deepEqual(normalized.permissions.net.httpsHosts, ['api.example.com']);

  const validated = validateAddonManifest(raw, { checkFilesExist: false });
  assert.equal(validated.ok, true);
  assert.equal(validated.manifest.permissions.net.userApprovedHttps, true);

  const withoutFlag = normalizeManifest({
    ...raw,
    permissions: { net: { httpsHosts: ['api.example.com'] } },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(withoutFlag.permissions.net, 'userApprovedHttps'), false);
}));

test('TC-V310-02: remote-bridge-server enforces reserved file, strict CORS, Bearer auth, and token rotation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0078', async () => {
  assert.equal(isReservedSettingsFileName('remote-bridge.json'), true);
  assert.equal(isReservedSettingsFileName('remote-preferences.json'), true);
  assert.equal(isReservedSettingsFileName('host-cli.json'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v310-sec-'));
  const configPath = path.join(tmpDir, 'remote-bridge.json');
  const bridgeServer = createRemoteBridgeServer({
    configPath,
    hostVersion: '3.1.0',
    buildSha8: 'test3100',
    profileId: 'test-desktop',
    allowedOrigins: ['https://allowed.example'],
  });

  try {
    // Disabled by default
    assert.equal(bridgeServer.getStatus().enabled, false);
    assert.equal(bridgeServer.getStatus().running, false);

    // Enable on ephemeral port
    const cfgRes = await bridgeServer.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.status.running, true);
    assert.ok(cfgRes.status.listeningPort > 0);
    assert.ok(cfgRes.status.pairingCode.startsWith('ag-bridge-v1:'));

    const decoded = decodePairingCode(cfgRes.status.pairingCode);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.token, cfgRes.status.token);
    const baseUrl = decoded.url;

    // 1. Missing token -> 401
    const rUnauth = await fetch(`${baseUrl}/v1/ping`);
    assert.equal(rUnauth.status, 401);
    assert.equal(rUnauth.headers.get('cache-control'), 'no-store');
    assert.equal(rUnauth.headers.get('x-content-type-options'), 'nosniff');

    // 2. Disallowed Origin -> 403 and NO ACAO header
    const rBadOrigin = await fetch(`${baseUrl}/v1/ping`, {
      headers: {
        Origin: 'https://evil.example',
        Authorization: `Bearer ${decoded.token}`,
      },
    });
    assert.equal(rBadOrigin.status, 403);
    assert.equal(rBadOrigin.headers.get('access-control-allow-origin'), null);

    // 3. Allowed Origin + valid Bearer token -> 200 + exact ACAO
    const rOk = await fetch(`${baseUrl}/v1/ping`, {
      headers: {
        Origin: 'https://allowed.example',
        Authorization: `Bearer ${decoded.token}`,
      },
    });
    assert.equal(rOk.status, 200);
    assert.equal(rOk.headers.get('access-control-allow-origin'), 'https://allowed.example');
    const pingBody = await rOk.json();
    assert.equal(pingBody.ok, true);
    assert.equal(pingBody.hostVersion, '3.1.0');

    // 3b. Chrome Private Network Access (PNA) OPTIONS preflight: allowed origin only
    const rPnaOk = await fetch(`${baseUrl}/v1/ping`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://allowed.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(rPnaOk.status, 204);
    assert.equal(rPnaOk.headers.get('access-control-allow-origin'), 'https://allowed.example');
    assert.equal(rPnaOk.headers.get('access-control-allow-private-network'), 'true');

    const rPnaBad = await fetch(`${baseUrl}/v1/ping`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(rPnaBad.status, 403);
    assert.equal(rPnaBad.headers.get('access-control-allow-origin'), null);
    assert.equal(rPnaBad.headers.get('access-control-allow-private-network'), null);

    // 4. Token rotation invalidates previous token immediately
    const rot = bridgeServer.rotateToken();
    assert.equal(rot.ok, true);
    assert.notEqual(rot.status.token, decoded.token);

    const rOldTok = await fetch(`${baseUrl}/v1/ping`, {
      headers: { Authorization: `Bearer ${decoded.token}` },
    });
    assert.equal(rOldTok.status, 401);

    const rNewTok = await fetch(`${baseUrl}/v1/ping`, {
      headers: { Authorization: `Bearer ${rot.status.token}` },
    });
    assert.equal(rNewTok.status, 200);
  } finally {
    await bridgeServer.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V310-03: End-to-End Unified Remote Host Bridge routes settings, config, and trusted localLoopback via Pairing Code', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0079', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v310-e2e-'));
  const pluginDir = path.join(tmpDir, 'plugins', 'unified-demo');
  const bundleRoot = path.join(pluginDir, 'src');
  fs.mkdirSync(bundleRoot, { recursive: true });
  const rendererFile = path.join(bundleRoot, 'renderer.js');
  const rendererSrc = 'module.exports = function activate() {};\n';
  fs.writeFileSync(rendererFile, rendererSrc, 'utf8');
  const bundleSpec = { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' };
  const rendererBundleSha = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;

  // 1. Start a real local loopback sidecar server
  let lastSidecarHeaders = null;
  const sidecarServer = http.createServer((req, res) => {
    lastSidecarHeaders = req.headers;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, fromSidecar: true, path: req.url }));
  });
  await new Promise((resolve) => sidecarServer.listen(0, '127.0.0.1', resolve));
  const sidecarPort = sidecarServer.address().port;

  // 2. Wire real settingsBridge, configBridge, netFetchBroker, and remoteBridgeServer
  const settingsDataDir = path.join(tmpDir, 'host-data');
  fs.mkdirSync(settingsDataDir, { recursive: true });
  const mcpConfigPath = path.join(tmpDir, 'mcp_config.json');
  fs.writeFileSync(mcpConfigPath, JSON.stringify({ mcpServers: { demo: { command: 'node' } } }, null, 2), 'utf8');

  const manifest = normalizeManifest({
    schemaVersion: 4,
    pluginId: 'unified-demo',
    displayName: 'Unified Demo',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: bundleSpec },
    settingsBridge: { fileName: 'unified-demo-settings.json', maxBytes: 16384 },
    permissions: {
      net: { localLoopback: [sidecarPort] },
      configBridge: {
        scopes: [{ scopeId: 'demo:mcp-config', access: 'rw', maxBytes: 65536 }],
      },
    },
  });

  const policy = {
    schemaVersion: 2,
    approved: {
      'unified-demo': { rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
    },
  };

  const settingsBridge = createSettingsBridge({ settingsDataDir });
  const configBridge = createConfigBridge({
    configScopes: {
      'demo:mcp-config': { kind: 'file', access: 'rw', maxBytes: 65536, path: mcpConfigPath },
    },
  });
  const netFetchBroker = createNetFetchBroker();

  const bridgeServer = createRemoteBridgeServer({
    configPath: path.join(settingsDataDir, 'remote-bridge.json'),
    hostVersion: '3.1.0',
    buildSha8: 'e2e31000',
    profileId: 'test-desktop',
    allowedOrigins: ['https://remote.example.test'],
    planCurrentAddons: () => ({
      active: [
        {
          pluginId: 'unified-demo',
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
    settingsBridge,
    configBridge,
    netFetchBroker,
  });

  let remoteController = null;
  try {
    const started = await bridgeServer.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(started.ok, true);
    const pairingCode = started.status.pairingCode;
    assert.equal(parsePairingCode(pairingCode).ok, true);

    // 3. Boot Remote Web Host with real Renderer Kernel and v3 plugin
    const { doc, win } = makeFakeDom({ href: 'https://remote.example.test/workspace' });
    const kernel = createRendererKernel(doc, win);
    const transport = createRemoteHostTransport({
      win,
      storageNamespace: 'test-remote-host',
      fetchFn: (url, init) =>
        fetch(url, {
          ...init,
          headers: { ...(init && init.headers ? init.headers : {}), Origin: 'https://remote.example.test' },
        }),
    });

    let pluginCtx = null;
    const bridgeEvents = [];
    const bootRes = await bootRemoteWebHost({
      doc,
      win,
      kernel,
      remoteTransport: transport,
      profile: {
        id: 'test-remote-web',
        displayName: 'Test Remote Web',
        allowedOrigins: ['https://remote.example.test'],
      },
      packedAddons: [
        {
          pluginMeta: {
            pluginId: 'unified-demo',
            displayName: 'Unified Demo',
            version: '1.0.0',
            schemaVersion: 4,
            apiVersion: 3,
            sourceSchemaVersion: 4,
            trustLevel: 'trusted',
            hasSettingsBridge: true,
            hasConfigBridge: true,
            configScopes: [{ scopeId: 'demo:mcp-config', access: 'rw', maxBytes: 65536 }],
            permissions: { net: { httpsHosts: [], localLoopback: [sidecarPort] } },
          },
          settingsSpec: { fileName: 'unified-demo-settings.json', maxBytes: 16384 },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', (module) => {
              module.exports = (ctx) => {
                pluginCtx = ctx;
                ctx.events.on('host:remote-bridge-changed', (payload) => bridgeEvents.push(payload));
              };
            });
          },
        },
      ],
    });

    assert.equal(bootRes.ok, true);
    remoteController = bootRes.controller;
    assert.ok(remoteController);
    assert.ok(pluginCtx);
    remoteController.setHostLocale('en');

    // Drawer keeps existing tab order: [Addons(0), Settings Tabs(1), Diagnostics(2), Host Bridge(3)]
    // REG: Default drawerShadowMode is 'closed' (host.shadowRoot === null); inspect via controller.drawerUi.shadowRoot.
    const drawerHostEl = doc.getElementById(DRAWER_HOST_ID);
    assert.ok(drawerHostEl);
    assert.equal(drawerHostEl.shadowRoot, null, 'Default Remote Web drawer must use closed Shadow DOM');
    const drawerSr = remoteController.drawerUi && remoteController.drawerUi.shadowRoot;
    assert.ok(drawerSr);
    const tabs = drawerSr.querySelectorAll('.rah-tab');
    assert.equal(tabs.length, 4);
    assert.equal(tabs[1].textContent, 'Settings Tabs');
    assert.equal(tabs[3].textContent, 'Host Bridge');

    // Before pairing: disconnected
    assert.equal(pluginCtx.env.capabilities.hasRemoteHostBridge, false);
    assert.equal(pluginCtx.env.capabilities.hasLocalLoopback, false);
    const preNet = await pluginCtx.net.fetch(`http://127.0.0.1:${sidecarPort}/status`);
    assert.equal(preNet.ok, false);
    assert.equal(preNet.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');

    // Pair ONCE with 1-line Pairing Code
    const connectRes = await remoteController.connectRemoteHost(pairingCode);
    assert.equal(connectRes.ok, true);
    assert.equal(bridgeEvents.length >= 1, true);
    assert.equal(bridgeEvents[bridgeEvents.length - 1].connected, true);
    assert.equal(pluginCtx.env.capabilities.hasRemoteHostBridge, true);
    assert.equal(pluginCtx.env.capabilities.hasLocalLoopback, true);

    // 4. Plugin calls ctx.net.fetch to local loopback sidecar seamlessly!
    const netRes = await pluginCtx.net.fetch(`http://127.0.0.1:${sidecarPort}/status`);
    assert.equal(netRes.ok, true);
    assert.equal(netRes.status, 200);
    assert.deepEqual(JSON.parse(netRes.bodyText), { ok: true, fromSidecar: true, path: '/status' });
    assert.equal(lastSidecarHeaders['x-addon-host-broker'], '1');
    assert.equal(lastSidecarHeaders['x-addon-host-plugin'], 'unified-demo');

    // 5. Plugin writes settingsBridge -> persisted directly on Desktop Host disk!
    const saveRes = await pluginCtx.settingsBridge.saveSettings({ mode: 'pro', pollMs: 3000 });
    assert.equal(saveRes.ok, true);
    const diskSettings = JSON.parse(fs.readFileSync(path.join(settingsDataDir, 'unified-demo-settings.json'), 'utf8'));
    assert.deepEqual(diskSettings, { mode: 'pro', pollMs: 3000 });

    // 6. Plugin reads & writes configBridge -> persisted directly on Desktop Host disk!
    const cfgRead = await pluginCtx.configBridge.read('demo:mcp-config');
    assert.equal(cfgRead.ok, true);
    assert.equal(cfgRead.data.mcpServers.demo.command, 'node');

    const cfgWrite = await pluginCtx.configBridge.write(
      'demo:mcp-config',
      { mcpServers: { demo: { command: 'node', disabled: true } } },
      { expectedSha256: cfgRead.sha256 }
    );
    assert.equal(cfgWrite.ok, true);
    const diskMcp = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    assert.equal(diskMcp.mcpServers.demo.disabled, true);

    // 7. Disconnect revokes live bridge access immediately
    remoteController.disconnectRemoteHost();
    assert.equal(pluginCtx.env.capabilities.hasRemoteHostBridge, false);
    assert.equal(pluginCtx.env.capabilities.hasLocalLoopback, false);
    const postDiscNet = await pluginCtx.net.fetch(`http://127.0.0.1:${sidecarPort}/status`);
    assert.equal(postDiscNet.ok, false);
    assert.equal(postDiscNet.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
  } finally {
    try {
      if (remoteController && typeof remoteController.dispose === 'function') remoteController.dispose();
    } catch (disposeErr) { console.warn('[test-dispose]', disposeErr && disposeErr.message ? disposeErr.message : disposeErr); }
    try {
      settingsBridge.dispose();
    } catch (disposeErr) { console.warn('[test-dispose]', disposeErr && disposeErr.message ? disposeErr.message : disposeErr); }
    await bridgeServer.dispose();
    await new Promise((resolve) => {
      sidecarServer.close(() => resolve());
      if (typeof sidecarServer.closeAllConnections === 'function') sidecarServer.closeAllConnections();
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V310-05: @extenra/sdk createTestHost supports optional remoteBridgeConnected parity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0080', async () => {
  const manifest = {
    schemaVersion: 4,
    pluginId: 'sdk-bridge-demo',
    displayName: 'SDK Bridge Demo',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
    permissions: {
      net: { localLoopback: [18910] },
      configBridge: { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] },
    },
  };

  const offlineHost = createTestHost({ surface: 'remote-web' });
  const offlineCtx = await offlineHost.mountPlugin(manifest);
  assert.equal(offlineCtx.env.capabilities.hasLocalLoopback, false);
  assert.equal(offlineCtx.configBridge, undefined);

  const onlineHost = createTestHost({
    surface: 'remote-web',
    remoteBridgeConnected: true,
    configScopes: { 'demo:cfg': { data: { enabled: true } } },
    netHandler: async () => ({ ok: true, status: 200, bodyText: '{"alive":true}' }),
  });
  const onlineCtx = await onlineHost.mountPlugin(manifest);
  assert.equal(onlineCtx.env.capabilities.hasLocalLoopback, true);
  assert.equal(onlineCtx.env.capabilities.hasRemoteHostBridge, true);
  assert.ok(onlineCtx.configBridge);
  const readRes = await onlineCtx.configBridge.read('demo:cfg');
  assert.equal(readRes.ok, true);
  assert.equal(readRes.data.enabled, true);
  const netRes = await onlineCtx.net.fetch('http://127.0.0.1:18910/health');
  assert.equal(netRes.ok, true);
}));
