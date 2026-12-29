'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  pruneBackups,
  ANTIGRAVITY_HOST_PROFILE,
  isCommandOnPath,
  createRemoteHostBridge,
  rmSafe,
} = require('./v501-runtime-primordials-and-fs-contracts.helpers');
veridgerKind('CLI');

test('host-admin-service CLI metadata and contained plugin directory validation boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0047', async () => {
  const {
    createHostAdminService,
    readHostCliMetaFile,
  } = require('../../src/runtime/main/host-admin-service');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-cli-bounds-'));
  try {
    // Missing meta path & invalid JSON & missing CLI entry file
    assert.equal(readHostCliMetaFile('').exists, false);

    const badJsonMeta = path.join(tmpDir, 'bad-cli.json');
    fs.writeFileSync(badJsonMeta, '{bad', 'utf8');
    assert.equal(readHostCliMetaFile(badJsonMeta).ok, false);

    const missingEntryMeta = path.join(tmpDir, 'missing-entry-cli.json');
    fs.writeFileSync(
      missingEntryMeta,
      JSON.stringify({
        cliEntryPath: path.join(tmpDir, 'does-not-exist.js'),
        nodeExecPath: path.join(tmpDir, 'no-node.exe'),
        updatedAt: '2026-12-14T00:00:00Z',
      }),
      'utf8'
    );
    assert.equal(readHostCliMetaFile(missingEntryMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    // Valid CLI entry & valid nodeExecPath (both sync readHostCliMetaFile and async getHostAdminState)
    const fakeCli = path.join(tmpDir, 'addon-host.js');
    const fakeNode = path.join(tmpDir, 'node.bin');
    fs.writeFileSync(fakeCli, '// cli\n', 'utf8');
    fs.writeFileSync(fakeNode, 'bin', 'utf8');
    const validMeta = path.join(tmpDir, 'valid-cli.json');
    fs.writeFileSync(
      validMeta,
      JSON.stringify({ cliEntryPath: fakeCli, nodeExecPath: fakeNode, updatedAt: '2026-12-14T00:00:00Z' }),
      'utf8'
    );
    const syncMeta = readHostCliMetaFile(validMeta);
    assert.equal(syncMeta.ok, true);
    assert.equal(syncMeta.cliEntryPath, path.resolve(fakeCli));
    assert.equal(syncMeta.nodeExecPath, path.resolve(fakeNode));

    // Admin service plugin directory confinement + async CLI meta resolution via getState()
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const metaPath of [badJsonMeta, missingEntryMeta, validMeta]) {
      const s = createHostAdminService({
        addonsDir,
        pluginsRootDir: pluginsDir,
        trustPolicyPath,
        hostCliMetaPath: metaPath,
        hostVersion: '5.0.1',
      });
      const st = await s.getStateAsync();
      assert.equal(st.ok, true);
    }
    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      trustPolicyPath,
      hostCliMetaPath: validMeta,
      hostVersion: '5.0.1',
    });
    assert.equal((await svc.approveAddonTrust('../escape')).ok, false);
    assert.equal((await svc.revokeAddonTrust('../escape')).ok, false);
    assert.equal((await svc.setRemoteAddonPreference('../escape', true)).ok, false);
    assert.equal((await svc.approveAddonTrust('missing.plugin')).ok, false);
    assert.equal((await svc.revokeAddonTrust('missing.plugin')).ok, true);
    assert.equal(svc.isPluginPendingTrustApproval('missing.plugin'), false);
  } finally {
    rmSafe(tmpDir);
  }
}));

test('ag-addon CLI hardlink/non-regular refusal, asar-patcher backup/header guards, and remote-host-bridge cache/refresh error isolation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0048', async () => {
  const {
    resolveContainedRelativePath,
    cmdBuildOrPack,
  } = require('../../packages/sdk/bin/ag-addon');
  const {
    writeBackupIndex,
    pruneBackups,
    readAsarArchive,
    verifyOrigBackupStrict,
  } = require('../../src/adapters/electron/asar-patcher');
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-asar-rhb-bounds-'));
  try {
    // 1. ag-addon: resolveContainedRelativePath & cmdBuildOrPack hardlink / non-regular output guards
    const sdkRoot = path.join(tmpDir, 'sdk-addon');
    fs.mkdirSync(path.join(sdkRoot, 'src'), { recursive: true });
    const entrySrc = path.join(sdkRoot, 'src', 'index.js');
    fs.writeFileSync(entrySrc, 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(sdkRoot, 'addon.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.sdk.hl',
        displayName: 'SDK HL',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'src/index.js' },
      }),
      'utf8'
    );
    // Hardlinked input file rejected by resolveContainedRelativePath
    const hlInput = path.join(sdkRoot, 'src', 'linked.js');
    fs.writeFileSync(hlInput, '// linked\n', 'utf8');
    fs.linkSync(hlInput, path.join(tmpDir, 'peer-linked.js'));
    assert.equal(resolveContainedRelativePath(sdkRoot, 'src/linked.js', 'entry').ok, false);
    assert.equal(resolveContainedRelativePath(sdkRoot, 'src', 'entry').ok, false);

    // Output manifest is a directory -> cmdBuildOrPack refuses non-regular overwrite
    const outDirNonReg = path.join(tmpDir, 'out-nonreg');
    fs.mkdirSync(path.join(outDirNonReg, 'addon.json'), { recursive: true });
    assert.equal(cmdBuildOrPack({ dir: sdkRoot, out: outDirNonReg, pack: false }).ok, false);

    // Output manifest is hardlinked -> cmdBuildOrPack refuses hardlinked overwrite
    const outDirHl = path.join(tmpDir, 'out-hl');
    fs.mkdirSync(outDirHl, { recursive: true });
    const outManifestHl = path.join(outDirHl, 'addon.json');
    fs.writeFileSync(outManifestHl, '{}', 'utf8');
    fs.linkSync(outManifestHl, path.join(tmpDir, 'out-manifest-peer.json'));
    assert.equal(cmdBuildOrPack({ dir: sdkRoot, out: outDirHl, pack: false }).ok, false);

    // 2. asar-patcher: writeBackupIndex unsafe dir, readAsarArchive invalid header & bounds, pruneBackups unreadable meta, verifyOrigBackupStrict unreadable meta
    const fileAsDir = path.join(tmpDir, 'backup-not-dir');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    assert.throws(() => writeBackupIndex(fileAsDir, { entries: [] }), /ERR_ASAR_UNSAFE_BACKUP_DIR/);
    assert.throws(() => writeBackupIndex('\\\\unc\\share\\bak', { entries: [] }), /ERR_ASAR_UNSAFE_BACKUP_DIR/);

    const badAsar = path.join(tmpDir, 'bad.asar');
    fs.writeFileSync(badAsar, Buffer.from([1, 2, 3, 4]));
    assert.throws(() => readAsarArchive(badAsar), /ERR_ASAR_INVALID_HEADER/);

    // Valid header envelope pointing out-of-bounds entry offset/size -> ERR_ASAR_INVALID_ENTRY_BOUNDS
    const hdrStr = JSON.stringify({
      files: {
        'package.json': { size: 99999, offset: '0' },
      },
    });
    const hdrBuf = Buffer.from(hdrStr, 'utf8');
    const alignedLen = Math.ceil(hdrBuf.length / 4) * 4;
    const paddedHdr = Buffer.concat([hdrBuf, Buffer.alloc(alignedLen - hdrBuf.length, 0)]);
    const pickleSize = 4 + paddedHdr.length;
    const outer = Buffer.alloc(16 + paddedHdr.length);
    outer.writeUInt32LE(4, 0);
    outer.writeUInt32LE(pickleSize + 4, 4);
    outer.writeUInt32LE(pickleSize, 8);
    outer.writeUInt32LE(hdrBuf.length, 12);
    paddedHdr.copy(outer, 16);
    const oobAsar = path.join(tmpDir, 'oob.asar');
    fs.writeFileSync(oobAsar, outer);
    assert.throws(() => readAsarArchive(oobAsar), /ERR_ASAR_INVALID_ENTRY_BOUNDS/);

    // pruneBackups protects backup whose metadata file is hardlinked (unreadable via bounded no-follow)
    const bakDir = path.join(tmpDir, 'prune-baks');
    fs.mkdirSync(bakDir, { recursive: true });
    for (let i = 0; i < 3; i += 1) {
      const bFile = path.join(bakDir, `app.asar.v1.0.${i}.1234567${i}.orig`);
      fs.writeFileSync(bFile, `orig-${i}`, 'utf8');
      const mFile = `${bFile}.json`;
      fs.writeFileSync(mFile, JSON.stringify({ sha256: String(i).repeat(64) }), 'utf8');
      if (i === 0) {
        fs.linkSync(mFile, path.join(tmpDir, 'meta-hl-peer.json'));
      }
    }
    pruneBackups(bakDir, { keepCount: 1 });
    assert.equal(fs.existsSync(path.join(bakDir, 'app.asar.v1.0.0.12345670.orig')), true);

    // verifyOrigBackupStrict fails cleanly on missing/corrupt backup
    const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
    const strictRes = verifyOrigBackupStrict(badAsar, `${badAsar}.json`, null, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(strictRes.ok, false);

    // 3. remote-host-bridge: throwing storage getItem/setItem & rejecting refreshConfigScope error isolation
    const rhbErrors = [];
    const flakyStorage = {
      getItem() {
        throw new Error('STORAGE_GET_FAIL');
      },
      setItem() {
        throw new Error('STORAGE_SET_FAIL');
      },
      removeItem() {},
    };
    const rhb = createRemoteHostBridge({
      storage: flakyStorage,
      remoteTransport: {
        isConnected: () => true,
        readSettings: async () => ({
          ok: true,
          snapshot: { status: 'ok', revision: 1, data: { a: 1 }, sha256: 'a'.repeat(64) },
        }),
        saveSettings: async () => ({
          ok: true,
          snapshot: { status: 'ok', revision: 2, data: { a: 2 }, sha256: 'b'.repeat(64) },
        }),
        refreshConfigScope: async () => {
          throw new Error('REFRESH_NET_BOOM');
        },
        readConfigScope: async () => null,
      },
      onError(ev) {
        rhbErrors.push(ev);
      },
    });
    rhb.bindSettingsPlugin('demo.rhb', { maxBytes: 4096 });
    const hydRes = await rhb.hydrateSettings('demo.rhb');
    assert.ok(hydRes && hydRes.status === 'ok');
    const saveRes = await rhb.port.saveSettings('demo.rhb', JSON.stringify({ a: 2 }));
    assert.equal(saveRes.ok, true);
    const refRes = await rhb.port.refreshConfigScope('demo.rhb', 'cfg:rw');
    assert.equal(refRes.ok, false);
    const readNullRes = await rhb.port.readConfigScope('demo.rhb', 'cfg:ro');
    assert.equal(readNullRes, null);
    assert.ok(rhb.getErrors().length >= 2);
  } finally {
    rmSafe(tmpDir);
  }
}));

test('host-admin-service: PATH cmd shim resolution, CLI metadata validation, and async state containment boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0049', async () => {
  const {
    isCommandOnPath,
    readHostCliMetaFile,
    resolveBuildRemoteCommand,
    resolveServeRemoteCommand,
    createHostAdminService,
  } = require('../../src/runtime/main/host-admin-service');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-admin-shim-'));
  try {
    const binDir = path.join(tmpDir, 'bin');
    const libDir = path.join(tmpDir, 'lib');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(libDir, { recursive: true });

    const realJs = path.join(libDir, 'cli.js');
    fs.writeFileSync(realJs, '// cli\n', 'utf8');
    const goodCmd = path.join(binDir, 'demo-cli.cmd');
    fs.writeFileSync(goodCmd, '@ECHO off\r\n"%_prog%"  "%dp0%/../lib/cli.js" %*\r\n', 'utf8');
    const localJs = path.join(binDir, 'cli.js');
    fs.writeFileSync(localJs, '// local cli\n', 'utf8');
    const inDirCmd = path.join(binDir, 'local-cli.cmd');
    fs.writeFileSync(inDirCmd, '@ECHO off\r\n"%_prog%"  "%dp0%\\cli.js" %*\r\n', 'utf8');
    const badCmd = path.join(binDir, 'broken-cli.cmd');
    fs.writeFileSync(badCmd, '@ECHO off\r\n"%_prog%"  "%dp0%/../lib/missing.js" %*\r\n', 'utf8');

    assert.equal(isCommandOnPath('demo-cli', { pathEnv: binDir, pathExtEnv: '.CMD;.EXE' }), true);
    assert.equal(isCommandOnPath('bad;cmd', { pathEnv: binDir, pathExtEnv: '.CMD' }), false);

    const resolvedEscape = resolveBuildRemoteCommand({
      cliCommandName: 'demo-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(resolvedEscape.runnable, false);
    const resolvedGood = resolveBuildRemoteCommand({
      cliCommandName: 'local-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(resolvedGood.runnable, true);
    assert.equal(resolvedGood.cliEntryPath, path.resolve(localJs));

    const resolvedBroken = resolveServeRemoteCommand({
      cliCommandName: 'broken-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
    });
    assert.equal(resolvedBroken.runnable, false);
    assert.equal(resolvedBroken.cliMetaError, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');

    // readHostCliMetaFile error & valid branches
    const arrMeta = path.join(tmpDir, 'arr-meta.json');
    fs.writeFileSync(arrMeta, '[1,2,3]', 'utf8');
    assert.equal(readHostCliMetaFile(arrMeta).error, 'ERR_HOST_CLI_META_INVALID_ROOT');

    const badPathMeta = path.join(tmpDir, 'bad-path-meta.json');
    fs.writeFileSync(badPathMeta, JSON.stringify({ cliEntryPath: 'relative/path.js' }), 'utf8');
    assert.equal(readHostCliMetaFile(badPathMeta).error, 'ERR_HOST_CLI_ENTRY_INVALID');

    const missingCliMeta = path.join(tmpDir, 'missing-cli-meta.json');
    fs.writeFileSync(missingCliMeta, JSON.stringify({ cliEntryPath: path.join(tmpDir, 'no-such.js') }), 'utf8');
    assert.equal(readHostCliMetaFile(missingCliMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    const bigMeta = path.join(tmpDir, 'big-meta.json');
    fs.writeFileSync(bigMeta, 'x'.repeat(20 * 1024), 'utf8');
    assert.equal(readHostCliMetaFile(bigMeta).error, 'ERR_HOST_CLI_META_TOO_LARGE');

    const goodMeta = path.join(tmpDir, 'good-meta.json');
    fs.writeFileSync(goodMeta, JSON.stringify({ cliEntryPath: realJs, nodeExecPath: process.execPath }), 'utf8');
    const parsedGood = readHostCliMetaFile(goodMeta);
    assert.equal(parsedGood.ok, true);
    assert.equal(parsedGood.cliEntryPath, path.resolve(realJs));

    // createHostAdminService.getStateAsync exercises async CLI meta & plugin dir containment paths
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const admin = createHostAdminService({
      addonsDir: tmpDir,
      pluginsRootDir: pluginsDir,
      hostCliMetaPath: goodMeta,
      remoteDistDir: path.join(tmpDir, 'dist-remote'),
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      loadRawManifests: () => [],
      planDesktopAddons: () => ({ ok: true, approved: [], pendingApproval: [], blocked: [], desktopAddons: [] }),
    });
    const asyncState = await admin.getStateAsync();
    assert.equal(typeof asyncState, 'object');
    assert.ok(asyncState.remoteBundle);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
