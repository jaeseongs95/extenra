'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  createElectronAddonStorePort,
  createElectronHostLifecyclePort,
  createCliApp,
  ANTIGRAVITY_HOST_PROFILE,
} = require('./v37-trusted-auto-update.helpers');
veridgerKind('CLI');

test('TC-V37-CLI-01: runCli update & trust-source commands delegate cleanly to adapter ports', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0036', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-cli-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const manifest = {
      schemaVersion: 3,
      pluginId: 'cli-plug',
      displayName: 'CLI Plug',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
    };
    fs.writeFileSync(path.join(addonsDir, 'cli-plug.json'), JSON.stringify(manifest), 'utf8');
    fs.mkdirSync(path.join(pluginsRootDir, 'cli-plug'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, 'cli-plug', 'renderer.js'), 'export default () => {};', 'utf8');

    const storePort = createElectronAddonStorePort();
    const ctx = {
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        HOST_DATA_DIR: root,
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: pluginsRootDir,
        ADDONS_LOCK_PATH: path.join(root, 'addons.lock'),
      },
    };

    assert.equal(storePort.manageTrustedSources(ctx, { addOwner: 'cli-owner' }).ok, true);
    assert.equal(storePort.bindPluginSource(ctx, 'cli-plug', 'cli-owner/cli-plug-repo').ok, true);
    assert.equal(storePort.manageTrustedSources(ctx, null).policy.trustedOwners.includes('cli-owner'), true);

    const cliEvents = [];
    const cli = createCliApp({
      hostLifecycle: {
        ...createElectronHostLifecyclePort(),
        updateHost: async (_ctx, opts) => {
          cliEvents.push(['updateHost', opts]);
          return { ok: true, applied: true, version: '3.7.0' };
        },
      },
      addonStore: {
        planAddons: () => ({ active: [], disabled: [], rejected: [], slots: [] }),
        validateManifest: () => ({ ok: true }),
        registerManifest: () => ({ ok: true }),
        unregisterManifest: () => ({ ok: true }),
        checkUpdates: async (_ctx, opts) => { cliEvents.push(['check', opts]); return { ok: true }; },
        updatePlugin: async (_ctx, id, opts) => { cliEvents.push(['updPlug', id, opts]); return { ok: true, pluginId: id }; },
        bindPluginSource: (_ctx, id, url) => { cliEvents.push(['bind', id, url]); return { ok: true }; },
        manageTrustedSources: (_ctx, patch) => { cliEvents.push(['ts', patch]); return { ok: true }; },
      },
      defaultProfile: ANTIGRAVITY_HOST_PROFILE,
      hostVersion: '3.7.0',
    });

    const origWrite = process.stdout.write;
    process.stdout.write = () => true;
    try {
      assert.equal((await cli.runCli(['update', 'check', '--host'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['update', 'host', '--ref', 'v3.7.0'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['update', 'plugin', 'cli-plug'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['update', 'bind', 'cli-plug', 'jaeseongs95/cli-plug'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['trust-source', 'list'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['trust-source', 'add-owner', 'org-a'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['trust-source', 'remove-owner', 'org-a'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['trust-source', 'add-repo', 'org-a/repo-1', '--require-sig'], { addonsDir, pluginsRootDir })).ok, true);
      assert.equal((await cli.runCli(['trust-source', 'remove-repo', 'org-a/repo-1'], { addonsDir, pluginsRootDir })).ok, true);
      assert.ok(cli.getHelpText().includes('trust-source'));
    } finally {
      process.stdout.write = origWrite;
    }
    assert.equal(cliEvents.length, 9);

    // Real ElectronAddonStorePort & ElectronHostLifecyclePort update delegation
    const realLifecyclePort = createElectronHostLifecyclePort();
    const hostUpdNotInstalled = await realLifecyclePort.updateHost(ctx, {
      hostVersion: '3.7.0',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.8.0', assets: [] } }),
    });
    assert.equal(hostUpdNotInstalled.ok, false);
    assert.equal(hostUpdNotInstalled.reason, 'ERR_HOST_NOT_INSTALLED');

    const chkPortRes = await storePort.checkUpdates(ctx, {
      hostVersion: '3.7.0',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
    });
    assert.equal(chkPortRes.ok, true);
    const updPlugFail = await storePort.updatePlugin(ctx, 'missing-plug', { hostVersion: '3.7.0' });
    assert.equal(updPlugFail.reason, 'ERR_MANIFEST_NOT_REGISTERED');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));
