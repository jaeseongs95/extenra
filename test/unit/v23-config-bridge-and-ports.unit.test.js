'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  validateAddonManifest,
  createSlotRegistry,
  getPrivilegedRequirements,
  validateHostProfile,
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
  resolveAntigravityConfigScopes,
  buildHostLoaderScriptSource,
  createNodeFileSystemPort,
  createHostRuntimeController,
  IPC_CHANNELS,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeTmpDir,
  makeBaseManifest,
} = require('./v23-config-bridge-and-ports.helpers');
veridgerKind('UNIT');

test('v2.3.0 HostProfile multi-profile compatibility & fail-closed supportedCapabilities', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0041', () => {
  const tmpDir = makeTmpDir('agy-v23-profile-');
  try {
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const addonRootDir = path.join(pluginsRootDir, 'dual-cap-addon');
    fs.mkdirSync(path.join(addonRootDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(addonRootDir, 'src', 'index.js'), 'module.exports = function() {};\n', 'utf8');
    fs.writeFileSync(path.join(addonRootDir, 'main-hook.js'), 'module.exports = () => {};\n', 'utf8');

    const dualManifest = makeBaseManifest({
      pluginId: 'dual-cap-addon',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: 'main-hook.js' },
      compatibility: { hostProfile: 'antigravity-desktop' },
    });

    const fsPort = createNodeFileSystemPort();
    // On a Remote Web profile compatible with antigravity-desktop but supporting only ['renderer']
    const webRes = validateAddonManifest(dualManifest, {
      pluginsRootDir,
      checkFilesExist: true,
      hostProfileId: 'antigravity-remote-web',
      compatibleHostProfiles: ['antigravity-desktop'],
      supportedCapabilities: ['renderer'],
      hostVersion: '2.3.0',
      fsPort,
    });
    assert.equal(webRes.ok, true);
    assert.deepEqual(webRes.skippedCapabilities, ['mainHook']);
    assert.equal(webRes.resolvedEntries.mainHookScript, null);
    assert.ok(webRes.resolvedEntries.rendererBundleEntry.endsWith('index.js'));

    // Explicit hostProfiles allowlist restricts to listed profiles only
    const explicitOnlyRes = validateAddonManifest(
      makeBaseManifest({
        pluginId: 'desktop-allowlist-only',
        compatibility: { hostProfiles: ['antigravity-desktop'] },
      }),
      {
        pluginsRootDir,
        checkFilesExist: false,
        hostProfileId: 'antigravity-remote-web',
        compatibleHostProfiles: ['antigravity-desktop'],
        supportedCapabilities: ['renderer'],
        hostVersion: '2.3.0',
      }
    );
    assert.equal(explicitOnlyRes.ok, false);
    assert.equal(explicitOnlyRes.reason, 'ERR_INCOMPATIBLE_HOST_PROFILE');

    // Excluded profile is rejected cleanly
    const excludedManifest = makeBaseManifest({
      pluginId: 'desktop-only-addon',
      compatibility: { excludeHostProfiles: ['antigravity-remote-web'] },
    });
    const exRes = validateAddonManifest(excludedManifest, {
      pluginsRootDir,
      checkFilesExist: false,
      hostProfileId: 'antigravity-remote-web',
      compatibleHostProfiles: ['antigravity-desktop'],
      supportedCapabilities: ['renderer'],
      hostVersion: '2.3.0',
    });
    assert.equal(exRes.ok, false);
    assert.equal(exRes.reason, 'ERR_INCOMPATIBLE_HOST_PROFILE');

    // mainHook-only addon on renderer-only profile is rejected cleanly
    const mainOnlyManifest = makeBaseManifest({
      pluginId: 'main-only-addon',
      capabilities: ['mainHook'],
      entry: { mainHookScript: 'dist/main-hook.js' },
    });
    const moRes = validateAddonManifest(mainOnlyManifest, {
      pluginsRootDir,
      checkFilesExist: false,
      hostProfileId: 'antigravity-remote-web',
      compatibleHostProfiles: ['antigravity-desktop'],
      supportedCapabilities: ['renderer'],
      hostVersion: '2.3.0',
    });
    assert.equal(moRes.ok, false);
    assert.equal(moRes.reason, 'ERR_UNSUPPORTED_HOST_CAPABILITY');

    // validateHostProfile accepts optional compatibleHostProfiles, supportedCapabilities, resolveConfigScopes
    assert.deepEqual(validateHostProfile(ANTIGRAVITY_HOST_PROFILE), { ok: true });
    const scopes = resolveAntigravityConfigScopes(resolveAntigravityPaths({ HOME: tmpDir, USERPROFILE: tmpDir }));
    assert.equal(scopes['antigravity:mcp-config'].access, 'rw');
    assert.equal(scopes['antigravity:plugin-mcp-configs'].kind, 'plugin-files');
    assert.equal(scopes['antigravity:plugin-mcp-configs'].access, 'ro');
    assert.equal(scopes['antigravity:mcp-config-legacy'].access, 'ro');

    const loaderSrc = buildHostLoaderScriptSource(
      resolveAntigravityPaths({ HOME: tmpDir, USERPROFILE: tmpDir }),
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.ok(loaderSrc.includes('antigravity:mcp-config'));
    assert.ok(loaderSrc.includes('supportedCapabilities'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('v2.3.0 configBridge manifest validation, trust policy, and SlotRegistry single-rw exclusivity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0042', () => {
  // Restricted addon cannot declare configBridge
  const restrictedRes = validateAddonManifest(
    makeBaseManifest({
      pluginId: 'untrusted-cfg',
      trustLevel: 'restricted',
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro' }] },
    }),
    { checkFilesExist: false, hostVersion: '2.3.0' }
  );
  assert.equal(restrictedRes.ok, false);
  assert.equal(restrictedRes.reason, 'ERR_RESTRICTED_CONFIG_BRIDGE_FORBIDDEN');

  // Duplicate scopeId within one manifest rejected
  const dupScopeRes = validateAddonManifest(
    makeBaseManifest({
      pluginId: 'dup-scope-addon',
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'ro' },
          { scopeId: 'antigravity:mcp-config', access: 'rw' },
        ],
      },
    }),
    { checkFilesExist: false, hostVersion: '2.3.0' }
  );
  assert.equal(dupScopeRes.ok, false);
  assert.equal(dupScopeRes.reason, 'ERR_DUPLICATE_CONFIG_SCOPE_IN_MANIFEST');

  // Valid trusted manifest with configBridge requires trust approval
  const okRes = validateAddonManifest(
    makeBaseManifest({
      pluginId: 'mcp-manager',
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'rw' },
          { scopeId: 'antigravity:plugin-mcp-configs', access: 'ro' },
        ],
      },
    }),
    { checkFilesExist: false, hostVersion: '2.3.0' }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.hasConfigBridge, true);
  assert.equal(okRes.manifest.configBridge.scopes[0].maxBytes, 262144);
  const priv = getPrivilegedRequirements(okRes.manifest);
  assert.equal(priv.requiresTrustApproval, true);
  assert.equal(priv.hasConfigBridge, true);
  assert.ok(priv.privilegedCapabilities.includes('configBridge'));

  // SlotRegistry: multiple ro readers allowed, second rw writer rejected
  const reg = createSlotRegistry();
  assert.equal(
    reg.registerManifestSlots({
      pluginId: 'reader-1',
      uiSlots: [],
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 262144 }] },
    }).ok,
    true
  );
  assert.equal(
    reg.registerManifestSlots({
      pluginId: 'writer-1',
      uiSlots: [],
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 262144 }] },
    }).ok,
    true
  );
  assert.equal(
    reg.registerManifestSlots({
      pluginId: 'reader-2',
      uiSlots: [],
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 262144 }] },
    }).ok,
    true
  );
  const conflict = reg.registerManifestSlots({
    pluginId: 'writer-2',
    uiSlots: [],
    configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 262144 }] },
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflicts[0].code, 'ERR_DUPLICATE_CONFIG_SCOPE_WRITER');
  assert.equal(reg.snapshot().configScopeWriters['antigravity:mcp-config'], 'writer-1');
}));

test('v2.3.0 Main IPC CONFIG_READ / CONFIG_WRITE enforces claimed origin and trusted plugin binding', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0043', async () => {
  const tmpDir = makeTmpDir('agy-v23-ipc-');
  try {
    const configDir = path.join(tmpDir, '.gemini', 'config');
    const hostDataDir = path.join(tmpDir, '.gemini', 'antigravity');
    const pluginsDir = path.join(configDir, 'plugins');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const mcpPath = path.join(configDir, 'mcp_config.json');
    const configJsonPath = path.join(configDir, 'config.json');
    const trustPolicyPath = path.join(hostDataDir, 'trust-policy.json');

    const mcpPluginDir = path.join(pluginsDir, 'mcp-manager');
    fs.mkdirSync(path.join(mcpPluginDir, 'src'), { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });

    const rendererSrc = 'module.exports = function() { /* mcp-manager renderer startup */ };\n';
    const rendererPath = path.join(mcpPluginDir, 'src', 'index.js');
    fs.writeFileSync(rendererPath, rendererSrc, 'utf8');
    fs.writeFileSync(configJsonPath, JSON.stringify({ plugins: { 'mcp-manager': { enabled: true } } }), 'utf8');
    const mcpRendererSnap = snapshotRendererBundleInMemory(mcpPluginDir, V4_BUNDLE_SPEC);
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'mcp-manager': {
            approvedAt: new Date().toISOString(),
            rendererMode: 'bundle',
            rendererBundleSha256: mcpRendererSnap.bundleSha256,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'mcp-manager.json'),
      JSON.stringify(
        makeBaseManifest({
          pluginId: 'mcp-manager',
          configBridge: {
            scopes: [
              { scopeId: 'antigravity:mcp-config', access: 'rw' },
              { scopeId: 'antigravity:mcp-config-legacy', access: 'ro' },
            ],
          },
        })
      ),
      'utf8'
    );

    const paths = resolveAntigravityPaths({ HOME: tmpDir, USERPROFILE: tmpDir });
    const configScopes = resolveAntigravityConfigScopes(paths);

    const ipcHandlers = new Map();
    const ipcListeners = new Map();
    const mockIpcMain = {
      on(ch, fn) {
        ipcListeners.set(ch, fn);
      },
      handle(ch, fn) {
        ipcHandlers.set(ch, fn);
      },
      removeHandler(ch) {
        ipcHandlers.delete(ch);
      },
    };
    const defaultSession = { id: 'default' };
    const mockApp = {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
    };

    const controller = createHostRuntimeController(
      {
        profile: ANTIGRAVITY_HOST_PROFILE,
        addonsDir,
        pluginsRootDir: pluginsDir,
        configJsonPath,
        trustPolicyPath,
        configScopes,
        kernelBundleSource: 'globalThis.__addonHostKernel = { boot: () => ({ ok: true, hasBridge: true }), stagePluginHandle: () => ({ ok: true, runNonce: "rn-1" }), consumeStagedHandle: () => ({ dispose() {} }), reportPluginError() {} };',
        hostVersion: '2.3.0',
      },
      {
        app: mockApp,
        session: { defaultSession },
        ipcMain: mockIpcMain,
      }
    );

    controller.start();
    assert.equal(controller.getConfigBridgeStatus().scopeCount, 3);

    const events = {};
    const mockWc = {
      id: 42,
      session: defaultSession,
      isDestroyed: () => false,
      getURL: () => 'https://127.0.0.1:4567/',
      mainFrame: { url: 'https://127.0.0.1:4567/', top: null },
      on(name, fn) {
        events[name] = fn;
      },
      once(name, fn) {
        events[name] = fn;
      },
      async executeJavaScriptInIsolatedWorld(_worldId, [{ code }]) {
        if (code.includes('.boot(')) return { ok: true, hasBridge: true };
        if (code.includes('.stagePluginHandle(')) return { ok: true, runNonce: 'rn-1' };
        if (code.includes('runStagedModuleBundle')) firstExecDone = true;
        return { ok: true };
      },
    };
    let firstExecDone = false;
    mockWc.mainFrame.top = mockWc.mainFrame;

    controller.attachWebContents(mockWc);

    // Verify frame & claim nonce to establish docGenId=1
    const verifyEv = { sender: mockWc, senderFrame: mockWc.mainFrame, returnValue: null };
    ipcListeners.get(IPC_CHANNELS.VERIFY_FRAME)(verifyEv);
    assert.equal(verifyEv.returnValue.ok, true);

    events['did-finish-load']();
    for (let i = 0; i < 500 && !firstExecDone; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(firstExecDone, true);

    // Wait for kernel boot to rotate generation & grab nonce from originResolver? Better: claim via captured boot code
    let capturedNonce = null;
    let secondExecDone = false;
    mockWc.executeJavaScriptInIsolatedWorld = async (_w, [{ code }]) => {
      const m = code.match(/"claimNonce":"([^"]+)"/);
      if (m) capturedNonce = m[1];
      if (code.includes('.boot(')) return { ok: true, hasBridge: true };
      if (code.includes('.stagePluginHandle(')) return { ok: true, runNonce: 'rn-2' };
      if (code.includes('runStagedModuleBundle')) secondExecDone = true;
      return { ok: true };
    };
    events['did-navigate']({}, 'https://127.0.0.1:4567/app');
    events['did-finish-load']();
    for (let i = 0; i < 1000 && !(capturedNonce && secondExecDone); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(capturedNonce && capturedNonce.length >= 16);

    const claimEv = { sender: mockWc, senderFrame: mockWc.mainFrame, returnValue: null };
    ipcListeners.get(IPC_CHANNELS.CLAIM_NONCE)(claimEv, capturedNonce);
    assert.equal(claimEv.returnValue.ok, true);
    const docGenId = claimEv.returnValue.docGenId;

    const readHandler = ipcHandlers.get(IPC_CHANNELS.CONFIG_READ);
    const writeHandler = ipcHandlers.get(IPC_CHANNELS.CONFIG_WRITE);

    // Spoofed pluginId rejected
    const spoofed = await readHandler(
      { sender: mockWc, senderFrame: mockWc.mainFrame },
      { docGenId, pluginId: 'other-plugin', scopeId: 'antigravity:mcp-config' }
    );
    assert.equal(spoofed.ok, false);
    assert.equal(spoofed.reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');

    // Bound trusted mcp-manager reads missing mcp_config.json and CAS-creates it
    const r1 = await readHandler(
      { sender: mockWc, senderFrame: mockWc.mainFrame },
      { docGenId, pluginId: 'mcp-manager', scopeId: 'antigravity:mcp-config' }
    );
    assert.equal(r1.ok, true);
    assert.equal(r1.status, 'missing');

    const w1 = await writeHandler(
      { sender: mockWc, senderFrame: mockWc.mainFrame },
      {
        docGenId,
        pluginId: 'mcp-manager',
        scopeId: 'antigravity:mcp-config',
        rawJson: '{"mcpServers":{"ipcServer":{"command":"node"}}}',
        expectedSha256: null,
      }
    );
    assert.equal(w1.ok, true);
    assert.equal(fs.existsSync(mcpPath), true);

    // RO scope rejected on write
    const roRes = await writeHandler(
      { sender: mockWc, senderFrame: mockWc.mainFrame },
      {
        docGenId,
        pluginId: 'mcp-manager',
        scopeId: 'antigravity:mcp-config-legacy',
        rawJson: '{}',
      }
    );
    assert.equal(roRes.ok, false);
    assert.equal(roRes.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    await controller.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
