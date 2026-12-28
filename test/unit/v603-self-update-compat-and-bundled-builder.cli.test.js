'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  spawnSync,
  resolveBuildRemoteCommand,
  createHostAdminService,
  ANTIGRAVITY_HOST_PROFILE,
  HOST_VERSION,
  makeTmpDir,
  copyTree,
} = require('./v603-self-update-compat-and-bundled-builder.helpers');
veridgerKind('CLI');

test('TC-V603-03: Zero-node_modules staged dist/runtime bundled Remote Web builder overrides stale host-cli.json and builds real v4 addon', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0055', async (t) => {
  const tmpDir = makeTmpDir('extenra-v603-bundled-remote-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Copy ONLY dist/runtime into isolated temp dir (ZERO node_modules anywhere in its tree)
  const isolatedRuntime = path.join(tmpDir, 'runtime', 'staged');
  copyTree(path.resolve(__dirname, '../../dist/runtime'), isolatedRuntime);
  const bundledCli = path.join(isolatedRuntime, 'tools', 'build-remote-cli.cjs');
  assert.equal(fs.existsSync(bundledCli), true, 'dist/runtime/tools/build-remote-cli.cjs must exist');

  // Create a real v4 addon with multiple modules + harmless third-party strings
  const addonsDir = path.join(tmpDir, 'addons.d');
  const pluginsRoot = path.join(tmpDir, 'plugins');
  const addonDir = path.join(pluginsRoot, 'bundled-v603');
  const remoteDistDir = path.join(tmpDir, 'remote-dist');
  const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
  const remotePrefsPath = path.join(tmpDir, 'remote-preferences.json');
  const configJsonPath = path.join(tmpDir, 'config.json');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(path.join(addonDir, 'src', 'lib'), { recursive: true });

  const helperSrc = `'use strict';\nexports.getBadgeText = function () { return 'D-0042 Ready'; };\n`;
  const indexSrc = `'use strict';\nconst { getBadgeText } = require('./lib/helper.js');\nexports.activate = function (ctx) { ctx.ui.showToast({ message: getBadgeText() }); };\n`;
  fs.writeFileSync(path.join(addonDir, 'src', 'lib', 'helper.js'), helperSrc, 'utf8');
  fs.writeFileSync(path.join(addonDir, 'src', 'index.js'), indexSrc, 'utf8');

  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'bundled-v603',
    displayName: 'Bundled V603 Test',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    compatibility: {
      surfaces: ['desktop', 'remote-web'],
      hostProfile: 'antigravity-desktop',
      hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
      minHostVersion: '6.0.0',
    },
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
      mainHookScript: null,
    },
    isolation: {
      storageNamespace: 'bundled-v603',
      noTranslate: true,
      i18nSelfManaged: true,
    },
  };
  fs.writeFileSync(path.join(addonsDir, 'bundled-v603.json'), JSON.stringify(manifest), 'utf8');
  fs.writeFileSync(configJsonPath, JSON.stringify({ plugins: { 'bundled-v603': { enabled: true } } }), 'utf8');
  fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
  fs.writeFileSync(
    remotePrefsPath,
    JSON.stringify({ schemaVersion: 1, enabledPlugins: { 'bundled-v603': true } }),
    'utf8'
  );

  // 1. Direct zero-node_modules execution of dist/runtime/tools/build-remote-cli.cjs
  // Strip inherited NODE_V8_COVERAGE for the bundled dist/ artifact (excluded from coverage) so V8 does not instrument 1.5MB of dist/.
  const childEnv = { ...process.env };
  delete childEnv.NODE_V8_COVERAGE;
  const run = spawnSync(
    process.execPath,
    [
      bundledCli,
      '--build-remote',
      '--out-dir',
      remoteDistDir,
      '--addons-dir',
      addonsDir,
      '--plugins-root',
      pluginsRoot,
      '--config-json',
      configJsonPath,
      '--trust-policy',
      trustPolicyPath,
      '--remote-prefs',
      remotePrefsPath,
    ],
    { encoding: 'utf8', timeout: 120000, env: childEnv }
  );
  assert.equal(run.status, 0, `Bundled zero-dep builder failed: stdout=${run.stdout} stderr=${run.stderr}`);
  const summary = JSON.parse(run.stdout.trim());
  assert.equal(summary.ok, true);
  assert.equal(summary.addonCount, 1);
  assert.equal(summary.astViolations, 0);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'antigravity-remote.user.js')), true);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'antigravity-remote-host.lib.js')), true);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'extension', 'manifest.json')), true);

  // 2. Verify host-admin-service prefers bundledCli over a STALE/FAILING host-cli.json (simulating old v6.0.1 _npx cache)
  const staleCli = path.join(tmpDir, 'stale-v601-npx-cli.js');
  fs.writeFileSync(staleCli, 'process.stderr.write("STALE_V601_CALLED"); process.exit(99);\n', 'utf8');
  const hostCliMetaPath = path.join(tmpDir, 'host-cli.json');
  fs.writeFileSync(
    hostCliMetaPath,
    JSON.stringify({
      schemaVersion: 2,
      cliEntryPath: staleCli,
      nodeExecPath: process.execPath,
      updatedAt: new Date().toISOString(),
    }),
    'utf8'
  );

  const resolvedCmd = resolveBuildRemoteCommand({
    remoteDistDir,
    hostCliMetaPath,
    bundledBuildRemoteCliPath: bundledCli,
  });
  assert.equal(resolvedCmd.runnable, true);
  assert.equal(path.resolve(resolvedCmd.cliEntryPath), path.resolve(bundledCli));

  // Verify execBuildRemoteCli via STAGED host-admin-service (which automatically resolves ../../../tools/build-remote-cli.cjs!)
  // Replace staged tools/build-remote-cli.cjs in the isolated temp copy with a spy CLI that records argv,
  // proving real child_process.execFile invokes staged bundledCli and NEVER stale-v601-npx-cli.js!
  const spyOutPath = path.join(tmpDir, 'spy-invocations.json');
  fs.writeFileSync(
    bundledCli,
    `require('node:fs').writeFileSync(${JSON.stringify(spyOutPath)}, JSON.stringify({ who: 'BUNDLED', argv: process.argv.slice(2) }), 'utf8'); console.log('{"ok":true}');\n`,
    'utf8'
  );
  const stagedAdminPath = path.join(isolatedRuntime, 'src', 'runtime', 'main', 'host-admin-service.js');
  const stagedAdmin = require(stagedAdminPath);
  t.after(() => {
    delete require.cache[require.resolve(stagedAdminPath)];
  });
  const svc = stagedAdmin.createHostAdminService({
    hostVersion: HOST_VERSION,
    buildSha8: 'b17a763d',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir: pluginsRoot,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    hostCliMetaPath,
  });
  const state = await svc.getStateAsync();
  assert.equal(state.remoteBundle.canRebuildInApp, true);
  assert.equal(state.remoteBundle.buildCommand.includes('build-remote-cli.cjs'), true);
  assert.equal(state.remoteBundle.buildCommand.includes('stale-v601-npx-cli.js'), false);

  const rebuildRes = await svc.rebuildRemoteBundle();
  assert.equal(rebuildRes.ok, true);
  const spyRec = JSON.parse(fs.readFileSync(spyOutPath, 'utf8'));
  assert.equal(spyRec.who, 'BUNDLED');
  assert.equal(spyRec.argv[0], '--build-remote');
  assert.equal(spyRec.argv[1], '--out-dir');
  assert.equal(path.resolve(spyRec.argv[2]), path.resolve(remoteDistDir));

  // 3. Explicit cliEntryPath still wins over bundledCli (preserves DI/test overrides)
  const explicitSpyPath = path.join(tmpDir, 'explicit-spy.json');
  const explicitCli = path.join(tmpDir, 'explicit-cli.js');
  fs.writeFileSync(
    explicitCli,
    `require('node:fs').writeFileSync(${JSON.stringify(explicitSpyPath)}, JSON.stringify({ who: 'EXPLICIT', argv: process.argv.slice(2) }), 'utf8'); console.log('{"ok":true}');\n`,
    'utf8'
  );
  const explicitSvc = createHostAdminService({
    hostVersion: HOST_VERSION,
    buildSha8: 'b17a763d',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir: pluginsRoot,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    hostCliMetaPath,
    cliEntryPath: explicitCli,
    bundledBuildRemoteCliPath: bundledCli,
  });
  const expRes = await explicitSvc.rebuildRemoteBundle();
  assert.equal(expRes.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(explicitSpyPath, 'utf8')).who, 'EXPLICIT');
}));
