'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  installAddonFromGitHub,
  sha256,
  buildTarGz,
} = require('./v36-trust-ui-and-github-install.helpers');
veridgerKind('SEC');

test('TC-V36-GH-03: installAddonFromGitHub validates, falls back to release assets & default branch, preserves data/, and refuses auto-trust or symlink escape', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0049', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-gh-inst-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    // 1. Trusted plugin whose release archive asset comes from objects.githubusercontent.com & default-deny trust
    const { computeRendererBundleSha256, snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const trustedManifest = {
      schemaVersion: 4,
      pluginId: 'gh-trusted-addon',
      displayName: 'GH Trusted',
      version: '1.2.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      compatibility: { minHostVersion: '3.5.0' },
      permissions: { ui: { statusItems: true } },
    };
    const builtRenderer = Buffer.from('module.exports = function mount() {};\n', 'utf8');
    const expectedTrustedBundleSha = computeRendererBundleSha256(
      new Map([['renderer.js', { buf: builtRenderer, sha256: sha256(builtRenderer), realPath: 'renderer.js' }]]),
      'cjs',
      'renderer.js'
    );
    const tarRelease = buildTarGz([
      { name: 'gh-trusted-repo-v1.2.0/', typeflag: '5' },
      { name: 'gh-trusted-repo-v1.2.0/addon-manifest.v4.json', content: JSON.stringify(trustedManifest) },
      { name: 'gh-trusted-repo-v1.2.0/dist/renderer.js', content: builtRenderer },
      { name: 'gh-trusted-repo-v1.2.0/scripts/evil-build.js', content: 'throw new Error("MUST_NEVER_RUN");' },
    ]);

    const testAcmePolicy = {
      trustedOwners: ['acme'],
      requireImmutableRelease: false,
      allowUnverifiedBranchTarball: true,
    };

    const resTrusted = await installAddonFromGitHub({
      repoUrl: 'https://github.com/acme/gh-trusted-repo',
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '6.0.0',
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async (url) => {
        if (url.endsWith('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            data: {
              tag_name: 'v1.2.0',
              assets: [
                {
                  name: 'gh-trusted-repo-v1.2.0.tar.gz',
                  browser_download_url: 'https://objects.githubusercontent.com/releases/gh-trusted/gh-trusted-repo-v1.2.0.tar.gz',
                },
              ],
            },
          };
        }
        return { ok: false, status: 404, data: null };
      },
      fetchBuffer: async (url) => {
        if (url.includes('objects.githubusercontent.com') || url.includes('codeload.github.com')) {
          return { ok: true, status: 200, buffer: tarRelease };
        }
        return { ok: false, status: 404, buffer: null };
      },
    });
    assert.equal(resTrusted.ok, true);
    assert.equal(resTrusted.pluginId, 'gh-trusted-addon');
    assert.equal(resTrusted.trustLevel, 'trusted');
    assert.equal(resTrusted.requiresTrustApproval, true);
    assert.equal(resTrusted.liveRendererBundleSha256, expectedTrustedBundleSha);
    assert.equal(fs.existsSync(path.join(addonsDir, 'gh-trusted-addon.json')), true);
    // Trust policy must NOT be auto-written
    assert.equal(fs.existsSync(path.join(root, 'trust-policy.json')), false);

    // Preserve user data/ on upgrade while replacing stale non-data files
    const userDataDir = path.join(pluginsRootDir, 'gh-trusted-addon', 'data');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'prefs.json'), '{"keep":true}', 'utf8');
    fs.writeFileSync(path.join(pluginsRootDir, 'gh-trusted-addon', 'stale-old.txt'), 'old', 'utf8');

    const resUpgrade = await installAddonFromGitHub({
      repoUrl: 'acme/gh-trusted-repo@v1.2.0',
      expectedPluginId: 'gh-trusted-addon',
      allowDowngrade: true,
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '6.0.0',
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.2.0',
          assets: [
            {
              name: 'gh-trusted-repo-v1.2.0.tar.gz',
              browser_download_url: 'https://objects.githubusercontent.com/releases/gh-trusted/gh-trusted-repo-v1.2.0.tar.gz',
            },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarRelease }),
    });
    assert.equal(resUpgrade.ok, true);
    assert.equal(fs.readFileSync(path.join(userDataDir, 'prefs.json'), 'utf8'), '{"keep":true}');
    assert.equal(fs.existsSync(path.join(pluginsRootDir, 'gh-trusted-addon', 'stale-old.txt')), false);

    // 2. Fallback to default branch when repo has no releases (/releases/latest returns 404)
    const restrManifest = {
      schemaVersion: 4,
      pluginId: 'gh-restricted-addon',
      displayName: 'GH Restricted',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      compatibility: { minHostVersion: '3.5.0' },
    };
    const tarBranch = buildTarGz([
      { name: 'repo-main/addon-manifest.json', content: JSON.stringify(restrManifest) },
      { name: 'repo-main/src/index.js', content: 'module.exports = function () {};' },
    ]);
    const resBranch = await installAddonFromGitHub({
      repoUrl: 'https://github.com/acme/restr-repo',
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '6.0.0',
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async (url) => {
        if (url.endsWith('/releases/latest')) return { ok: false, status: 404, reason: 'ERR_GITHUB_REPO_NOT_FOUND', data: null };
        return { ok: true, status: 200, data: { default_branch: 'develop' } };
      },
      fetchBuffer: async (url) => {
        assert.ok(url.endsWith('/tar.gz/develop'));
        return { ok: true, status: 200, buffer: tarBranch };
      },
    });
    assert.equal(resBranch.ok, true);
    assert.equal(resBranch.requiresTrustApproval, false);
    assert.equal(resBranch.source.ref, 'develop');

    // 3. Reject non-Extenra repo & missing prebuilt bundle & slot conflict
    const nonExtenraTar = buildTarGz([{ name: 'r/README.md', content: '# not a plugin' }]);
    const resNotExt = await installAddonFromGitHub({
      repoUrl: 'acme/not-extenra@main',
      addonsDir,
      pluginsRootDir,
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async () => ({ ok: false, status: 404, data: null }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: nonExtenraTar }),
    });
    assert.equal(resNotExt.reason, 'ERR_GITHUB_NOT_EXTENRA_PLUGIN');

    const missingBundleManifest = { ...trustedManifest, pluginId: 'gh-missing-bundle-addon' };
    const missingBundleTar = buildTarGz([{ name: 'r/addon-manifest.json', content: JSON.stringify(missingBundleManifest) }]);
    const resMissing = await installAddonFromGitHub({
      repoUrl: 'acme/missing-bundle@main',
      addonsDir,
      pluginsRootDir,
      hostVersion: '6.0.0',
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async () => ({ ok: false, status: 404, data: null }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: missingBundleTar }),
    });
    assert.equal(resMissing.ok, false);
    assert.equal(resMissing.reason, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');

    // Reject symlink/NTFS junction as targetPluginDir
    const outsideDir = path.join(root, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const juncPluginDir = path.join(pluginsRootDir, 'gh-junc-addon');
    fs.symlinkSync(outsideDir, juncPluginDir, process.platform === 'win32' ? 'junction' : 'dir');
    const juncManifest = { ...restrManifest, pluginId: 'gh-junc-addon' };
    const tarJunc = buildTarGz([
      { name: 'r/addon-manifest.json', content: JSON.stringify(juncManifest) },
      { name: 'r/src/index.js', content: 'module.exports = function () {};' },
    ]);
    const resJunc = await installAddonFromGitHub({
      repoUrl: 'acme/junc@main',
      addonsDir,
      pluginsRootDir,
      profile: { id: 'antigravity-desktop', compatibleHostProfiles: ['antigravity-desktop'], supportedCapabilities: ['renderer'] },
      hostVersion: '3.6.0',
      trustedSourcesPolicy: testAcmePolicy,
      fetchJson: async () => ({ ok: false, status: 404, data: null }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarJunc }),
    });
    assert.equal(resJunc.ok, false);
    assert.equal(resJunc.reason, 'ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));
