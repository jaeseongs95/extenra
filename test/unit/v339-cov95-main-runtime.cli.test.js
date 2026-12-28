'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  childProcess,
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
  createNodeFileSystemPort,
  makeTmpDir,
  rmDirSafe,
} = require('./v339-cov95-main-runtime.helpers');
veridgerKind('CLI');

test('TC-COV95-HAS-01: host-admin-service PATH/CLI/prefs/bundle/rebuild edge cases', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0034', async () => {
  const tmpDir = makeTmpDir('extenra-cov95-has-');
  try {
    // isCommandOnPath: linux platform, win32 PATHEXT edge cases, dir collision, empty PATH
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeLinuxBin = path.join(binDir, 'my-cli');
    fs.writeFileSync(fakeLinuxBin, '#!/bin/sh\n', { mode: 0o755 });
    const fakeWinEntry = path.join(binDir, 'my-cli-entry.js');
    fs.writeFileSync(fakeWinEntry, "'use strict';\n", 'utf8');
    const fakeWinBin = path.join(binDir, 'my-cli.cmd');
    fs.writeFileSync(fakeWinBin, '@echo off\r\n"%_prog%" "%dp0%\\my-cli-entry.js" %*\r\n', 'utf8');
    fs.mkdirSync(path.join(binDir, 'dir-as-cmd.cmd'), { recursive: true });

    if (process.platform === 'win32') {
      assert.equal(isCommandOnPath('package.json', { pathEnv: '.', platform: 'linux' }), false);
      assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, platform: 'linux' }), true);
    } else {
      fs.chmodSync(fakeLinuxBin, 0o755);
      assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, platform: 'linux' }), true);
    }
    assert.equal(isCommandOnPath('my-cli.cmd', { pathEnv: binDir, pathExtEnv: 'NODOT;.CMD;.cmd', platform: 'win32' }), true);
    assert.equal(isCommandOnPath('my-cli', { pathEnv: binDir, pathExtEnv: 'NODOT', platform: 'win32' }), true);
    assert.equal(isCommandOnPath('dir-as-cmd', { pathEnv: binDir, pathExtEnv: '.CMD', platform: 'win32' }), false);
    assert.equal(isCommandOnPath('my-cli', { pathEnv: ';;;', platform: 'win32' }), false);
    assert.equal(isCommandOnPath('bad;cmd', { pathEnv: binDir, platform: 'win32' }), false);

    // normalizeHostLocaleValue
    assert.equal(normalizeHostLocaleValue('ko-KR'), 'ko');
    assert.equal(normalizeHostLocaleValue('en-US'), 'en');
    assert.equal(normalizeHostLocaleValue('ja-JP'), 'ja-JP');
    assert.equal(normalizeHostLocaleValue('invalid locale!'), null);

    // readHostCliMetaFile edge cases
    const metaDir = path.join(tmpDir, 'meta-is-dir');
    fs.mkdirSync(metaDir, { recursive: true });
    assert.equal(readHostCliMetaFile(metaDir).error, 'ERR_HOST_CLI_META_NON_REGULAR_OR_SYMLINK');

    const bigMeta = path.join(tmpDir, 'big-meta.json');
    fs.writeFileSync(bigMeta, ' '.repeat(17000), 'utf8');
    assert.equal(readHostCliMetaFile(bigMeta).error, 'ERR_HOST_CLI_META_TOO_LARGE');

    const arrMeta = path.join(tmpDir, 'arr-meta.json');
    fs.writeFileSync(arrMeta, '[1,2]', 'utf8');
    assert.equal(readHostCliMetaFile(arrMeta).error, 'ERR_HOST_CLI_META_INVALID_ROOT');

    const dirCliMeta = path.join(tmpDir, 'dir-cli-meta.json');
    fs.writeFileSync(dirCliMeta, JSON.stringify({ cliEntryPath: metaDir }), 'utf8');
    assert.equal(readHostCliMetaFile(dirCliMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    const validCliFile = path.join(tmpDir, 'cli.js');
    fs.writeFileSync(validCliFile, 'console.log("hi");', 'utf8');
    const missingNodeMeta = path.join(tmpDir, 'missing-node-meta.json');
    fs.writeFileSync(
      missingNodeMeta,
      JSON.stringify({ cliEntryPath: validCliFile, nodeExecPath: path.join(tmpDir, 'no-node.exe') }),
      'utf8'
    );
    const metaRes = readHostCliMetaFile(missingNodeMeta);
    assert.equal(metaRes.ok, true);
    assert.equal(metaRes.nodeExecPath, null);

    // resolveBuildRemoteCommand & resolveServeRemoteCommand unsafe inputs
    const buildUnsafe = resolveBuildRemoteCommand({
      cliCommandName: 'bad;cmd',
      remoteDistDir: 'bad;dir',
      pathEnv: '',
    });
    assert.equal(buildUnsafe.command, 'addon-host --build-remote');
    const serveRes = resolveServeRemoteCommand({ remoteDistDir: null, pathEnv: '' });
    assert.equal(serveRes.command, 'addon-host --serve-remote');

    // readRemotePreferencesFile edge cases & isAddonEnabledInRemotePreferences
    const bigPrefs = path.join(tmpDir, 'big-prefs.json');
    fs.writeFileSync(bigPrefs, ' '.repeat(70000), 'utf8');
    assert.equal(readRemotePreferencesFile(bigPrefs).error, 'ERR_REMOTE_PREFS_TOO_LARGE');

    const arrPrefs = path.join(tmpDir, 'arr-prefs.json');
    fs.writeFileSync(arrPrefs, '[]', 'utf8');
    assert.equal(readRemotePreferencesFile(arrPrefs).error, 'ERR_REMOTE_PREFS_INVALID_ROOT');

    const mixedPrefs = path.join(tmpDir, 'mixed-prefs.json');
    fs.writeFileSync(
      mixedPrefs,
      JSON.stringify({
        updatedAt: 123,
        addons: {
          'bad id!': { enabled: false },
          'bool-off': false,
          'obj-on': { enabled: true, updatedAt: 99 },
        },
      }),
      'utf8'
    );
    const rp = readRemotePreferencesFile(mixedPrefs);
    assert.equal(rp.ok, true);
    assert.equal(rp.addons['bool-off'].enabled, false);
    assert.equal(rp.addons['obj-on'].updatedAt, null);
    assert.equal(isAddonEnabledInRemotePreferences(null, 'p1'), true);
    assert.equal(isAddonEnabledInRemotePreferences(rp, 'bool-off'), false);

    // writeJsonFileAtomic retry & error cleanup
    const origRename = fs.renameSync;
    try {
      let calls = 0;
      fs.renameSync = (s, d) => {
        calls += 1;
        if (calls === 1) {
          const e = new Error('EBUSY');
          e.code = 'EBUSY';
          throw e;
        }
        return origRename(s, d);
      };
      assert.equal(writeRemotePreferencesFileAtomic(path.join(tmpDir, 'rp-out.json'), { schemaVersion: 1 }).ok, true);

      fs.renameSync = () => {
        const e = new Error('EXDEV_PREF');
        e.code = 'EXDEV';
        throw e;
      };
      const failW = writeHostPreferencesFileAtomic(path.join(tmpDir, 'hp-out.json'), { schemaVersion: 1 });
      assert.equal(failW.ok, false);
      assert.equal(failW.reason, 'ERR_HOST_PREFS_WRITE_FAILED');
      assert.equal(failW.reason.includes('EXDEV_PREF'), false);
    } finally {
      fs.renameSync = origRename;
    }

    // readHostPreferencesFile edge cases
    const badHostPrefs = path.join(tmpDir, 'bad-hp.json');
    fs.writeFileSync(badHostPrefs, JSON.stringify({ hostLocale: 'ko', updatedAt: 42 }), 'utf8');
    const hp = readHostPreferencesFile(badHostPrefs);
    assert.equal(hp.ok, true);
    assert.equal(hp.hostLocale, 'ko');
    assert.equal(hp.updatedAt, null);

    // readRemoteBundleStatus edge cases: missing manifest, empty manifest, unsafe file names, valid lib/meta/ext
    const emptyDist = path.join(tmpDir, 'empty-dist');
    fs.mkdirSync(emptyDist, { recursive: true });
    assert.equal(readRemoteBundleStatus(emptyDist).built, false);

    fs.writeFileSync(path.join(emptyDist, 'build-manifest.json'), JSON.stringify({}), 'utf8');
    assert.equal(readRemoteBundleStatus(emptyDist).built, false);

    const fullDist = path.join(tmpDir, 'full-dist');
    fs.mkdirSync(path.join(fullDist, 'ext'), { recursive: true });
    fs.writeFileSync(path.join(fullDist, 'host.user.js'), '// user', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'host.lib.js'), '// lib', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'host.meta.js'), '// meta', 'utf8');
    fs.writeFileSync(path.join(fullDist, 'ext', 'manifest.json'), JSON.stringify({ manifest_version: 3 }), 'utf8');
    fs.writeFileSync(path.join(fullDist, 'ext', 'cs.js'), '// cs', 'utf8');
    fs.writeFileSync(
      path.join(fullDist, 'build-manifest.json'),
      JSON.stringify({
        buildSha8: '12345678',
        mode: 'modular',
        addons: [null, {}, { pluginId: 'p-a', version: '1.0.0', rendererSha256: 'abc' }],
        files: {
          '../escape.user.js': {},
          'host.lib.js': {},
          'host.meta.js': {},
        },
        extension: {
          dir: 'ext',
          manifestFile: 'ext/manifest.json',
          contentScriptFile: 'ext/cs.js',
        },
      }),
      'utf8'
    );
    const rbStatus = readRemoteBundleStatus(fullDist);
    assert.equal(rbStatus.built, true);
    assert.equal(rbStatus.hasUserscript, false); // '../escape.user.js' rejected by resolveSafeChildPath
    assert.equal(rbStatus.hasHostLib, true);
    assert.equal(rbStatus.hasUserscriptMeta, true);
    assert.equal(rbStatus.hasExtension, true);

    // createHostAdminService: getState offline configBridge vs remote opt-in, configure/rotate, execBuildRemoteCli, write failures
    const diags = [];
    const addonsDir = path.join(tmpDir, 'svc-addons');
    const pluginsDir = path.join(tmpDir, 'svc-plugins');
    fs.mkdirSync(path.join(pluginsDir, 'cb-local'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-remote'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-local', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'cb-remote', 'src'), { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'cb-local', 'src', 'index.js'), 'module.exports = function () {};', 'utf8');
    fs.writeFileSync(path.join(pluginsDir, 'cb-remote', 'src', 'index.js'), 'module.exports = function () {};', 'utf8');

    const rawManifests = [
      {
        source: 'cb-local.json',
        manifest: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'cb-local',
          displayName: 'CB Local',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          isolation: { noTranslate: false, i18nSelfManaged: false },
          configBridge: { scopes: [{ scopeId: 'host:scope1', access: 'ro' }] },
        },
      },
      {
        source: 'cb-remote.json',
        manifest: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'cb-remote',
          displayName: 'CB Remote',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          compatibility: { hostProfiles: ['remote-web'] },
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          isolation: { noTranslate: false, i18nSelfManaged: false },
          configBridge: { scopes: [{ scopeId: 'host:scope1', access: 'ro' }] },
        },
      },
    ];

    const svc = createHostAdminService({
      profile: { remoteProfileId: 'remote-web' },
      addonsDir,
      pluginsRootDir: pluginsDir,
      remotePrefsPath: metaDir, // directory -> causes write failure
      hostPrefsPath: metaDir, // directory -> causes read/write failure
      remoteDistDir: fullDist,
      strictTrustPolicy: false,
      fsPort: createNodeFileSystemPort(),
      cliCommandName: 'my-cli',
      pathEnv: binDir,
      platform: 'win32',
      loadRawManifests: () => rawManifests,
      planDesktopAddons: () => ({}),
      getLifecycleStates: () => null,
      remoteBridgeServer: {
        getStatus: () => ({ enabled: false }),
        configure: async () => ({ ok: false, reason: 'ERR_CFG' }),
        rotateToken: () => ({ ok: false, reason: 'ERR_ROT' }),
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    const st = svc.getState();
    assert.equal(st.ok, true);
    const localItem = st.addons.find((a) => a.pluginId === 'cb-local');
    const remoteItem = st.addons.find((a) => a.pluginId === 'cb-remote');
    assert.equal(localItem.remoteBlockedReason, 'ERR_REMOTE_REQUIRES_LOCAL_CONFIG_BRIDGE');
    assert.equal(remoteItem.remoteEligible, true);

    assert.equal((await svc.configureRemoteBridge({})).reason, 'ERR_CFG');
    assert.equal(svc.rotateRemoteBridgeToken().reason, 'ERR_ROT');
    assert.equal(svc.setRemoteAddonPreference('cb-remote', false).ok, false);
    assert.equal(svc.getHostLocale(), null);
    assert.equal(svc.setHostLocale('ko').ok, false);

    // execBuildRemoteCli via PATH with mocked childProcess.execFile (both ok and err)
    const origExecFile = childProcess.execFile;
    try {
      childProcess.execFile = (_file, _args, _opts, cb) => cb(null, 'built ok', '');
      const rebOk = await svc.rebuildRemoteBundle();
      assert.equal(rebOk.ok, true);

      childProcess.execFile = (_file, _args, _opts, cb) => cb(new Error('CMD_FAIL'), '', 'stderr msg');
      const rebErr = await svc.rebuildRemoteBundle();
      assert.equal(rebErr.ok, false);
      assert.equal(rebErr.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
    } finally {
      childProcess.execFile = origExecFile;
    }

    // rebuildRemoteBundle when runBuildRemote throws enforces Zero-Raw-Echo closed code
    const svcThrow = createHostAdminService({
      runBuildRemote: async () => {
        throw new Error('REBUILD_BOOM');
      },
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    const rebThrow = await svcThrow.rebuildRemoteBundle();
    assert.equal(rebThrow.ok, false);
    assert.equal(rebThrow.reason, 'ERR_BUILD_REMOTE_FAILED');
  } finally {
    rmDirSafe(tmpDir);
  }
}));
