'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  ANTIGRAVITY_HOST_PROFILE,
  collectRemoteWebAddons,
  isOfflineConfigBridgeAddon,
  createHostAdminService,
  loadRawManifestsFromDir,
  createNodeFileSystemPort,
  buildDistRemote,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeTmpDir,
} = require('./v27-universal-remote-web.helpers');
veridgerKind('CLI');

test('TC-U2: desktop-only configBridge addons excluded by default (ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE), overridable via opt-in or CLI flag, plus HTTPS --update-base-url', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0012', () => {
  const tmp = makeTmpDir('agy-v27-u2-');
  try {
    const pluginsRootDir = path.join(tmp, 'plugins');
    const addonsDir = path.join(tmp, 'addons.d');
    const trustPolicyPath = path.join(tmp, 'trust-policy.json');
    const distDir = path.join(tmp, 'dist');
    fs.mkdirSync(addonsDir, { recursive: true });

    // Addon 1: desktop-only configBridge plugin (like antigravity-mcp-manager)
    const mcpDir = path.join(pluginsRootDir, 'local-mcp');
    fs.mkdirSync(path.join(mcpDir, 'src'), { recursive: true });
    const mcpCode = 'module.exports = function(addonHost) { addonHost.mountSlot("local-mcp.slot"); };';
    fs.writeFileSync(path.join(mcpDir, 'src', 'index.js'), mcpCode, 'utf8');
    const mcpManifest = {
      schemaVersion: 4,
      pluginId: 'local-mcp',
      displayName: 'Local MCP',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.3.0' },
      capabilities: ['renderer'],
      entry: { rendererBundle: V4_BUNDLE_SPEC },
      uiSlots: [{ slot: 'settings-pane', slotId: 'local-mcp.slot', anchor: 'settings-pane', shadow: true }],
      isolation: { noTranslate: true, i18nSelfManaged: true },
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw' }] },
      loadOrder: 10,
    };
    fs.writeFileSync(path.join(addonsDir, 'local-mcp.json'), JSON.stringify(mcpManifest), 'utf8');

    // Addon 2: explicit remote-web opt-in configBridge plugin
    const optInDir = path.join(pluginsRootDir, 'optin-cfg');
    fs.mkdirSync(path.join(optInDir, 'src'), { recursive: true });
    const optInCode = 'module.exports = function(addonHost) { addonHost.mountSlot("optin-cfg.slot"); };';
    fs.writeFileSync(path.join(optInDir, 'src', 'index.js'), optInCode, 'utf8');
    const optInManifest = {
      ...mcpManifest,
      pluginId: 'optin-cfg',
      displayName: 'Opt-in Config',
      compatibility: { hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'], minHostVersion: '2.3.0' },
      uiSlots: [{ slot: 'settings-pane', slotId: 'optin-cfg.slot', anchor: 'settings-pane', shadow: true }],
      isolation: { noTranslate: true, i18nSelfManaged: true },
      configBridge: { scopes: [{ scopeId: 'antigravity:plugin-mcp-configs', access: 'ro' }] },
      loadOrder: 20,
    };
    fs.writeFileSync(path.join(addonsDir, 'optin-cfg.json'), JSON.stringify(optInManifest), 'utf8');

    // Addon 3: normal renderer addon (no configBridge)
    const trDir = path.join(pluginsRootDir, 'normal-ui');
    fs.mkdirSync(path.join(trDir, 'src'), { recursive: true });
    const trCode = 'module.exports = function(addonHost) { addonHost.mountSlot("normal-ui.slot"); };';
    fs.writeFileSync(path.join(trDir, 'src', 'index.js'), trCode, 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'normal-ui.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'normal-ui',
        displayName: 'Normal UI',
        version: '1.0.0',
        trustLevel: 'restricted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'status-bar', slotId: 'normal-ui.slot', anchor: 'status-bar', shadow: true }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 30,
      }),
      'utf8'
    );

    const policy = {
      schemaVersion: 2,
      approved: {
        'local-mcp': { rendererMode: 'bundle', rendererBundleSha256: snapshotRendererBundleInMemory(mcpDir, V4_BUNDLE_SPEC).bundleSha256 },
        'optin-cfg': { rendererMode: 'bundle', rendererBundleSha256: snapshotRendererBundleInMemory(optInDir, V4_BUNDLE_SPEC).bundleSha256 },
      },
    };
    fs.writeFileSync(trustPolicyPath, JSON.stringify(policy), 'utf8');

    assert.equal(isOfflineConfigBridgeAddon(mcpManifest, 'antigravity-remote-web'), true);
    assert.equal(isOfflineConfigBridgeAddon(optInManifest, 'antigravity-remote-web'), false);

    // Default collection excludes local-mcp, includes optin-cfg & normal-ui
    const colDefault = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath,
      hostVersion: '2.7.0',
    });
    assert.deepEqual(
      colDefault.addons.map((a) => a.pluginMeta.pluginId),
      ['optin-cfg', 'normal-ui']
    );
    assert.ok(
      colDefault.rejected.some((r) => r.pluginId === 'local-mcp' && r.reason === 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE')
    );

    // HostAdminService mirrors the exact same ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE eligibility
    const svc = createHostAdminService({
      hostVersion: '2.7.0',
      buildSha8: '1234abcd',
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      remoteDistDir: distDir,
      strictTrustPolicy: true,
      fsPort: createNodeFileSystemPort(),
      isEnabledInDesktopConfig: () => true,
      loadRawManifests: loadRawManifestsFromDir,
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
      readCurrentPolicy: () => policy,
      getLifecycleStates: () => ({}),
    });
    const adminState = svc.getState();
    const mcpAdminRow = adminState.addons.find((a) => a.pluginId === 'local-mcp');
    assert.equal(mcpAdminRow.remoteEligible, false);
    assert.equal(mcpAdminRow.remoteBlockedReason, 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE');
    const normalAdminRow = adminState.addons.find((a) => a.pluginId === 'normal-ui');
    assert.equal(normalAdminRow.remoteEligible, true);

    // --include-offline-config-bridge override includes local-mcp
    const colOverride = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath,
      hostVersion: '2.7.0',
      includeOfflineConfigBridge: true,
    });
    assert.deepEqual(
      colOverride.addons.map((a) => a.pluginMeta.pluginId),
      ['local-mcp', 'optin-cfg', 'normal-ui']
    );

    // HTTPS --update-base-url emits @updateURL / @downloadURL; non-HTTPS rejected
    const built = buildDistRemote({
      targetDir: distDir,
      noAddons: true,
      hostVersion: '2.7.0',
      updateBaseUrl: 'https://example.com/releases/latest/download/',
    });
    assert.equal(built.ok, true);
    const ujs = fs.readFileSync(path.join(distDir, 'antigravity-remote.user.js'), 'utf8');
    const mjs = fs.readFileSync(path.join(distDir, 'antigravity-remote.meta.js'), 'utf8');
    assert.ok(ujs.includes('// @updateURL    https://example.com/releases/latest/download/antigravity-remote.meta.js'));
    assert.ok(ujs.includes('// @downloadURL  https://example.com/releases/latest/download/antigravity-remote.user.js'));
    assert.ok(mjs.includes('// @updateURL    https://example.com/releases/latest/download/antigravity-remote.meta.js'));

    assert.throws(
      () =>
        buildDistRemote({
          targetDir: distDir,
          noAddons: true,
          hostVersion: '2.7.0',
          updateBaseUrl: 'http://insecure.example.com/dl',
        }),
      /ERR_UPDATE_BASE_URL_MUST_BE_HTTPS/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
