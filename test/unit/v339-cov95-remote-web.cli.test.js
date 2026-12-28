'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  execFileSync,
  buildRemoteMod,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  sha256Hex,
  makeTmpDir,
} = require('./v339-cov95-remote-web.helpers');
veridgerKind('CLI');

test('GAP-PASS: build-remote hostLibSha256/File, trustPolicyPath, window.document.write AST, packed buildDistRemote, and CLI main()', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0035', () => {
  const tmpDir = makeTmpDir('extenra-build-gap-');
  try {
    // 1. normalizeHostLibUrl with hostLibSha256 & hostLibFile & mismatches
    const libFile = path.join(tmpDir, 'host.lib.js');
    fs.writeFileSync(libFile, 'console.log("hostlib");\n', 'utf8');
    const fileSha = sha256Hex(fs.readFileSync(libFile));
    const wrongSha = 'f'.repeat(64);

    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: 'bad' }),
      /ERR_INVALID_HOST_LIB_SHA256/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibFile: path.join(tmpDir, 'nope.js') }),
      /ERR_HOST_LIB_FILE_NOT_FOUND/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: wrongSha, hostLibFile: libFile }),
      /ERR_HOST_LIB_SHA256_MISMATCH/
    );
    assert.throws(
      () => buildRemoteMod.normalizeHostLibUrl(`https://cdn.example.com/lib.js#sha256=${wrongSha}`, ANTIGRAVITY_REMOTE_WEB_PROFILE, { hostLibSha256: fileSha }),
      /ERR_HOST_LIB_SHA256_MISMATCH/
    );
    const pinnedUrl = buildRemoteMod.normalizeHostLibUrl('https://cdn.example.com/lib.js', ANTIGRAVITY_REMOTE_WEB_PROFILE, {
      hostLibSha256: fileSha,
      hostLibFile: libFile,
    });
    assert.equal(pinnedUrl, `https://cdn.example.com/lib.js#sha256=${fileSha}`);

    // 2. buildModularAddonUserscriptMetaHeader with updateBaseUrl
    const withUpd = buildRemoteMod.buildModularAddonUserscriptMetaHeader({
      manifest: { schemaVersion: 4, pluginId: 'upd-p', displayName: 'Upd', version: '1.0.0' },
      hostLibUrl: 'https://cdn.example.com/lib.js',
      updateBaseUrl: 'https://upd.example.com/rel/',
    });
    assert.ok(withUpd.includes('@updateURL    https://upd.example.com/rel/upd-p.meta.js'));
    assert.ok(withUpd.includes('@downloadURL  https://upd.example.com/rel/upd-p.user.js'));

    // 3. verifyRemoteBundleAst window.document.write
    const docWriteRes = buildRemoteMod.verifyRemoteBundleAst('window.document.write("<h1>x</h1>");');
    assert.equal(docWriteRes.ok, false);
    assert.ok(docWriteRes.violations.includes('FORBIDDEN_DOCUMENT_SINK:document.write'));

    // 4. buildAddonUserscript with trustPolicyPath (invalid policy, unpinned mismatch, approved, and AST violation)
    const pluginDir = path.join(tmpDir, 'p-trust');
    const outDir = path.join(tmpDir, 'out-trust');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    const goodSrc = 'module.exports = function (addonHost) { addonHost.log("approved"); };\n';
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), goodSrc, 'utf8');
    const stdBundle = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
    const goodBundleSha = snapshotRendererBundleInMemory(pluginDir, stdBundle).bundleSha256;
    const manifestPath = path.join(pluginDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'p-trust',
        displayName: 'P Trust',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );

    const badPolicy = path.join(tmpDir, 'bad-policy.json');
    fs.writeFileSync(badPolicy, '{corrupt', 'utf8');
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath, pluginDir, targetDir: outDir, trustPolicyPath: badPolicy }),
      /ERR_ADDON_TRUST_NOT_APPROVED/
    );

    const wrongPolicy = path.join(tmpDir, 'wrong-policy.json');
    fs.writeFileSync(
      wrongPolicy,
      JSON.stringify({ schemaVersion: 2, approved: { 'p-trust': { rendererMode: 'bundle', rendererBundleSha256: wrongSha } } }),
      'utf8'
    );
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath, pluginDir, targetDir: outDir, trustPolicyPath: wrongPolicy }),
      /ERR_ADDON_TRUST_NOT_APPROVED:p-trust:/
    );

    const okPolicy = path.join(tmpDir, 'ok-policy.json');
    fs.writeFileSync(
      okPolicy,
      JSON.stringify({ schemaVersion: 2, approved: { 'p-trust': { rendererMode: 'bundle', rendererBundleSha256: goodBundleSha } } }),
      'utf8'
    );
    const approvedBuilt = buildRemoteMod.buildAddonUserscript({
      manifestPath,
      pluginDir,
      targetDir: outDir,
      trustPolicyPath: okPolicy,
      updateBaseUrl: 'https://upd.example.com',
    });
    assert.equal(approvedBuilt.ok, true);
    assert.equal(approvedBuilt.buildManifest.trustPinned, true);

    // AST violation in buildAddonUserscript
    const badAstDir = path.join(tmpDir, 'p-bad-ast');
    fs.mkdirSync(path.join(badAstDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badAstDir, 'src', 'index.js'), 'eval("boom");\n', 'utf8');
    const badAstManifest = path.join(badAstDir, 'manifest.json');
    fs.writeFileSync(
      badAstManifest,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'p-bad-ast',
        displayName: 'Bad AST',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemoteMod.buildAddonUserscript({ manifestPath: badAstManifest, pluginDir: badAstDir, targetDir: outDir }),
      /PACKED_ADDON_AST_VIOLATIONS|MODULAR_ADDON_USERSCRIPT_AST_VIOLATIONS/
    );

    // 5. buildDistRemote packed mode with 1 valid addon + 1 rejected addon
    const packAddons = path.join(tmpDir, 'pack-addons');
    const packPlugins = path.join(tmpDir, 'pack-plugins');
    fs.mkdirSync(packAddons, { recursive: true });
    fs.mkdirSync(path.join(packPlugins, 'good-one', 'src'), { recursive: true });
    fs.writeFileSync(path.join(packPlugins, 'good-one', 'src', 'index.js'), 'module.exports = function (addonHost) { addonHost.log("hi"); };\n', 'utf8');
    fs.writeFileSync(
      path.join(packAddons, 'good-one.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'good-one',
        displayName: 'Good One',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: stdBundle },
        isolation: { noTranslate: true, i18nSelfManaged: false },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(packAddons, 'bad-one.json'), JSON.stringify({ schemaVersion: 2, pluginId: 'BAD!!' }), 'utf8');
    const packedDist = buildRemoteMod.buildDistRemote({
      targetDir: path.join(tmpDir, 'dist-packed'),
      noAddons: false,
      addonsDir: packAddons,
      pluginsRootDir: packPlugins,
      configJsonPath: null,
      trustPolicyPath: null,
      remotePrefsPath: null,
      strictTrustPolicy: false,
    });
    assert.equal(packedDist.ok, true);
    assert.equal(packedDist.buildManifest.addonCount, 1);
    assert.equal(packedDist.buildManifest.rejectedCount, 1);

    // 6. CLI main() invocations via child Node process (covered by Node V8 coverage!)
    const scriptPath = path.resolve(__dirname, '../../scripts/build-remote.js');
    const cliAddonOut = path.join(tmpDir, 'cli-addon-out');
    const cliDistOut = path.join(tmpDir, 'cli-dist-out');

    const checkAddonJson = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath, '--build-addon-userscript', '--check', '--manifest', manifestPath, '--plugin-dir', pluginDir, '--trust-policy', okPolicy],
        { encoding: 'utf8' }
      )
    );
    assert.equal(checkAddonJson.ok, true);
    assert.equal(checkAddonJson.mode, 'check');

    const buildAddonJson = JSON.parse(
      execFileSync(
        process.execPath,
        [scriptPath, '--build-addon-userscript', '--manifest', manifestPath, '--plugin-dir', pluginDir, '--trust-policy', okPolicy, '--out-dir', cliAddonOut],
        { encoding: 'utf8' }
      )
    );
    assert.equal(buildAddonJson.ok, true);
    assert.equal(buildAddonJson.mode, 'build');

    const buildDistJson = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--out-dir', cliDistOut], { encoding: 'utf8' })
    );
    assert.equal(buildDistJson.ok, true);
    assert.equal(buildDistJson.mode, 'build');

    const checkDistJson = JSON.parse(
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--check', '--out-dir', cliDistOut], { encoding: 'utf8' })
    );
    assert.equal(checkDistJson.ok, true);
    assert.equal(checkDistJson.comparedCommittedManifest, true);

    // Drift detection branch in CLI --check
    const mfPath = path.join(cliDistOut, 'build-manifest.json');
    const drifted = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    drifted.buildSha256 = '0'.repeat(64);
    fs.writeFileSync(mfPath, JSON.stringify(drifted, null, 2), 'utf8');
    let driftFailed = false;
    try {
      execFileSync(process.execPath, [scriptPath, '--no-addons', '--check', '--out-dir', cliDistOut], { encoding: 'utf8', stdio: 'pipe' });
    } catch (err) {
      driftFailed = err.status === 1 && String(err.stderr || '').includes('REMOTE_BUILD_DRIFT_DETECTED');
    }
    assert.equal(driftFailed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
