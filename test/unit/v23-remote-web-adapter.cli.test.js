'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  spawnSync,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  bootRemoteWebHost,
  buildDistRemote,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeModuleBundleAddon,
  REPO_ROOT,
  makeTmpDir,
  makeMockDom,
} = require('./v23-remote-web-adapter.helpers');
veridgerKind('CLI');

test('TC-RW-011: build-remote CLI resolves default trust-policy & config.json paths, preserves explicit null, and filters unsafe extraNoTranslateAttributes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0011', async () => {
  const tmpHome = makeTmpDir('agy-v24-cli-default-paths-');
  const tmpOutDir = makeTmpDir('agy-v24-cli-out-');
  try {
    const addonsDir = path.join(tmpHome, '.gemini', 'antigravity', 'addons.d');
    const pluginsRootDir = path.join(tmpHome, '.gemini', 'config', 'plugins');
    const configJsonPath = path.join(tmpHome, '.gemini', 'config', 'config.json');
    const trustPolicyPath = path.join(tmpHome, '.gemini', 'antigravity', 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const enabledSrc = 'module.exports = function(addonHost) { addonHost.ui.registerCommand("ok", { label: "OK", run: () => 1 }); };\n';
    const disabledSrc = 'module.exports = function(addonHost) { addonHost.ui.registerCommand("off", { label: "OFF", run: () => 0 }); };\n';
    const enabledDir = path.join(pluginsRootDir, 'trusted-enabled');
    const disabledDir = path.join(pluginsRootDir, 'trusted-disabled');
    fs.mkdirSync(path.join(enabledDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(disabledDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(enabledDir, 'src', 'index.js'), enabledSrc, 'utf8');
    fs.writeFileSync(path.join(disabledDir, 'src', 'index.js'), disabledSrc, 'utf8');

    for (const id of ['trusted-enabled', 'trusted-disabled']) {
      fs.writeFileSync(
        path.join(addonsDir, `${id}.json`),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: id,
          displayName: id,
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC },
          compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.3.0' },
          isolation: { noTranslate: true, i18nSelfManaged: true },
        }),
        'utf8'
      );
    }

    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'trusted-enabled': { rendererMode: 'bundle', rendererBundleSha256: snapshotRendererBundleInMemory(enabledDir, V4_BUNDLE_SPEC).bundleSha256 },
          'trusted-disabled': { rendererMode: 'bundle', rendererBundleSha256: snapshotRendererBundleInMemory(disabledDir, V4_BUNDLE_SPEC).bundleSha256 },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      configJsonPath,
      JSON.stringify({
        plugins: {
          'trusted-enabled': { enabled: true },
          'trusted-disabled': { enabled: false },
        },
      }),
      'utf8'
    );

    // 1. Default CLI invocation (NO --trust-policy and NO --config-json flags) MUST resolve profile defaults
    const buildRemoteScript = path.join(REPO_ROOT, 'scripts', 'build-remote.js');
    const cliRes = spawnSync(process.execPath, [buildRemoteScript, '--out-dir', tmpOutDir], {
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
      encoding: 'utf8',
    });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliOut = JSON.parse(cliRes.stdout);
    assert.equal(cliOut.ok, true);
    assert.equal(cliOut.addonCount, 1);
    assert.equal(cliOut.rejectedCount, 0);
    const builtManifest = JSON.parse(fs.readFileSync(path.join(tmpOutDir, 'build-manifest.json'), 'utf8'));
    assert.deepEqual(
      builtManifest.addons.map((a) => a.pluginId),
      ['trusted-enabled']
    );

    // 2. Programmatic explicit null MUST still disable trustPolicyPath / configJsonPath fallback
    const nullOutDir = path.join(tmpOutDir, 'explicit-null');
    const nullRes = buildDistRemote({
      targetDir: nullOutDir,
      addonsDir,
      pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath: null,
      hostVersion: '2.4.0',
    });
    assert.equal(nullRes.ok, true);
    assert.equal(nullRes.buildManifest.addonCount, 0);
    assert.equal(nullRes.buildManifest.rejectedCount, 2);

    // bootRemoteWebHost filters unsafe profile.extraNoTranslateAttributes BEFORE kernel.boot
    const { doc, win } = makeMockDom('https://antigravity.google.com/workspace');
    const kernel = createRendererKernel(doc, win);
    let mountedHostEl = null;
    const f7Res = await bootRemoteWebHost({
      doc,
      win,
      kernel,
      profile: {
        ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
        extraNoTranslateAttributes: ['data-safe-f7', 'onclick', 'bad attr', '123invalid'],
      },
      packedAddons: [
        makeModuleBundleAddon(
          {
            pluginId: 'f7-slot-addon',
            displayName: 'Extra Attr Slot',
            version: '1.0.0',
            trustLevel: 'restricted',
            uiSlots: [{ slot: 'status-bar', slotId: 'f7.bar', anchor: 'status-bar', shadow: false }],
          },
          (handle) => {
            const modal = handle.ui.openModal({ title: 'Attr Test', tree: { type: 'text', text: 'ok' } });
            mountedHostEl = modal && modal.element ? modal.element : doc.body.children[doc.body.children.length - 1];
          }
        ),
      ],
    });
    assert.equal(f7Res.ok, true);
    assert.ok(mountedHostEl);
    assert.equal(mountedHostEl.getAttribute('data-safe-f7'), 'true');
    assert.equal(mountedHostEl.getAttribute('onclick'), null);
    assert.equal(mountedHostEl.getAttribute('bad attr'), null);
    assert.equal(mountedHostEl.getAttribute('123invalid'), null);
    f7Res.controller.dispose();
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }
}));
