'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  acorn,
  hostLoaderBuilder,
  ANTIGRAVITY_HOST_PROFILE,
  makeTmpDir,
  rmSafe,
  makeTestProfile,
} = require('./v339-cov95-electron-cli-scripts.helpers');
veridgerKind('UI');

test('host-loader-builder: covers directory/corrupt manifest entries, compactUiSurfaces & all shim options', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0054', () => {
  const tmpDir = makeTmpDir('extenra-loader-');
  try {
    const addonsDir = path.join(tmpDir, 'addons.d');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(addonsDir, 'z.json'), JSON.stringify({ pluginId: 'z' }), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'a.json'), JSON.stringify({ pluginId: 'a' }), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'm.json'), '{invalid-json', 'utf8');
    fs.mkdirSync(path.join(addonsDir, 'subdir.json'));

    const raw = hostLoaderBuilder.loadRawManifestsFromDir(addonsDir);
    assert.equal(raw.length, 3);
    assert.equal(path.basename(raw[0].source), 'a.json');
    assert.equal(raw[1].manifest, null);
    assert.ok(typeof raw[1].parseError === 'string' && raw[1].parseError.length > 0);
    assert.equal(path.basename(raw[2].source), 'z.json');

    // Minimal profile (triggers cfgDefs.length === 0, null paths, custom timeouts/worldId, strictWindowOrigin, etc.)
    const minimalProfile = makeTestProfile({
      compatibleHostProfiles: ['alt-host'],
      isolatedWorldId: 500,
      strictWindowOrigin: true,
      defaultSessionOnly: false,
      uiAnchors: {},
      uiSurfaces: {
        main: {
          priority: 10,
          selectors: ['.main-view'],
          excludeTopSelectors: ['.top-bar'],
          excludeLeftSelectors: ['.left-bar-selector-long-one', '.left-bar-selector-long-two'],
          excludeRightSelectors: ['.right-bar-selector-long-one', '.right-bar-selector-long-two'],
          excludeBottomSelectors: ['.bottom-bar-selector-long-one', '.bottom-bar-selector-long-two'],
          safeInsets: { top: 20, right: 0 },
        },
      },
      uiGridMerges: [],
      uiSectionTargets: {},
      settingsUi: null,
      portalBridge: null,
      updateSurvival: null,
      forbiddenNetHosts: [],
      namedLoopbackTargets: {},
      resolveConfigScopes: () => ['not-an-object-map'],
    });

    const shimSrc = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: path.join(tmpDir, 'plugins'),
        CONFIG_JSON_PATH: null,
        TRUST_POLICY_PATH: null,
        LOADER_SCRIPT_PATH: null,
        HOST_DATA_DIR: null,
      },
      minimalProfile,
      {
        strictTrustPolicy: false,
        mainHookTimeoutMs: 7500,
        rendererExecTimeoutMs: 15000,
        runtimeEntryDir: path.join(tmpDir, 'rt'),
        buildSha8: '12345678',
      }
    );
    acorn.parse(shimSrc, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.match(shimSrc, /strictTrustPolicy:(?:false|!1)/);
    assert.ok(shimSrc.includes('mainHookTimeoutMs:7500'));
    assert.ok(shimSrc.includes('rendererExecTimeoutMs:15000'));
    assert.ok(shimSrc.includes('isolatedWorldId:500'));
    assert.ok(shimSrc.includes('excludeTopSelectors'));
    assert.match(shimSrc, /strictWindowOrigin:(?:true|!0)/);
    assert.match(shimSrc, /defaultSessionOnly:(?:false|!1)/);

    // Also test invalid timeouts & default worldId=998 fallback and zero-def minimal profile
    const bareProfile = makeTestProfile({
      isolatedWorldId: undefined,
      uiAnchors: {},
      uiSurfaces: {},
      uiGridMerges: [],
      uiSectionTargets: {},
      settingsUi: null,
      portalBridge: null,
      updateSurvival: null,
      forbiddenNetHosts: [],
      namedLoopbackTargets: {},
      allowedUrlProtocols: ['https:'],
      allowedUrlHosts: ['127.0.0.1'],
      excludedUrlProtocols: undefined,
      extraNoTranslateAttributes: [],
      remoteProfileId: '',
      remoteSupportedCapabilities: undefined,
      remoteAllowedOrigins: [],
      compatibleHostProfiles: undefined,
      supportedCapabilities: undefined,
      resolveConfigScopes: undefined,
    });
    const bareShim = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        ADDONS_DIR: '/a',
        PLUGINS_ROOT_DIR: '/p',
        HOST_DATA_DIR: '/d',
      },
      bareProfile,
      {
        mainHookTimeoutMs: 10,
        rendererExecTimeoutMs: 10,
        runtimeEntryDir: '/r',
      }
    );
    acorn.parse(bareShim, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.ok(!bareShim.includes('isolatedWorldId:999'));

    // Full ANTIGRAVITY_HOST_PROFILE with repeated long paths & repeated suffixes -> exercises all dedup passes (_A, _C, _B, _B1, _S, _P, _X)
    const longBase = path.join(tmpDir, 'very-long-workspace-root-directory', 'nested-data-folder');
    const richShim = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        HOME_DIR: longBase,
        HOST_DATA_DIR: path.join(longBase, 'host-data'),
        ADDONS_DIR: path.join(longBase, 'host-data', 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(longBase, 'config-area', 'plugins'),
        CONFIG_JSON_PATH: path.join(longBase, 'config-area', 'config.json'),
        TRUST_POLICY_PATH: path.join(longBase, 'host-data', 'trust-policy.json'),
        LOADER_SCRIPT_PATH: path.join(longBase, 'host-data', 'addon-host-loader.js'),
        REMOTE_PREFS_PATH: path.join(longBase, 'host-data', 'remote-prefs.json'),
        REMOTE_DIST_DIR: path.join(longBase, 'host-data', 'remote-dist'),
      },
      ANTIGRAVITY_HOST_PROFILE,
      {
        runtimeEntryDir: path.join(longBase, 'host-data', 'runtime', 'deadbeef'),
        buildSha8: 'deadbeef',
      }
    );
    acorn.parse(richShim, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.ok(richShim.includes('HOST_CFG'));
  } finally {
    rmSafe(tmpDir);
  }
}));
