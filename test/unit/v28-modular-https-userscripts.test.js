'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  spawnSync,
  buildAddonUserscript,
  normalizeHostLibUrl,
  normalizeConnectHosts,
  V4_BUNDLE_SPEC,
} = require('./v28-modular-https-userscripts.helpers');
veridgerKind('CLI');

test('TC-U7a: buildAddonUserscript & CLI --build-addon-userscript emit deterministic AST-clean public HTTPS @require Userscripts and fail closed on unsafe inputs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0013', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v28-u7a-'));
  try {
    const pluginDir = path.join(tmp, 'sample-addon');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });

    const manifestPath = path.join(pluginDir, 'addon-manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          schemaVersion: 4,
          pluginId: 'sample-remote-addon',
          displayName: 'Sample Remote Addon',
          version: '1.2.3',
          trustLevel: 'trusted',
          compatibility: {
            hostProfile: 'antigravity-desktop',
            hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
            minHostVersion: '2.3.0',
          },
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC },
          settingsBridge: { fileName: 'sample.json', maxBytes: 8192 },
          uiSlots: [{ slot: 'status-bar', slotId: 'sample-remote-addon.bar', anchor: 'status-bar', shadow: true }],
          isolation: { storageNamespace: 'sample-remote-addon', noTranslate: true, i18nSelfManaged: true },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(pluginDir, 'src', 'index.js'),
      `module.exports = function(addonHost) { addonHost.ui.registerCommand('ping', { label: 'Ping', run: () => ({ ok: true }) }); };\n`
    );

    const built = buildAddonUserscript({
      manifestPath,
      pluginDir,
      targetDir: outDir,
      updateBaseUrl: 'https://github.com/example/sample-addon/releases/latest/download/',
      connectHosts: ['translate.googleapis.com', 'api.example.com'],
      grantXhr: true,
    });
    assert.equal(built.ok, true);
    assert.equal(built.buildManifest.mode, 'modular-addon-userscript');
    assert.equal(built.buildManifest.pluginId, 'sample-remote-addon');
    assert.equal(built.buildManifest.grantXhr, true);
    assert.deepEqual(built.buildManifest.connectHosts, ['translate.googleapis.com', 'api.example.com']);

    const ujs = fs.readFileSync(built.userscriptPath, 'utf8');
    const mjs = fs.readFileSync(built.metaPath, 'utf8');
    assert.ok(
      ujs.includes(
        '// @require      https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js'
      )
    );
    assert.ok(ujs.includes('// @inject-into  content'));
    assert.ok(ujs.includes('// @grant        GM_getValue'));
    assert.ok(ujs.includes('// @grant        GM_xmlhttpRequest'));
    assert.ok(ujs.includes('// @connect      translate.googleapis.com'));
    assert.ok(ujs.includes('// @connect      api.example.com'));
    assert.ok(ujs.includes('// @updateURL    https://github.com/example/sample-addon/releases/latest/download/sample-remote-addon.meta.js'));
    assert.ok(ujs.includes('// @downloadURL  https://github.com/example/sample-addon/releases/latest/download/sample-remote-addon.user.js'));
    assert.ok(ujs.includes('rt.registerAddon('));
    assert.ok(ujs.includes('rt.bootRemoteWebHost()'));
    assert.ok(mjs.includes('// @require      https://github.com/jaeseongs95/extenra/releases/latest/download/antigravity-remote-host.lib.js'));

    // Fail-closed URL & @connect validation
    assert.throws(() => normalizeHostLibUrl('http://insecure.example.com/host.lib.js'), /ERR_HOST_LIB_URL_MUST_BE_HTTPS/);
    assert.throws(() => normalizeConnectHosts(['*']), /ERR_INVALID_CONNECT_HOST/);
    assert.throws(() => normalizeConnectHosts(['https://translate.googleapis.com']), /ERR_INVALID_CONNECT_HOST/);

    // AST security rejection on HTML sinks
    const badPluginDir = path.join(tmp, 'bad-addon');
    fs.mkdirSync(path.join(badPluginDir, 'src'), { recursive: true });
    const badManifestPath = path.join(badPluginDir, 'addon.json');
    fs.writeFileSync(
      badManifestPath,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'bad-sink-addon',
        displayName: 'Bad Sink',
        version: '1.0.0',
        trustLevel: 'restricted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.3.0' },
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [],
        isolation: { storageNamespace: 'bad-sink-addon', noTranslate: true, i18nSelfManaged: true },
      })
    );
    fs.writeFileSync(path.join(badPluginDir, 'src', 'index.js'), `module.exports = function() { document.body.innerHTML = '<b>x</b>'; };\n`);
    assert.throws(
      () => buildAddonUserscript({ manifestPath: badManifestPath, targetDir: path.join(tmp, 'bad-out') }),
      /PACKED_ADDON_AST_VIOLATIONS|MODULAR_ADDON_USERSCRIPT_AST_VIOLATIONS/
    );

    // Real CLI --build-addon-userscript --check determinism
    const binPath = path.resolve(__dirname, '..', '..', 'bin', 'addon-host.js');
    const cliRes = spawnSync(
      process.execPath,
      [
        binPath,
        '--build-addon-userscript',
        '--manifest',
        manifestPath,
        '--plugin-dir',
        pluginDir,
        '--update-base-url',
        'https://github.com/example/sample-addon/releases/latest/download/',
        '--connect',
        'translate.googleapis.com',
        '--grant-xhr',
        '--check',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliJson = JSON.parse(cliRes.stdout.trim());
    assert.equal(cliJson.ok, true);
    assert.equal(cliJson.mode, 'check');
    assert.equal(cliJson.bundleMode, 'modular-addon-userscript');
    assert.equal(cliJson.pluginId, 'sample-remote-addon');
    assert.equal(cliJson.astViolations, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
