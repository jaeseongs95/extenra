'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  loadTrustPolicyFile,
  readVerifiedRendererBundle,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  resolveRemoteBundleDescriptor,
  readHostCliMetaFile,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  writeRemotePreferencesFileAtomic,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  createUpdateManager,
  writeAtomicUtf8File,
  createSecretsVault,
  createPluginStorageStore,
  LINK_DIR_TYPE,
  makeTmp,
} = require('./v384-analyzer-and-fs-hardening.helpers');
veridgerKind('SEC');

test('TC-V384-FS-02: full ancestor depth (>= 3 nested dirs under junction/symlink) & UNC rejected across all 8 main modules', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0076', () => {
  const root = makeTmp('extenra-v384-anc-');
  try {
    const targetReal = path.join(root, 'outside-real');
    const nestedReal = path.join(targetReal, 'a', 'b', 'c');
    fs.mkdirSync(nestedReal, { recursive: true });
    fs.writeFileSync(path.join(nestedReal, 'trust-policy.json'), JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
    fs.mkdirSync(path.join(nestedReal, 'src'), { recursive: true });
    fs.writeFileSync(path.join(nestedReal, 'src', 'index.js'), 'module.exports = function () {};\n', 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'remote-bridge.json'), JSON.stringify({ schemaVersion: 1, enabled: false }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'host-cli.json'), JSON.stringify({ cliEntryPath: __filename }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'remote-preferences.json'), JSON.stringify({ addons: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'host-preferences.json'), JSON.stringify({ hostLocale: 'en' }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'trusted-sources.json'), JSON.stringify({ schemaVersion: 1 }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'plugin-sources.json'), JSON.stringify({ schemaVersion: 1, plugins: { 'plug-a': { owner: 'o', repo: 'r' } } }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'update-state.json'), JSON.stringify({ schemaVersion: 1, plugins: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'secrets-vault.json'), JSON.stringify({ schemaVersion: 1, plugins: {} }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'plug-a.json'), JSON.stringify({ v: 1 }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'build-manifest.json'), JSON.stringify({ buildSha8: '12345678', files: { 'a.user.js': 'x', 'a.meta.js': 'y' } }), 'utf8');
    fs.writeFileSync(path.join(nestedReal, 'a.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');

    const linkDir = path.join(root, 'junc');
    fs.symlinkSync(targetReal, linkDir, LINK_DIR_TYPE);
    const deepViaLink = path.join(linkDir, 'a', 'b', 'c');

    const uncPath = '\\/127.0.0.1/invalid-share-w16/file.json';

    // 1. trust-verifier (loadTrustPolicyFile + readVerifiedRendererBundle)
    const bundleManifest = {
      schemaVersion: 4,
      pluginId: 'plug-a',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    assert.equal(loadTrustPolicyFile(path.join(deepViaLink, 'trust-policy.json')).ok, false);
    assert.equal(loadTrustPolicyFile(uncPath).ok, false);
    assert.equal(readVerifiedRendererBundle(deepViaLink, bundleManifest, {}).ok, false);
    assert.equal(readVerifiedRendererBundle(uncPath, bundleManifest, {}).ok, false);

    // 2. remote-bridge-server
    assert.equal(readRemoteBridgeConfigFile(path.join(deepViaLink, 'remote-bridge.json')).ok, false);
    assert.equal(readRemoteBridgeConfigFile(uncPath).ok, false);
    assert.equal(writeRemoteBridgeConfigFileAtomic(path.join(deepViaLink, 'rb-new.json'), { schemaVersion: 1 }).ok, false);
    assert.equal(resolveRemoteBundleDescriptor(deepViaLink).ok, false);
    assert.equal(resolveRemoteBundleDescriptor(uncPath).ok, false);

    // 3. host-admin-service
    assert.equal(readHostCliMetaFile(path.join(deepViaLink, 'host-cli.json')).ok, false);
    assert.equal(readHostCliMetaFile(uncPath).ok, false);
    assert.equal(readRemotePreferencesFile(path.join(deepViaLink, 'remote-preferences.json')).ok, false);
    assert.equal(readRemotePreferencesFile(uncPath).ok, false);
    assert.equal(readHostPreferencesFile(path.join(deepViaLink, 'host-preferences.json')).ok, false);
    assert.equal(readHostPreferencesFile(uncPath).ok, false);
    assert.equal(writeRemotePreferencesFileAtomic(path.join(deepViaLink, 'new.json'), { addons: {} }).ok, false);

    // 4. trusted-asset-verifier
    assert.equal(loadTrustedSourcesPolicy(path.join(deepViaLink, 'trusted-sources.json')).ok, false);
    assert.equal(loadTrustedSourcesPolicy(uncPath).ok, false);
    const saveRes = saveTrustedSourcesPolicyAtomic(path.join(deepViaLink, 'ts-new.json'), { schemaVersion: 1 });
    assert.equal(saveRes.ok, false);
    assert.equal(saveRes.reason, 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK');

    // 5. github-addon-installer writeAtomicUtf8File
    assert.throws(() => writeAtomicUtf8File(path.join(deepViaLink, 'm.json'), '{}'), /ERR_MANIFEST_NON_REGULAR_OR_SYMLINK/);

    // 6. update-manager stores (junction & UNC must fail closed, never read 'plug-a')
    const um = createUpdateManager({
      pluginSourcesPath: path.join(deepViaLink, 'plugin-sources.json'),
      updateStatePath: path.join(deepViaLink, 'update-state.json'),
    });
    const psRes = um.getPluginSources();
    assert.equal(psRes.ok, false);
    assert.equal(psRes.reason, 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE');
    assert.deepEqual(psRes.plugins, {});
    assert.equal(Object.keys(um.getCachedState().plugins).length, 0);
    um.dispose();
    const umUnc = createUpdateManager({
      pluginSourcesPath: uncPath,
      updateStatePath: uncPath,
    });
    const psUnc = umUnc.getPluginSources();
    assert.equal(psUnc.ok, false);
    assert.equal(psUnc.reason, 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE');
    assert.deepEqual(psUnc.plugins, {});
    umUnc.dispose();

    // 7. secrets-vault
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vaultBinding = { maxKeys: 4, maxBytes: 4096, allowRead: true };
    const vault = createSecretsVault({ vaultPath: path.join(deepViaLink, 'secrets-vault.json'), safeStorage: mockSafeStorage });
    const vHas = vault.hasSecret('plug-a', vaultBinding, 'api_key');
    assert.equal(vHas.ok, false);
    assert.equal(vHas.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const vSet = vault.setSecret('plug-a', vaultBinding, 'api_key', 'val');
    assert.equal(vSet.ok, false);
    assert.equal(vSet.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const vaultUnc = createSecretsVault({ vaultPath: uncPath, safeStorage: mockSafeStorage });
    const vUncHas = vaultUnc.hasSecret('plug-a', vaultBinding, 'api_key');
    assert.equal(vUncHas.ok, false);
    assert.equal(vUncHas.reason, 'ERR_SECRETS_VAULT_INVALID_PATH');

    // 8. plugin-storage-store
    const store = createPluginStorageStore({ storageDir: deepViaLink });
    assert.equal(store.readBucket('plug-a').ok, false);
    assert.equal(store.writeBucket('plug-a', JSON.stringify({ k: { v: 1, exp: null } })).ok, false);
    const storeUnc = createPluginStorageStore({ storageDir: uncPath });
    assert.equal(storeUnc.readBucket('plug-a').ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));
