'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const {
  ALLOWED_GITHUB_DOWNLOAD_HOSTS,
  parseGitHubRepoUrl,
  validateAllowedGitHubUrl,
  requestGitHubUrl,
  extractTarGzSafe,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { initMain } = require('../../src/runtime/main/init-main');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { createCliApp } = require('../../src/cli/main');
const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createTestHost } = require('../../packages/sdk/src');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeTarHeader({ name, size = 0, typeflag = '0', prefix = '' }) {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(name.slice(0, 100), 0, 'utf8');
  hdr.write('0000644\0', 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  if (prefix) hdr.write(prefix.slice(0, 155), 345, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return hdr;
}

function buildTarGz(entries) {
  const chunks = [];
  for (const ent of entries) {
    const data = ent.content !== undefined ? (Buffer.isBuffer(ent.content) ? ent.content : Buffer.from(ent.content, 'utf8')) : Buffer.alloc(0);
    chunks.push(
      makeTarHeader({
        name: ent.name,
        size: ent.typeflag === '5' ? 0 : data.length,
        typeflag: ent.typeflag || '0',
        prefix: ent.prefix || '',
      })
    );
    if (ent.typeflag !== '5' && data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function buildPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let totalLen = body.length + String(body.length).length;
  while (`${totalLen}${body}`.length !== totalLen) {
    totalLen = `${totalLen}${body}`.length;
  }
  return Buffer.from(`${totalLen}${body}`, 'utf8');
}

function createFakeHttps(responderFn) {
  return {
    request(options, cb) {
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = (err) => {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit('error', err));
      };
      req.end = () => {
        queueMicrotask(() => {
          responderFn(options, req, cb);
        });
      };
      return req;
    },
  };
}

function emitHttpsResponse(cb, { statusCode = 200, headers = {}, chunks = [] }) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  res.resume = () => {};
  cb(res);
  queueMicrotask(() => {
    for (const c of chunks) res.emit('data', c);
    res.emit('end');
  });
}

test('TC-V36-GH-01: parseGitHubRepoUrl & requestGitHubUrl enforce strict GitHub URLs and redirect allowlists', async () => {
  assert.deepEqual(parseGitHubRepoUrl('https://github.com/jaeseongs95/extenra'), {
    ok: true,
    reason: null,
    owner: 'jaeseongs95',
    repo: 'extenra',
    ref: null,
    repoUrl: 'https://github.com/jaeseongs95/extenra',
  });
  assert.equal(parseGitHubRepoUrl('https://github.com/org/repo/').repo, 'repo');
  assert.equal(parseGitHubRepoUrl('https://github.com/org/repo.git').repo, 'repo');
  assert.equal(parseGitHubRepoUrl('https://github.com/org/repo/tree/feature/v36').ref, 'feature/v36');
  assert.equal(parseGitHubRepoUrl('https://github.com/org/repo/releases/tag/v1.2.3').ref, 'v1.2.3');
  assert.equal(parseGitHubRepoUrl('org/my-plugin@v2.0.0').ref, 'v2.0.0');
  assert.equal(parseGitHubRepoUrl('org/my-plugin', 'v2.1.0').ref, 'v2.1.0');

  for (const bad of [
    '',
    null,
    'http://github.com/a/b',
    'https://gitlab.com/a/b',
    'https://user:pass@github.com/a/b',
    'https://github.com/a/b?token=1',
    'https://github.com/a/b#frag',
    'https://github.com/a/b/issues/1',
    '\\\\evil\\share\\repo',
    'C:\\local\\repo',
    'org/repo@-bad',
    'org/repo@a/../b',
    'org/..',
  ]) {
    assert.equal(parseGitHubRepoUrl(bad).ok, false, `Expected reject: ${String(bad)}`);
  }

  assert.equal(ALLOWED_GITHUB_DOWNLOAD_HOSTS.has('codeload.github.com'), true);
  assert.equal(validateAllowedGitHubUrl('https://evil.example.com/a.tar.gz').reason, 'ERR_GITHUB_UNTRUSTED_HOST');
  assert.equal(validateAllowedGitHubUrl('https://u:p@github.com/a/b').reason, 'ERR_GITHUB_UNSAFE_URL');
  assert.equal(validateAllowedGitHubUrl('not-a-url').reason, 'ERR_GITHUB_UNSAFE_URL');

  // Redirect chain exceeding 3 hops & untrusted redirect rejection
  const publicLookupFn = async () => [{ address: '140.82.121.6', family: 4 }];
  let hopCalls = 0;
  const manyHopsHttps = createFakeHttps((_opts, _req, cb) => {
    hopCalls += 1;
    emitHttpsResponse(cb, { statusCode: 302, headers: { location: 'https://objects.githubusercontent.com/next' } });
  });
  const hopRes = await requestGitHubUrl('https://api.github.com/repos/a/b', { httpsModule: manyHopsHttps, lookupFn: publicLookupFn });
  assert.equal(hopRes.ok, false);
  assert.equal(hopRes.reason, 'ERR_GITHUB_REDIRECT_LIMIT');
  assert.equal(hopCalls, 4);

  const badRedirectHttps = createFakeHttps((_opts, _req, cb) => {
    emitHttpsResponse(cb, { statusCode: 302, headers: { location: 'https://evil.example.com/payload.tgz' } });
  });
  const badRedRes = await requestGitHubUrl('https://codeload.github.com/a/b/tar.gz/main', { httpsModule: badRedirectHttps, lookupFn: publicLookupFn });
  assert.equal(badRedRes.reason, 'ERR_GITHUB_UNTRUSTED_HOST');

  // Size limit enforcement
  const bigHttps = createFakeHttps((_opts, _req, cb) => {
    emitHttpsResponse(cb, { statusCode: 200, chunks: [Buffer.alloc(1024, 1)] });
  });
  const bigRes = await requestGitHubUrl('https://codeload.github.com/a/b/tar.gz/main', {
    httpsModule: bigHttps,
    lookupFn: publicLookupFn,
    maxBytes: 128,
  });
  assert.equal(bigRes.reason, 'ERR_GITHUB_DOWNLOAD_TOO_LARGE');

  // Timeout & network error handling
  const timeoutHttps = {
    request(_opts, _cb) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => queueMicrotask(() => req.emit('timeout'));
      return req;
    },
  };
  assert.equal((await requestGitHubUrl('https://api.github.com/x', { httpsModule: timeoutHttps, lookupFn: publicLookupFn })).reason, 'ERR_GITHUB_TIMEOUT');
});

test('TC-V36-GH-02: extractTarGzSafe handles PAX/GNU LongName and blocks traversal, symlinks, UNC, reserved names, and bombs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-tar-test-'));
  try {
    const out1 = path.join(tmpDir, 'ok');
    const longRel = 'ok-repo-1/' + 'sub/'.repeat(30) + 'deep-file.js';
    const paxPayload = buildPaxRecord('path', longRel);
    const gz = buildTarGz([
      { name: 'ok-repo-1/', typeflag: '5' },
      { name: 'ok-repo-1/.git/config', content: 'skip-dev' },
      { name: 'ok-repo-1/node_modules/x.js', content: 'skip-nm' },
      { name: 'ok-repo-1/evil-link', typeflag: '2' },
      { name: 'ok-repo-1/PaxHeader', typeflag: 'x', content: paxPayload },
      { name: 'ok-repo-1/short-fallback.js', content: '/* pax */\n' },
      { name: 'ok-repo-1/./LongLink', typeflag: 'L', content: Buffer.from('ok-repo-1/gnu-long-' + 'a'.repeat(110) + '.txt\0', 'utf8') },
      { name: 'ok-repo-1/ignored', content: 'gnu-body' },
      { name: 'manifest.json', prefix: 'ok-repo-1/nested', content: '{"a":1}' },
    ]);
    const stats = extractTarGzSafe(gz, out1);
    assert.equal(stats.fileCount, 3);
    assert.equal(fs.existsSync(path.join(out1, '.git')), false);
    assert.equal(fs.existsSync(path.join(out1, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(out1, 'evil-link')), false);
    assert.equal(fs.existsSync(path.join(out1, 'nested', 'manifest.json')), true);
    assert.equal(fs.readFileSync(path.join(out1, ...Array(30).fill('sub'), 'deep-file.js'), 'utf8'), '/* pax */\n');

    for (const unsafeEntry of [
      { name: 'wrap/../escape.txt', content: 'x' },
      { name: '/abs/escape.txt', content: 'x' },
      { name: 'C:\\win\\drive.txt', content: 'x' },
      { name: 'wrap/CON.txt', content: 'x' },
      { name: 'wrap/nul', content: 'x' },
    ]) {
      const badGz = buildTarGz([{ name: 'wrap/', typeflag: '5' }, unsafeEntry]);
      assert.throws(() => extractTarGzSafe(badGz, path.join(tmpDir, 'bad')), /ERR_ARCHIVE_UNSAFE_PATH/);
    }

    const twoFiles = buildTarGz([
      { name: 'w/a.txt', content: 'hello' },
      { name: 'w/b.txt', content: 'world' },
    ]);
    assert.throws(() => extractTarGzSafe(twoFiles, path.join(tmpDir, 'lim1'), { maxFiles: 1 }), /ERR_ARCHIVE_FILE_LIMIT_EXCEEDED/);
    assert.throws(() => extractTarGzSafe(twoFiles, path.join(tmpDir, 'lim2'), { maxTotalBytes: 6 }), /ERR_ARCHIVE_SIZE_LIMIT_EXCEEDED/);
    assert.throws(() => extractTarGzSafe(Buffer.alloc(0), path.join(tmpDir, 'empty')), /ERR_ARCHIVE_EMPTY/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V36-GH-03: installAddonFromGitHub validates, falls back to release assets & default branch, preserves data/, and refuses auto-trust or symlink escape', async () => {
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
});

test('TC-V36-ADM-01: hostAdminService approveAddonTrust, revokeAddonTrust, installAddonFromGitHub, IPC handlers & live reconcileAllWindows work end-to-end', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-admin-v36-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const pluginDir = path.join(pluginsRootDir, 'live-trusted');
    fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
    const rendererBytes = 'module.exports = function () { globalThis.__LIVE_APPROVED__ = true; };\n';
    fs.writeFileSync(path.join(pluginDir, 'dist', 'renderer.js'), rendererBytes, 'utf8');
    const bundleSpec = { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' };
    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const liveBundleSha = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;
    const manifest = {
      schemaVersion: 4,
      pluginId: 'live-trusted',
      displayName: 'Live Trusted',
      version: '2.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
      compatibility: { minHostVersion: '3.5.0' },
    };
    fs.writeFileSync(path.join(addonsDir, 'live-trusted.json'), JSON.stringify(manifest), 'utf8');

    const policyRead = () => {
      if (!fs.existsSync(trustPolicyPath)) return { schemaVersion: 2, approved: {} };
      try {
        return JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8'));
      } catch (_e) {
        return { schemaVersion: 2, approved: {} };
      }
    };

    let liveNotifyCount = 0;
    const svc = createHostAdminService({
      hostVersion: '6.0.0',
      buildSha8: 't36',
      profile: { id: 'antigravity-desktop', supportedCapabilities: ['renderer'] },
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      readCurrentPolicy: policyRead,
      loadRawManifests: () => [{ source: path.join(addonsDir, 'live-trusted.json'), manifest }],
      planDesktopAddons: () => ({
        active: [
          {
            pluginId: 'live-trusted',
            manifest,
            resolvedEntries: {
              pluginRootDir: pluginDir,
              rendererBundleRoot: path.join(pluginDir, 'dist'),
              rendererBundleEntryFile: path.join(pluginDir, 'dist', 'renderer.js'),
            },
          },
        ],
        disabled: [],
        rejected: [],
      }),
      onPolicyOrAddonsChanged: async () => {
        liveNotifyCount += 1;
      },
      githubInstaller: async ({ repoUrl }) => {
        if (repoUrl.includes('fail')) return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN' };
        return { ok: true, reason: null, pluginId: 'gh-rest', trustLevel: 'restricted', requiresTrustApproval: false };
      },
    });

    const st0 = svc.getState();
    assert.equal(st0.addons[0].trustApproved, false);
    assert.equal(st0.addons[0].liveRendererBundleSha256, liveBundleSha);

    // SHA mismatch fails closed
    const badSha = await svc.approveAddonTrust('live-trusted', { expectedRendererBundleSha256: '0'.repeat(64) });
    assert.equal(badSha.ok, false);
    assert.equal(badSha.reason, 'ERR_TRUST_SHA_CHANGED');

    // Happy approve writes policy and notifies live reconcile
    const appRes = await svc.approveAddonTrust('live-trusted', { expectedRendererBundleSha256: liveBundleSha });
    assert.equal(appRes.ok, true);
    assert.equal(appRes.activatedLive, true);
    assert.equal(liveNotifyCount, 1);
    assert.equal(appRes.state.addons[0].trustApproved, true);

    // Revoke removes approval and notifies live reconcile
    const revRes = await svc.revokeAddonTrust('live-trusted');
    assert.equal(revRes.ok, true);
    assert.equal(revRes.revoked, true);
    assert.equal(liveNotifyCount, 2);
    assert.equal(revRes.state.addons[0].trustApproved, false);

    // Corrupted trust-policy.json (syntax error vs non-object JSON) fails closed
    fs.writeFileSync(trustPolicyPath, '{bad json', 'utf8');
    const corrRes = await svc.approveAddonTrust('live-trusted');
    assert.equal(corrRes.ok, false);
    assert.equal(corrRes.reason, 'ERR_TRUST_POLICY_READ_FAILED');
    fs.writeFileSync(trustPolicyPath, '[]', 'utf8');
    const arrRes = await svc.approveAddonTrust('live-trusted');
    assert.equal(arrRes.ok, false);
    assert.equal(arrRes.reason, 'ERR_TRUST_POLICY_CORRUPTED');

    // GitHub installer triggers live reconcile for restricted plugins & guards concurrent calls
    const [r1, r2] = await Promise.all([
      svc.installAddonFromGitHub('https://github.com/acme/gh-rest'),
      svc.installAddonFromGitHub('https://github.com/acme/gh-rest-2'),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.reason, 'ERR_GITHUB_INSTALL_BUSY');
    assert.equal(liveNotifyCount, 3);

    // host-bridge-port forwarding for new v3.6.0 methods
    const bridgeCalls = [];
    const wrapped = wrapHostBridgePort({
      setPortalClaim: () => {},
      saveSettings: async () => ({ ok: true }),
      reportError: () => {},
      ping: async () => ({ ok: true }),
      approveAddonTrust: async (id, o) => { bridgeCalls.push(['app', id, o]); return { ok: true }; },
      revokeAddonTrust: async (id) => { bridgeCalls.push(['rev', id]); return { ok: true }; },
      installAddonFromGitHub: async (u, o) => { bridgeCalls.push(['gh', u, o]); return { ok: true }; },
    });
    await wrapped.approveAddonTrust('p1', { expectedRendererSha256: 'abc' });
    await wrapped.revokeAddonTrust('p1');
    await wrapped.installAddonFromGitHub('acme/repo', { ref: 'main' });
    assert.equal(bridgeCalls.length, 3);

    // IPC wiring via initMain + controller
    fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 1, approved: {} }), 'utf8');
    const ipcHandlers = new Map();
    const wcExecs = [];
    const mockApp = {
      on() {},
      whenReady: async () => {},
    };
    const mockSession = {};
    const mockWebContents = {
      id: 91,
      session: mockSession,
      isDestroyed: () => false,
      getURL: () => 'https://antigravity.local/app',
      mainFrame: { routingId: 1 },
      on() {},
      once() {},
      executeJavaScriptInIsolatedWorld(_worldId, scripts) {
        wcExecs.push(scripts[0].code);
        return Promise.resolve();
      },
    };
    const hostCtx = initMain(
      mockApp,
      {
        addonsDir,
        pluginsRootDir,
        trustPolicyPath,
        hostVersion: '3.6.0',
        profile: { id: 'antigravity-desktop', allowedProtocols: ['https:'], allowedHosts: ['antigravity.local'], supportedCapabilities: ['renderer'] },
      },
      {
        electron: {
          ipcMain: {
            on() {},
            handle: (ch, fn) => ipcHandlers.set(ch, fn),
          },
          session: { defaultSession: mockSession },
          protocol: {},
        },
        kernelBundleSource: 'globalThis.__addonHostKernel = { boot() {}, reconcile() {} };',
        githubInstaller: async () => ({ ok: true, pluginId: 'gh-live', trustLevel: 'restricted', requiresTrustApproval: false }),
      }
    );
    hostCtx.start();
    hostCtx.attachWebContents(mockWebContents);

    const approveHandler = ipcHandlers.get(IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON);
    const revokeHandler = ipcHandlers.get(IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON);
    const ghHandler = ipcHandlers.get(IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB);
    assert.equal(typeof approveHandler, 'function');
    assert.equal(typeof revokeHandler, 'function');
    assert.equal(typeof ghHandler, 'function');

    // Unclaimed frame rejected fail-closed
    const unauthEv = { sender: mockWebContents, senderFrame: { routingId: 1 } };
    assert.equal((await approveHandler(unauthEv, { docGenId: 99, pluginId: 'live-trusted' })).ok, false);
    assert.equal((await revokeHandler(unauthEv, { docGenId: 99, pluginId: 'live-trusted' })).ok, false);
    assert.equal((await ghHandler(unauthEv, { docGenId: 99, repoUrl: 'acme/repo' })).ok, false);

    // Controller direct methods + rendererInjector.reconcileAllWindows
    const cApp = await hostCtx.approveAddonTrust('live-trusted', { expectedRendererBundleSha256: liveBundleSha });
    assert.equal(cApp.ok, true);
    const cRev = await hostCtx.revokeAddonTrust('live-trusted');
    assert.equal(cRev.ok, true);
    const cGh = await hostCtx.installAddonFromGitHub('acme/repo');
    assert.equal(cGh.ok, true);

    const inj = createRendererInjector({
      kernelBundleSource: 'globalThis.__addonHostKernel = { boot() {} };',
      originResolver: {
        isSessionAllowed: () => true,
        isAllowedUrl: () => true,
        getState: () => ({ docGenId: 1, pinnedUrl: 'https://antigravity.local/', claimed: true }),
        rotateGeneration: () => ({ docGenId: 1, pinnedUrl: 'https://antigravity.local/' }),
        clearWebContents() {},
        issuePendingNonce: () => 'n1',
        getHostToken: () => 'tok',
      },
      planProvider: () => ({ active: [], disabled: [], rejected: [] }),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
    });
    await inj.reconcileAllWindows();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V36-UI-01: host-settings-ui supports in-screen trust approval/revocation and IME-safe GitHub repo install', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '3.6.0' });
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
  const sGeneralBtn = doc.createElement('button');
  sGeneralBtn.textContent = 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  doc.body.appendChild(sModal);

  const liveSha = 'a'.repeat(64);
  let approvedState = false;
  let installedFromGh = false;
  const approveCalls = [];
  const revokeCalls = [];
  const ghCalls = [];

  const makeAdminState = () => ({
    ok: true,
    host: { version: '3.6.0', buildSha8: 'u36' },
    hostLocale: 'ko',
    summary: { totalCount: installedFromGh ? 2 : 1, desktopActiveCount: approvedState ? 1 : 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    remoteBundle: { built: true, needsRebuild: false, buildSha8: 'rb36', buildCommand: 'extenra --build-remote' },
    addons: [
      {
        pluginId: 'my-trusted-addon',
        displayName: 'My Trusted Addon',
        version: '4.5.0',
        trustLevel: 'trusted',
        trustApproved: approvedState,
        liveRendererBundleSha256: liveSha,
        approvedRendererBundleSha256: approvedState ? liveSha : null,
        capabilities: ['renderer', 'mainHook'],
        hasSettingsBridge: false,
        hasConfigBridge: true,
        desktopStatus: approvedState ? 'active' : 'rejected',
        remoteEligible: false,
        remoteEnabled: false,
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_TRUST_POLICY_NOT_APPROVED',
      },
      ...(installedFromGh
        ? [
            {
              pluginId: 'gh-new-trusted',
              displayName: 'GH New Trusted',
              version: '1.0.0',
              trustLevel: 'trusted',
              trustApproved: false,
              liveRendererBundleSha256: 'b'.repeat(64),
              approvedRendererBundleSha256: null,
              capabilities: ['renderer'],
              hasSettingsBridge: false,
              hasConfigBridge: false,
              desktopStatus: 'rejected',
              remoteEligible: false,
              remoteEnabled: false,
              remoteToggleable: false,
              remoteBlockedReason: 'ERR_TRUST_POLICY_NOT_APPROVED',
            },
          ]
        : []),
    ],
  });

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => makeAdminState(),
      approveAddonTrust: async (pluginId, opts) => {
        approveCalls.push({ pluginId, opts });
        if (pluginId === 'my-trusted-addon' && !approvedState) {
          approvedState = true;
          return { ok: true, pluginId, state: makeAdminState() };
        }
        return { ok: false, reason: 'ERR_TRUST_SHA_CHANGED', state: makeAdminState() };
      },
      revokeAddonTrust: async (pluginId) => {
        revokeCalls.push(pluginId);
        approvedState = false;
        return { ok: true, pluginId, revoked: true, state: makeAdminState() };
      },
      installAddonFromGitHub: async (repoUrl) => {
        ghCalls.push(repoUrl);
        if (repoUrl.includes('not-extenra')) {
          return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN', state: makeAdminState() };
        }
        installedFromGh = true;
        return {
          ok: true,
          pluginId: 'gh-new-trusted',
          trustLevel: 'trusted',
          requiresTrustApproval: true,
          state: makeAdminState(),
        };
      },
    },
  });

  assert.equal(hs.start(), true);
  const addonNavBtn = sNav.children.find((b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온'));
  assert.ok(addonNavBtn);
  addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 30));

  const mainShadow = capturedShadows.length > 0 ? capturedShadows[capturedShadows.length - 1].sr : null;
  assert.ok(mainShadow);
  const findByAttr = (rootEl, attr, val) => {
    const queue = [rootEl];
    while (queue.length > 0) {
      const n = queue.shift();
      if (n.getAttribute && n.getAttribute(attr) === val) return n;
      for (const c of n.children || []) queue.push(c);
    }
    return null;
  };

  // 1. Click '신뢰 승인' -> opens inline SHA-256 confirm strip -> click '승인 확정 및 실행'
  const approveTrigger = findByAttr(mainShadow, 'data-ah-approve-trust', 'my-trusted-addon');
  assert.ok(approveTrigger);
  approveTrigger.click();
  const confirmStrip = findByAttr(mainShadow, 'data-ah-trust-confirm', 'my-trusted-addon');
  assert.ok(confirmStrip);
  assert.ok(String(confirmStrip.textContent || '').includes(liveSha));
  const confirmBtn = findByAttr(mainShadow, 'data-ah-approve-confirm', 'my-trusted-addon');
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(approveCalls.length, 1);
  assert.equal(approveCalls[0].opts.expectedRendererBundleSha256, liveSha);
  assert.equal(approvedState, true);

  // 2. Click '승인 해제' -> '해제 확정'
  const revokeTrigger = findByAttr(mainShadow, 'data-ah-revoke-trust', 'my-trusted-addon');
  assert.ok(revokeTrigger);
  revokeTrigger.click();
  const revokeConfirm = findByAttr(mainShadow, 'data-ah-revoke-confirm', 'my-trusted-addon');
  assert.ok(revokeConfirm);
  revokeConfirm.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(revokeCalls, ['my-trusted-addon']);
  assert.equal(approvedState, false);

  // 3. GitHub installer card: empty URL validation + IME composing Enter ignored + error handling + valid install
  const ghBtn = findByAttr(mainShadow, 'data-ah-github-install-btn', '1');
  assert.ok(ghBtn);
  ghBtn.click();
  assert.equal(ghCalls.length, 0);

  const ghInputBad = findByAttr(mainShadow, 'data-ah-github-url', '1');
  ghInputBad.value = 'https://github.com/acme/not-extenra';
  ghInputBad.dispatchEvent({ type: 'input', isTrusted: true });
  findByAttr(mainShadow, 'data-ah-github-install-btn', '1').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ghCalls.length, 1);

  const ghInput = findByAttr(mainShadow, 'data-ah-github-url', '1');
  assert.ok(ghInput);
  ghInput.value = 'https://github.com/acme/gh-new-trusted';
  ghInput.dispatchEvent({ type: 'input', isTrusted: true });
  ghInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, isTrusted: true, preventDefault() {} });
  assert.equal(ghCalls.length, 1);

  ghInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, isTrusted: true, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(ghCalls, ['https://github.com/acme/not-extenra', 'https://github.com/acme/gh-new-trusted']);
  assert.ok(findByAttr(mainShadow, 'data-ah-trust-confirm', 'gh-new-trusted'));

  // SHA changed error path when confirming new trusted addon with wrong response
  findByAttr(mainShadow, 'data-ah-approve-confirm', 'gh-new-trusted').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-approve-cancel', 'gh-new-trusted').click();

  hs.dispose();
});

test('TC-V36-CLI-01: CLI --install-github delegates to AddonStorePort.installFromGitHub cleanly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-cli-gh-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const manifest = {
      schemaVersion: 4,
      pluginId: 'cli-gh-addon',
      displayName: 'CLI GH Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      compatibility: { minHostVersion: '3.5.0' },
    };
    const tar = buildTarGz([
      { name: 'repo/addon-manifest.json', content: JSON.stringify(manifest) },
      { name: 'repo/src/index.js', content: 'module.exports = function () {};' },
    ]);

    const port = createElectronAddonStorePort();
    const res = await port.installFromGitHub(
      {
        activeProfile: ANTIGRAVITY_HOST_PROFILE,
        paths: {
          ADDONS_DIR: addonsDir,
          PLUGINS_ROOT_DIR: pluginsRootDir,
          ADDONS_LOCK_PATH: path.join(root, 'addons.lock'),
        },
      },
      'https://github.com/acme/cli-gh-addon',
      {
        ref: 'v1.0.0',
        hostVersion: '3.6.0',
        trustedSourcesPolicy: { trustedOwners: ['acme'] },
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: tar }),
      }
    );
    assert.equal(res.ok, true);
    assert.equal(res.pluginId, 'cli-gh-addon');

    // createCliApp routing test
    const fakeCli = createCliApp({
      hostLifecycle: createElectronHostLifecyclePort(),
      addonStore: {
        planAddons: () => ({ active: [], disabled: [], rejected: [], slots: [] }),
        validateManifest: () => ({ ok: true }),
        registerManifest: () => ({ ok: true }),
        unregisterManifest: () => ({ ok: true }),
        installFromGitHub: async (_ctx, url, o) => ({ ok: true, url, ref: o.ref, pluginId: 'cli-gh-addon' }),
      },
      defaultProfile: ANTIGRAVITY_HOST_PROFILE,
      hostVersion: '3.6.0',
    });
    const stdoutOrig = process.stdout.write;
    const chunks = [];
    process.stdout.write = (s) => {
      chunks.push(String(s));
      return true;
    };
    try {
      const cliOk = await fakeCli.runCli(
        ['--install-github', 'https://github.com/acme/cli-gh-addon', '--ref', 'v1.0.0'],
        { addonsDir, pluginsRootDir }
      );
      assert.equal(cliOk.ok, true);
      assert.equal(cliOk.ref, 'v1.0.0');

      const cliMissing = await fakeCli.runCli(['--install-github'], { addonsDir, pluginsRootDir });
      assert.equal(cliMissing.reason, 'ERR_MISSING_GITHUB_URL');
      process.exitCode = 0;
    } finally {
      process.stdout.write = stdoutOrig;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
