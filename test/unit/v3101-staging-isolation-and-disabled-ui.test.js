'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  crypto,
  PLUGIN_SYNC_WORK_DIR,
  syncPluginDirectoryPreservingData,
  installAddonFromGitHub,
  createHostAdminService,
  planAddonExecution,
  createNodeFileSystemPort,
  ANTIGRAVITY_HOST_PROFILE,
  createHostSettingsUi,
  buildDeterministicTarGz,
  computeRendererBundleSha256,
  createMiniSettingsDom,
} = require('./v3101-staging-isolation-and-disabled-ui.helpers');
veridgerKind('UI');

test('TC-V3101-01: in-place plugin update isolates staging & backup outside plugins/ so .extenra-stage.* / .extenra-bak.* never appear in plugins/', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0038', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-stage-iso-'));
  try {
    const configDir = path.join(root, '.gemini', 'config');
    const pluginsDir = path.join(configDir, 'plugins');
    const addonsDir = path.join(root, '.gemini', 'antigravity', 'addons.d');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });

    const pluginId = 'demo-mcp-manager';
    const targetPluginDir = path.join(pluginsDir, pluginId);
    fs.mkdirSync(path.join(targetPluginDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(targetPluginDir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(targetPluginDir, 'plugin.json'),
      JSON.stringify({ name: pluginId, version: '1.0.0' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(targetPluginDir, 'dist', 'renderer.js'), 'export default () => 1;\n', 'utf8');
    fs.writeFileSync(path.join(targetPluginDir, 'data', 'state.json'), '{"saved":true}\n', 'utf8');

    // Plant crashed orphan temp dirs in BOTH legacy plugins/ and external .extenra-plugin-sync/
    const legacyOrphanStage = path.join(pluginsDir, `.${pluginId}.extenra-stage.99999999.deadbeef`);
    const externalSyncDir = path.join(configDir, PLUGIN_SYNC_WORK_DIR);
    const externalOrphanBak = path.join(externalSyncDir, `.${pluginId}.extenra-bak.99999999.deadcafe`);
    fs.mkdirSync(legacyOrphanStage, { recursive: true });
    fs.mkdirSync(externalOrphanBak, { recursive: true });

    const stagedNext = path.join(root, 'incoming-v110');
    fs.mkdirSync(path.join(stagedNext, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(stagedNext, 'plugin.json'),
      JSON.stringify({ name: pluginId, version: '1.1.0' }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(path.join(stagedNext, 'dist', 'renderer.js'), 'export default () => 2;\n', 'utf8');

    // Intercept every mkdirSync / copyFileSync / rename inside pluginsDir to prove zero stage/backup exposure
    const observedPluginSubdirs = new Set();
    const recordIfInsidePlugins = (candidatePath) => {
      const rel = path.relative(pluginsDir, path.resolve(String(candidatePath)));
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        const topSeg = rel.split(path.sep)[0];
        // Ignore the pre-planted legacy orphan being swept
        if (topSeg !== path.basename(legacyOrphanStage)) {
          observedPluginSubdirs.add(topSeg);
        }
      }
    };

    let observedExternalStageDuringSwap = false;
    let observedExternalBackupDuringSwap = false;
    const spiedFsSync = {
      ...fs,
      mkdirSync(p, o) {
        recordIfInsidePlugins(p);
        return fs.mkdirSync(p, o);
      },
      copyFileSync(s, d) {
        recordIfInsidePlugins(d);
        return fs.copyFileSync(s, d);
      },
    };
    const spiedFsPromises = {
      ...fs.promises,
      async rename(s, d) {
        recordIfInsidePlugins(s);
        recordIfInsidePlugins(d);
        if (String(d).includes('.extenra-bak.')) {
          observedExternalBackupDuringSwap = path.dirname(path.resolve(d)) === path.resolve(externalSyncDir);
        }
        if (String(s).includes('.extenra-stage.')) {
          observedExternalStageDuringSwap = path.dirname(path.resolve(s)) === path.resolve(externalSyncDir);
        }
        return fs.promises.rename(s, d);
      },
    };

    const res = await syncPluginDirectoryPreservingData(stagedNext, targetPluginDir, {
      fsSync: spiedFsSync,
      fsPromises: spiedFsPromises,
    });
    assert.equal(res.mode, 'atomic-swap');
    assert.equal(res.backupCleaned, true);
    assert.equal(observedExternalStageDuringSwap, true, 'stageDir must live in external .extenra-plugin-sync');
    assert.equal(observedExternalBackupDuringSwap, true, 'backupDir must live in external .extenra-plugin-sync');

    for (const seen of observedPluginSubdirs) {
      assert.equal(
        seen.includes('.extenra-stage.') || seen.includes('.extenra-bak.'),
        false,
        `Temporary plugin directory leaked into plugins/: ${seen}`
      );
    }

    // Both legacy and external orphan dirs swept, and empty .extenra-plugin-sync cleaned up
    assert.equal(fs.existsSync(legacyOrphanStage), false);
    assert.equal(fs.existsSync(externalOrphanBak), false);
    assert.equal(fs.existsSync(externalSyncDir), false);
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'dist', 'renderer.js'), 'utf8'), 'export default () => 2;\n');
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'data', 'state.json'), 'utf8'), '{"saved":true}\n');

    // End-to-end installAddonFromGitHub in-place update also keeps plugins/ free of temp dirs
    const rendererV120 = 'module.exports = () => "v120";\n';
    const rendererV120Buf = Buffer.from(rendererV120, 'utf8');
    const rendererBundleSha = computeRendererBundleSha256(
      new Map([['renderer.js', { buf: rendererV120Buf, sha256: crypto.hash('sha256', rendererV120Buf, 'hex') }]]),
      'cjs',
      'renderer.js'
    );
    const manifestV120 = {
      schemaVersion: 4,
      pluginId,
      displayName: 'Demo MCP Manager',
      version: '1.2.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      integrity: { rendererBundleSha256: rendererBundleSha },
      update: { github: 'jaeseongs95/demo-mcp-manager' },
    };
    fs.writeFileSync(
      path.join(addonsDir, `${pluginId}.json`),
      JSON.stringify({ ...manifestV120, version: '1.1.0' }, null, 2) + '\n',
      'utf8'
    );
    const tarBuf = buildDeterministicTarGz([
      { name: 'repo-v1.2.0/addon-manifest.v4.json', content: JSON.stringify(manifestV120, null, 2) + '\n' },
      { name: 'repo-v1.2.0/plugin.json', content: JSON.stringify({ name: pluginId, version: '1.2.0' }) + '\n' },
      { name: 'repo-v1.2.0/dist/renderer.js', content: rendererV120 },
    ]);
    const tarSha = crypto.createHash('sha256').update(tarBuf).digest('hex');

    const ghRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/demo-mcp-manager',
      expectedPluginId: pluginId,
      addonsDir,
      pluginsRootDir: pluginsDir,
      profile: ANTIGRAVITY_HOST_PROFILE,
      trustedSourcesPolicy: {
        schemaVersion: 1,
        mode: 'strict',
        allowPrerelease: false,
        requireImmutableRelease: true,
        requireSignedRelease: false,
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      },
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.2.0',
          draft: false,
          prerelease: false,
          assets: [
            {
              name: `${pluginId}-v1.2.0.tar.gz`,
              browser_download_url: `https://github.com/jaeseongs95/demo-mcp-manager/releases/download/v1.2.0/${pluginId}-v1.2.0.tar.gz`,
              digest: `sha256:${tarSha}`,
            },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarBuf }),
    });
    assert.equal(ghRes.ok, true);
    assert.equal(ghRes.version, '1.2.0');
    assert.deepEqual(fs.readdirSync(pluginsDir), [pluginId]);
    assert.equal(fs.existsSync(externalSyncDir), false);
    assert.equal(fs.readFileSync(path.join(targetPluginDir, 'data', 'state.json'), 'utf8'), '{"saved":true}\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

test('TC-V3101-03: disabled AddonManifest.v4 plugin preserves configBridge badge and displays config.json disabled reason on Desktop & Remote Web UI', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0039', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-ui-dis-'));
  try {
    const hostDataDir = path.join(root, 'antigravity');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const pluginsRootDir = path.join(root, 'config', 'plugins');
    const trustPolicyPath = path.join(hostDataDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const rendererCode = 'module.exports = function activate() {};\n';
    const rendererBuf = Buffer.from(rendererCode, 'utf8');
    const rendererBundleSha = computeRendererBundleSha256(
      new Map([['renderer.js', { buf: rendererBuf, sha256: crypto.hash('sha256', rendererBuf, 'hex') }]]),
      'cjs',
      'renderer.js'
    );

    // Plugin 1: Remote-capable v4 plugin with permissions.configBridge (no top-level configBridge), disabled in config.json
    const mcpPluginId = 'mcp-manager-v3';
    fs.mkdirSync(path.join(pluginsRootDir, mcpPluginId, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, mcpPluginId, 'dist', 'renderer.js'), rendererCode, 'utf8');
    const rawV3RemoteManifest = {
      schemaVersion: 4,
      pluginId: mcpPluginId,
      displayName: 'MCP Manager V3',
      version: '4.10.5',
      trustLevel: 'trusted',
      compatibility: {
        hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
      },
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw' }],
        },
      },
    };

    // Plugin 2: Desktop-excluded v4 plugin with permissions.configBridge (desktopActive === null) and NO explicit remote opt-in
    const localOnlyId = 'local-cfg-v3';
    fs.mkdirSync(path.join(pluginsRootDir, localOnlyId, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, localOnlyId, 'dist', 'renderer.js'), rendererCode, 'utf8');
    const rawV3OfflineCfgManifest = {
      schemaVersion: 4,
      pluginId: localOnlyId,
      displayName: 'Local Config V3',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: {
        excludeHostProfiles: ['antigravity-desktop'],
      },
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro' }],
        },
      },
    };

    fs.writeFileSync(path.join(addonsDir, `${mcpPluginId}.json`), JSON.stringify(rawV3RemoteManifest), 'utf8');
    fs.writeFileSync(path.join(addonsDir, `${localOnlyId}.json`), JSON.stringify(rawV3OfflineCfgManifest), 'utf8');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          [mcpPluginId]: { pluginId: mcpPluginId, version: '4.10.5', rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
          [localOnlyId]: { pluginId: localOnlyId, version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: rendererBundleSha },
        },
      }),
      'utf8'
    );

    const rawEntries = [
      { source: path.join(addonsDir, `${mcpPluginId}.json`), manifest: rawV3RemoteManifest },
      { source: path.join(addonsDir, `${localOnlyId}.json`), manifest: rawV3OfflineCfgManifest },
    ];
    const fsPort = createNodeFileSystemPort();
    const isEnabled = (id) => id !== mcpPluginId;

    const adminService = createHostAdminService({
      hostVersion: '3.10.1',
      buildSha8: '3101abcd',
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      fsPort,
      isEnabledInDesktopConfig: isEnabled,
      loadRawManifests: () => rawEntries,
      planDesktopAddons: () =>
        planAddonExecution(rawEntries, {
          pluginsRootDir,
          checkFilesExist: true,
          hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
          supportedCapabilities: ANTIGRAVITY_HOST_PROFILE.supportedCapabilities,
          forbiddenNetHosts: ANTIGRAVITY_HOST_PROFILE.forbiddenNetHosts,
          hostVersion: '3.10.1',
          strictTrustPolicy: true,
          fsPort,
          isEnabled,
        }),
      readCurrentPolicy: () => JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8')),
    });

    const state = adminService.getState();
    const mcpState = state.addons.find((a) => a.pluginId === mcpPluginId);
    const localCfgState = state.addons.find((a) => a.pluginId === localOnlyId);
    assert.ok(mcpState);
    assert.equal(mcpState.desktopStatus, 'disabled');
    assert.equal(mcpState.desktopReason, 'SKIPPED_DISABLED');
    assert.equal(mcpState.remoteBlockedReason, 'SKIPPED_DISABLED');
    assert.equal(mcpState.hasConfigBridge, true, 'Raw v3 permissions.configBridge must set hasConfigBridge: true when disabled');

    assert.ok(localCfgState);
    assert.equal(localCfgState.desktopStatus, 'rejected');
    assert.equal(localCfgState.hasConfigBridge, true);
    assert.equal(
      localCfgState.remoteBlockedReason,
      'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE',
      'isOfflineConfigBridgeManifest must also detect raw v3 permissions.configBridge'
    );

    // Also include a synthetic custom-disabled entry to verify non-config disabled badge fallback
    const uiState = {
      ...state,
      addons: [
        ...state.addons,
        {
          pluginId: 'custom-disabled-addon',
          displayName: 'Custom Disabled',
          version: '1.0.0',
          desktopStatus: 'disabled',
          desktopReason: 'MANUAL_HOLD',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          hasSettingsBridge: false,
          hasConfigBridge: false,
          remoteEligible: false,
          remoteEnabled: false,
          remoteToggleable: false,
          remoteBlockedReason: 'SKIPPED_DISABLED',
        },
      ],
    };

    const { doc, win } = createMiniSettingsDom('ko');
    const ui = createHostSettingsUi(doc, win, {
      settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
      hostBridge: {
        getHostAdminState: async () => uiState,
      },
    });
    assert.equal(ui.ensureMount(), true);
    assert.equal(ui.openPanel(), true);
    await ui.refresh();

    const sr = ui.getClosedShadowRoots()[0];
    const mcpCard = sr.querySelector(`[data-plugin-id="${mcpPluginId}"]`);
    assert.ok(mcpCard);

    // Korean assertions: never "원격 웹 미지원", shows config.json disabled label + desktop badge + 구성 브리지 badge
    const koHint = mcpCard.querySelector('.ah-toggle-hint').textContent;
    assert.equal(koHint, 'config.json에서 비활성화됨');
    assert.equal(koHint.includes('미지원'), false);

    const koStatusBadge = mcpCard.querySelector('[data-ah-status-reason="SKIPPED_DISABLED"]');
    assert.ok(koStatusBadge, 'Desktop disabled badge must expose data-ah-status-reason');
    assert.equal(koStatusBadge.textContent, '비활성 (config.json)');
    assert.ok(koStatusBadge.getAttribute('title').includes('config.json'));

    const koBadgeTexts = mcpCard.querySelectorAll('.ah-badge').map((b) => b.textContent);
    assert.ok(koBadgeTexts.includes('구성 브리지'), `Expected 구성 브리지 badge, got: ${JSON.stringify(koBadgeTexts)}`);

    const customCardKo = sr.querySelector('[data-plugin-id="custom-disabled-addon"]');
    assert.equal(customCardKo.querySelector('[data-ah-status-reason]'), null);
    assert.equal(customCardKo.querySelectorAll('.ah-badge')[0].textContent, '비활성');

    // Switch to English and verify parity
    ui.setLanguage('en');
    const mcpCardEn = sr.querySelector(`[data-plugin-id="${mcpPluginId}"]`);
    const enHint = mcpCardEn.querySelector('.ah-toggle-hint').textContent;
    assert.equal(enHint, 'Disabled in config.json');
    assert.equal(enHint.includes('Not supported'), false);

    const enStatusBadge = mcpCardEn.querySelector('[data-ah-status-reason="SKIPPED_DISABLED"]');
    assert.ok(enStatusBadge);
    assert.equal(enStatusBadge.textContent, 'Disabled (config.json)');
    assert.ok(enStatusBadge.getAttribute('title').includes('config.json'));

    const enBadgeTexts = mcpCardEn.querySelectorAll('.ah-badge').map((b) => b.textContent);
    assert.ok(enBadgeTexts.includes('Config'), `Expected Config badge, got: ${JSON.stringify(enBadgeTexts)}`);

    ui.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));
