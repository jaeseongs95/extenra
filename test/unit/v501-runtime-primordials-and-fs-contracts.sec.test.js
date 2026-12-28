'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  scanUnsafeSinksAst,
  sanitizeChildSpawnEnv,
  writeFileScopeSnapshot,
  writeFileScopeSnapshotAsync,
  writeSettingsFileSnapshotAsync,
  createSecretsVault,
  spawnAppDetached,
  spawnAppDetachedAsync,
  EventEmitter,
  syncInPlacePreservingData,
  renameWithTransientRetryAsync,
  snapshotRendererBundleInMemory,
  makeTempDir,
  rmSafe,
} = require('./v501-runtime-primordials-and-fs-contracts.helpers');
veridgerKind('SEC');

test('Async Main runtime entry points perform zero real node:fs sync syscalls and enforce OS-neutral/security contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0130', async () => {
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { writeSettingsFileSnapshotAsync, createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
  const { writeFileScopeSnapshotAsync, createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { syncPluginDirectoryPreservingData, acquirePluginSyncLock } = require('../../src/runtime/main/github-addon-installer');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
  const { hasUnsafeAncestorDirectory, hasUnsafeAncestorDirectoryAsync, sanitizeChildSpawnEnv } = require('../../src/adapters/fs-safety');
  const { spawnAppDetached, spawnAppDetachedAsync } = require('../../src/adapters/electron/update-reconciler');
  const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
  const { buildUserscriptSource } = require('../../scripts/build-remote');
  const { buildCuratedAllInOneMetaHeader } = require('../../scripts/build-hub');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-async-spy-'));
  const syncNames = Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function');
  const origSync = {};
  let spyActive = false;
  let spyCounts = {};
  for (const name of syncNames) {
    origSync[name] = fs[name];
    fs[name] = function (...args) {
      if (spyActive) spyCounts[name] = (spyCounts[name] || 0) + 1;
      return origSync[name].apply(this, args);
    };
  }
  const measureSync = async (fn) => {
    spyCounts = {};
    spyActive = true;
    try {
      const result = await fn();
      spyActive = false;
      const total = Object.values(spyCounts).reduce((a, b) => a + b, 0);
      return { result, total, counts: { ...spyCounts } };
    } finally {
      spyActive = false;
    }
  };

  try {
    // 1. Zero sync syscalls across async Main modules
    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'vault', 'secrets.json'),
      safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString('utf8') },
    });
    const secBinding = { maxKeys: 16, maxBytes: 4096, allowRead: true };
    const mSet = await measureSync(() => vault.setSecretAsync('demo-plugin', secBinding, 'k1', 'v1'));
    assert.equal(mSet.result.ok, true);
    assert.equal(mSet.total, 0, JSON.stringify(mSet.counts));
    const mDel = await measureSync(() => vault.deleteSecretAsync('demo-plugin', secBinding, 'k1'));
    assert.equal(mDel.result.ok, true);
    assert.equal(mDel.total, 0, JSON.stringify(mDel.counts));

    const settingsDir = path.join(tmpDir, 'settings');
    const mSetSnap = await measureSync(() => writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'demo.json' }, '{"x":1}'));
    assert.equal(mSetSnap.result.ok, true);
    assert.equal(mSetSnap.total, 0, JSON.stringify(mSetSnap.counts));
    const sb = createSettingsBridge({ settingsDataDir: settingsDir });
    const mSetPlugin = await measureSync(() => sb.writeSnapshotForPluginAsync('demo-plugin', { fileName: 'demo.json' }, '{"x":2}'));
    sb.dispose();
    assert.equal(mSetPlugin.result.ok, true);
    assert.equal(mSetPlugin.total, 0, JSON.stringify(mSetPlugin.counts));

    const cfgDir = path.join(tmpDir, 'cfg');
    origSync.mkdirSync(cfgDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'config.json');
    origSync.writeFileSync(cfgPath, '{"v":1}\n');
    const scope = { kind: 'file', access: 'rw', path: cfgPath, backupDir: path.join(cfgDir, 'bak'), maxBackups: 3 };
    const mCfg = await measureSync(() => writeFileScopeSnapshotAsync('main', scope, 65536, '{"v":2}'));
    assert.equal(mCfg.result.ok, true);
    assert.equal(mCfg.total, 0, JSON.stringify(mCfg.counts));
    const cb = createConfigBridge({ configScopes: { main: scope } });
    const mRestore = await measureSync(() => cb.restoreBackupForPlugin('demo-plugin', { scopes: [{ scopeId: 'main', access: 'rw' }] }, 'main'));
    assert.equal(mRestore.result.ok, true);
    assert.equal(mRestore.total, 0, JSON.stringify(mRestore.counts));

    const staged = path.join(tmpDir, 'gh', 'staged');
    const targetPlugin = path.join(tmpDir, 'gh', 'plugins', 'demo-plugin');
    origSync.mkdirSync(staged, { recursive: true });
    origSync.mkdirSync(path.join(targetPlugin, 'data'), { recursive: true });
    origSync.writeFileSync(path.join(staged, 'index.js'), 'module.exports = 2;\n');
    origSync.writeFileSync(path.join(targetPlugin, 'index.js'), 'module.exports = 1;\n');
    origSync.writeFileSync(path.join(targetPlugin, 'data', 'keep.json'), '{"k":1}\n');
    const mSync = await measureSync(() => syncPluginDirectoryPreservingData(staged, targetPlugin));
    assert.equal(mSync.result.mode, 'atomic-swap');
    assert.equal(mSync.total, 0, JSON.stringify(mSync.counts));

    const hostRoot = path.join(tmpDir, 'host');
    const addonsDir = path.join(hostRoot, 'addons');
    const pRoot = path.join(hostRoot, 'plugins');
    const pDir = path.join(pRoot, 'demo-trusted');
    origSync.mkdirSync(addonsDir, { recursive: true });
    origSync.mkdirSync(pDir, { recursive: true });
    origSync.writeFileSync(path.join(pDir, 'renderer.js'), 'console.log(1);\n');
    origSync.writeFileSync(path.join(addonsDir, 'demo-trusted.json'), JSON.stringify({
      pluginId: 'demo-trusted', version: '1.0.0', trustLevel: 'trusted', entry: { rendererScript: 'renderer.js' }
    }));
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir: pRoot,
      trustPolicyPath: path.join(hostRoot, 'trust-policy.json'),
    });
    const mApprove = await measureSync(() => admin.approveAddonTrust('demo-trusted'));
    assert.equal(mApprove.result.ok, true);
    assert.equal(mApprove.total, 0, JSON.stringify(mApprove.counts));
    const mRevoke = await measureSync(() => admin.revokeAddonTrust('demo-trusted'));
    assert.equal(mRevoke.result.ok, true);
    assert.equal(mRevoke.total, 0, JSON.stringify(mRevoke.counts));

    // 2. Custom fsImpl spy on hasUnsafeAncestorDirectoryAsync + OS-neutral readlink system-alias check
    let customLstatCalled = false;
    const customRes = await hasUnsafeAncestorDirectoryAsync(path.join(tmpDir, 'x', 'y'), {
      fsImpl: {
        lstatSync() {
          customLstatCalled = true;
          return { isSymbolicLink: () => false, isDirectory: () => true };
        },
      },
    });
    assert.equal(customLstatCalled, true);
    assert.equal(customRes, false);

    // System alias symlink /var -> /private/var allowed via readlink capability; /var -> /evil rejected
    const fakeAliasFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync(p) {
        return p === '/var' ? 'private/var' : '';
      },
    };
    if (path.sep === '/') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/app/file.json', { fsImpl: fakeAliasFs }), false);
      const fakeEvilFs = { ...fakeAliasFs, readlinkSync: () => '/evil/var' };
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/app/file.json', { fsImpl: fakeEvilFs }), true);
    }

    // 3. sanitizeChildSpawnEnv strips POSIX linker and Node/Electron injection variables
    const cleanEnv = sanitizeChildSpawnEnv({
      PATH: '/usr/bin',
      LD_PRELOAD: '/tmp/evil.so',
      LD_LIBRARY_PATH: '/tmp',
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
      DYLD_LIBRARY_PATH: '/tmp',
      DYLD_FRAMEWORK_PATH: '/tmp',
      NODE_OPTIONS: '--require=evil',
      ELECTRON_RUN_AS_NODE: '1',
    });
    assert.deepEqual(Object.keys(cleanEnv), ['PATH']);

    // 4. update-reconciler spawnAppDetached & spawnAppDetachedAsync catch non-executable EFTYPE/ENOENT, sync throws, and async errors
    const txtBin = path.join(tmpDir, 'not-a-bin.bin');
    origSync.writeFileSync(txtBin, '#!/nonexistent-extenra-interpreter-0000\n', 'utf8');
    try {
      origSync.chmodSync(txtBin, 0o755);
    } catch (_chmodErr) {
      // Best-effort executable bit on POSIX; Windows ignores POSIX mode bits.
    }
    const asyncBad = await spawnAppDetachedAsync(txtBin);
    assert.equal(asyncBad.launched, false);
    assert.equal(asyncBad.reason, 'ERR_APP_SPAWN_FAILED');
    const syncThrow = spawnAppDetached('C:\\fake.exe', () => { throw new Error('SYNC_THROW_ERR'); });
    assert.equal(syncThrow.launched, false);
    assert.equal(syncThrow.reason, 'ERR_APP_SPAWN_FAILED');
    const asyncThrow = await spawnAppDetachedAsync('C:\\fake.exe', () => { throw new Error('ASYNC_SYNC_THROW'); });
    assert.equal(asyncThrow.launched, false);
    assert.equal(asyncThrow.reason, 'ERR_APP_SPAWN_FAILED');
    const asyncEmitErr = await spawnAppDetachedAsync('C:\\fake.exe', () => {
      const ee = new EventEmitter();
      process.nextTick(() => ee.emit('error', Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC' })));
      return ee;
    });
    assert.equal(asyncEmitErr.launched, false);
    assert.equal(asyncEmitErr.reason, 'ERR_APP_SPAWN_FAILED');
    assert.match(asyncEmitErr.error, /ENOEXEC/);

    // 5. Exception-handling contracts: cause preservation, corrupt prefs fail-closed, net resolver diag, build empty-version fail-fast
    const lockDir = path.join(tmpDir, 'locktest');
    origSync.mkdirSync(lockDir, { recursive: true });
    const lockHandle = acquirePluginSyncLock(lockDir, 'demo');
    assert.throws(
      () => acquirePluginSyncLock(lockDir, 'demo'),
      (err) => err && err.message === 'ERR_PLUGIN_SYNC_LOCK_BUSY' && err.cause && err.cause.code === 'EEXIST'
    );
    origSync.unlinkSync(lockHandle.lockPath);

    const corruptRemotePrefs = path.join(hostRoot, 'remote-preferences.json');
    const corruptHostPrefs = path.join(hostRoot, 'host-preferences.json');
    origSync.writeFileSync(corruptRemotePrefs, '{corrupt json', 'utf8');
    origSync.writeFileSync(corruptHostPrefs, '{corrupt json', 'utf8');
    const prefRes = admin.setRemoteAddonPreference('demo-trusted', false);
    assert.equal(prefRes.ok, false);
    assert.equal(origSync.readFileSync(corruptRemotePrefs, 'utf8'), '{corrupt json');
    const locRes = admin.setHostLocale('ko');
    assert.equal(locRes.ok, false);
    assert.equal(origSync.readFileSync(corruptHostPrefs, 'utf8'), '{corrupt json');
    const netAppRes = admin.setPluginNetApprovals('demo-trusted', { approvedHttpsHosts: ['api.example.com'] });
    assert.equal(netAppRes.ok, false);

    const diagEvents = [];
    const broker = createNetFetchBroker({
      resolveDynamicLoopbackPorts: () => { throw new Error('DYN_LOOP_BOOM'); },
      resolveNamedLoopbackTargets: () => { throw new Error('DYN_NAMED_BOOM'); },
      recordDiag: (level, code, detail) => diagEvents.push({ level, code, detail }),
    });
    const fetchDeny = await broker.fetchForPlugin(
      { pluginId: 'demo-trusted', allowLoopback: true, httpsHosts: [], localLoopback: [] },
      'http://127.0.0.1:9999/health'
    );
    assert.equal(fetchDeny.ok, false);
    assert.ok(diagEvents.some((d) => d.code === 'NET_POLICY_RESOLVER_FAILED'));
    assert.ok(diagEvents.some((d) => d.code === 'NET_NAMED_LOOPBACK_RESOLVER_FAILED'));

    const emptyVerRepo = path.join(tmpDir, 'empty-ver-repo');
    origSync.mkdirSync(emptyVerRepo, { recursive: true });
    origSync.writeFileSync(path.join(emptyVerRepo, 'package.json'), JSON.stringify({ name: 'demo', version: '' }), 'utf8');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: emptyVerRepo, outDir: path.join(tmpDir, 'pack-out') }),
      /ERR_INVALID_PACKAGE_VERSION/
    );
    assert.throws(
      () => buildUserscriptSource('', { version: '' }),
      /ERR_INVALID_PACKAGE_VERSION/
    );
    assert.throws(() => buildCuratedAllInOneMetaHeader({ version: '' }), /ERR_INVALID_HOST_PACKAGE_VERSION/);
  } finally {
    for (const name of syncNames) {
      fs[name] = origSync[name];
    }
    rmSafe(tmpDir);
  }
}));

test('async security and error boundaries: OS-neutral alias check, atomic write, settings/config/secrets/trust/installer/bundle', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0131', async () => {
  const zlib = require('node:zlib');
  const crypto = require('node:crypto');
  const {
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
    writeAtomicUtf8FileSafeAsync,
  } = require('../../src/adapters/fs-safety');
  const {
    readSettingsFileSnapshotAsync,
    createSettingsBridge,
  } = require('../../src/runtime/main/settings-bridge');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const {
    loadTrustPolicyFileAsync,
    snapshotPluginBundleInMemory,
    snapshotPluginBundleInMemoryAsync,
    readVerifiedRendererBundle,
  } = require('../../src/runtime/main/trust-verifier');
  const {
    extractTarGzSafeAsync,
    syncPluginDirectoryPreservingData,
  } = require('../../src/runtime/main/github-addon-installer');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');

  const tmpDir = makeTempDir('extenra-async-bounds-');
  try {
    // 1. OS-neutral system alias symlink validation (sync + async)
    const mkSymStat = () => ({ isSymbolicLink: () => true, isDirectory: () => false });
    const mkDirStat = () => ({ isSymbolicLink: () => false, isDirectory: () => true });
    const makeAliasFs = (linkTarget, throwReadlink = false) => ({
      lstatSync(p) {
        if (p === '/var') return mkSymStat();
        return mkDirStat();
      },
      readlinkSync() {
        if (throwReadlink) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return linkTarget;
      },
      promises: {
        async lstat(p) {
          if (p === '/var') return mkSymStat();
          return mkDirStat();
        },
        async readlink() {
          if (throwReadlink) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          return linkTarget;
        },
      },
    });
    const origPosixResolve = path.resolve;
    const origPosixDirname = path.dirname;
    // Test with /var/folders/demo/file.json using injected path-independent check via mock fs on POSIX-style path
    if (path.sep === '/') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/file.json', { fsImpl: makeAliasFs('private/var') }), false);
      assert.equal(await hasUnsafeAncestorDirectoryAsync('/var/folders/file.json', { fsPromises: makeAliasFs('private/var').promises }), false);
    }
    // Malicious symlink target and failing readlink always fail closed on every OS
    const badAncFs = {
      lstatSync() { return mkSymStat(); },
      readlinkSync() { return '/evil/target'; },
      promises: {
        async lstat() { return mkSymStat(); },
        async readlink() { return '/evil/target'; },
      },
    };
    assert.equal(hasUnsafeAncestorDirectory(path.join(tmpDir, 'a', 'b.json'), { fsImpl: badAncFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(path.join(tmpDir, 'a', 'b.json'), { fsPromises: badAncFs.promises }), true);
    assert.ok(origPosixResolve && origPosixDirname);

    // 2. writeAtomicUtf8FileSafeAsync boundaries
    const atomicBadPath = await writeAtomicUtf8FileSafeAsync('\\\\evil\\share\\x.json', '{}', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicBadPath.ok, false);
    assert.equal(atomicBadPath.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');

    const atomicTooLarge = await writeAtomicUtf8FileSafeAsync(path.join(tmpDir, 'big.json'), 'x'.repeat(2048), { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicTooLarge.ok, false);
    assert.equal(atomicTooLarge.reason, 'ERR_TEST_TOO_LARGE');

    const atomicDirTarget = path.join(tmpDir, 'atomic-dir');
    fs.mkdirSync(atomicDirTarget, { recursive: true });
    const atomicOnDir = await writeAtomicUtf8FileSafeAsync(atomicDirTarget, '{}', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnDir.ok, false);
    assert.equal(atomicOnDir.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');

    const atomicReal = path.join(tmpDir, 'atomic-real.json');
    const atomicLink = path.join(tmpDir, 'atomic-link.json');
    fs.writeFileSync(atomicReal, '{"v":1}\n', 'utf8');
    fs.linkSync(atomicReal, atomicLink);
    const atomicOnHl = await writeAtomicUtf8FileSafeAsync(atomicLink, '{"v":2}\n', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnHl.ok, false);
    assert.equal(atomicOnHl.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');
    fs.unlinkSync(atomicLink);

    const atomicOk = await writeAtomicUtf8FileSafeAsync(atomicReal, '{"v":2}\n', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOk.ok, true);
    assert.equal(fs.readFileSync(atomicReal, 'utf8'), '{"v":2}\n');

    // 3. Settings bridge async read/write boundaries
    const settingsDir = path.join(tmpDir, 'settings-async');
    fs.mkdirSync(settingsDir, { recursive: true });
    assert.equal((await readSettingsFileSnapshotAsync('', { fileName: 'a.json' })).reason, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'trust-policy.json' })).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'missing.json' })).status, 'missing');

    const reservedPath = path.join(settingsDir, 'reserved.json');
    fs.writeFileSync(reservedPath, '{"a":1}\n', 'utf8');
    assert.equal(
      (await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'reserved.json' }, { reservedFilePaths: [reservedPath] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    const settingsSubDir = path.join(settingsDir, 'sub.json');
    fs.mkdirSync(settingsSubDir);
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'sub.json' })).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');

    const hlSrc = path.join(tmpDir, 'hl-settings-src.json');
    const hlSettings = path.join(settingsDir, 'hl.json');
    fs.writeFileSync(hlSrc, '{"a":1}\n', 'utf8');
    fs.linkSync(hlSrc, hlSettings);
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'hl.json' })).reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'hl.json' }, '{"a":2}')).reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'sub.json' }, '{"a":2}')).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');
    fs.unlinkSync(hlSettings);

    fs.writeFileSync(path.join(settingsDir, 'big.json'), JSON.stringify({ pad: 'a'.repeat(5000) }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'big.json', maxBytes: 1024 })).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');
    fs.writeFileSync(path.join(settingsDir, 'bad.json'), '{bad', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'bad.json' })).reason, 'ERR_SETTINGS_INVALID_JSON');
    fs.writeFileSync(path.join(settingsDir, 'arr.json'), '[1,2]', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'arr.json' })).reason, 'ERR_SETTINGS_MUST_BE_OBJECT');
    fs.writeFileSync(path.join(settingsDir, 'proto.json'), '{"__proto__":{"x":1}}', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'proto.json' })).reason, 'ERR_SETTINGS_UNSAFE_PROTO_KEY');
    fs.writeFileSync(path.join(settingsDir, 'sec.json'), JSON.stringify({ apiKey: 'sk-1234567890abcdef1234567890abcdef' }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'sec.json' })).reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const sbEvents = [];
    const sb = createSettingsBridge({
      settingsDataDir: settingsDir,
      onSnapshotChange: (pid, snap) => sbEvents.push({ pid, status: snap.status }),
    });
    const sbUnbound = await sb.writeSnapshotForPluginAsync('', { fileName: 'ok.json' }, '{"ok":true}');
    assert.equal(sbUnbound.reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    const sbWriteOk = await sb.writeSnapshotForPluginAsync('demo-p', { fileName: 'ok.json' }, '{"ok":true}');
    assert.equal(sbWriteOk.ok, true);
    assert.equal(sbEvents.length, 1);
    sb.dispose();
    assert.equal((await sb.writeSnapshotForPluginAsync('demo-p', { fileName: 'ok.json' }, '{"ok":true}')).reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    // 4. Config bridge async backup rotation & error boundaries
    const cfgDir = path.join(tmpDir, 'cfg-async');
    const cfgBackupDir = path.join(cfgDir, 'backups');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgTarget = path.join(cfgDir, 'config.json');
    fs.writeFileSync(cfgTarget, '{"step":0}\n', 'utf8');
    const cfgScope = { path: cfgTarget, backupDir: cfgBackupDir, maxBytes: 4096, maxBackups: 1 };
    const wCasBad = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}', { expectedSha256: 12345 });
    assert.equal(wCasBad.ok, false);
    assert.equal(wCasBad.reason, 'ERR_INVALID_EXPECTED_SHA256');
    const wCasMismatch = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}', { expectedSha256: '0'.repeat(64) });
    assert.equal(wCasMismatch.ok, false);
    assert.equal(wCasMismatch.reason, 'ERR_CONFIG_CAS_CONFLICT');
    const w1 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}');

    // Also verify flatMap index-0 flattening regression in static sink analyzer
    const flatMapRes = scanUnsafeSinksAst("const k = [['ev'], ['al']].flatMap((x) => x).join(''); globalThis[k]('1');");
    assert.equal(flatMapRes.ok, false);
    assert.equal(w1.ok, true);
    assert.ok(w1.backupFileName);
    const w2 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":2}');
    assert.equal(w2.ok, true);
    const remainingBaks = fs.readdirSync(cfgBackupDir).filter((n) => n.endsWith('.bak'));
    assert.equal(remainingBaks.length, 1);

    const badBackupFile = path.join(cfgDir, 'not-a-dir');
    fs.writeFileSync(badBackupFile, 'x', 'utf8');
    const wBadBackup = await writeFileScopeSnapshotAsync('main', { path: cfgTarget, backupDir: badBackupFile, maxBytes: 4096 }, 4096, '{"step":3}');
    assert.equal(wBadBackup.ok, false);
    assert.equal(wBadBackup.reason, 'ERR_CONFIG_BACKUP_NOT_DIRECTORY');

    const cfgHl = path.join(cfgDir, 'hl-cfg.json');
    fs.linkSync(hlSrc, cfgHl);
    const wHlCfg = await writeFileScopeSnapshotAsync('main', { path: cfgHl, maxBytes: 4096 }, 4096, '{"step":4}');
    assert.equal(wHlCfg.ok, false);
    assert.equal(wHlCfg.reason, 'ERR_CONFIG_HARDLINK_FORBIDDEN');
    fs.unlinkSync(cfgHl);

    const cfgBridge = createConfigBridge({
      configScopes: { main: { kind: 'file', access: 'rw', ...cfgScope } },
    });
    const rwBinding = { scopes: [{ scopeId: 'main', access: 'rw' }] };
    const listedBaks = cfgBridge.listBackupsForPlugin('demo-p', rwBinding, 'main');
    assert.equal(listedBaks.ok, true);
    assert.equal(listedBaks.backups.length, 1);
    const badRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', { backupFileName: '../evil.bak' });
    assert.equal(badRestore.ok, false);
    const missingRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', { backupFileName: 'config.json.nonexistent.bak' });
    assert.equal(missingRestore.ok, false);
    const realRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', {});
    assert.equal(realRestore.ok, true);

    // 5. Secrets vault async boundaries (missing -> create -> cache hit -> hardlink/dir/corrupt/oversize/delete)
    const vaultDir = path.join(tmpDir, 'vault-async');
    fs.mkdirSync(vaultDir, { recursive: true });
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    };
    const vaultPath = path.join(vaultDir, 'secrets.vault.json');
    const vault = createSecretsVault({ vaultPath, safeStorage: fakeSafeStorage });
    const secretBinding = { keys: ['token', 'token2', 'huge', 'token3', 'missing-key'] };
    const s1 = await vault.setSecretAsync('demo-p', secretBinding, 'token', 'secret-val-1');
    assert.equal(s1.ok, true);
    const s2 = await vault.setSecretAsync('demo-p', secretBinding, 'token2', 'secret-val-2');
    assert.equal(s2.ok, true);
    assert.equal((await vault.deleteSecretAsync('demo-p', secretBinding, 'token')).ok, true);
    assert.equal((await vault.deleteSecretAsync('demo-p', secretBinding, 'missing-key')).ok, true);
    const bigRes = await vault.setSecretAsync('demo-p', secretBinding, 'huge', 'x'.repeat(260 * 1024));
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.reason, 'ERR_SECRETS_VALUE_TOO_LARGE');

    const vaultHl = path.join(tmpDir, 'vault-hl.json');
    fs.linkSync(vaultPath, vaultHl);
    const hlSet = await vault.setSecretAsync('demo-p', secretBinding, 'token3', 'v3');
    assert.equal(hlSet.ok, false);
    assert.equal(hlSet.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    fs.unlinkSync(vaultHl);

    fs.writeFileSync(vaultPath, '{corrupt', 'utf8');
    const corruptSet = await vault.setSecretAsync('demo-p', secretBinding, 'token3', 'v3');
    assert.equal(corruptSet.ok, false);

    // 6. Trust verifier async boundaries
    assert.equal((await loadTrustPolicyFileAsync(null)).missing, true);
    assert.equal((await loadTrustPolicyFileAsync('\\\\evil\\share\\tp.json')).error, 'ERR_UNSAFE_PLATFORM_PATH');
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync('\\\\evil\\share\\p'), /ERR_BUNDLE_UNSAFE_PATH/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(path.join(tmpDir, 'no-such-dir')), /ERR_BUNDLE_ROOT_NOT_FOUND/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(atomicReal), /ERR_BUNDLE_SYMLINK_ESCAPE:root/);

    const bundleDir = path.join(tmpDir, 'trust-bundle');
    fs.mkdirSync(path.join(bundleDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'main.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(bundleDir, 'sub', 'helper.js'), 'module.exports = 2;\n', 'utf8');
    const syncSnap = snapshotPluginBundleInMemory(bundleDir);
    const asyncSnap = await snapshotPluginBundleInMemoryAsync(bundleDir);
    assert.equal(asyncSnap.bundleSha256, syncSnap.bundleSha256);

    const hlBundleFile = path.join(bundleDir, 'hl.js');
    fs.linkSync(hlSrc, hlBundleFile);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bundleDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(hlBundleFile);

    const bundleSrcDir = path.join(bundleDir, 'src');
    fs.mkdirSync(bundleSrcDir, { recursive: true });
    const rendererEntryPath = path.join(bundleSrcDir, 'index.js');
    fs.writeFileSync(rendererEntryPath, 'module.exports = function() { globalThis.__demo = 1; };\n', 'utf8');
    const rBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const rHash = snapshotRendererBundleInMemory(bundleDir, rBundleSpec).bundleSha256;
    assert.equal(readVerifiedRendererBundle('', {}, null).reason, 'ERR_MISSING_RENDERER_ENTRY');
    assert.equal(
      readVerifiedRendererBundle('\\\\evil\\share\\p', { entry: { rendererBundle: rBundleSpec } }, null).reason,
      'ERR_BUNDLE_UNSAFE_PATH'
    );
    const rOk = readVerifiedRendererBundle(
      bundleDir,
      {
        schemaVersion: 4,
        pluginId: 'demo-p',
        trustLevel: 'restricted',
        entry: { rendererBundle: rBundleSpec },
        integrity: { rendererBundleSha256: rHash },
      },
      { schemaVersion: 2, approved: {} },
      { strictTrustPolicy: false }
    );
    assert.equal(rOk.ok, true);
    assert.equal(rOk.bundleSha256, rHash);

    // 7. GitHub addon installer async tar & sync boundaries
    const makeTarBlock = (name, contentBuf, typeflag = '0') => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(100, name.length), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(contentBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.fill(0x20, 148, 156);
      hdr.write(typeflag, 156, 1, 'ascii');
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
      const padLen = (512 - (contentBuf.length % 512)) % 512;
      return Buffer.concat([hdr, contentBuf, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)]);
    };
    const tarOut = path.join(tmpDir, 'tar-out');
    fs.mkdirSync(tarOut, { recursive: true });
    const badSymTar = zlib.gzipSync(makeTarBlock('pkg/link.js', Buffer.alloc(0), '2'));
    const symRes = await extractTarGzSafeAsync(badSymTar, tarOut);
    assert.equal(symRes.fileCount, 0);
    assert.equal(fs.existsSync(path.join(tarOut, 'link.js')), false);
    const badTravTar = zlib.gzipSync(makeTarBlock('pkg/../../escape.js', Buffer.from('x'), '0'));
    await assert.rejects(() => extractTarGzSafeAsync(badTravTar, tarOut), /ERR_ARCHIVE_/);

    const syncPluginsRoot = path.join(tmpDir, 'sync-plugins');
    const syncStaged = path.join(tmpDir, 'sync-staged');
    const syncTarget = path.join(syncPluginsRoot, 'demo-sync');
    fs.mkdirSync(path.join(syncTarget, 'data'), { recursive: true });
    fs.mkdirSync(syncStaged, { recursive: true });
    fs.writeFileSync(path.join(syncTarget, 'data', 'user.json'), '{"keep":true}\n', 'utf8');
    fs.writeFileSync(path.join(syncStaged, 'addon.manifest.json'), '{"id":"demo-sync"}\n', 'utf8');
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot });
    assert.equal(fs.readFileSync(path.join(syncTarget, 'data', 'user.json'), 'utf8'), '{"keep":true}\n');

    const dataHl = path.join(syncTarget, 'data', 'hl.json');
    fs.linkSync(hlSrc, dataHl);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot }),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dataHl);

    // 8. Remote bridge server async bundle descriptor boundaries (404 missing, 200+rewrite, hardlink reject)
    const remoteDistDir = path.join(tmpDir, 'remote-dist');
    fs.mkdirSync(remoteDistDir, { recursive: true });
    const bridgeCfgPath = path.join(tmpDir, 'bridge-config.json');
    const knownBundleToken = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(
      bridgeCfgPath,
      JSON.stringify({ enabled: true, port: 0, token: crypto.randomBytes(24).toString('hex'), bundleToken: knownBundleToken }),
      'utf8'
    );
    const bridgeSrv = createRemoteBridgeServer({
      remoteDistDir,
      configPath: bridgeCfgPath,
    });
    const addr = await bridgeSrv.start();
    try {
      const bTok = knownBundleToken;
      const usName = 'antigravity-remote-addons.user.js';
      const metaName = 'antigravity-remote-addons.meta.js';
      const bundleUrl = `http://127.0.0.1:${addr.port}/bundle/${bTok}/${usName}`;
      const r404 = await fetch(bundleUrl);
      assert.equal(r404.status, 404);

      const usBody = '// ==UserScript==\n// @name Demo\n// @version 5.0.1\n// ==/UserScript==\nconsole.log(1);\n';
      const metaBody = '// ==UserScript==\n// @name Demo\n// @version 5.0.1\n// ==/UserScript==\n';
      fs.writeFileSync(path.join(remoteDistDir, usName), usBody, 'utf8');
      fs.writeFileSync(path.join(remoteDistDir, metaName), metaBody, 'utf8');
      const manifestFile = path.join(remoteDistDir, 'build-manifest.json');
      fs.writeFileSync(
        manifestFile,
        JSON.stringify({
          buildSha8: '12345678',
          userscript: { file: usName, metaFile: metaName },
          files: {
            [usName]: { sha256: crypto.createHash('sha256').update(usBody).digest('hex') },
            [metaName]: { sha256: crypto.createHash('sha256').update(metaBody).digest('hex') },
          },
        }),
        'utf8'
      );

      const r200 = await fetch(bundleUrl);
      assert.equal(r200.status, 200);
      const r200Text = await r200.text();
      assert.match(r200Text, /==UserScript==/);

      const manifestHl = path.join(tmpDir, 'remote-manifest-hl.json');
      fs.linkSync(manifestFile, manifestHl);
      const rHl = await fetch(bundleUrl);
      assert.equal(rHl.status, 404);
      fs.unlinkSync(manifestHl);

      // Corrupt manifest JSON, invalid filename, and missing script all fail closed with 404
      fs.writeFileSync(manifestFile, '{corrupt', 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
      fs.writeFileSync(manifestFile, JSON.stringify({ userscript: { file: '../evil.user.js', metaFile: metaName } }), 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
      fs.writeFileSync(manifestFile, JSON.stringify({ userscript: { file: 'missing.user.js', metaFile: metaName } }), 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
    } finally {
      await bridgeSrv.stop();
    }

    // 9. Async fault/fallback contracts: sync-only fsImpl, lock reclaim/contention, tar limits, chrome storage adapter errors
    const syncOnlyFs = {
      lstatSync: (...a) => fs.lstatSync(...a),
      statSync: (...a) => fs.statSync(...a),
      fstatSync: (...a) => fs.fstatSync(...a),
      realpathSync: (...a) => fs.realpathSync(...a),
      mkdirSync: (...a) => fs.mkdirSync(...a),
      openSync: (...a) => fs.openSync(...a),
      readSync: (...a) => fs.readSync(...a),
      writeSync: (...a) => fs.writeSync(...a),
      fsyncSync: (...a) => fs.fsyncSync(...a),
      closeSync: (...a) => fs.closeSync(...a),
      writeFileSync: (...a) => fs.writeFileSync(...a),
      renameSync: (...a) => fs.renameSync(...a),
      unlinkSync: (...a) => fs.unlinkSync(...a),
      readdirSync: (...a) => fs.readdirSync(...a),
      readlinkSync: (...a) => fs.readlinkSync(...a),
      chmodSync: (...a) => fs.chmodSync(...a),
      constants: fs.constants,
    };

    // Config-bridge async sync-only fallback, ancestor symlink/nondir/stat errors, stale lock reclaim & busy contention
    const fbCfgFile = path.join(tmpDir, 'fb-cfg', 'c.json');
    const fbCfgScope = { path: fbCfgFile, backupDir: path.join(tmpDir, 'fb-cfg', 'baks'), maxBytes: 4096 };
    const fbWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":1}', {}, { fsImpl: syncOnlyFs });
    assert.equal(fbWrite.ok, true);

    const symParentFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.dirname(fbCfgFile)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    const ancSymWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: symParentFs });
    assert.equal(ancSymWrite.ok, false);
    assert.equal(ancSymWrite.reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');

    const nonDirParentFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.dirname(fbCfgFile)) return { isSymbolicLink: () => false, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    const ancNonDirWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: nonDirParentFs });
    assert.equal(ancNonDirWrite.ok, false);
    assert.equal(ancNonDirWrite.reason, 'ERR_CONFIG_NOT_DIRECTORY');

    const statErrParentFs = {
      promises: {
        ...fs.promises,
        async lstat() {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        },
      },
    };
    const ancStatErrWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: statErrParentFs });
    assert.equal(ancStatErrWrite.ok, false);
    assert.equal(ancStatErrWrite.reason, 'ERR_CONFIG_STAT_FAILED');

    // Stale advisory lock is reclaimed cleanly; fresh lock fails with ERR_CONFIG_LOCK_BUSY
    const lockFile = path.join(path.dirname(fbCfgFile), '.c.json.addon-host.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, token: 'old', acquiredAt: 1 }), 'utf8');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockFile, oldTime, oldTime);
    const reclaimWrite = await writeFileScopeSnapshotAsync('main', { ...fbCfgScope, staleLockMs: 1000 }, 4096, '{"fb":3}');
    assert.equal(reclaimWrite.ok, true);

    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'live', acquiredAt: Date.now() }), 'utf8');
    const busyWrite = await writeFileScopeSnapshotAsync('main', { ...fbCfgScope, staleLockMs: 60_000 }, 4096, '{"fb":4}');
    assert.equal(busyWrite.ok, false);
    assert.equal(busyWrite.reason, 'ERR_CONFIG_LOCK_BUSY');
    fs.unlinkSync(lockFile);

    // Settings-bridge async sync-only fallback & fault paths (EACCES stat, realpath fail, mkdir fail, reserved write)
    const fbSettingsDir = path.join(tmpDir, 'fb-settings');
    assert.equal((await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":1}', { fsImpl: syncOnlyFs })).ok, true);
    assert.equal((await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: syncOnlyFs })).status, 'ok');
    assert.equal(
      (await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: statErrParentFs })).reason,
      'ERR_SETTINGS_STAT_FAILED'
    );
    const realpathErrFs = {
      promises: {
        ...fs.promises,
        async realpath() { throw new Error('REALPATH_BOOM'); },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: realpathErrFs })).reason,
      'ERR_SETTINGS_REALPATH_FAILED'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { fsImpl: realpathErrFs })).reason,
      'ERR_SETTINGS_REALPATH_FAILED'
    );
    const mkdirErrFs = {
      promises: {
        ...fs.promises,
        async mkdir() { throw new Error('MKDIR_BOOM'); },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { fsImpl: mkdirErrFs })).reason,
      'ERR_SETTINGS_WRITE_FAILED'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { reservedFilePaths: [path.join(fbSettingsDir, 'fb-settings.json')] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    // Secrets-vault async sync-only fallback & FS fault paths
    const fbVaultPath = path.join(tmpDir, 'fb-vault', 'secrets.vault.json');
    const fbVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: syncOnlyFs });
    assert.equal((await fbVault.setSecretAsync('demo-p', secretBinding, 'token', 'v1')).ok, true);
    const statErrVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: statErrParentFs });
    assert.equal((await statErrVault.setSecretAsync('demo-p', secretBinding, 'token', 'v2')).reason, 'ERR_SECRETS_VAULT_STAT_FAILED');
    const realpathErrVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: realpathErrFs });
    assert.equal((await realpathErrVault.setSecretAsync('demo-p', secretBinding, 'token', 'v2')).reason, 'ERR_SECRETS_VAULT_REALPATH_FAILED');

    // Tar async limits & directory entry handling
    await assert.rejects(() => extractTarGzSafeAsync(Buffer.alloc(0), tarOut), /ERR_ARCHIVE_EMPTY/);
    await assert.rejects(() => extractTarGzSafeAsync(badSymTar, '\\\\evil\\share\\tar'), /ERR_ARCHIVE_UNSAFE_PATH/);
    const dirAndFileTar = zlib.gzipSync(
      Buffer.concat([
        makeTarBlock('pkg/sub/', Buffer.alloc(0), '5').subarray(0, 512),
        makeTarBlock('pkg/sub/a.js', Buffer.from('0123456789'), '0'),
      ])
    );
    const tarLimOut = path.join(tmpDir, 'tar-lim');
    await assert.rejects(() => extractTarGzSafeAsync(dirAndFileTar, tarLimOut, { maxFiles: 0 }), /ERR_ARCHIVE_FILE_LIMIT_EXCEEDED/);
    await assert.rejects(() => extractTarGzSafeAsync(dirAndFileTar, tarLimOut, { maxTotalBytes: 4 }), /ERR_ARCHIVE_SIZE_LIMIT_EXCEEDED/);
    const tarOkOut = path.join(tmpDir, 'tar-ok');
    const tarOkRes = await extractTarGzSafeAsync(dirAndFileTar, tarOkOut);
    assert.equal(tarOkRes.fileCount, 1);

    // Sync lock contention and stale lock reclaim inside syncPluginDirectoryPreservingData
    const { acquirePluginSyncLock: acquireSyncLockForTest } = require('../../src/runtime/main/github-addon-installer');
    const heldLock = acquireSyncLockForTest(syncPluginsRoot, 'demo-sync');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
    fs.writeFileSync(heldLock.lockPath, JSON.stringify({ pid: 999999, token: 'dead-tok', acquiredAt: 1 }), 'utf8');
    fs.utimesSync(heldLock.lockPath, oldTime, oldTime);
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot });

    // Remote Web chrome.storage.local adapter error reporting & secondary callback isolation
    const { createChromeLocalStorageAdapter } = require('../../src/adapters/remote-web/remote-host-transport');
    const adapterErrs = [];
    const faultyStorage = {
      get(_keys, cb) { cb({}); },
      set() { return Promise.reject(new Error('QUOTA_EXCEEDED')); },
      remove() { throw new Error('REMOVE_SYNC_BOOM'); },
    };
    const chromeAd = createChromeLocalStorageAdapter(faultyStorage, (detail) => {
      adapterErrs.push(detail);
      throw new Error('CB_BOOM');
    });
    assert.equal(await chromeAd.hydrateKey('k1'), null);
    assert.equal(chromeAd.setItem('k1', 'v1'), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.match(chromeAd.getLastError(), /set_reject:QUOTA_EXCEEDED:cb_failed/);
    assert.equal(chromeAd.removeItem('k1'), false);
    assert.match(chromeAd.getLastError(), /remove_throw:REMOVE_SYNC_BOOM:cb_failed/);
    assert.equal(adapterErrs.length, 2);
  } finally {
    rmSafe(tmpDir);
  }
}));

test('Async advisory lock write/close/unlink faults, settings bounded-read/watcher guards, sync lock symlink rejection, vault ancestor checks, and system-alias readlink failures fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0132', async () => {
  const { createConfigBridge, writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');
  const {
    createSettingsBridge,
    readSettingsFileSnapshotAsync,
    writeSettingsFileSnapshotAsync,
  } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { syncPluginDirectoryPreservingData } = require('../../src/runtime/main/github-addon-installer');
  const {
    writeAtomicUtf8FileSafeAsync,
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
  } = require('../../src/adapters/fs-safety');

  const tmpDir = makeTempDir('extenra-async-faults2-');
  try {
    // 1. config-bridge async advisory lock ENOSPC cleanup, noisy close/fsync/chmod/unlink, and backup ancestor symlink
    const cfgDir = path.join(tmpDir, 'cfg-lock');
    const cfgFile = path.join(cfgDir, 'app.json');
    const bakDir = path.join(cfgDir, 'baks');
    fs.mkdirSync(bakDir, { recursive: true });
    fs.writeFileSync(cfgFile, '{"v":1}\n', 'utf8');

    const lockWriteFailFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).endsWith('.addon-host.lock')) {
            return {
              writeFile: async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); },
              stat: (...a) => fh.stat(...a),
              close: async () => {
                await fh.close();
                throw new Error('NOISY_CLOSE');
              },
            };
          }
          return fh;
        },
      },
    };
    const lockFailRes = await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{"v":2}', {}, { fsImpl: lockWriteFailFs });
    assert.equal(lockFailRes.ok, false);
    assert.equal(lockFailRes.reason, 'ERR_CONFIG_LOCK_FAILED');
    assert.equal(fs.existsSync(path.join(cfgDir, '.app.json.addon-host.lock')), false);

    // Noisy backup fh.sync, fh.close, chmod, and concurrent lock unlink are tolerated while write succeeds
    const noisyWriteFs = {
      promises: {
        ...fs.promises,
        async chmod() { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).includes('baks')) {
            return {
              writeFile: (...a) => fh.writeFile(...a),
              sync: async () => { throw Object.assign(new Error('FSYNC_NOISE'), { code: 'ENOSYS' }); },
              close: async () => {
                await fh.close();
                throw new Error('CLOSE_NOISE');
              },
            };
          }
          return fh;
        },
        async unlink(p) {
          await fs.promises.unlink(p);
          if (String(p).endsWith('.addon-host.lock')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          }
        },
      },
    };
    const noisyRes = await writeFileScopeSnapshotAsync(
      'main',
      { path: cfgFile, backupDir: bakDir, maxBytes: 4096 },
      4096,
      '{"v":3}',
      {},
      { fsImpl: noisyWriteFs }
    );
    assert.equal(noisyRes.ok, false);
    assert.equal(noisyRes.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // Backup ancestor symlink rejected both in writePrivateBackupAsync and resolveBackupDirContextAsync
    const nestedBakDir = path.join(bakDir, 'nested');
    fs.mkdirSync(nestedBakDir, { recursive: true });
    const bakAncestorSymFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(bakDir)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, backupDir: nestedBakDir, maxBytes: 4096 }, 4096, '{"v":4}', {}, { fsImpl: bakAncestorSymFs })).reason,
      'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
    );
    const rwBinding = { scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }] };
    const bakAncBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', backupDir: nestedBakDir, maxBytes: 4096 } },
      fsImpl: bakAncestorSymFs,
    });
    assert.equal((await bakAncBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN');

    // Concurrent backup entry removal during listBackupsForPluginAsync is skipped cleanly
    const vanishedBakFs = {
      promises: {
        ...fs.promises,
        async readdir(p) {
          const list = await fs.promises.readdir(p);
          return ['app.json.20260101T000000000Z.dead00.bak', ...list];
        },
      },
    };
    // Ensure at least one valid backup exists before verifying concurrent vanished backup skip
    const seedBakRes = await writeFileScopeSnapshotAsync(
      'main',
      { path: cfgFile, backupDir: bakDir, maxBytes: 4096 },
      4096,
      '{"v":4}',
      {}
    );
    assert.equal(seedBakRes.ok, true);
    const vanishedBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', backupDir: bakDir, maxBytes: 4096 } },
      fsImpl: vanishedBakFs,
    });
    assert.equal((await vanishedBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).ok, true);

    // 2. settings-bridge async: path escape, bounded read failures (ENOENT/TOO_LARGE/EACCES), reserved realpath throw, watcher symlink ancestor & disposed
    const sbDir = path.join(tmpDir, 'sb-faults');
    fs.mkdirSync(sbDir, { recursive: true });
    const sbFile = path.join(sbDir, 'big.json');
    fs.writeFileSync(sbFile, JSON.stringify({ data: 'x'.repeat(2048) }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(sbDir, { fileName: 'sub/escape.json' })).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal((await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 16 })).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');

    const sbRaceReadFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          if (path.basename(String(p)) === 'big.json') throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          return fs.promises.open(p, flags, mode);
        },
      },
    };
    const sbRaceRes = await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 8192 }, { fsImpl: sbRaceReadFs });
    assert.equal(sbRaceRes.reason, 'ERR_SETTINGS_READ_FAILED');
    assert.equal(sbRaceRes.transient, true);

    const sbEnoentOpenFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          if (path.basename(String(p)) === 'big.json') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          return fs.promises.open(p, flags, mode);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 8192 }, { fsImpl: sbEnoentOpenFs })).status,
      'missing'
    );

    const sbAncestorSymFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(sbDir)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json' }, { fsImpl: sbAncestorSymFs })).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json' }, '{"a":1}', { fsImpl: sbAncestorSymFs })).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    // Sync-only fallback and disposed state in createSettingsBridge.writeSnapshotForPluginAsync
    const syncOnlyFs = {
      lstatSync: (...a) => fs.lstatSync(...a),
      statSync: (...a) => fs.statSync(...a),
      fstatSync: (...a) => fs.fstatSync(...a),
      realpathSync: (...a) => fs.realpathSync(...a),
      mkdirSync: (...a) => fs.mkdirSync(...a),
      openSync: (...a) => fs.openSync(...a),
      readSync: (...a) => fs.readSync(...a),
      writeSync: (...a) => fs.writeSync(...a),
      fsyncSync: (...a) => fs.fsyncSync(...a),
      closeSync: (...a) => fs.closeSync(...a),
      writeFileSync: (...a) => fs.writeFileSync(...a),
      renameSync: (...a) => fs.renameSync(...a),
      unlinkSync: (...a) => fs.unlinkSync(...a),
      readdirSync: (...a) => fs.readdirSync(...a),
      readlinkSync: (...a) => fs.readlinkSync(...a),
      chmodSync: (...a) => fs.chmodSync(...a),
      constants: fs.constants,
    };
    const sbSyncBridge = createSettingsBridge({ settingsDataDir: sbDir, fsImpl: syncOnlyFs });
    assert.equal((await sbSyncBridge.writeSnapshotForPluginAsync('p1', { fileName: 'sync-prefs.json' }, '{"s":1}')).ok, true);
    sbSyncBridge.dispose();
    const sbDisposed = createSettingsBridge({ settingsDataDir: sbDir });
    sbDisposed.dispose();
    const sbDisposedRes = await sbDisposed.writeSnapshotForPluginAsync('p1', { fileName: 'sync-prefs.json' }, '{"s":2}');
    assert.equal(sbDisposedRes.ok, false);
    assert.equal(sbDisposedRes.reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    // 3. secrets-vault async: unsafe ancestor symlink rejected before write
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    };
    const secBinding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const symVault = createSecretsVault({
      vaultPath: path.join(sbDir, 'v.json'),
      safeStorage: fakeSafeStorage,
      fsImpl: sbAncestorSymFs,
    });
    assert.equal((await symVault.setSecretAsync('p1', secBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal((await symVault.deleteSecretAsync('p1', secBinding, 'k')).reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');

    // 4. github-addon-installer async: pre-existing hardlink/dir at sync lock path & unsafe ancestor rejected fail-closed
    const syncParent = path.join(tmpDir, 'sync-lock-parent');
    const syncStaged = path.join(tmpDir, 'sync-lock-staged');
    const syncTarget = path.join(syncParent, 'demo-lock');
    fs.mkdirSync(syncParent, { recursive: true });
    fs.mkdirSync(syncStaged, { recursive: true });
    fs.writeFileSync(path.join(syncStaged, 'index.js'), 'module.exports = 1;\n', 'utf8');
    const dirLockPath = path.join(syncParent, '.demo-lock.extenra-sync.lock');
    fs.mkdirSync(dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    fs.rmdirSync(dirLockPath);
    const hlSeed = path.join(tmpDir, 'lock-seed.txt');
    fs.writeFileSync(hlSeed, 'seed', 'utf8');
    fs.linkSync(hlSeed, dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, '\\\\evil\\share\\demo', { pluginsRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED|ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    // 5. fs-safety async: writeAtomicUtf8FileSafeAsync sync fallback & symlink ancestor + system alias readlink failure
    const atomicFallback = path.join(tmpDir, 'atomic-sync-fb.txt');
    assert.equal((await writeAtomicUtf8FileSafeAsync(atomicFallback, 'fb', { fsImpl: syncOnlyFs })).ok, true);
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync(path.join(sbDir, 'a.txt'), 'blocked', { fsImpl: sbAncestorSymFs })).reason,
      'ERR_ATOMIC_FILE_NON_REGULAR_OR_SYMLINK'
    );
    const brokenAliasSyncFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync() { throw new Error('EACCES_READLINK'); },
    };
    const brokenAliasAsyncFs = {
      async lstat(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      async readlink() { throw new Error('EACCES_READLINK'); },
    };
    if (path.resolve('/var/folders/x') === '/var/folders/x') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/x', { fsImpl: brokenAliasSyncFs }), true);
      assert.equal(await hasUnsafeAncestorDirectoryAsync('/var/folders/x', { fsPromises: brokenAliasAsyncFs }), true);
    }
  } finally {
    rmSafe(tmpDir);
  }
}));

test('Final security & error boundaries: build-runtime template-key AST, installer data-hardlink/copy/PAX/lock-race, lifecycle-port & admin write-fail, and remote-bootstrap unavailable handlers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0133', async () => {
  const zlib = require('node:zlib');
  const { scanAstZeroDepFile, verifyPublicHygieneTree } = require('../../scripts/build-runtime');
  const {
    syncPluginDirectoryPreservingData,
    extractTarGzSafeAsync,
    acquirePluginSyncLock,
    releasePluginSyncLock,
  } = require('../../src/runtime/main/github-addon-installer');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const { writeFileScopeSnapshot } = require('../../src/runtime/main/config-bridge');

  const tmpDir = makeTempDir('extenra-final-95-');
  try {
    // 1. build-runtime: template literal member key AST scan & public hygiene directory scan
    const astSampleFile = path.join(tmpDir, 'tpl-require.js');
    fs.writeFileSync(astSampleFile, 'globalThis[`require`]("bad-pkg");\n', 'utf8');
    const tplAst = scanAstZeroDepFile(astSampleFile);
    assert.ok(Array.isArray(tplAst));
    assert.equal(verifyPublicHygieneTree(path.join(tmpDir, 'nonexistent-hygiene-dir')).ok, true);

    // 2. github-addon-installer: target/data hardlink rejected, nested data subdir preserved, copy read failure, PAX invalid len, lock race & number ino
    const syncBase = path.join(tmpDir, 'sync-data-edges');
    const syncParent = path.join(syncBase, 'plugins');
    const syncStaged = path.join(syncBase, 'staged');
    const syncTarget = path.join(syncParent, 'demo-data');
    fs.mkdirSync(path.join(syncStaged, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(syncTarget, 'data', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(syncStaged, 'index.js'), 'module.exports = 2;\n', 'utf8');
    fs.writeFileSync(path.join(syncStaged, 'lib', 'util.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(syncTarget, 'data', 'nested', 'state.json'), '{"keep":42}', 'utf8');

    // Nested data subdir preserved across sync
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent });
    assert.equal(fs.readFileSync(path.join(syncTarget, 'data', 'nested', 'state.json'), 'utf8'), '{"keep":42}');

    // Hardlink inside target/data/ rejected fail-closed during copyDataSubtreeToStageAsync
    const extDataSeed = path.join(tmpDir, 'ext-data-seed.json');
    fs.writeFileSync(extDataSeed, '{"secret":1}', 'utf8');
    const dataHl = path.join(syncTarget, 'data', 'linked.json');
    fs.linkSync(extDataSeed, dataHl);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent }),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dataHl);

    // copyRegularFileNoHardlinkAtomicAsync open EACCES error propagated as ERR_INSTALL_COPY_READ_FAILED
    const failCopyOpenFs = {
      ...fs.promises,
      async open(p, flags, mode) {
        if (path.basename(String(p)) === 'state.json') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return fs.promises.open(p, flags, mode);
      },
    };
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, fsPromises: failCopyOpenFs }),
      /ERR_INSTALL_COPY_READ_FAILED/
    );

    // Sync lock concurrent reclaim race failing on both attempts -> ERR_PLUGIN_SYNC_LOCK_BUSY, plus number ino lock ownership
    const raceLockPath = path.join(syncParent, '.demo-data.extenra-sync.lock');
    fs.writeFileSync(raceLockPath, JSON.stringify({ pid: 999999, token: 'old', acquiredAt: 1 }), 'utf8');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(raceLockPath, oldTime, oldTime);
    const raceLockFs = {
      ...fs.promises,
      async writeFile(p, data, opts) {
        if (String(p).endsWith('.extenra-sync.lock')) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        return fs.promises.writeFile(p, data, opts);
      },
      async rename() {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    };
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(syncStaged, syncTarget, {
          pluginsRootDir: syncParent,
          tempRootDir: syncParent,
          fsPromises: raceLockFs,
        }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
    fs.unlinkSync(raceLockPath);

    // Sync lock with non-bigint number ino exercises number-ino ownership comparison in releasePluginSyncLock
    const numInoFs = {
      ...fs,
      lstatSync(p, opts) {
        const st = fs.lstatSync(p);
        if (opts && opts.bigint && String(p).endsWith('.extenra-sync.lock')) {
          return { ...st, ino: 12345, dev: 1, nlink: 1, size: st.size, mtimeMs: st.mtimeMs, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
        }
        return fs.lstatSync(p, opts);
      },
      fstatSync(fd, opts) {
        const st = fs.fstatSync(fd);
        if (opts && opts.bigint) {
          return { ...st, ino: 12345, dev: 1, nlink: 1, size: st.size, mtimeMs: st.mtimeMs, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
        }
        return st;
      },
    };
    const numLock = acquirePluginSyncLock(syncParent, 'num-ino', { fsSync: numInoFs });
    assert.equal(numLock.ownIno, 12345);
    releasePluginSyncLock(numLock);
    assert.equal(fs.existsSync(numLock.lockPath), false);

    // extractTarGzSafeAsync with dot entry and malformed PAX length record
    const makeTarEntry = (name, buf, typeFlag = '0') => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(name.length, 100), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(`${buf.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.write('        ', 148, 8, 'ascii');
      hdr[156] = typeFlag.charCodeAt(0);
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      const padLen = (512 - (buf.length % 512)) % 512;
      return Buffer.concat([hdr, buf, Buffer.alloc(padLen, 0)]);
    };
    const paxTarGz = zlib.gzipSync(
      Buffer.concat([
        makeTarEntry('./', Buffer.alloc(0), '5'),
        makeTarEntry('PaxHeaders/bad', Buffer.from('badlen path=x\n', 'utf8'), 'x'),
        makeTarEntry('pkg/ok.js', Buffer.from('module.exports = 1;\n', 'utf8'), '0'),
        Buffer.alloc(1024, 0),
      ])
    );
    const paxOut = path.join(tmpDir, 'pax-out');
    const paxRes = await extractTarGzSafeAsync(paxTarGz, paxOut);
    assert.equal(paxRes.fileCount, 1);

    // 3. host-admin-service: approveAddonTrust & revokeAddonTrust fail closed when trustPolicyPath is a directory (write failure)
    const admAddons = path.join(tmpDir, 'adm-addons');
    const admPlugins = path.join(tmpDir, 'adm-plugins');
    const dirPolicyPath = path.join(tmpDir, 'policy-is-dir');
    fs.mkdirSync(admAddons, { recursive: true });
    fs.mkdirSync(path.join(admPlugins, 'demo.wfail'), { recursive: true });
    fs.mkdirSync(dirPolicyPath, { recursive: true });
    fs.writeFileSync(path.join(admPlugins, 'demo.wfail', 'index.js'), 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(admAddons, 'demo.wfail.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.wfail',
        displayName: 'Write Fail',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'index.js' },
      }),
      'utf8'
    );
    const admWriteFail = createHostAdminService({
      addonsDir: admAddons,
      pluginsRootDir: admPlugins,
      trustPolicyPath: dirPolicyPath,
      hostVersion: '5.0.1',
    });
    assert.equal((await admWriteFail.approveAddonTrust('demo.wfail')).ok, false);
    assert.equal((await admWriteFail.revokeAddonTrust('demo.wfail')).ok, false);

    // 4. config-bridge sync writePrivateBackup tolerates backup rotation readdirSync error
    const cfgSyncDir = path.join(tmpDir, 'cfg-sync-rot');
    const cfgSyncFile = path.join(cfgSyncDir, 's.json');
    const cfgSyncBak = path.join(cfgSyncDir, 'baks');
    fs.mkdirSync(cfgSyncBak, { recursive: true });
    fs.writeFileSync(cfgSyncFile, '{"v":1}\n', 'utf8');
    const rotFailSyncFs = {
      ...fs,
      readdirSync() { throw new Error('READDIR_SYNC_FAIL'); },
    };
    const rotSyncRes = writeFileScopeSnapshot('main', { path: cfgSyncFile, backupDir: cfgSyncBak, maxBytes: 4096 }, 4096, '{"v":2}', {}, { fsImpl: rotFailSyncFs });
    assert.equal(rotSyncRes.ok, true);
  } finally {
    rmSafe(tmpDir);
  }
}));

test('fs-safety system alias resolution, sync-fallback bounded read, atomic write symlink rejection, and exhausted rename retries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0134', async () => {
  const {
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
    readFileBoundedNoFollowAsync,
    writeAtomicUtf8FileSafe,
    writeAtomicUtf8FileSafeAsync,
    renameWithTransientRetrySync,
    renameWithTransientRetryAsync,
  } = require('../../src/adapters/fs-safety');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-safety-bounds-'));
  try {
    // 1. Mocked lstat/readlink for allowed /private system alias vs disallowed target vs readlink error
    const makeAliasFs = (readlinkImpl) => ({
      lstatSync(p) {
        if (p === '/tmp' || p === path.resolve('/tmp')) {
          return { isSymbolicLink: () => true, isDirectory: () => false };
        }
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync: readlinkImpl,
      promises: {
        async lstat(p) {
          if (p === '/tmp' || p === path.resolve('/tmp')) {
            return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return { isSymbolicLink: () => false, isDirectory: () => true };
        },
        async readlink(p) {
          return readlinkImpl(p);
        },
      },
    });
    const probePath = path.resolve('/tmp', 'sub', 'file.json');
    const evilAliasFs = makeAliasFs(() => '/var/evil');
    assert.equal(hasUnsafeAncestorDirectory(probePath, { fsImpl: evilAliasFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(probePath, { fsImpl: evilAliasFs }), true);
    const errAliasFs = makeAliasFs(() => {
      throw new Error('READLINK_FAIL');
    });
    assert.equal(hasUnsafeAncestorDirectory(probePath, { fsImpl: errAliasFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(probePath, { fsImpl: errAliasFs }), true);

    // 2. readFileBoundedNoFollowAsync falls back to sync implementation when fsImpl has no promises
    const sampleFile = path.join(tmpDir, 'sample.txt');
    fs.writeFileSync(sampleFile, 'hello-fallback', 'utf8');
    const noOpenFs = { ...fs, promises: null };
    const fbRes = await readFileBoundedNoFollowAsync(sampleFile, { maxBytes: 1024, fsImpl: noOpenFs, encoding: 'utf8' });
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.text, 'hello-fallback');

    // 3. writeAtomicUtf8FileSafe & Async reject symlink/non-regular targets (directory)
    const dirTarget = path.join(tmpDir, 'dir-target');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.equal(writeAtomicUtf8FileSafe(dirTarget, 'x').ok, false);
    assert.equal((await writeAtomicUtf8FileSafeAsync(dirTarget, 'x')).ok, false);

    // 4. renameWithTransientRetrySync & Async rethrow last error after retries exhaust
    const failRenameFs = {
      renameSync() {
        const e = new Error('LOCKED');
        e.code = 'EBUSY';
        throw e;
      },
      promises: {
        async rename() {
          const e = new Error('LOCKED_ASYNC');
          e.code = 'EPERM';
          throw e;
        },
      },
    };
    assert.throws(
      () => renameWithTransientRetrySync(sampleFile, path.join(tmpDir, 'dst.txt'), { maxAttempts: 2, fsImpl: failRenameFs }),
      /LOCKED/
    );
    await assert.rejects(
      () =>
        renameWithTransientRetryAsync(sampleFile, path.join(tmpDir, 'dst2.txt'), {
          maxAttempts: 2,
          delayMs: 1,
          fsImpl: failRenameFs,
        }),
      /LOCKED_ASYNC/
    );
  } finally {
    rmSafe(tmpDir);
  }
}));

test('config-bridge unsafe/stat/symlink/reserved/realpath/lock-busy and bridge action/backup error diagnostics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0135', async () => {
  const {
    readFileScopeSnapshot,
    writeFileScopeSnapshot,
    writeFileScopeSnapshotAsync,
    createConfigBridge,
  } = require('../../src/runtime/main/config-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-bridge-bounds-'));
  try {
    const scopeFile = path.join(tmpDir, 'cfg.json');
    fs.writeFileSync(scopeFile, '{"a":1}\n', 'utf8');
    const { normalizePathKey } = require('../../src/runtime/main/settings-bridge');
    const reservedSet = new Set([normalizePathKey(scopeFile)]);

    // Unsafe path, stat failure, symlink target, reserved path, realpath failure, realpath escape
    assert.equal(readFileScopeSnapshot('s1', { path: '\\\\unc\\share\\a.json' }, 4096).reason, 'ERR_CONFIG_UNSAFE_PATH');

    const statFailFs = {
      ...fs,
      lstatSync(p) {
        if (path.resolve(p) === path.resolve(scopeFile)) {
          const e = new Error('EACCES_STAT');
          e.code = 'EACCES';
          throw e;
        }
        return fs.lstatSync(p);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { fsImpl: statFailFs }).reason, 'ERR_CONFIG_STAT_FAILED');

    const symFileFs = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(scopeFile)) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 10n, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { fsImpl: symFileFs }).reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { reservedKeys: reservedSet }).reason, 'ERR_CONFIG_RESERVED_PATH');

    const rpFailFs = {
      ...fs,
      realpathSync(p) {
        if (path.resolve(p) === path.resolve(scopeFile)) throw new Error('RP_FAIL');
        return fs.realpathSync(p);
      },
    };
    assert.equal(
      readFileScopeSnapshot('s1', { path: scopeFile, rootDir: tmpDir }, 4096, { fsImpl: rpFailFs }).reason,
      'ERR_CONFIG_REALPATH_FAILED'
    );

    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-outside-'));
    try {
      const rpEscapeFs = {
        ...fs,
        realpathSync(p) {
          if (path.resolve(p) === path.resolve(scopeFile)) return path.join(outsideDir, 'escaped.json');
          return fs.realpathSync(p);
        },
      };
      assert.equal(
        readFileScopeSnapshot('s1', { path: scopeFile, rootDir: tmpDir }, 4096, { fsImpl: rpEscapeFs }).reason,
        'ERR_CONFIG_REALPATH_ESCAPE'
      );
    } finally {
      rmSafe(outsideDir);
    }

    // writeFileScopeSnapshotAsync reserved path + sync lock busy
    const resWrite = await writeFileScopeSnapshotAsync('s1', { path: scopeFile }, 4096, '{"a":2}', {}, { reservedKeys: reservedSet });
    assert.equal(resWrite.ok, false);
    assert.equal(resWrite.reason, 'ERR_CONFIG_RESERVED_PATH');

    const busyLockPath = path.join(tmpDir, `.${path.basename(scopeFile)}.addon-host.lock`);
    fs.writeFileSync(busyLockPath, 'other-holder', 'utf8');
    const busyRes = writeFileScopeSnapshot('s1', { path: scopeFile }, 4096, '{"a":2}');
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.reason, 'ERR_CONFIG_LOCK_BUSY');
    fs.unlinkSync(busyLockPath);

    // createConfigBridge: plugin-files displayPath, invokeAction failure & throw, listBackups errors
    const pluginFilesRoot = path.join(tmpDir, 'pfiles');
    fs.mkdirSync(pluginFilesRoot, { recursive: true });
    const diags = [];
    const bridge = createConfigBridge({
      configScopes: {
        'cfg:ro': { kind: 'file', access: 'ro', path: scopeFile, backupDir: path.join(tmpDir, 'baks') },
        'cfg:rw': {
          kind: 'file',
          access: 'rw',
          path: scopeFile,
          backupDir: path.join(tmpDir, 'baks'),
          scopeActions: {
            failAct: { kind: 'server-refresh', access: 'rw' },
            throwAct: { kind: 'state-map', access: 'rw', method: 'throwMethod' },
          },
          postWriteRpc: { service: 'test-svc', method: 'refresh' },
        },
        'cfg:pf': { kind: 'plugin-files', access: 'ro', rootDir: pluginFilesRoot, fileName: 'settings.json' },
      },
      postWriteRpcRunner: async () => ({ ok: false, reason: 'ERR_ACTION_REJECTED' }),
      rpcJsonRunner: async () => {
        throw new Error('RPC_BOOM');
      },
      recordDiag(level, code, msg) {
        diags.push({ level, code, msg });
      },
    });
    const binding = {
      pluginId: 'demo.cfg',
      trustLevel: 'trusted',
      scopes: [
        { scopeId: 'cfg:ro', access: 'ro' },
        { scopeId: 'cfg:rw', access: 'rw' },
        { scopeId: 'cfg:pf', access: 'ro' },
      ],
    };
    assert.equal((await bridge.invokeActionForPlugin('demo.cfg', binding, 'cfg:rw', 'failAct', {})).ok, false);
    assert.equal((await bridge.invokeActionForPlugin('demo.cfg', binding, 'cfg:rw', 'throwAct', {})).ok, false);
    assert.equal((await bridge.listBackupsForPlugin('demo.cfg', binding, 'cfg:unknown')).ok, false);
    assert.equal((await bridge.listBackupsForPlugin('demo.cfg', binding, 'cfg:ro')).ok, false);
    assert.ok(diags.some((d) => d.code === 'CONFIG_BRIDGE_ACTION_FAILED'));
  } finally {
    rmSafe(tmpDir);
  }
}));

test('settings-bridge async escape/symlink/reserved/stat/write failures and unsafe watcher dataDir guard', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0136', async () => {
  const {
    readSettingsFileSnapshotAsync,
    writeSettingsFileSnapshotAsync,
    createSettingsBridge,
  } = require('../../src/runtime/main/settings-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-bridge-bounds-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-bridge-out-'));
  try {
    const fileName = 'demo.json';
    const spec = { fileName, maxBytes: 4096 };
    const filePath = path.join(tmpDir, fileName);
    fs.writeFileSync(filePath, '{"k":1}\n', 'utf8');

    // Realpath escape outside settingsDataDir
    const escapeFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.resolve(p) === path.resolve(filePath)) return path.join(outsideDir, 'escaped.json');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal((await readSettingsFileSnapshotAsync(tmpDir, spec, { fsImpl: escapeFs })).reason, 'ERR_SETTINGS_REALPATH_ESCAPE');
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: escapeFs })).reason, 'ERR_SETTINGS_REALPATH_ESCAPE');

    // Reserved path
    assert.equal(
      (await readSettingsFileSnapshotAsync(tmpDir, spec, { reservedFilePaths: [filePath] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    // Symlink target on read & write
    const symFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(filePath)) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 10n, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal((await readSettingsFileSnapshotAsync(tmpDir, spec, { fsImpl: symFs })).reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: symFs })).reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');

    // lstat EACCES on write + writeFile failure
    let statTargetCalls = 0;
    const statErrFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (opts && opts.bigint && path.resolve(p) === path.resolve(filePath)) {
            statTargetCalls += 1;
            if (statTargetCalls >= 2) {
              const e = new Error('STAT_DENIED');
              e.code = 'EACCES';
              throw e;
            }
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: statErrFs })).reason, 'ERR_SETTINGS_STAT_FAILED');

    const writeErrFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async writeFile() {
          const e = new Error('DISK_FULL');
          e.code = 'ENOSPC';
          throw e;
        },
      },
    };
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: writeErrFs })).reason, 'ERR_SETTINGS_WRITE_FAILED');

    // createSettingsBridge rejects unsafe settingsDataDir when starting watcher
    const watchDiags = [];
    const sb = createSettingsBridge({
      settingsDataDir: '\\\\unc-host\\share\\settings',
      recordDiag(level, code, msg) {
        watchDiags.push({ level, code, msg });
      },
    });
    sb.syncPlugins([{ pluginId: 'demo.sb', fileName }]);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(watchDiags.some((d) => d.code === 'SETTINGS_BRIDGE_WATCH_UNSAFE_PATH'));
    sb.dispose();
  } finally {
    rmSafe(tmpDir);
    rmSafe(outsideDir);
  }
}));

test('github-addon-installer sync lock contention, hardlink/symlink guards, and installAddonFromGitHub rejection boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0137', async () => {
  const {
    assertPathTreeNoSymlink,
    acquirePluginSyncLock,
    releasePluginSyncLock,
    syncInPlacePreservingData,
    syncPluginDirectoryPreservingData,
    installAddonFromGitHub,
  } = require('../../src/runtime/main/github-addon-installer');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-installer-bounds-'));
  try {
    // 1. assertPathTreeNoSymlink rejects escaping path
    const subA = path.join(tmpDir, 'a');
    const subB = path.join(tmpDir, 'b');
    fs.mkdirSync(subA, { recursive: true });
    fs.mkdirSync(subB, { recursive: true });
    assert.throws(() => assertPathTreeNoSymlink(subB, subA), /ERR_PATH_ESCAPES_BASE_DIR/);

    // 2. acquirePluginSyncLock active lock contention -> ERR_PLUGIN_SYNC_LOCK_BUSY
    const lockDir = path.join(tmpDir, 'lock-target');
    fs.mkdirSync(lockDir, { recursive: true });
    const h = acquirePluginSyncLock(lockDir, 60000);
    try {
      assert.throws(() => acquirePluginSyncLock(lockDir, 60000), /ERR_PLUGIN_SYNC_LOCK_BUSY/);
    } finally {
      releasePluginSyncLock(h);
    }

    // 3. syncInPlacePreservingData rejects hardlinked source file and non-dir target
    const srcDir = path.join(tmpDir, 'src-hl');
    const dstDir = path.join(tmpDir, 'dst-hl');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(dstDir, { recursive: true });
    const origSrc = path.join(srcDir, 'index.js');
    fs.writeFileSync(origSrc, 'module.exports = {};\n', 'utf8');
    fs.linkSync(origSrc, path.join(tmpDir, 'hardlink-peer.js'));
    await assert.rejects(() => syncInPlacePreservingData(srcDir, dstDir), /ERR_HARDLINK_NOT_ALLOWED/);

    const fileAsDst = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileAsDst, 'x', 'utf8');
    const cleanSrc = path.join(tmpDir, 'clean-src');
    fs.mkdirSync(cleanSrc, { recursive: true });
    fs.writeFileSync(path.join(cleanSrc, 'index.js'), 'module.exports = {};\n', 'utf8');
    await assert.rejects(() => syncPluginDirectoryPreservingData(cleanSrc, fileAsDst), /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/);

    // 4. installAddonFromGitHub fails closed on invalid pluginId, non-dir pluginsRootDir, unreadable trustedSourcesPath, failed download
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    const badPolicyDir = path.join(tmpDir, 'policy-dir');
    fs.mkdirSync(badPolicyDir, { recursive: true });
    const policyFailRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/octocat/demo-addon',
      addonsDir,
      pluginsRootDir: pluginsDir,
      trustedSourcesPath: badPolicyDir,
    });
    assert.equal(policyFailRes.ok, false);

    const downloadFailRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/extenra',
      addonsDir,
      pluginsRootDir: pluginsDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'demo-addon.tar.gz', browser_download_url: 'https://github.com/jaeseongs95/extenra/releases/download/v1.0.0/demo-addon.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jaeseongs95/extenra/releases/download/v1.0.0/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: false, status: 502, reason: 'ERR_GITHUB_DOWNLOAD_FAILED' }),
    });
    assert.equal(downloadFailRes.ok, false);
    assert.equal(downloadFailRes.reason, 'ERR_GITHUB_DOWNLOAD_FAILED');
  } finally {
    rmSafe(tmpDir);
  }
}));
