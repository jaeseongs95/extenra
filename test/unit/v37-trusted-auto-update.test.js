'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');
const { validateAddonManifest, RESERVED_SETTINGS_BRIDGE_FILES } = require('../../src/core/manifest-validator');
const {
  createDefaultTrustedSourcesPolicy,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  updateTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  parseSha256SumsText,
  verifyEd25519Signature,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
} = require('../../src/runtime/main/trusted-asset-verifier');
const {
  installAddonFromGitHub,
  isTransientFsLockError,
  removePathWithRetries,
  renamePathWithRetries,
  syncPluginDirectoryPreservingData,
  writeAtomicUtf8File,
} = require('../../src/runtime/main/github-addon-installer');
const {
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  applyHostUpdate,
} = require('../../src/runtime/main/host-self-updater');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { initMain } = require('../../src/runtime/main/init-main');
const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const { createCliApp } = require('../../src/cli/main');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createTestHost } = require('../../packages/sdk/src');
const { buildDeterministicTarGz, packRuntimeRelease } = require('../../scripts/pack-runtime-release');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function generateEd25519Pair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signEd25519Base64(contentStr, privateKeyPem) {
  const sig = crypto.sign(null, Buffer.from(contentStr, 'utf8'), crypto.createPrivateKey(privateKeyPem));
  return Buffer.from(sig.toString('base64') + '\n', 'utf8');
}

function buildValidFakeRuntimeDir(rootDir, { overrideContent = null } = {}) {
  const rtDir = path.join(rootDir, 'dist', 'runtime');
  fs.mkdirSync(path.join(rtDir, 'main'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'preload'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'tools'), { recursive: true });
  const files = {
    'main/init-main.js': overrideContent || "'use strict'; module.exports = { initMain() {}, createHostRuntimeController() {} };\n",
    'preload/preload-bridge.cjs': "'use strict';\n",
    'renderer/kernel-bundle.cjs': "globalThis.__addonHostKernel = { boot() {} };\n",
    'tools/build-remote-cli.cjs': "'use strict';\n",
  };
  const manifestFiles = {};
  const hasher = crypto.createHash('sha256');
  const keys = Object.keys(files).sort();
  for (const rel of keys) {
    const full = path.join(rtDir, ...rel.split('/'));
    fs.writeFileSync(full, files[rel], 'utf8');
    const hex = sha256(files[rel]);
    manifestFiles[rel] = hex;
    hasher.update(`${rel}\0${hex}\n`, 'utf8');
  }
  const rootSha = hasher.digest('hex');
  const buildSha8 = rootSha.slice(0, 8);
  const manifestObj = {
    schemaVersion: 1,
    buildSha8,
    buildSha256: rootSha,
    fileCount: keys.length,
    files: manifestFiles,
  };
  fs.writeFileSync(path.join(rtDir, 'build-manifest.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
  return { rtDir, buildSha8, buildSha256: rootSha };
}

test('TC-V37-TRUST-01: trusted-sources policy validation, release verification, SHA256SUMS & Ed25519 integrity checks', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-trust-'));
  try {
    // Reserved config files & manifest.update normalization
    assert.ok(RESERVED_SETTINGS_BRIDGE_FILES.has('trusted-sources.json'));
    assert.ok(RESERVED_SETTINGS_BRIDGE_FILES.has('plugin-sources.json'));
    assert.ok(RESERVED_SETTINGS_BRIDGE_FILES.has('update-state.json'));

    const rawV4 = {
      schemaVersion: 4,
      pluginId: 'v4-upd-plugin',
      displayName: 'V4 Update Plugin',
      version: '1.2.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      update: { github: 'jaeseongs95/sample-repo', channel: 'stable', checksumAsset: 'SHA256SUMS.txt' },
    };
    const norm = normalizeManifest(rawV4);
    assert.equal(norm.update.github, 'jaeseongs95/sample-repo');
    assert.equal(norm.update.channel, 'stable');
    assert.equal(norm.update.checksumAsset, 'SHA256SUMS.txt');

    // Missing file returns strict default policy allowing only jaeseongs95
    const missingPolicyPath = path.join(tmpRoot, 'trusted-sources.json');
    const loadedDefault = loadTrustedSourcesPolicy(missingPolicyPath);
    assert.equal(loadedDefault.ok, true);
    assert.equal(loadedDefault.missing, true);
    assert.equal(loadedDefault.policy.requireImmutableRelease, true);
    assert.deepEqual(loadedDefault.policy.trustedOwners, ['jaeseongs95']);

    // Evaluate owner, repo, pluginId, host constraints
    const { publicKey, privateKey } = generateEd25519Pair();
    const policy = createDefaultTrustedSourcesPolicy();
    policy.trustedRepos.push({
      repo: 'partner-org/only-foo',
      publicKeyPem: publicKey,
      requireSignature: true,
      allowedPluginIds: ['foo-addon'],
    });
    assert.equal(evaluateTrustedSource({ owner: 'jaeseongs95', repo: 'extenra', isHost: true }, policy).ok, true);
    assert.equal(evaluateTrustedSource({ owner: 'evil', repo: 'extenra', isHost: true }, policy).reason, 'ERR_UNTRUSTED_HOST_SOURCE');
    assert.equal(evaluateTrustedSource({ owner: 'untrusted', repo: 'any' }, policy).reason, 'ERR_UNTRUSTED_ASSET_SOURCE');
    assert.equal(
      evaluateTrustedSource({ owner: 'partner-org', repo: 'only-foo', pluginId: 'other-addon' }, policy).reason,
      'ERR_TRUSTED_SOURCE_PLUGIN_ID_MISMATCH'
    );
    const matchedRepo = evaluateTrustedSource({ owner: 'partner-org', repo: 'only-foo', pluginId: 'foo-addon' }, policy);
    assert.equal(matchedRepo.ok, true);
    assert.equal(matchedRepo.requireSignature, true);

    // Atomic save + update + fail-closed corruption & invalid Ed25519 key rejection
    assert.equal(saveTrustedSourcesPolicyAtomic(missingPolicyPath, policy).ok, true);
    const badUpd = updateTrustedSourcesPolicy(missingPolicyPath, {
      addRepo: { repo: 'partner-org/bad-key', publicKeyPem: 'NOT_A_PEM_KEY' },
    });
    assert.equal(badUpd.ok, false);
    assert.equal(badUpd.reason, 'ERR_INVALID_ED25519_PUBLIC_KEY');

    const okUpd = updateTrustedSourcesPolicy(missingPolicyPath, { addOwner: 'trusted-dev' });
    assert.equal(okUpd.ok, true);
    assert.ok(okUpd.policy.trustedOwners.includes('trusted-dev'));

    const corrPath = path.join(tmpRoot, 'corrupt.json');
    fs.writeFileSync(corrPath, '{bad json', 'utf8');
    assert.equal(loadTrustedSourcesPolicy(corrPath).ok, false);
    fs.writeFileSync(corrPath, '[]', 'utf8');
    assert.equal(loadTrustedSourcesPolicy(corrPath).reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');

    const targetSubdir = path.join(tmpRoot, 'target-sub');
    fs.mkdirSync(targetSubdir, { recursive: true });
    const linkPath = path.join(tmpRoot, 'link.json');
    fs.symlinkSync(targetSubdir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal(loadTrustedSourcesPolicy(linkPath).reason, 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK');

    // Release metadata blocks draft and unapproved prerelease
    assert.equal(verifyGitHubReleaseMetadata({ tag_name: 'v1.0.0', draft: true }, policy).reason, 'ERR_UNTRUSTED_DRAFT_RELEASE');
    assert.equal(verifyGitHubReleaseMetadata({ tag_name: 'v1.0.0-beta.1', prerelease: true }, policy).reason, 'ERR_UNTRUSTED_PRERELEASE');
    assert.equal(
      verifyGitHubReleaseMetadata({ tag_name: 'v1.0.0-beta.1', prerelease: true }, { ...policy, allowPrerelease: true }).ok,
      true
    );

    // Ed25519 SHA256SUMS verification + tamper detection + asset.digest validation
    const bundleBuf = Buffer.from('console.log("hello trusted");\n', 'utf8');
    const bundleSha = sha256(bundleBuf);
    const sumsText = `${bundleSha}  plugin.tar.gz\n`;
    const sumsBuf = Buffer.from(sumsText, 'utf8');
    const sigBuf = signEd25519Base64(sumsText, privateKey);

    assert.equal(parseSha256SumsText(sumsText).get('plugin.tar.gz'), bundleSha);
    assert.equal(verifyEd25519Signature(sumsBuf, sigBuf, publicKey), true);
    assert.equal(verifyEd25519Signature(Buffer.from(sumsText + 'x'), sigBuf, publicKey), false);

    const releaseAssets = [
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: 'https://objects.githubusercontent.com/r/SHA256SUMS.txt',
        digest: `sha256:${sha256(sumsBuf)}`,
      },
      {
        name: 'SHA256SUMS.txt.sig',
        browser_download_url: 'https://objects.githubusercontent.com/r/SHA256SUMS.txt.sig',
      },
    ];
    const relVerify = await verifyReleaseChecksumsAndSignature({
      releaseAssets,
      sourceRule: matchedRepo,
      policy,
      fetchBufferFn: async (u) => ({
        ok: true,
        status: 200,
        buffer: u.endsWith('.sig') ? sigBuf : sumsBuf,
      }),
    });
    assert.equal(relVerify.ok, true);
    assert.equal(relVerify.signatureVerified, true);
    assert.equal(relVerify.verifiedTier, 'ed25519-signed');

    const assetOk = verifyDownloadedAssetIntegrity({
      assetName: 'plugin.tar.gz',
      buffer: bundleBuf,
      releaseAsset: { digest: `sha256:${bundleSha}` },
      checksumsMap: relVerify.checksumsMap,
      requireInChecksums: true,
    });
    assert.equal(assetOk.ok, true);
    assert.equal(assetOk.verifiedByDigest, true);
    assert.equal(assetOk.verifiedByChecksums, true);

    const assetDigestBad = verifyDownloadedAssetIntegrity({
      assetName: 'plugin.tar.gz',
      buffer: bundleBuf,
      releaseAsset: { digest: `sha256:${'f'.repeat(64)}` },
    });
    assert.equal(assetDigestBad.ok, false);
    assert.equal(assetDigestBad.reason, 'ERR_ASSET_DIGEST_MISMATCH');

    const assetSumBad = verifyDownloadedAssetIntegrity({
      assetName: 'plugin.tar.gz',
      buffer: Buffer.from('tampered', 'utf8'),
      checksumsMap: relVerify.checksumsMap,
      requireInChecksums: true,
    });
    assert.equal(assetSumBad.reason, 'ERR_ASSET_CHECKSUM_MISMATCH');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('TC-V37-INSTALL-01: installAddonFromGitHub blocks untrusted sources, branch tarballs, downgrades, pluginId spoofing & integrity mismatches', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-inst-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    let httpCalled = false;
    const untrustedRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/random-stranger/untrusted-plugin',
      addonsDir,
      pluginsRootDir,
      hostVersion: '3.7.0',
      fetchJson: async () => {
        httpCalled = true;
        return { ok: false, status: 404 };
      },
    });
    assert.equal(untrustedRes.ok, false);
    assert.equal(untrustedRes.reason, 'ERR_UNTRUSTED_ASSET_SOURCE');
    assert.equal(httpCalled, false);

    // Branch tarball without release is blocked under default strict policy
    const branchBlocked = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/branch-only',
      addonsDir,
      pluginsRootDir,
      hostVersion: '3.7.0',
      fetchJson: async () => ({ ok: false, status: 404, data: null }),
    });
    assert.equal(branchBlocked.ok, false);
    assert.equal(branchBlocked.reason, 'ERR_UNTRUSTED_NO_RELEASE');

    // Signed verified release install + expectedPluginId + minVersionExclusive + integrity check
    const { publicKey, privateKey } = generateEd25519Pair();
    const strictKeyPolicy = {
      ...createDefaultTrustedSourcesPolicy(),
      trustedRepos: [
        {
          repo: 'jaeseongs95/signed-plugin',
          publicKeyPem: publicKey,
          requireSignature: true,
          allowedPluginIds: ['signed-plugin'],
        },
      ],
    };
    const { computeRendererBundleSha256 } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const rendererSrc = "module.exports = () => 'v2';\n";
    const expectedRendererBundleSha = computeRendererBundleSha256(
      new Map([['index.js', { buf: Buffer.from(rendererSrc, 'utf8'), sha256: sha256(rendererSrc), realPath: 'index.js' }]]),
      'cjs',
      'index.js'
    );
    const manifestV2 = {
      schemaVersion: 4,
      pluginId: 'signed-plugin',
      displayName: 'Signed Plugin',
      version: '2.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      integrity: { rendererBundleSha256: expectedRendererBundleSha },
    };
    const tarV2 = buildDeterministicTarGz([
      { name: 'signed-plugin-v2.0.0/addon-manifest.json', content: JSON.stringify(manifestV2) },
      { name: 'signed-plugin-v2.0.0/src/index.js', content: rendererSrc },
    ]);
    const sumsText = `${sha256(tarV2)}  signed-plugin-v2.0.0.tar.gz\n`;
    const sumsBuf = Buffer.from(sumsText, 'utf8');
    const sigBuf = signEd25519Base64(sumsText, privateKey);

    const releasePayload = {
      tag_name: 'v2.0.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/jaeseongs95/signed-plugin/releases/tag/v2.0.0',
      published_at: '2026-12-01T00:00:00Z',
      assets: [
        {
          name: 'signed-plugin-v2.0.0.tar.gz',
          browser_download_url: 'https://release-assets.githubusercontent.com/signed-plugin-v2.0.0.tar.gz',
          digest: `sha256:${sha256(tarV2)}`,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt',
        },
        {
          name: 'SHA256SUMS.txt.sig',
          browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig',
        },
      ],
    };
    const commonFetchJson = async () => ({ ok: true, status: 200, data: releasePayload });
    const commonFetchBuffer = async (u) => {
      if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: sumsBuf };
      if (u.endsWith('SHA256SUMS.txt.sig')) return { ok: true, status: 200, buffer: sigBuf };
      return { ok: true, status: 200, buffer: tarV2 };
    };

    const okInstall = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/signed-plugin',
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '3.7.0',
      trustedSourcesPolicy: strictKeyPolicy,
      expectedPluginId: 'signed-plugin',
      fetchJson: commonFetchJson,
      fetchBuffer: commonFetchBuffer,
    });
    assert.equal(okInstall.ok, true);
    assert.equal(okInstall.verifiedTier, 'ed25519-signed');
    assert.equal(okInstall.signatureVerified, true);

    // Downgrade / same version blocked
    const downgradeRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/signed-plugin',
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '3.7.0',
      trustedSourcesPolicy: strictKeyPolicy,
      expectedPluginId: 'signed-plugin',
      minVersionExclusive: '2.0.0',
      fetchJson: commonFetchJson,
      fetchBuffer: commonFetchBuffer,
    });
    assert.equal(downgradeRes.ok, false);
    assert.equal(downgradeRes.reason, 'ERR_UPDATE_DOWNGRADE_BLOCKED');

    // Plugin ID mismatch blocked
    const spoofRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/signed-plugin',
      addonsDir,
      pluginsRootDir,
      hostVersion: '3.7.0',
      trustedSourcesPolicy: { ...createDefaultTrustedSourcesPolicy(), trustedOwners: ['jaeseongs95'] },
      expectedPluginId: 'other-plugin-id',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarV2 }),
    });
    assert.equal(spoofRes.ok, false);
    assert.equal(spoofRes.reason, 'ERR_UPDATE_PLUGIN_ID_MISMATCH');

    // manifest.integrity mismatch blocked
    const badIntegManifest = { ...manifestV2, pluginId: 'bad-integ-plugin', integrity: { rendererBundleSha256: '0'.repeat(64) } };
    const badIntegTar = buildDeterministicTarGz([
      { name: 'r/addon-manifest.json', content: JSON.stringify(badIntegManifest) },
      { name: 'r/src/index.js', content: rendererSrc },
    ]);
    const badIntegRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/bad-integ',
      addonsDir,
      pluginsRootDir,
      hostVersion: '6.0.0',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: badIntegTar }),
    });
    assert.equal(badIntegRes.ok, false);
    assert.equal(badIntegRes.reason, 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V37-HOST-01: host-self-updater verifies runtime tree, patches shims, swaps atomically, and pack-runtime-release creates verifiable assets', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-host-'));
  try {
    // 1. Real buildHostLoaderScriptSource shim patching ('dev' & 8-hex)
    const hostDataDir = path.join(root, 'host-data');
    const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
    fs.mkdirSync(hostDataDir, { recursive: true });
    const shimDev = buildHostLoaderScriptSource(
      {
        HOST_DATA_DIR: hostDataDir,
        LOADER_SCRIPT_PATH: loaderPath,
        ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(hostDataDir, 'plugins'),
        CONFIG_JSON_PATH: path.join(hostDataDir, 'mcp_config.json'),
      },
      ANTIGRAVITY_HOST_PROFILE,
      {
        hostVersion: '3.6.0',
        buildSha8: '11223344',
        runtimeEntryDir: path.join(hostDataDir, 'runtime', '11223344'),
      }
    );
    fs.writeFileSync(loaderPath, shimDev, 'utf8');

    const patchedPreview = patchLoaderShimVersionAndRuntime(shimDev, {
      nextVersion: '3.7.0',
      nextBuildSha8: 'aabbccdd',
    });
    assert.equal(patchedPreview.ok, true);
    assert.ok(patchedPreview.source.includes('3.7.0'));
    assert.ok(patchedPreview.source.includes('aabbccdd'));

    // 2. Runtime tree integrity verification + tamper detection
    const stageRepo = path.join(root, 'fake-repo');
    const { rtDir, buildSha8 } = buildValidFakeRuntimeDir(stageRepo);
    assert.equal(verifyDistRuntimeTreeIntegrity(rtDir).ok, true);
    fs.writeFileSync(path.join(rtDir, 'main', 'init-main.js'), "'use strict'; // tampered\n", 'utf8');
    assert.equal(verifyDistRuntimeTreeIntegrity(rtDir).reason, 'ERR_RUNTIME_INTEGRITY_MISMATCH');

    // Clean fresh build for packRuntimeRelease (real dist/runtime packager test via scratch dir)
    const packedDir = path.join(root, 'packed-out');
    const { publicKey, privateKey } = generateEd25519Pair();
    const packRes = packRuntimeRelease({ outDir: packedDir, privateKeyPem: privateKey });
    assert.equal(packRes.ok, true);
    assert.ok(fs.existsSync(packRes.tarballPath));
    assert.ok(fs.existsSync(packRes.remoteLibPath));
    assert.ok(fs.existsSync(packRes.checksumPath));
    assert.ok(fs.existsSync(packRes.sigPath));
    assert.equal(
      verifyEd25519Signature(fs.readFileSync(packRes.checksumPath), fs.readFileSync(packRes.sigPath), publicKey),
      true
    );

    // 3. checkHostUpdate & applyHostUpdate end-to-end staging & .prev.js backup
    const tarBuf = fs.readFileSync(packRes.tarballPath);
    const sumsBuf = fs.readFileSync(packRes.checksumPath);
    const sigBuf = fs.readFileSync(packRes.sigPath);
    const hostPolicy = {
      ...createDefaultTrustedSourcesPolicy(),
      hostSource: {
        owner: 'jaeseongs95',
        repo: 'extenra',
        publicKeyPem: publicKey,
        requireSignature: true,
      },
    };
    const fakeRelease = {
      tag_name: `v${packRes.version}`,
      draft: false,
      prerelease: false,
      html_url: `https://github.com/jaeseongs95/extenra/releases/tag/v${packRes.version}`,
      published_at: '2026-12-01T00:00:00Z',
      assets: [
        {
          name: packRes.tarballName,
          browser_download_url: `https://release-assets.githubusercontent.com/${packRes.tarballName}`,
          digest: `sha256:${packRes.tarballSha256}`,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt',
        },
        {
          name: 'SHA256SUMS.txt.sig',
          browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig',
        },
      ],
    };

    const chk = await checkHostUpdate({
      currentHostVersion: '3.6.0',
      trustedSourcesPolicy: hostPolicy,
      fetchJson: async () => ({ ok: true, status: 200, data: fakeRelease }),
    });
    assert.equal(chk.ok, true);
    assert.equal(chk.updateAvailable, true);
    assert.equal(chk.requiresSignature, true);
    assert.equal(chk.hasRuntimeArchiveAsset, true);

    const applied = await applyHostUpdate({
      currentHostVersion: '3.6.0',
      hostDataDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(hostDataDir, 'runtime'),
      trustedSourcesPolicy: hostPolicy,
      fetchJson: async () => ({ ok: true, status: 200, data: fakeRelease }),
      fetchBuffer: async (u) => {
        if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: sumsBuf };
        if (u.endsWith('SHA256SUMS.txt.sig')) return { ok: true, status: 200, buffer: sigBuf };
        return { ok: true, status: 200, buffer: tarBuf };
      },
    });
    assert.equal(applied.ok, true);
    assert.equal(applied.applied, true);
    assert.equal(applied.restartRequired, true);
    assert.equal(applied.buildSha8, packRes.buildSha8);
    assert.equal(applied.signatureVerified, true);
    assert.ok(fs.existsSync(path.join(hostDataDir, 'addon-host-loader.prev.js')));
    assert.ok(fs.readFileSync(loaderPath, 'utf8').includes(packRes.buildSha8));
    assert.ok(verifyDistRuntimeTreeIntegrity(path.join(hostDataDir, 'runtime', packRes.buildSha8)).ok);
    assert.equal(buildSha8.length, 8);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V37-PLUGIN-01: update-manager binds sources, updates restricted vs trusted plugins, throttles plugin checks & manages scheduler', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-mgr-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const restrManifestV1 = {
      schemaVersion: 4,
      pluginId: 'my-restr',
      displayName: 'My Restricted',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    const trustManifestV1 = {
      schemaVersion: 4,
      pluginId: 'my-trusted',
      displayName: 'My Trusted',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    fs.mkdirSync(path.join(pluginsRootDir, 'my-restr', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'my-restr', 'data'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, 'my-restr', 'src', 'index.js'), 'module.exports = () => 1;', 'utf8');
    fs.writeFileSync(path.join(pluginsRootDir, 'my-restr', 'data', 'keep.txt'), 'preserve-me', 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'my-restr.json'), JSON.stringify(restrManifestV1), 'utf8');

    fs.mkdirSync(path.join(pluginsRootDir, 'my-trusted', 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, 'my-trusted', 'src', 'index.js'), 'module.exports = () => 1;', 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'my-trusted.json'), JSON.stringify(trustManifestV1), 'utf8');

    const tarRestrV2 = buildDeterministicTarGz([
      { name: 'r/addon-manifest.json', content: JSON.stringify({ ...restrManifestV1, version: '2.0.0' }) },
      { name: 'r/src/index.js', content: 'module.exports = () => 2;' },
    ]);
    const tarTrustV2 = buildDeterministicTarGz([
      { name: 'r/addon-manifest.json', content: JSON.stringify({ ...trustManifestV1, version: '2.0.0' }) },
      { name: 'r/src/index.js', content: 'module.exports = () => 2;' },
    ]);

    let reconcileCalls = 0;
    let notifyEvents = 0;
    let ghCheckCalls = 0;
    const mgr = createUpdateManager({
      hostVersion: '3.7.0',
      buildSha8: 'b3700001',
      hostDataDir: root,
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      onPolicyOrAddonsChanged: async () => {
        reconcileCalls += 1;
      },
      onUpdateAvailable: () => {
        notifyEvents += 1;
      },
      fetchJson: async (url) => {
        ghCheckCalls += 1;
        if (url.includes('/extenra/releases/latest')) {
          return { ok: true, status: 200, data: { tag_name: 'v3.7.0', assets: [] } };
        }
        return { ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } };
      },
      fetchBuffer: async (url) => ({
        ok: true,
        status: 200,
        buffer: url.includes('trusted-repo') ? tarTrustV2 : tarRestrV2,
      }),
      pluginCheckCooldownMs: 60000,
    });

    // Reject binding untrusted source
    assert.equal(mgr.bindPluginSource('my-restr', 'https://github.com/evil/repo').reason, 'ERR_UNTRUSTED_ASSET_SOURCE');
    assert.equal(mgr.bindPluginSource('my-restr', 'jaeseongs95/restr-repo').ok, true);
    assert.equal(mgr.bindPluginSource('my-trusted', 'jaeseongs95/trusted-repo').ok, true);

    const checkAll = await mgr.checkAllUpdates({ target: 'all' });
    assert.equal(checkAll.ok, true);
    assert.equal(checkAll.plugins['my-restr'].updateAvailable, true);
    assert.equal(checkAll.plugins['my-trusted'].latestVersion, '2.0.0');
    assert.ok(notifyEvents >= 1);

    // Rate-limited plugin self check reuses cached state
    const beforeCalls = ghCheckCalls;
    const selfChk = await mgr.checkPluginSelfUpdate('my-restr');
    assert.equal(selfChk.updateAvailable, true);
    assert.equal(ghCheckCalls, beforeCalls);

    // Apply restricted plugin update -> preserves data/ + calls live reconcile
    const updRestr = await mgr.applyPluginUpdate('my-restr');
    assert.equal(updRestr.ok, true);
    assert.equal(updRestr.version, '2.0.0');
    assert.equal(updRestr.requiresTrustApproval, false);
    assert.equal(fs.readFileSync(path.join(pluginsRootDir, 'my-restr', 'data', 'keep.txt'), 'utf8'), 'preserve-me');
    assert.ok(reconcileCalls >= 1);

    // Apply trusted plugin update -> requires explicit host SHA-256 approval & never writes trust-policy.json
    const updTrust = await mgr.applyPluginUpdate('my-trusted');
    assert.equal(updTrust.ok, true);
    assert.equal(updTrust.requiresTrustApproval, true);
    assert.equal(fs.existsSync(trustPolicyPath), false);

    // hostAdminService update integration
    const svc = createHostAdminService({
      hostVersion: '3.7.0',
      buildSha8: 'b3700001',
      profile: { id: 'antigravity-desktop', supportedCapabilities: ['renderer'] },
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      updateManager: mgr,
      loadRawManifests: () => [
        { source: path.join(addonsDir, 'my-restr.json'), manifest: JSON.parse(fs.readFileSync(path.join(addonsDir, 'my-restr.json'), 'utf8')) },
      ],
      readCurrentPolicy: () => ({ schemaVersion: 1, approved: {} }),
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
    });
    const admState = svc.getState();
    assert.ok(admState.updates);
    assert.equal(admState.addons.find((a) => a.pluginId === 'my-restr').version, '2.0.0');

    mgr.startScheduler();
    await mgr.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V37-API-01: AddonContextV3.updates, IPC self-scope enforcement & SDK createTestHost parity', async () => {
  // 1. SDK desktop + remote-web parity
  const thDesktop = createTestHost({
    surface: 'desktop',
    hostVersion: '3.7.0',
    updateState: {
      'self-plug': {
        currentVersion: '1.0.0',
        latestVersion: '1.3.0',
        updateAvailable: true,
        source: 'jaeseongs95/self-plug',
      },
    },
  });
  let observedPush = null;
  const ctxDesk = await thDesktop.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'self-plug',
      displayName: 'Self Plug',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
    },
    async (ctx) => {
      ctx.updates.onStatusChange((st) => {
        observedPush = st;
      });
    }
  );
  const s1 = await ctxDesk.updates.getStatus();
  assert.equal(s1.supported, true);
  assert.equal(s1.updateAvailable, true);
  assert.equal(s1.latestVersion, '1.3.0');
  const req1 = await ctxDesk.updates.requestUpdate();
  assert.equal(req1.ok, true);
  assert.equal(req1.applied, true);

  thDesktop.emitUpdateStatus('self-plug', { latestVersion: '1.4.0', updateAvailable: true });
  assert.ok(observedPush);
  assert.ok(observedPush.plugin);
  assert.equal(observedPush.plugin.latestVersion, '1.4.0');

  const thRemote = createTestHost({ surface: 'remote-web', hostVersion: '3.7.0' });
  const ctxRem = await thRemote.mountPlugin({
    schemaVersion: 3,
    pluginId: 'rem-plug',
    displayName: 'Rem Plug',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js' },
  });
  const remCheck = await ctxRem.updates.check();
  assert.equal(remCheck.ok, false);
  assert.equal(remCheck.supported, false);
  assert.equal(remCheck.reason, 'ERR_UPDATE_DESKTOP_ONLY');

  // 2. host-bridge-port wraps v3.7.0 methods & initMain IPC rejects inactive plugins
  const forwarded = [];
  const wrapped = wrapHostBridgePort({
    setPortalClaim: () => {},
    saveSettings: async () => ({ ok: true }),
    reportError: () => {},
    ping: async () => ({ ok: true }),
    checkHostUpdates: async (o) => { forwarded.push(['chk', o]); return { ok: true }; },
    applyHostUpdate: async (o) => { forwarded.push(['hostUpd', o]); return { ok: true }; },
    applyPluginUpdate: async (id, o) => { forwarded.push(['plugUpd', id, o]); return { ok: true }; },
    bindPluginUpdateSource: async (id, u) => { forwarded.push(['bind', id, u]); return { ok: true }; },
    updateTrustedSources: async (p) => { forwarded.push(['ts', p]); return { ok: true }; },
    getPluginUpdateStatus: async (id) => { forwarded.push(['pGet', id]); return { ok: true }; },
    checkPluginUpdate: async (id) => { forwarded.push(['pChk', id]); return { ok: true }; },
    requestPluginUpdate: async (id) => { forwarded.push(['pReq', id]); return { ok: true }; },
  });
  await wrapped.checkHostUpdates({ target: 'all' });
  await wrapped.applyHostUpdate({});
  await wrapped.applyPluginUpdate('p1', {});
  await wrapped.bindPluginUpdateSource('p1', 'jaeseongs95/p1');
  await wrapped.updateTrustedSources({ addOwner: 'o1' });
  await wrapped.getPluginUpdateStatus('p1');
  await wrapped.checkPluginUpdate('p1');
  await wrapped.requestPluginUpdate('p1');
  assert.equal(forwarded.length, 8);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-ipc-'));
  try {
    const handlers = new Map();
    const hostCtrl = initMain(
      { on() {}, whenReady: async () => {} },
      { addonsDir: path.join(root, 'addons.d'), pluginsRootDir: path.join(root, 'plugins'), disableUpdateScheduler: true },
      {
        electron: {
          ipcMain: { on() {}, handle: (ch, fn) => handlers.set(ch, fn) },
          session: { defaultSession: {} },
          protocol: {},
        },
        kernelBundleSource: 'globalThis.__addonHostKernel = { boot() {} };',
        disableUpdateScheduler: true,
      }
    );
    hostCtrl.start();
    assert.equal(typeof handlers.get(IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.PLUGIN_UPDATES_STATUS), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.PLUGIN_UPDATES_CHECK), 'function');
    assert.equal(typeof handlers.get(IPC_CHANNELS.PLUGIN_UPDATES_REQUEST), 'function');
    const badRes = await handlers.get(IPC_CHANNELS.PLUGIN_UPDATES_STATUS)({ sender: { id: 999 } }, { docGenId: 1, pluginId: 'x' });
    assert.equal(badRes.ok, false);
    await hostCtrl.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V37-UI-01: host-settings-ui renders update card, trusted sources editor, per-addon bind & update controls', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.0' });
  const { doc, win } = th;
  const capturedShadows = [];
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      capturedShadows.push({ el, sr });
      return sr;
    };
    return el;
  };
  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const sAccountBtn = doc.createElement('button');
  sAccountBtn.textContent = 'Account';
  const gBtn = doc.createElement('button');
  gBtn.textContent = 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(gBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  doc.body.appendChild(sModal);

  const calls = [];
  const makeState = () => ({
    ok: true,
    host: { version: '3.7.0', buildSha8: 'b3700001' },
    hostLocale: 'ko',
    summary: { totalCount: 1, desktopActiveCount: 1, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    remoteBundle: { built: false, needsRebuild: false },
    updates: {
      trustedSources: {
        autoUpdate: { enabled: true, checkIntervalHours: 6, autoApplyHost: false, autoApplyRestrictedPlugins: false },
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      },
      host: {
        currentVersion: '3.7.0',
        latestVersion: '3.8.0',
        updateAvailable: true,
        restartRequired: false,
      },
    },
    addons: [
      {
        pluginId: 'plug-1',
        displayName: 'Plug One',
        version: '1.0.0',
        trustLevel: 'restricted',
        trustApproved: true,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        updateSource: 'jaeseongs95/plug-1',
        updateTrustedSource: true,
        updateAvailable: true,
        latestVersion: '1.1.0',
      },
      {
        pluginId: 'plug-2',
        displayName: 'Plug Two',
        version: '1.0.0',
        trustLevel: 'restricted',
        trustApproved: true,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        updateSource: null,
        updateAvailable: false,
      },
    ],
  });

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => makeState(),
      installAddonFromGitHub: async (u) => { calls.push(['gh', u]); return { ok: true, state: makeState() }; },
      checkHostUpdates: async (o) => { calls.push(['check', o]); return { ok: true, state: makeState() }; },
      applyHostUpdate: async () => { calls.push(['hostUpd']); return { ok: true, state: makeState() }; },
      applyPluginUpdate: async (id) => { calls.push(['plugUpd', id]); return { ok: true, state: makeState() }; },
      bindPluginUpdateSource: async (id, url) => { calls.push(['bind', id, url]); return { ok: true, state: makeState() }; },
      updateTrustedSources: async (patch) => { calls.push(['ts', patch]); return { ok: true, state: makeState() }; },
    },
  });

  assert.equal(hs.start(), true);
  const navBtn = sNav.children.find(
    (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
  );
  assert.ok(navBtn);
  navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 30));

  const mainShadow = capturedShadows[capturedShadows.length - 1].sr;
  const findByAttr = (rootEl, attr, val) => {
    const queue = [rootEl];
    while (queue.length > 0) {
      const n = queue.shift();
      if (n.getAttribute && n.getAttribute(attr) === val) return n;
      for (const c of n.children || []) queue.push(c);
    }
    return null;
  };

  findByAttr(mainShadow, 'data-ah-check-updates', '1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-apply-host-update', '1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-update-plugin', 'plug-1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-bind-source', 'plug-2').click();
  const bindInput = findByAttr(mainShadow, 'data-ah-bind-input', 'plug-2');
  bindInput.value = 'jaeseongs95/plug-2';
  bindInput.dispatchEvent({ type: 'input', isTrusted: true });
  findByAttr(mainShadow, 'data-ah-bind-save', 'plug-2').click();
  await new Promise((r) => setTimeout(r, 20));

  findByAttr(mainShadow, 'data-ah-trusted-sources-toggle', '1').click();

  const ownerIn = findByAttr(mainShadow, 'data-ah-add-owner-input', '1');
  ownerIn.value = 'partner-dev';
  ownerIn.dispatchEvent({ type: 'input', isTrusted: true });
  findByAttr(mainShadow, 'data-ah-add-owner-btn', '1').click();

  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls.some((c) => c[0] === 'check'));
  assert.ok(calls.some((c) => c[0] === 'hostUpd'));
  assert.ok(calls.some((c) => c[0] === 'plugUpd' && c[1] === 'plug-1'));
  assert.ok(calls.some((c) => c[0] === 'bind' && c[1] === 'plug-2' && c[2] === 'jaeseongs95/plug-2'));
  assert.ok(calls.some((c) => c[0] === 'ts' && c[1].addOwner === 'partner-dev'));

  hs.dispose();
});

test('TC-V37-CLI-01: runCli update & trust-source commands delegate cleanly to adapter ports', async () => {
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
});

test('TC-V37-EDGE-01: edge error handling, policy mutations, scheduler tick, self-update request & host-self-updater guards', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v37-edge-'));
  try {
    // 1. trusted-sources patch operations (removeOwner, removeRepo, autoUpdate, hostSource, missing sig)
    const { publicKey } = generateEd25519Pair();
    const tsPath = path.join(root, 'trusted-sources.json');
    saveTrustedSourcesPolicyAtomic(tsPath, createDefaultTrustedSourcesPolicy());
    const p1 = updateTrustedSourcesPolicy(tsPath, {
      addOwner: 'tmp-org',
      addRepo: { repo: 'tmp-org/r1', publicKeyPem: publicKey, requireSignature: true },
      autoUpdate: { enabled: true, checkIntervalHours: 12, autoApplyHost: true, autoApplyRestrictedPlugins: true },
      allowPrerelease: false,
      requireImmutableRelease: true,
      requireSignedRelease: false,
      allowUnverifiedBranchTarball: false,
      hostSource: { publicKeyPem: publicKey, requireSignature: false },
    });
    assert.equal(p1.ok, true);
    const p2 = updateTrustedSourcesPolicy(tsPath, { removeOwner: 'tmp-org', removeRepo: 'tmp-org/r1', hostSource: { publicKeyPem: null } });
    assert.equal(p2.ok, true);
    assert.equal(p2.policy.trustedOwners.includes('tmp-org'), false);
    assert.equal(p2.policy.trustedRepos.length, 0);

    const relSigMissing = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [],
      sourceRule: { publicKeyPem: publicKey, requireSignature: true },
      policy: p2.policy,
      fetchBufferFn: async () => ({ ok: false, reason: 'ERR_NOT_FOUND' }),
    });
    assert.equal(relSigMissing.reason, 'ERR_ASSET_SIGNATURE_MISSING');

    // 2. host-self-updater guards
    assert.equal(verifyDistRuntimeTreeIntegrity(null).reason, 'ERR_RUNTIME_DIR_MISSING');
    assert.equal(verifyDistRuntimeTreeIntegrity(path.join(root, 'nope')).reason, 'ERR_RUNTIME_DIR_MISSING');
    const emptyRt = path.join(root, 'empty-rt');
    fs.mkdirSync(emptyRt, { recursive: true });
    assert.equal(verifyDistRuntimeTreeIntegrity(emptyRt).reason, 'ERR_RUNTIME_BUILD_MANIFEST_MISSING');
    fs.writeFileSync(path.join(emptyRt, 'build-manifest.json'), '{bad', 'utf8');
    assert.equal(verifyDistRuntimeTreeIntegrity(emptyRt).reason, 'ERR_RUNTIME_BUILD_MANIFEST_INVALID');
    assert.equal(patchLoaderShimVersionAndRuntime('', { nextVersion: '3.7.0', nextBuildSha8: '12345678' }).reason, 'ERR_LOADER_SHIM_MISSING');
    assert.equal(patchLoaderShimVersionAndRuntime('const buildSha8="dev";', { nextVersion: 'bad', nextBuildSha8: 'zz' }).reason, 'ERR_LOADER_SHIM_PATCH_FAILED');

    const badHostCheck = await checkHostUpdate({
      currentHostVersion: '3.7.0',
      trustedSourcesPolicy: { ...createDefaultTrustedSourcesPolicy(), hostSource: { owner: 'jaeseongs95', repo: 'extenra' } },
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'not-semver', assets: [] } }),
    });
    assert.equal(badHostCheck.reason, 'ERR_HOST_RELEASE_INVALID_VERSION');

    const loaderPath = path.join(root, 'addon-host-loader.js');
    const baseShim = buildHostLoaderScriptSource(
      { HOST_DATA_DIR: root, LOADER_SCRIPT_PATH: loaderPath, ADDONS_DIR: path.join(root, 'addons.d'), PLUGINS_ROOT_DIR: path.join(root, 'plugins') },
      ANTIGRAVITY_HOST_PROFILE,
      { hostVersion: '3.7.0', buildSha8: 'dev', runtimeEntryDir: path.join(root, 'runtime', 'dev') }
    );
    fs.writeFileSync(loaderPath, baseShim, 'utf8');

    const sameVer = await applyHostUpdate({
      currentHostVersion: '3.7.0',
      hostDataDir: root,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.7.0', assets: [] } }),
    });
    assert.equal(sameVer.reason, 'ERR_ALREADY_UP_TO_DATE');
    const downgradeVer = await applyHostUpdate({
      currentHostVersion: '3.7.0',
      hostDataDir: root,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.6.0', assets: [] } }),
    });
    assert.equal(downgradeVer.reason, 'ERR_UPDATE_DOWNGRADE_BLOCKED');

    // 3. updateManager: manifest.update fallback, NO_UPDATE_SOURCE, requestPluginSelfUpdate & host apply
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    const unboundManifest = {
      schemaVersion: 4,
      pluginId: 'unbound-p',
      displayName: 'Unbound',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    const manifestUpdPlugin = {
      schemaVersion: 4,
      pluginId: 'manifest-upd-p',
      displayName: 'ManifestUpd',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      update: { github: 'jaeseongs95/manifest-upd-p' },
    };
    fs.writeFileSync(path.join(addonsDir, 'unbound-p.json'), JSON.stringify(unboundManifest), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'manifest-upd-p.json'), JSON.stringify(manifestUpdPlugin), 'utf8');
    fs.mkdirSync(path.join(pluginsRootDir, 'unbound-p', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'manifest-upd-p', 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRootDir, 'unbound-p', 'src', 'index.js'), 'module.exports = () => {};', 'utf8');
    fs.writeFileSync(path.join(pluginsRootDir, 'manifest-upd-p', 'src', 'index.js'), 'module.exports = () => {};', 'utf8');

    const packedDir = path.join(root, 'packed-host');
    const hostPack = packRuntimeRelease({ outDir: packedDir });
    const tarPlugV2 = buildDeterministicTarGz([
      { name: 'r/addon-manifest.json', content: JSON.stringify({ ...manifestUpdPlugin, version: '1.5.0' }) },
      { name: 'r/src/index.js', content: 'module.exports = () => 2;' },
    ]);

    const mgr = createUpdateManager({
      hostVersion: '3.6.0',
      buildSha8: 'old12345',
      hostDataDir: root,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(root, 'runtime'),
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      fetchJson: async (u) => {
        if (u.includes('/extenra/releases/latest')) {
          return {
            ok: true,
            status: 200,
            data: {
              tag_name: `v${hostPack.version}`,
              assets: [
                {
                  name: hostPack.tarballName,
                  browser_download_url: `https://release-assets.githubusercontent.com/${hostPack.tarballName}`,
                  digest: `sha256:${hostPack.tarballSha256}`,
                },
                { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
              ],
            },
          };
        }
        return { ok: true, status: 200, data: { tag_name: 'v1.5.0', assets: [] } };
      },
      fetchBuffer: async (u) => {
        if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: fs.readFileSync(hostPack.checksumPath) };
        if (u.includes(hostPack.tarballName)) return { ok: true, status: 200, buffer: fs.readFileSync(hostPack.tarballPath) };
        return { ok: true, status: 200, buffer: tarPlugV2 };
      },
      disableScheduler: true,
    });

    const chkAll = await mgr.checkAllUpdates({ target: 'all' });
    assert.equal(chkAll.plugins['unbound-p'].reason, 'NO_UPDATE_SOURCE');
    assert.equal(chkAll.plugins['manifest-upd-p'].updateAvailable, true);

    const selfReqFail = await mgr.requestPluginSelfUpdate('unbound-p');
    assert.equal(selfReqFail.ok, false);
    assert.equal(selfReqFail.reason, 'ERR_UPDATE_SOURCE_UNBOUND');

    const selfReqOk = await mgr.requestPluginSelfUpdate('manifest-upd-p');
    assert.equal(selfReqOk.ok, true);
    assert.equal(selfReqOk.applied, true);

    const hostApplyRes = await mgr.applyHostUpdate();
    assert.equal(hostApplyRes.ok, true);
    assert.equal(hostApplyRes.state.host.restartRequired, true);

    // Concurrency, invalid IDs, scheduled tick & hostAdminService methods
    assert.equal(mgr.recordPluginSource('bad id!', {}).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(mgr.recordPluginSource('unbound-p', {}).reason, 'ERR_INVALID_GITHUB_URL');
    assert.equal((await mgr.applyPluginUpdate('unbound-p')).reason, 'ERR_UPDATE_SOURCE_UNBOUND');
    assert.equal((await mgr.applyPluginUpdate('not-registered')).reason, 'ERR_MANIFEST_NOT_REGISTERED');
    assert.equal((await mgr.checkPluginSelfUpdate('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(mgr.getPluginSelfUpdateStatus('bad id!').reason, 'ERR_INVALID_PLUGIN_ID');

    const svc = createHostAdminService({
      hostVersion: '3.7.0',
      buildSha8: 'b3700001',
      profile: { id: 'antigravity-desktop', supportedCapabilities: ['renderer'] },
      addonsDir,
      pluginsRootDir,
      updateManager: mgr,
      loadRawManifests: () => [],
      readCurrentPolicy: () => ({ schemaVersion: 1, approved: {} }),
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
    });
    assert.equal((await svc.checkUpdates({ target: 'plugins' })).ok, true);
    assert.equal((await svc.updateTrustedSources({ addOwner: 'extra-owner' })).ok, true);
    assert.equal((await svc.bindPluginUpdateSource('unbound-p', 'extra-owner/unbound')).ok, true);
    assert.equal((await svc.applyHostUpdate({ ref: null })).ok, true);

    // Additional trusted-asset-verifier & host-self-updater branches
    assert.equal(parseSha256SumsText(`${'a'.repeat(64)}  file.js\n# comment\nbadline\n`).get('file.js'), 'a'.repeat(64));
    assert.equal(parseSha256SumsText(`${'a'.repeat(64)}  ./sub/file.js\n`).size, 0);
    assert.equal(verifyGitHubReleaseMetadata(null, {}).reason, 'ERR_UNTRUSTED_NO_RELEASE');
    const missingHostCheck = await checkHostUpdate({
      currentHostVersion: '3.7.0',
      trustedSourcesPolicy: { ...createDefaultTrustedSourcesPolicy(), hostSource: { owner: 'jaeseongs95', repo: 'extenra' } },
      fetchJson: async () => ({ ok: false, status: 500, reason: 'ERR_GITHUB_API_FAILED' }),
    });
    assert.equal(missingHostCheck.ok, false);
    const badTreeManifest = buildValidFakeRuntimeDir(path.join(root, 'bad-tree'));
    fs.unlinkSync(path.join(badTreeManifest.rtDir, 'preload', 'preload-bridge.cjs'));
    assert.ok(verifyDistRuntimeTreeIntegrity(badTreeManifest.rtDir).reason.startsWith('ERR_RUNTIME_FILE_MISSING:'));

    // Host self-updater extra failure branches (root hash mismatch, missing paths, codeload fallback, version mismatch)
    const rootBad = buildValidFakeRuntimeDir(path.join(root, 'bad-root-sha'));
    const bmPath = path.join(rootBad.rtDir, 'build-manifest.json');
    const bmJson = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
    bmJson.buildSha256 = '0'.repeat(64);
    bmJson.buildSha8 = '00000000';
    fs.writeFileSync(bmPath, JSON.stringify(bmJson), 'utf8');
    assert.equal(verifyDistRuntimeTreeIntegrity(rootBad.rtDir).reason, 'ERR_RUNTIME_INTEGRITY_MISMATCH');

    assert.equal((await applyHostUpdate({ currentHostVersion: '3.7.0' })).reason, 'ERR_HOST_PATHS_UNCONFIGURED');
    assert.equal(
      evaluateTrustedSource({ owner: 'evil', repo: 'extenra', isHost: true }, createDefaultTrustedSourcesPolicy()).reason,
      'ERR_UNTRUSTED_HOST_SOURCE'
    );
    assert.equal(
      (await checkHostUpdate({
        currentHostVersion: '3.7.0',
        trustedSourcesPolicy: { hostSource: { owner: 'jaeseongs95', repo: 'extenra' } },
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.6.0', assets: [] } }),
      })).updateAvailable,
      false
    );

    const wrongPkgTar = buildDeterministicTarGz([
      { name: 'x/package.json', content: JSON.stringify({ name: 'extenra', version: '9.9.9' }) },
    ]);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.6.0',
        hostDataDir: root,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.8.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: wrongPkgTar }),
      })).reason,
      'ERR_HOST_PACKAGE_VERSION_MISMATCH'
    );

    // packRuntimeRelease validation error & trusted-asset-verifier extra branches
    assert.throws(() => packRuntimeRelease({ outDir: '' }), /ERR_MISSING_OUT_DIR/);
    const bigPolicy = path.join(root, 'big-trusted.json');
    fs.writeFileSync(bigPolicy, 'x'.repeat(270 * 1024), 'utf8');
    assert.equal(loadTrustedSourcesPolicy(bigPolicy).reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
    assert.equal(updateTrustedSourcesPolicy(null, {}).reason, 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED');
    assert.equal(updateTrustedSourcesPolicy(tsPath, []).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(
      verifyDownloadedAssetIntegrity({
        assetName: 'missing.tar.gz',
        buffer: Buffer.from('abc'),
        checksumsMap: new Map([['other.tar.gz', 'a'.repeat(64)]]),
        requireInChecksums: true,
      }).reason,
      'ERR_ASSET_CHECKSUM_MISSING'
    );

    // Concurrent check & scheduler tick with autoApplyRestrictedPlugins
    const plugAutoPath = path.join(root, 'sched-plug');
    fs.mkdirSync(path.join(plugAutoPath, 'addons.d'), { recursive: true });
    fs.mkdirSync(path.join(plugAutoPath, 'plugins', 'sched-a', 'src'), { recursive: true });
    const schedManifest = {
      schemaVersion: 4,
      pluginId: 'sched-a',
      displayName: 'Sched A',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      update: { github: 'jaeseongs95/sched-a' },
    };
    fs.writeFileSync(path.join(plugAutoPath, 'addons.d', 'sched-a.json'), JSON.stringify(schedManifest), 'utf8');
    fs.writeFileSync(path.join(plugAutoPath, 'plugins', 'sched-a', 'src', 'index.js'), 'module.exports = () => 1;', 'utf8');
    const schedTarV2 = buildDeterministicTarGz([
      { name: 's/addon-manifest.json', content: JSON.stringify({ ...schedManifest, version: '1.1.0' }) },
      { name: 's/src/index.js', content: 'module.exports = () => 2;' },
    ]);
    const schedMgr = createUpdateManager({
      hostVersion: '3.7.0',
      buildSha8: 'b3700001',
      hostDataDir: plugAutoPath,
      addonsDir: path.join(plugAutoPath, 'addons.d'),
      pluginsRootDir: path.join(plugAutoPath, 'plugins'),
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyHost: false, autoApplyRestrictedPlugins: true },
      },
      fetchJson: async (u) => {
        if (u.includes('/extenra/releases/latest')) {
          return { ok: true, status: 200, data: { tag_name: 'v3.7.0', assets: [] } };
        }
        return { ok: true, status: 200, data: { tag_name: 'v1.1.0', assets: [] } };
      },
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: schedTarV2 }),
      initialDelayMs: 5,
    });
    schedMgr.startScheduler();
    const schedDeadline = Date.now() + 3000;
    while (
      schedMgr.getPluginSelfUpdateStatus('sched-a').currentVersion !== '1.1.0' &&
      Date.now() < schedDeadline
    ) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await schedMgr.dispose();
    assert.equal(schedMgr.getPluginSelfUpdateStatus('sched-a').currentVersion, '1.1.0');
    assert.equal(mgr.bindPluginSource('bad!', 'jaeseongs95/x').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(mgr.bindPluginSource('unbound-p', 'not-a-url').reason, 'ERR_INVALID_GITHUB_URL');
    assert.equal(mgr.bindPluginSource('no-such-plugin', 'jaeseongs95/x').reason, 'ERR_MANIFEST_NOT_REGISTERED');
    await mgr.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('v3.7.1 directory sync & Windows FS lock resilience (ENOTEMPTY / EBUSY / rollback / junction safety)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v371-fs-'));
  const makeTransientErr = (code) => Object.assign(new Error(`${code}: simulated lock`), { code });
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  try {
    assert.equal(isTransientFsLockError(makeTransientErr('ENOTEMPTY')), true);
    assert.equal(isTransientFsLockError(makeTransientErr('EBUSY')), true);
    assert.equal(isTransientFsLockError(makeTransientErr('EPERM')), true);
    assert.equal(isTransientFsLockError(makeTransientErr('EACCES')), true);
    assert.equal(isTransientFsLockError(makeTransientErr('EMFILE')), true);
    assert.equal(isTransientFsLockError(makeTransientErr('ENOENT')), false);

    // 1. removePathWithRetries recovers from ENOTEMPTY on rm + clears read-only + skips junction target
    const rmCaseDir = path.join(root, 'rm-case');
    const externalTarget = path.join(root, 'external-untouched');
    fs.mkdirSync(externalTarget, { recursive: true });
    fs.writeFileSync(path.join(externalTarget, 'keep.txt'), 'safe', 'utf8');
    fs.mkdirSync(path.join(rmCaseDir, '.github', 'workflows'), { recursive: true });
    const roFile = path.join(rmCaseDir, '.github', 'workflows', 'ci.yml');
    fs.writeFileSync(roFile, 'name: ci\n', 'utf8');
    fs.chmodSync(roFile, 0o444);
    const linkInside = path.join(rmCaseDir, '.github', 'ext-link');
    fs.symlinkSync(externalTarget, linkInside, linkType);

    let rmCalls = 0;
    let rmdirEnoteRemaining = 1;
    const fakeRmFsPromises = {
      lstat: (p) => fs.promises.lstat(p),
      readdir: (p) => fs.promises.readdir(p),
      chmod: (p, m) => fs.promises.chmod(p, m),
      unlink: (p) => fs.promises.unlink(p),
      rmdir: async (p) => {
        if (rmdirEnoteRemaining > 0 && path.basename(p) === '.github') {
          rmdirEnoteRemaining -= 1;
          throw makeTransientErr('ENOTEMPTY');
        }
        return fs.promises.rmdir(p);
      },
      rm: async () => {
        rmCalls += 1;
        throw makeTransientErr('ENOTEMPTY');
      },
    };
    await removePathWithRetries(path.join(rmCaseDir, '.github'), {
      fsPromises: fakeRmFsPromises,
      maxRetries: 1,
      retryDelayMs: 5,
      bottomUpDelaysMs: [5, 5],
    });
    assert.equal(rmCalls, 1);
    assert.equal(fs.existsSync(path.join(rmCaseDir, '.github')), false);
    assert.equal(fs.readFileSync(path.join(externalTarget, 'keep.txt'), 'utf8'), 'safe');

    // Symlink/junction passed directly to removePathWithRetries only unlinks the link
    const directLink = path.join(root, 'direct-junction');
    fs.symlinkSync(externalTarget, directLink, linkType);
    await removePathWithRetries(directLink);
    assert.equal(fs.existsSync(directLink), false);
    assert.equal(fs.readFileSync(path.join(externalTarget, 'keep.txt'), 'utf8'), 'safe');

    // Non-transient error in rm rethrows without falling through
    await assert.rejects(
      () =>
        removePathWithRetries(rmCaseDir, {
          fsPromises: {
            lstat: (p) => fs.promises.lstat(p),
            rm: async () => {
              throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
            },
          },
        }),
      (err) => err && err.code === 'EINVAL'
    );

    // 2. renamePathWithRetries retries transient EBUSY and fails fast on EINVAL
    const renSrc = path.join(root, 'ren-src.txt');
    const renDst = path.join(root, 'ren-dst.txt');
    fs.writeFileSync(renSrc, 'hello', 'utf8');
    let renameAttempts = 0;
    await renamePathWithRetries(renSrc, renDst, {
      fsPromises: {
        rename: async (s, d) => {
          renameAttempts += 1;
          if (renameAttempts < 3) throw makeTransientErr('EBUSY');
          return fs.promises.rename(s, d);
        },
      },
      retryDelaysMs: [5, 5, 5],
    });
    assert.equal(renameAttempts, 3);
    assert.equal(fs.readFileSync(renDst, 'utf8'), 'hello');
    await assert.rejects(
      () =>
        renamePathWithRetries(renDst, path.join(root, 'never.txt'), {
          fsPromises: {
            rename: async () => {
              throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
            },
          },
          retryDelaysMs: [5],
        }),
      (err) => err && err.code === 'EXDEV'
    );

    // 3. writeAtomicUtf8File retries transient EBUSY rename
    let syncRenameCount = 0;
    const atomicTarget = path.join(root, 'atomic-manifest.json');
    writeAtomicUtf8File(atomicTarget, '{"ok":true}\n', {
      fsSync: {
        ...fs,
        renameSync: (s, d) => {
          syncRenameCount += 1;
          if (syncRenameCount < 2) throw makeTransientErr('EBUSY');
          return fs.renameSync(s, d);
        },
      },
    });
    assert.equal(syncRenameCount, 2);
    assert.equal(fs.readFileSync(atomicTarget, 'utf8'), '{"ok":true}\n');

    // 4. syncPluginDirectoryPreservingData happy-path atomic swap + stale temp sweep + preserves data/
    const pluginsParent = path.join(root, 'plugins');
    const targetPlugin = path.join(pluginsParent, 'ko-thought-translator');
    fs.mkdirSync(path.join(targetPlugin, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(targetPlugin, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(targetPlugin, 'data'), { recursive: true });
    fs.writeFileSync(path.join(targetPlugin, '.github', 'workflows', 'ci.yml'), 'old', 'utf8');
    fs.writeFileSync(path.join(targetPlugin, 'node_modules', 'pkg', 'index.js'), 'old', 'utf8');
    fs.writeFileSync(path.join(targetPlugin, 'data', 'user-config.json'), '{"lang":"ko"}', 'utf8');
    fs.writeFileSync(path.join(targetPlugin, 'index.js'), 'v330', 'utf8');

    // Plant stale leftover temp dirs from a simulated crash
    const staleStage = path.join(pluginsParent, '.ko-thought-translator.extenra-stage.old');
    const staleBak = path.join(pluginsParent, '.ko-thought-translator.extenra-bak.old');
    fs.mkdirSync(staleStage, { recursive: true });
    fs.mkdirSync(staleBak, { recursive: true });

    const stagedV340 = path.join(root, 'staged-v340');
    fs.mkdirSync(path.join(stagedV340, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(stagedV340, 'data'), { recursive: true });
    fs.writeFileSync(path.join(stagedV340, 'dist', 'renderer.js'), 'v340', 'utf8');
    fs.writeFileSync(path.join(stagedV340, 'data', 'default.json'), '{"should":"be-overridden"}', 'utf8');
    fs.writeFileSync(path.join(stagedV340, 'addon-manifest.v3.json'), '{"version":"3.4.0"}', 'utf8');

    const swapRes = await syncPluginDirectoryPreservingData(stagedV340, targetPlugin);
    assert.equal(swapRes.mode, 'atomic-swap');
    assert.equal(swapRes.backupCleaned, true);
    assert.equal(fs.existsSync(staleStage), false);
    assert.equal(fs.existsSync(staleBak), false);
    assert.equal(fs.existsSync(path.join(targetPlugin, '.github')), false);
    assert.equal(fs.existsSync(path.join(targetPlugin, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(targetPlugin, 'index.js')), false);
    assert.equal(fs.readFileSync(path.join(targetPlugin, 'dist', 'renderer.js'), 'utf8'), 'v340');
    assert.equal(fs.readFileSync(path.join(targetPlugin, 'data', 'user-config.json'), 'utf8'), '{"lang":"ko"}');

    // 5. Rollback on second rename failure restores original plugin completely
    const stagedV350 = path.join(root, 'staged-v350');
    fs.mkdirSync(stagedV350, { recursive: true });
    fs.writeFileSync(path.join(stagedV350, 'index.js'), 'v350', 'utf8');
    let secondRenameSeen = 0;
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(stagedV350, targetPlugin, {
          fsPromises: {
            ...fs.promises,
            rename: async (s, d) => {
              secondRenameSeen += 1;
              if (secondRenameSeen === 2) {
                throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
              }
              return fs.promises.rename(s, d);
            },
          },
        }),
      (err) => err && err.code === 'EXDEV'
    );
    assert.equal(fs.readFileSync(path.join(targetPlugin, 'dist', 'renderer.js'), 'utf8'), 'v340');
    assert.equal(fs.readFileSync(path.join(targetPlugin, 'data', 'user-config.json'), 'utf8'), '{"lang":"ko"}');

    // 6. Windows directory-lock fallback: rename(target -> backup) throws EPERM; in-place copy-first + prune ENOTEMPTY retry succeeds
    const lockPlugin = path.join(pluginsParent, 'locked-plugin');
    fs.mkdirSync(path.join(lockPlugin, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(lockPlugin, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(lockPlugin, 'data'), { recursive: true });
    const roOldDist = path.join(lockPlugin, 'dist', 'renderer.js');
    fs.writeFileSync(roOldDist, 'old-renderer', 'utf8');
    fs.chmodSync(roOldDist, 0o444);
    fs.writeFileSync(path.join(lockPlugin, '.github', 'workflows', 'release.yml'), 'old-ci', 'utf8');
    fs.writeFileSync(path.join(lockPlugin, 'data', 'prefs.json'), '{"keep":1}', 'utf8');

    let rmDotGithubAttempts = 0;
    const fallbackRes = await syncPluginDirectoryPreservingData(stagedV340, lockPlugin, {
      fsPromises: {
        ...fs.promises,
        rename: async () => {
          throw makeTransientErr('EPERM');
        },
        rm: async (p, o) => {
          if (path.basename(p) === '.github') {
            rmDotGithubAttempts += 1;
            if (rmDotGithubAttempts < 2) throw makeTransientErr('ENOTEMPTY');
          }
          return fs.promises.rm(p, o);
        },
      },
    });
    assert.equal(fallbackRes.mode, 'in-place-fallback');
    assert.ok(rmDotGithubAttempts >= 1);
    assert.equal(fs.existsSync(path.join(lockPlugin, '.github')), false);
    assert.equal(fs.readFileSync(path.join(lockPlugin, 'dist', 'renderer.js'), 'utf8'), 'v340');
    assert.equal(fs.readFileSync(path.join(lockPlugin, 'data', 'prefs.json'), 'utf8'), '{"keep":1}');

    // 7. Backup cleanup failure after successful swap neutralizes backup manifests and succeeds
    const bakFailPlugin = path.join(pluginsParent, 'bak-fail-plugin');
    fs.mkdirSync(bakFailPlugin, { recursive: true });
    fs.writeFileSync(path.join(bakFailPlugin, 'plugin.json'), '{"id":"bak-fail"}', 'utf8');
    fs.writeFileSync(path.join(bakFailPlugin, 'addon-manifest.v3.json'), '{"version":"1.0.0"}', 'utf8');
    let capturedBackupDir = null;
    const bakFailRes = await syncPluginDirectoryPreservingData(stagedV340, bakFailPlugin, {
      fsPromises: {
        ...fs.promises,
        rename: async (s, d) => {
          if (d.includes('.extenra-bak.')) capturedBackupDir = d;
          return fs.promises.rename(s, d);
        },
        rm: async (p, o) => {
          if (p.includes('.extenra-bak.')) throw makeTransientErr('EBUSY');
          return fs.promises.rm(p, o);
        },
        rmdir: async (p) => {
          if (p.includes('.extenra-bak.')) throw makeTransientErr('EBUSY');
          return fs.promises.rmdir(p);
        },
      },
    });
    assert.equal(bakFailRes.mode, 'atomic-swap');
    assert.equal(bakFailRes.backupCleaned, false);
    assert.ok(capturedBackupDir && fs.existsSync(capturedBackupDir));
    assert.equal(fs.existsSync(path.join(capturedBackupDir, 'plugin.json')), false);
    assert.equal(fs.existsSync(path.join(capturedBackupDir, 'addon-manifest.v3.json')), false);

    // 8. Fresh atomic install + symlink/junction rejection
    const freshPlugin = path.join(pluginsParent, 'fresh-plugin');
    const freshRes = await syncPluginDirectoryPreservingData(stagedV340, freshPlugin);
    assert.equal(freshRes.mode, 'fresh-atomic');
    assert.equal(fs.readFileSync(path.join(freshPlugin, 'dist', 'renderer.js'), 'utf8'), 'v340');

    const juncPlugin = path.join(pluginsParent, 'junc-plugin');
    fs.symlinkSync(externalTarget, juncPlugin, linkType);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(stagedV340, juncPlugin),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    const juncDataPlugin = path.join(pluginsParent, 'junc-data-plugin');
    fs.mkdirSync(juncDataPlugin, { recursive: true });
    fs.symlinkSync(externalTarget, path.join(juncDataPlugin, 'data'), linkType);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(stagedV340, juncDataPlugin),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    assert.equal(fs.readFileSync(path.join(externalTarget, 'keep.txt'), 'utf8'), 'safe');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
