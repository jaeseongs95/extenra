'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  domainEnums,
  extenraIndex,
  verifyRemoteBundleAst,
  buildModularAddonUserscriptMetaHeader,
  requestGitHubUrl,
  detectManifestPermissionExpansion,
  agAddonCli,
  ROOT,
  makeTempDir,
  rmSafe,
} = require('./v501-sink-analyzer-and-boundaries.helpers');
veridgerKind('CLI');

test('src/index.js public CLI facade wrappers delegate cleanly to default CLI controller', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0050', async () => {
  const tmpDir = makeTempDir('extenra-index-facade-');
  try {
    const help = extenraIndex.getHelpText();
    assert.equal(typeof help, 'string');
    assert.ok(help.includes('--status'));

    const profilePath = path.join(tmpDir, 'facade-profile.js');
    fs.writeFileSync(
      profilePath,
      `module.exports = require(${JSON.stringify(path.join(ROOT, 'src', 'profiles', 'antigravity.js'))}).ANTIGRAVITY_HOST_PROFILE;\n`,
      'utf8'
    );
    const loadedProfile = extenraIndex.loadHostProfileFromFile(profilePath);
    assert.equal(typeof loadedProfile.id, 'string');
    assert.ok(loadedProfile.id.length > 0);

    const pluginsDir = path.join(tmpDir, 'plugins');
    const hostDataDir = path.join(tmpDir, 'data');
    const overrides = {
      HOST_DATA_DIR: hostDataDir,
      PLUGINS_ROOT_DIR: pluginsDir,
      ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
      ADDONS_LOCK_PATH: path.join(hostDataDir, 'addon-host-addons.lock'),
      LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
      ASAR_PATH: path.join(tmpDir, 'resources', 'app.asar'),
      ASAR_LOCK_PATH: path.join(hostDataDir, 'addon-host-asar.lock'),
      BACKUPS_DIR: path.join(hostDataDir, 'backups'),
      TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
      RUNTIME_DIR: path.join(hostDataDir, 'runtime'),
    };
    const ctx = extenraIndex.resolveContext(overrides, loadedProfile);
    assert.equal(ctx.hostProfileId || (ctx.profile && ctx.profile.id), loadedProfile.id);

    const status = extenraIndex.buildStatusReport(overrides, loadedProfile);
    assert.equal(status.hostInstalled, false);

    const doctor = extenraIndex.buildDoctorReport(overrides, loadedProfile);
    assert.equal(doctor.hostProfileId, loadedProfile.id);

    const pluginDir = path.join(pluginsDir, 'com.example.facade');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function() {};\n', 'utf8');
    const manifestPath = path.join(pluginDir, 'addon-manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'com.example.facade',
        displayName: 'Facade Plugin',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: [domainEnums.CAPABILITIES.RENDERER],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const validated = extenraIndex.validateAddonManifestFile(manifestPath, { pluginsRootDir: pluginsDir });
    assert.equal(validated.ok, true);

    const reg = extenraIndex.registerAddonManifestFile(manifestPath, overrides, loadedProfile);
    assert.equal(reg.ok, true);

    const unreg = extenraIndex.unregisterAddonManifest('com.example.facade', overrides, loadedProfile);
    assert.equal(unreg.ok, true);

    let outBuf = '';
    const cliRes = await extenraIndex.runCli(['--help'], {
      log: (s) => { outBuf += String(s); },
      error: () => {},
    });
    assert.equal(cliRes.ok, true);
    assert.ok(String(cliRes.help || outBuf).includes('--status'));
  } finally {
    rmSafe(tmpDir);
  }
}));

test('build-remote host-bundle AST guards, GitHub DNS pinning single-object entries, and SDK CLI pluginId guards enforce boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0051', async () => {
  // Host-bundle AST mode catches globalThis.Reflect.construct(Function), binary string timer, and quoted PACKED_ADDONS 'run' independently
  const reflectRes = verifyRemoteBundleAst(`const x = globalThis.Reflect.construct(Function, ['return 1']);`, {
    isHostBundle: true,
  });
  assert.equal(reflectRes.ok, false);
  assert.ok(reflectRes.violations.includes('FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION'));

  const timerRes = verifyRemoteBundleAst(`setTimeout('a' + dyn, 0);`, { isHostBundle: true });
  assert.equal(timerRes.ok, false);
  assert.ok(timerRes.violations.includes('FORBIDDEN_STRING_TIMER:setTimeout'));

  const packedQuotedRes = verifyRemoteBundleAst(
    `const PACKED_ADDONS = Object.freeze([{ 'run': (h) => { location.href = 'javascript:1'; } }]);`,
    { isHostBundle: true }
  );
  assert.equal(packedQuotedRes.ok, false);
  assert.ok(packedQuotedRes.violations.length >= 1);

  // buildModularAddonUserscriptMetaHeader rejects unsafe hostLibUrl control characters
  assert.throws(
    () =>
      buildModularAddonUserscriptMetaHeader({
        pluginId: 'com.example.mod',
        displayName: 'Mod',
        version: '1.0.0',
        hostLibUrl: 'https://example.com/host.lib.js\n// @grant unsafeWindow',
      }),
    /ERR_HOST_LIB_URL_UNSAFE/
  );

  // GitHub DNS pinning handles single-object and string lookup responses and rejects private IPs
  const privObjRes = await requestGitHubUrl('https://github.com/org/repo', {
    lookupFn: async () => ({ address: '127.0.0.1' }),
  });
  assert.equal(privObjRes.ok, false);
  assert.equal(privObjRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');

  const privStrRes = await requestGitHubUrl('https://github.com/org/repo', {
    lookupFn: async () => ['10.0.0.1'],
  });
  assert.equal(privStrRes.ok, false);
  assert.equal(privStrRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');

  // detectManifestPermissionExpansion handles legacy id fallback on configBridge scopes
  const diff = detectManifestPermissionExpansion(
    { permissions: { configBridge: { scopes: [{ id: 's1', access: 'ro', maxBytes: 1024 }] } } },
    { permissions: { configBridge: { scopes: [{ id: 's1', access: 'rw', maxBytes: 2048 }] } } }
  );
  assert.equal(diff.expanded, true);

  // SDK CLI rejects reserved and traversal pluginIds in init using positional contract: init [dir] [pluginId]
  const tmpDir = makeTempDir('extenra-sdk-cli-edge-');
  try {
    const resTraversal = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't1'), 'bad..id']);
    assert.equal(resTraversal.ok, false);
    assert.equal(resTraversal.reason, 'ERR_INVALID_PLUGIN_ID');
    const resHost = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't2'), 'host.reserved']);
    assert.equal(resHost.ok, false);
    assert.equal(resHost.reason, 'ERR_INVALID_PLUGIN_ID');
    const resWin = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't3'), 'CON']);
    assert.equal(resWin.ok, false);
    assert.equal(resWin.reason, 'ERR_INVALID_PLUGIN_ID');
  } finally {
    rmSafe(tmpDir);
  }
}));
