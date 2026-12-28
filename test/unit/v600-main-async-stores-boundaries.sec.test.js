'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  CONFIG_SCOPE_KINDS,
  CONFIG_SNAPSHOT_STATUSES,
  readPluginFilesScopeSnapshot,
  readPluginFilesScopeSnapshotAsync,
  createRemoteBridgeServer,
  createPluginStorageStore,
  createSecretsVault,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  makeTempDir,
  makeFakeStat,
  makeFsError,
  createSyncOnlyFsProxy,
  createRealFsWrapper,
} = require('./v600-main-async-stores-boundaries.helpers');
veridgerKind('SEC');

test('config-bridge: readPluginFilesScopeSnapshotAsync enforces per-entry symlink, escape, reserved, stat, size, TOCTOU, truncation, and sibling meta boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0193', async () => {
  const tmpDir = makeTempDir('extenra-cfg-pf-entries-');
  try {
    const realRoot = fs.realpathSync.native(tmpDir);
    const dirs = [
      '01-lstat-err-dir',
      '02-sym-dir',
      '03-realpath-err-dir',
      '04-escape-dir',
      '05-reserved-file',
      '06-missing-file',
      '07-file-stat-err',
      '08-file-sym',
      '09-file-dir',
      '10-file-realpath-err',
      '11-file-escape',
      '12-file-too-large',
      '13-file-toctou-gone',
      '14-valid-with-meta',
      '15-valid-bad-meta',
    ];
    for (const d of dirs) {
      fs.mkdirSync(path.join(realRoot, d), { recursive: true });
    }
    fs.writeFileSync(path.join(realRoot, 'not-a-dir.txt'), 'skip me', 'utf8');

    // Populate files for entries that inspect candidateFile
    fs.writeFileSync(path.join(realRoot, '05-reserved-file', 'settings.json'), '{"a":1}', 'utf8');
    fs.writeFileSync(path.join(realRoot, '07-file-stat-err', 'settings.json'), '{"a":1}', 'utf8');
    fs.writeFileSync(path.join(realRoot, '08-file-sym', 'settings.json'), '{"a":1}', 'utf8');
    fs.mkdirSync(path.join(realRoot, '09-file-dir', 'settings.json'));
    fs.writeFileSync(path.join(realRoot, '10-file-realpath-err', 'settings.json'), '{"a":1}', 'utf8');
    fs.writeFileSync(path.join(realRoot, '11-file-escape', 'settings.json'), '{"a":1}', 'utf8');
    fs.writeFileSync(
      path.join(realRoot, '12-file-too-large', 'settings.json'),
      JSON.stringify({ big: 'x'.repeat(2500) }),
      'utf8'
    );
    fs.writeFileSync(path.join(realRoot, '13-file-toctou-gone', 'settings.json'), '{"gone":true}', 'utf8');
    fs.writeFileSync(path.join(realRoot, '14-valid-with-meta', 'settings.json'), '{"ok":true}', 'utf8');
    fs.writeFileSync(
      path.join(realRoot, '14-valid-with-meta', 'meta.json'),
      JSON.stringify({ name: 'Plugin Fourteen', version: '1.4.0' }),
      'utf8'
    );
    fs.writeFileSync(path.join(realRoot, '15-valid-bad-meta', 'settings.json'), '{"ok":true}', 'utf8');
    fs.writeFileSync(path.join(realRoot, '15-valid-bad-meta', 'meta.json'), '{not-valid-json', 'utf8');

    const p = (...segs) => path.join(realRoot, ...segs);
    const reservedFile = p('05-reserved-file', 'settings.json');
    const reservedKeys = new Set([reservedFile, reservedFile.toLowerCase()]);

    const customFs = createRealFsWrapper({
      promises: {
        lstat: async (target, opts) => {
          if (target === p('01-lstat-err-dir')) throw makeFsError('EACCES', 'dir lstat err');
          if (target === p('02-sym-dir')) return makeFakeStat({ isSymbolicLink: true });
          if (target === p('07-file-stat-err', 'settings.json') && !opts) throw makeFsError('EACCES', 'file lstat err');
          if (target === p('08-file-sym', 'settings.json')) return makeFakeStat({ isSymbolicLink: true });
          return fs.promises.lstat(target, opts);
        },
        realpath: async (target) => {
          if (target === p('03-realpath-err-dir')) throw makeFsError('EIO', 'dir realpath err');
          if (target === p('04-escape-dir')) return path.join(path.dirname(realRoot), 'outside-dir');
          if (target === p('10-file-realpath-err', 'settings.json')) throw makeFsError('EIO', 'file realpath err');
          if (target === p('11-file-escape', 'settings.json')) return path.join(realRoot, 'outside-file.json');
          return fs.promises.realpath(target);
        },
        open: async (target, flags, mode) => {
          if (target === p('13-file-toctou-gone', 'settings.json')) throw makeFsError('ENOENT', 'vanished');
          return fs.promises.open(target, flags, mode);
        },
      },
    });

    const snap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      {
        kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES,
        rootDir: realRoot,
        fileName: 'settings.json',
        metaFileName: 'meta.json',
        maxPlugins: 50,
      },
      1024,
      { reservedKeys, fsImpl: customFs }
    );
    assert.equal(snap.ok, true);
    assert.equal(snap.status, CONFIG_SNAPSHOT_STATUSES.OK);
    assert.equal(snap.truncated, false);

    const byId = new Map(snap.items.map((item) => [item.pluginId, item]));
    assert.equal(byId.get('01-lstat-err-dir').reason, 'ERR_CONFIG_STAT_FAILED');
    assert.equal(byId.get('02-sym-dir').reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    assert.equal(byId.get('03-realpath-err-dir').reason, 'ERR_CONFIG_REALPATH_FAILED');
    assert.equal(byId.get('04-escape-dir').reason, 'ERR_CONFIG_REALPATH_ESCAPE');
    assert.equal(byId.get('05-reserved-file').reason, 'ERR_CONFIG_RESERVED_PATH');
    assert.equal(byId.has('06-missing-file'), false);
    assert.equal(byId.get('07-file-stat-err').reason, 'ERR_CONFIG_STAT_FAILED');
    assert.equal(byId.get('08-file-sym').reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    assert.equal(byId.get('09-file-dir').reason, 'ERR_CONFIG_NOT_REGULAR_FILE');
    assert.equal(byId.get('10-file-realpath-err').reason, 'ERR_CONFIG_REALPATH_FAILED');
    assert.equal(byId.get('11-file-escape').reason, 'ERR_CONFIG_REALPATH_ESCAPE');
    assert.equal(byId.get('12-file-too-large').reason, 'ERR_CONFIG_FILE_TOO_LARGE');
    assert.equal(byId.has('13-file-toctou-gone'), false);

    assert.equal(byId.get('14-valid-with-meta').status, CONFIG_SNAPSHOT_STATUSES.OK);
    assert.deepEqual(byId.get('14-valid-with-meta').data, { ok: true });
    assert.deepEqual(byId.get('14-valid-with-meta').meta, { displayName: 'Plugin Fourteen', version: '1.4.0' });

    assert.equal(byId.get('15-valid-bad-meta').status, CONFIG_SNAPSHOT_STATUSES.OK);
    assert.equal(byId.get('15-valid-bad-meta').meta, undefined);

    // Sync sibling meta invalid JSON catch path
    const syncBadMeta = readPluginFilesScopeSnapshot(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: realRoot, fileName: 'settings.json', metaFileName: 'meta.json' },
      4096
    );
    const syncItem15 = syncBadMeta.items.find((it) => it.pluginId === '15-valid-bad-meta');
    assert.equal(syncItem15.status, CONFIG_SNAPSHOT_STATUSES.OK);
    assert.equal(syncItem15.meta, undefined);

    // Truncation when scannedDirs exceeds maxPlugins
    const truncSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      {
        kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES,
        rootDir: realRoot,
        fileName: 'settings.json',
        maxPlugins: 2,
      },
      1024
    );
    assert.equal(truncSnap.ok, true);
    assert.equal(truncSnap.truncated, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('remote-bridge-server: lock busy, sentinel symlink rejection, and lock FS error propagate cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0194', async () => {
  const tmpDir = makeTempDir('extenra-rb-lock-');
  try {
    // 1. LOCK_BUSY via active legacy regular file lock
    const busyCfgPath = path.join(tmpDir, 'busy-bridge.json');
    const busyBridge = createRemoteBridgeServer({ configPath: busyCfgPath });
    const busyBefore = busyBridge.getStatus({ includeSecrets: true });
    fs.writeFileSync(`${path.resolve(busyCfgPath)}.lock`, 'busy', 'utf8');

    assert.equal((await busyBridge.configure({ publicUrl: 'https://busy.example.test' })).reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
    assert.equal(busyBridge.rotateToken().reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
    assert.equal((await busyBridge.rotateTokenAsync()).reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
    assert.equal(busyBridge.getStatus({ includeSecrets: true }).token, busyBefore.token);
    await busyBridge.dispose();

    // 2. SYMLINK_REJECTED via directory sentinel
    const sentinelCfgPath = path.join(tmpDir, 'sentinel-bridge.json');
    const sentinelBridge = createRemoteBridgeServer({ configPath: sentinelCfgPath });
    fs.mkdirSync(`${path.resolve(sentinelCfgPath)}.lock.target`);

    assert.equal(
      (await sentinelBridge.configure({ publicUrl: 'https://sentinel.example.test' })).reason,
      'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE'
    );
    assert.equal(sentinelBridge.rotateToken().reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
    assert.equal((await sentinelBridge.rotateTokenAsync()).reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
    await sentinelBridge.dispose();

    // 3. FS_ERROR fallback via overlong filename
    const overlongCfgPath = path.join(tmpDir, `${'b'.repeat(300)}.json`);
    const fsErrBridge = createRemoteBridgeServer({ configPath: overlongCfgPath });
    assert.equal(
      (await fsErrBridge.configure({ publicUrl: 'https://fserr.example.test' })).reason,
      'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED'
    );
    assert.equal(fsErrBridge.rotateToken().reason, 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED');
    assert.equal((await fsErrBridge.rotateTokenAsync()).reason, 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED');
    await fsErrBridge.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('plugin-storage-store: readBucketAsync maps TOCTOU symlink, hardlink, non-regular, quota, and I/O failures plus sync fallback', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0195', async () => {
  const tmpDir = makeTempDir('extenra-pstore-read-');
  try {
    const pluginId = 'com.example.kv';
    const filePath = path.join(fs.realpathSync.native(tmpDir), `${pluginId}.json`);
    fs.writeFileSync(filePath, JSON.stringify({ k: { v: 'val', exp: null } }), 'utf8');

    // Sync-only fsImpl fallback for readBucketAsync & writeBucketAsync
    const syncStore = createPluginStorageStore({ storageDir: tmpDir, fsImpl: createSyncOnlyFsProxy() });
    const writeSyncFallback = await syncStore.writeBucketAsync(pluginId, JSON.stringify({ a: { v: 1, exp: null } }));
    assert.equal(writeSyncFallback.ok, true);
    const readSyncFallback = await syncStore.readBucketAsync(pluginId);
    assert.equal(readSyncFallback.ok, true);
    assert.equal(Object.getPrototypeOf(readSyncFallback.data), null);
    assert.deepEqual({ ...readSyncFallback.data }, { a: { v: 1, exp: null } });

    // Helper: pass first lstat (resolvePluginFileAsync) as regular file, swap second lstat (readFileBoundedNoFollowAsync)
    async function runToctouRead(secondStatOrErr) {
      let fileLstatCount = 0;
      const wrappedFs = createRealFsWrapper({
        promises: {
          lstat: async (p, opts) => {
            if (path.resolve(p) === filePath) {
              fileLstatCount += 1;
              if (fileLstatCount === 2) {
                if (secondStatOrErr instanceof Error) throw secondStatOrErr;
                return secondStatOrErr;
              }
            }
            return fs.promises.lstat(p, opts);
          },
        },
      });
      const store = createPluginStorageStore({ storageDir: tmpDir, fsImpl: wrappedFs });
      return store.readBucketAsync(pluginId);
    }

    const symRes = await runToctouRead(makeFakeStat({ isSymbolicLink: true, bigint: true }));
    assert.deepEqual(symRes, { ok: false, data: null, reason: 'ERR_STORAGE_SYMLINK_FORBIDDEN' });

    const hardlinkRes = await runToctouRead(makeFakeStat({ isFile: true, nlink: 2, size: 32, bigint: true }));
    assert.deepEqual(hardlinkRes, { ok: false, data: null, reason: 'ERR_STORAGE_HARDLINK_FORBIDDEN' });

    const nonRegRes = await runToctouRead(makeFakeStat({ isDirectory: true, bigint: true }));
    assert.deepEqual(nonRegRes, { ok: false, data: null, reason: 'ERR_STORAGE_NOT_REGULAR_FILE' });

    const ioRes = await runToctouRead(makeFsError('EIO', 'disk read error'));
    assert.deepEqual(ioRes, { ok: false, data: null, reason: 'ERR_STORAGE_READ_FAILED' });

    // Oversized file on disk exceeds maxBytes
    fs.writeFileSync(filePath, JSON.stringify({ big: { v: 'z'.repeat(1500), exp: null } }), 'utf8');
    const storeNormal = createPluginStorageStore({ storageDir: tmpDir });
    const overRes = await storeNormal.readBucketAsync(pluginId, { maxBytes: 1024 });
    assert.deepEqual(overRes, { ok: false, data: null, reason: 'ERR_STORAGE_QUOTA_EXCEEDED' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('secrets-vault: lock error mapping rejects LOCK_BUSY, sentinel symlink, and lock FS failures cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0196', async () => {
  const tmpDir = makeTempDir('extenra-vault-lock-');
  try {
    const vaultPath = path.join(tmpDir, 'secrets-vault.json');
    const lockPath = `${vaultPath}.lock`;
    const binding = { maxKeys: 4, maxBytes: 4096, allowRead: true };
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const vault = createSecretsVault({ vaultPath, safeStorage: fakeSafeStorage });

    // 1. LOCK_BUSY via live lock holder
    const held = acquireExclusiveLockDetailed(lockPath, { ownerMeta: { pid: process.pid, host: 'test' } });
    assert.equal(held.ok, true);
    try {
      const busySync = vault.setSecret('com.example.sec', binding, 'apiKey', 'secret-val-1');
      assert.equal(busySync.ok, false);
      assert.equal(busySync.reason, 'ERR_SECRETS_VAULT_LOCK_BUSY');
      const busyAsync = await vault.setSecretAsync('com.example.sec', binding, 'apiKey', 'secret-val-1');
      assert.equal(busyAsync.ok, false);
      assert.equal(busyAsync.reason, 'ERR_SECRETS_VAULT_LOCK_BUSY');
    } finally {
      releaseExclusiveLock(lockPath, held.token);
    }

    // 2. Symlink/junction at lockPath maps to SYMLINK_REJECTED -> ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN
    const decoyDir = path.join(tmpDir, 'lock-decoy');
    fs.mkdirSync(decoyDir, { recursive: true });
    fs.symlinkSync(decoyDir, lockPath, 'junction');
    try {
      const symSync = vault.setSecret('com.example.sec', binding, 'apiKey', 'secret-val-2');
      assert.equal(symSync.ok, false);
      assert.equal(symSync.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
      const symAsync = await vault.deleteSecretAsync('com.example.sec', binding, 'apiKey');
      assert.equal(symAsync.ok, false);
      assert.equal(symAsync.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }

    // 3. Parent path is a regular file (unsafe non-directory ancestor) -> ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN
    const fileAsDir = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    const badVault = createSecretsVault({
      vaultPath: path.join(fileAsDir, 'vault.json'),
      safeStorage: fakeSafeStorage,
    });
    const fsErrSync = badVault.setSecret('com.example.sec', binding, 'apiKey', 'secret-val-3');
    assert.equal(fsErrSync.ok, false);
    assert.equal(fsErrSync.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
