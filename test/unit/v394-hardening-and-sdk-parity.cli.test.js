'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  childProcess,
  fs,
  path,
  createHostAdminService,
  createUpdateSurvivalHook,
  hostLoaderBuilder,
  initMain,
  createElectronAddonStorePort,
  createNodeFileSystemPort,
  LINK_DIR_TYPE,
  makeTmp,
  rmDirSafe,
  makeRestrictedManifest,
} = require('./v394-hardening-and-sdk-parity.helpers');
veridgerKind('CLI');

test('TC-V394-05: host-admin-service execBuildRemoteCli rejects UNC & ancestor junction cliEntryPath and nodeExecPath', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0037', async () => {
  const root = makeTmp('extenra-v394-admin-');
  const origExecFile = childProcess.execFile;
  try {
    const realDir = path.join(root, 'real');
    const nestedDir = path.join(realDir, 'sub');
    fs.mkdirSync(nestedDir, { recursive: true });
    const cliFile = path.join(nestedDir, 'cli.js');
    fs.writeFileSync(cliFile, '// cli\n', 'utf8');
    const juncDir = path.join(root, 'junc');
    fs.symlinkSync(realDir, juncDir, LINK_DIR_TYPE);
    const juncCli = path.join(juncDir, 'sub', 'cli.js');

    let execFileCalls = 0;
    childProcess.execFile = (_file, _args, _opts, cb) => {
      execFileCalls += 1;
      cb(null, 'ok', '');
    };

    const svcUnc = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      cliEntryPath: '\\\\127.0.0.1\\share\\cli.js',
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const uncRes = await svcUnc.rebuildRemoteBundle();
    assert.equal(uncRes.ok, false);
    assert.equal(uncRes.reason, 'ERR_HOST_CLI_NOT_FOUND');
    assert.equal(execFileCalls, 0);

    const svcJunc = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      cliEntryPath: juncCli,
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const juncRes = await svcJunc.rebuildRemoteBundle();
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_HOST_CLI_NOT_FOUND');
    assert.equal(execFileCalls, 0);

    // Junctioned nodeExecPath in host-cli.json must be ignored (fallback to validated process.execPath)
    const metaPath = path.join(root, 'host-cli.json');
    const fakeNodeFile = path.join(nestedDir, process.platform === 'win32' ? 'node.exe' : 'node');
    fs.writeFileSync(fakeNodeFile, 'node', 'utf8');
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: path.join(juncDir, 'sub', path.basename(fakeNodeFile)) }),
      'utf8'
    );
    const executedBins = [];
    childProcess.execFile = (bin, _args, _opts, cb) => {
      executedBins.push(bin);
      cb(null, 'built ok', '');
    };
    const svcValid = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      hostCliMetaPath: metaPath,
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const validRes = await svcValid.rebuildRemoteBundle();
    assert.equal(validRes.ok, true);
    assert.equal(executedBins.length, 1);
    assert.equal(path.resolve(executedBins[0]), path.resolve(process.execPath));

    // Windows reserved device filename inside remote-dist manifest rejected safely by isRegularNonSymlinkFile
    const remoteDist = path.join(root, 'remote-bad-file');
    fs.mkdirSync(remoteDist, { recursive: true });
    fs.writeFileSync(
      path.join(remoteDist, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '12345678', files: { 'CON.user.js': 'x' } }),
      'utf8'
    );
    const svcBadFile = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: remoteDist,
      fsPort: createNodeFileSystemPort(),
      loadRawManifests: () => [],
      planDesktopAddons: () => ({}),
    });
    const stBad = svcBadFile.getState();
    assert.equal(stBad.remoteBundle.hasUserscript, false);
  } finally {
    childProcess.execFile = origExecFile;
    rmDirSafe(root);
  }
}));

test('TC-V394-06: update-survival-hook rejects UNC, ancestor junctions & symlinks on hostDataDir, host-cli.json, cliEntryPath & nodeExecPath', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0038', () => {
  const root = makeTmp('extenra-v394-surv-');
  const hooks = [];
  try {
    const validCfg = { updaterModule: 'fake-updater', method: 'quitAndInstall', platforms: ['win32', 'linux', 'darwin'], ackTimeoutMs: 50, waitTimeoutMs: 50 };

    // 1. UNC hostDataDir fails open cleanly
    const hUnc = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: '\\/127.0.0.1/share/host-data',
      spawnFn: () => {
        throw new Error('must not spawn');
      },
    });
    hooks.push(hUnc);
    assert.equal(hUnc.trySpawnHandoffHelper(), false);
    assert.equal(hUnc.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // 2. Junctioned ancestor for cliEntryPath & nodeExecPath
    const realTarget = path.join(root, 'real-target');
    fs.mkdirSync(realTarget, { recursive: true });
    const realCli = path.join(realTarget, 'cli.js');
    fs.writeFileSync(realCli, '// cli\n', 'utf8');
    const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
    const realNode = path.join(realTarget, nodeName);
    fs.writeFileSync(realNode, 'binary', 'utf8');
    const juncDir = path.join(root, 'junc-dir');
    fs.symlinkSync(realTarget, juncDir, LINK_DIR_TYPE);

    const hostDir = path.join(root, 'host-data');
    fs.mkdirSync(hostDir, { recursive: true });
    const metaPath = path.join(hostDir, 'host-cli.json');

    // Junctioned hostDataDir rejected
    const hJuncHost = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: juncDir });
    hooks.push(hJuncHost);
    assert.equal(hJuncHost.trySpawnHandoffHelper(), false);
    assert.equal(hJuncHost.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // Junctioned cliEntryPath rejected
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: path.join(juncDir, 'cli.js'), nodeExecPath: realNode }), 'utf8');
    const hJuncCli = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hJuncCli);
    assert.equal(hJuncCli.trySpawnHandoffHelper(), false);
    assert.equal(hJuncCli.getStatus().lastHandoff.reason, 'ERR_CLI_ENTRY_NOT_FOUND');

    // Non-directory hostDataDir rejected in readHostCliMeta
    const notDirFile = path.join(root, 'not-a-dir.txt');
    fs.writeFileSync(notDirFile, 'x', 'utf8');
    const hFileHost = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: notDirFile });
    hooks.push(hFileHost);
    assert.equal(hFileHost.trySpawnHandoffHelper(), false);
    assert.equal(hFileHost.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // Corrupt host-cli.json as a directory instead of a file -> hits !lstat.isFile()
    fs.writeFileSync(metaPath, '{}', 'utf8');
    fs.rmSync(metaPath);
    fs.mkdirSync(metaPath, { recursive: true });
    const hMetaDir = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hMetaDir);
    assert.equal(hMetaDir.trySpawnHandoffHelper(), false);
    assert.equal(hMetaDir.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');
    fs.rmSync(metaPath, { recursive: true, force: true });

    // Valid cliEntryPath + junctioned nodeExecPath rejected
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: realCli, nodeExecPath: path.join(juncDir, nodeName) }), 'utf8');
    const hJuncNode = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hJuncNode);
    assert.equal(hJuncNode.trySpawnHandoffHelper(), false);
    assert.equal(hJuncNode.getStatus().lastHandoff.reason, 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR');
  } finally {
    for (const h of hooks) h.dispose();
    rmDirSafe(root);
  }
}));

test('TC-V394-07: host-loader-builder shares canonical fs-safety loadRawManifestsFromDir & CLI store port blocks junctions/UNC', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0039', () => {
  assert.equal(hostLoaderBuilder.loadRawManifestsFromDir, initMain.loadRawManifestsFromDir);
  const root = makeTmp('extenra-v394-store-');
  try {
    const realAddons = path.join(root, 'real-addons');
    const pluginsDir = path.join(root, 'plugins');
    fs.mkdirSync(realAddons, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(
      path.join(realAddons, 'ext.json'),
      JSON.stringify(makeRestrictedManifest('ext')),
      'utf8'
    );
    const juncAddons = path.join(root, 'junc-addons');
    fs.symlinkSync(realAddons, juncAddons, LINK_DIR_TYPE);

    const storePort = createElectronAddonStorePort({ fsPort: createNodeFileSystemPort() });
    const ctx = {
      activeProfile: {
        id: 'antigravity-desktop',
        compatibleHostProfiles: ['antigravity-desktop'],
        supportedCapabilities: ['renderer'],
      },
      paths: {
        ADDONS_DIR: juncAddons,
        PLUGINS_ROOT_DIR: pluginsDir,
        CONFIG_JSON_PATH: path.join(root, 'config.json'),
      },
    };
    const plan = storePort.planAddons(ctx, { checkFilesExist: false, strictTrustPolicy: false });
    assert.equal(plan.active.length, 0);
    assert.equal(plan.disabled.length, 0);
    assert.equal(plan.rejected.length, 0);
    assert.deepEqual(hostLoaderBuilder.loadRawManifestsFromDir('\\\\127.0.0.1\\share\\addons.d'), []);
  } finally {
    rmDirSafe(root);
  }
}));
