'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  execFileSync,
  ANTIGRAVITY_HOST_PROFILE,
  createElectronAddonStorePort,
  createElectronTrustPolicyPort,
  BIN_PATH,
} = require('./v2-runtime-and-trust.helpers');
veridgerKind('CLI');

test('TC-V2-006: ElectronAddonStorePort performs zero addon-host-loader.js rewrites on register/unregister and CLI manages trust approve/list/revoke', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0009', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-cli-trust-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const trustPolicyPath = path.join(dir, 'trust-policy.json');
    const loaderPath = path.join(dir, 'addon-host-loader.js');
    const pluginDir = path.join(pluginsRoot, 'trusted-cli-addon');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function activate() { console.log("ok"); };\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'hook.cjs'), 'exports.onMainReady = () => {};\n', 'utf8');

    // Seed sentinel loader file -> register/unregister must NEVER touch or overwrite it!
    fs.writeFileSync(loaderPath, '// SENTINEL_LOADER_UNTOUCHED\n', 'utf8');

    const manifestPath = path.join(dir, 'trusted-cli-addon.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-cli-addon',
        displayName: 'Trusted CLI Addon',
        version: '2.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      }),
      'utf8'
    );

    const store = createElectronAddonStorePort();
    const ctx = {
      hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ADDONS_DIR: addonsDir,
        ADDONS_LOCK_PATH: path.join(dir, 'addons.lock'),
        PLUGINS_ROOT_DIR: pluginsRoot,
        CONFIG_JSON_PATH: path.join(dir, 'config.json'),
        LOADER_SCRIPT_PATH: loaderPath,
      },
    };
    const manifestObj = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const reg = store.registerManifest(ctx, manifestObj);
    assert.equal(reg.ok, true);
    assert.equal(fs.readFileSync(loaderPath, 'utf8'), '// SENTINEL_LOADER_UNTOUCHED\n', 'registerManifest must NOT rewrite loader');

    // TrustPolicyPort + CLI `trust approve`, `trust list`, `trust revoke`
    const fakeHome = path.join(dir, 'home');
    const agyDir = path.join(fakeHome, '.gemini', 'antigravity');
    const homePluginsRoot = path.join(fakeHome, '.gemini', 'config', 'plugins');
    const homeAddonsDir = path.join(agyDir, 'addons.d');
    const homePluginDir = path.join(homePluginsRoot, 'trusted-cli-addon');
    fs.mkdirSync(path.join(homePluginDir, 'src'), { recursive: true });
    fs.mkdirSync(homeAddonsDir, { recursive: true });
    fs.writeFileSync(path.join(homePluginDir, 'src', 'index.js'), 'module.exports = function activate() { console.log("ok"); };\n', 'utf8');
    fs.writeFileSync(path.join(homePluginDir, 'hook.cjs'), 'exports.onMainReady = () => {};\n', 'utf8');
    fs.writeFileSync(path.join(homeAddonsDir, 'trusted-cli-addon.json'), JSON.stringify(manifestObj), 'utf8');

    const trustPort = createElectronTrustPolicyPort();
    const trustCtx = {
      hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ADDONS_DIR: homeAddonsDir,
        PLUGINS_ROOT_DIR: homePluginsRoot,
        TRUST_POLICY_PATH: path.join(agyDir, 'trust-policy.json'),
      },
    };
    const appRes = trustPort.approvePlugin(trustCtx, 'trusted-cli-addon');
    assert.equal(appRes.ok, true);
    assert.equal(appRes.record.rendererBundleSha256.length, 64);
    assert.equal(appRes.record.mainHookBundleSha256.length, 64);
    assert.equal(trustPort.listApproved(trustCtx).approved.length, 1);

    // Real bin/addon-host.js CLI subcommands (`trust list`, `trust revoke`, `trust approve`)
    const cliEnv = {
      ...process.env,
      USERPROFILE: fakeHome,
      HOME: fakeHome,
    };
    const listOut = JSON.parse(execFileSync(process.execPath, [BIN_PATH, 'trust', 'list', '--json'], { env: cliEnv, encoding: 'utf8' }));
    assert.equal(listOut.ok, true);
    assert.equal(listOut.approved.length, 1);

    const revokeOut = JSON.parse(
      execFileSync(process.execPath, [BIN_PATH, 'trust', 'revoke', 'trusted-cli-addon', '--json'], { env: cliEnv, encoding: 'utf8' })
    );
    assert.equal(revokeOut.ok, true);
    assert.equal(revokeOut.revoked, true);

    const approveOut = JSON.parse(
      execFileSync(process.execPath, [BIN_PATH, 'trust', 'approve', 'trusted-cli-addon', '--json'], { env: cliEnv, encoding: 'utf8' })
    );
    assert.equal(approveOut.ok, true);
    assert.equal(approveOut.record.pluginId, 'trusted-cli-addon');

    const unreg = store.unregisterManifest(ctx, 'trusted-cli-addon');
    assert.equal(unreg.ok, true);
    assert.equal(fs.readFileSync(loaderPath, 'utf8'), '// SENTINEL_LOADER_UNTOUCHED\n', 'unregisterManifest must NOT rewrite loader');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
