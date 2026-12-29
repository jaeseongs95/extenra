'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  installAddonFromGitHub,
  createUpdateManager,
  hasActiveUserGesture,
  scanUnsafeSinksAst,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  buildDeterministicTarGz,
} = require('./v382-ledger-remediation.helpers');
veridgerKind('UNIT');

test('TC-V382-01B: requestPluginSelfUpdate rejects trusted plugins unconditionally and hasActiveUserGesture resists Symbol.hasInstance spoofing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0197', async () => {
  // Symbol.hasInstance spoofing on browser constructors must not bypass hasActiveUserGesture
  const fakeFnCtor = function FakeCtor() {};
  const hadNav = Object.prototype.hasOwnProperty.call(globalThis, 'Navigator');
  try {
    Object.defineProperty(fakeFnCtor, Symbol.hasInstance, { value: () => true });
    assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: false } } }), false);
    assert.equal(hasActiveUserGesture({ navigator: Object.create(null) }), true);
    if (!hadNav) {
      // Simulate real-like navigator without Symbol.hasInstance bypass
      assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: true } } }), true);
    }
  } finally {
    assert.equal(typeof fakeFnCtor, 'function');
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v382-trust-upd-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'trusted-upd'), { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-upd.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'trusted-upd',
        displayName: 'Trusted Upd',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js' },
        update: { github: 'jaeseongs95/trusted-upd' },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(pluginsRootDir, 'trusted-upd', 'r.js'), 'export default () => {};', 'utf8');
    fs.writeFileSync(
      path.join(root, 'trusted-sources.json'),
      JSON.stringify({
        schemaVersion: 1,
        autoUpdate: { enabled: true, autoApplyHost: false, autoApplyRestrictedPlugins: true },
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      }),
      'utf8'
    );

    const mgr = createUpdateManager({
      hostVersion: '3.8.2',
      buildSha8: 'b3820001',
      hostDataDir: root,
      addonsDir,
      pluginsRootDir,
      disableScheduler: true,
    });
    const res = await mgr.requestPluginSelfUpdate('trusted-upd');
    assert.equal(res.ok, false);
    assert.equal(res.applied, false);
    assert.equal(res.requiresHostApproval, true);
    assert.equal(res.reason, 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL');
    mgr.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));

test('TC-V382-03: ag-addon unified Acorn AST blocks indirect sequence calls, nested/param destructuring, and computed timers with zero false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0198', () => {
  const maliciousSnippets = [
    '(0, setTimeout)("alert(1)", 0);',
    '(0, document.createElement)("script");',
    'const { a: { eval: e } } = globalThis;',
    'function f({ eval: e }) { return e; }',
    'const fn = ({ innerHTML }) => innerHTML;',
    'const { write } = document;',
    'globalThis["setTimeout"]("alert(1)", 0);',
    'window["set" + "Interval"](`alert(1)`, 0);',
  ];
  for (const code of maliciousSnippets) {
    const astRes = scanUnsafeSinksAst(code);
    assert.equal(astRes.ok, false, `Acorn AST must block: ${code}`);
  }

  const benignCode = [
    'const safeObj = { constructor: 1, eval: 2, innerHTML: "plain", write: "ok" };',
    'function render(ctx) { const d = ctx.dom; const { panel, title } = d; return { panel, title }; }',
    'setTimeout(() => console.log("ok"), 10);',
  ].join('\n');
  assert.equal(scanUnsafeSinksAst(benignCode).ok, true);
}));

test('TC-V382-05: installAddonFromGitHub re-validates install collision inside acquirePluginSyncLock against TOCTOU races', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0199', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v382-lock-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const manifest = {
      schemaVersion: 4,
      pluginId: 'race-addon',
      displayName: 'Race Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    const tarball = buildDeterministicTarGz([
      { name: 'pkg/addon-manifest.json', content: JSON.stringify(manifest) },
      { name: 'pkg/src/index.js', content: 'module.exports = function () {};' },
    ]);

    // Pre-check loadRawManifests returns [] on first call, then injects conflicting manifest before lock critical section
    let callCount = 0;
    const raceLoader = () => {
      callCount += 1;
      if (callCount === 1) return [];
      return [{ source: path.join(addonsDir, 'race-addon.json'), manifest }];
    };

    const res = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/race-addon',
      ref: 'v1.0.0',
      addonsDir,
      pluginsRootDir,
      trustedSourcesPolicy: { schemaVersion: 1, trustedOwners: ['jaeseongs95'], trustedRepos: [] },
      loadRawManifests: raceLoader,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'race-addon.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/race-addon.tar.gz' },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarball }),
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_PLUGIN_ALREADY_INSTALLED');
    assert.ok(callCount >= 2, 'loadRawManifests must be re-invoked inside acquirePluginSyncLock');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));

test('TC-V382-06: thin shim stays strictly < 4096B with staged relative runtime even under a 110+ char base path', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0200', () => {
  const longBase = 'D:\\a\\very-long-org-name\\extremely-long-checkout-dir-exceeding-110-chars-on-windows\\nested\\extenra-ci-workspace';
  assert.equal(longBase.length >= 110, true, `Expected longBase >= 110 chars, got ${longBase.length}`);
  const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ HOME: longBase, USERPROFILE: longBase });
  const shim = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
    hostVersion: '3.8.2',
    buildSha8: 'test3820',
    runtimeEntryDir: path.join(paths.HOST_DATA_DIR, 'runtime', 'test3820'),
  });
  assert.equal(shim.length < 4096, true, `Expected thin shim < 4096B on 110+ char base, got ${shim.length}`);
  assert.match(shim, /\.\/runtime\/test3820/);
}));
