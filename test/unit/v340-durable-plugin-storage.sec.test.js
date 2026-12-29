'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  createPluginStorageStore,
  createStorageV3,
} = require('./v340-durable-plugin-storage.helpers');
veridgerKind('SEC');

test('TC-V340-06: plugin-storage-store & storage-v3 fault injection, TTL pruning, and defensive guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0047', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v340-faults-'));
  try {
    const storageDir = path.join(dir, 'plugin-storage');
    const store = createPluginStorageStore({ storageDir });
    assert.equal(store.getStatus().persistenceMode, 'host-file');
    assert.equal(createPluginStorageStore({ storageDir: null }).getStatus().persistenceMode, 'unavailable');

    // Directory occupying <pluginId>.json fails closed as non-regular/symlink
    fs.mkdirSync(path.join(storageDir, 'dir-plugin.json'), { recursive: true });
    assert.equal(store.readBucket('dir-plugin').reason, 'ERR_STORAGE_SYMLINK_FORBIDDEN');

    // Non-object JSON & oversized file on disk
    fs.writeFileSync(path.join(storageDir, 'arr-plugin.json'), '[1,2,3]', 'utf8');
    assert.equal(store.readBucket('arr-plugin').reason, 'ERR_STORAGE_INVALID_JSON');

    fs.writeFileSync(path.join(storageDir, 'big-plugin.json'), JSON.stringify({ k: { v: 'x'.repeat(2048), exp: null } }), 'utf8');
    assert.equal(store.readBucket('big-plugin', { maxBytes: 1024 }).reason, 'ERR_STORAGE_QUOTA_EXCEEDED');

    // Transient EBUSY rename retry succeeds on 2nd attempt; exhausted EBUSY cleans tmp file
    let renameCalls = 0;
    const retryStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        renameSync(from, to) {
          renameCalls += 1;
          if (renameCalls === 1) {
            const err = new Error('EBUSY');
            err.code = 'EBUSY';
            throw err;
          }
          return fs.renameSync(from, to);
        },
      },
    });
    assert.equal(retryStore.writeBucket('retry-ok', JSON.stringify({ a: { v: 1, exp: null } })).ok, true);
    assert.equal(renameCalls, 2);

    const failRenameStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        renameSync() {
          const err = new Error('EPERM');
          err.code = 'EPERM';
          throw err;
        },
      },
    });
    assert.equal(failRenameStore.writeBucket('retry-fail', JSON.stringify({ a: { v: 1, exp: null } })).reason, 'ERR_STORAGE_WRITE_FAILED');

    // Non-ENOENT lstat, realpath escape, and readSync fault paths
    const statErrStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (p.endsWith('stat-err.json')) {
            const err = new Error('EIO');
            err.code = 'EIO';
            throw err;
          }
          return fs.lstatSync(p, opts);
        },
      },
    });
    assert.equal(statErrStore.readBucket('stat-err').reason, 'ERR_STORAGE_STAT_FAILED');

    const escapeStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        realpathSync(p) {
          if (p.endsWith('retry-ok.json')) return path.join(dir, 'outside.json');
          return fs.realpathSync(p);
        },
      },
    });
    assert.equal(escapeStore.readBucket('retry-ok').reason, 'ERR_STORAGE_PATH_ESCAPE');

    const realpathFailStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        realpathSync(p) {
          if (p.endsWith('retry-ok.json')) throw new Error('EACCES');
          return fs.realpathSync(p);
        },
      },
    });
    assert.equal(realpathFailStore.readBucket('retry-ok').reason, 'ERR_STORAGE_REALPATH_FAILED');

    const nonRegFdStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        fstatSync: () => ({ isFile: () => false, size: 10 }),
      },
    });
    assert.equal(nonRegFdStore.readBucket('retry-ok').reason, 'ERR_STORAGE_NOT_REGULAR_FILE');

    const vanishedStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        openSync() {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
      },
    });
    assert.deepEqual(vanishedStore.readBucket('retry-ok').data, {});

    const readFailStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        openSync() {
          const err = new Error('EACCES');
          err.code = 'EACCES';
          throw err;
        },
      },
    });
    assert.equal(readFailStore.readBucket('retry-ok').reason, 'ERR_STORAGE_READ_FAILED');

    const dirFailStore = createPluginStorageStore({
      storageDir: path.join(dir, 'bad-dir'),
      fsImpl: {
        ...fs,
        mkdirSync() {
          throw new Error('EACCES');
        },
      },
    });
    assert.equal(dirFailStore.readBucket('any-plugin').reason, 'ERR_STORAGE_DIR_FAILED');

    // storage-v3: throwing getHostBridge, invalid hydrateBucket, and TTL expiry pruning on getAll()
    const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
    const storageSvc = createStorageV3(null, {
      getHostBridge: () => {
        throw new Error('BRIDGE_ERR');
      },
    });
    assert.equal(storageSvc.hydrateBucket('', {}), false);
    assert.equal(storageSvc.hydrateBucket('p-ttl', null), false);
    const pStore = storageSvc.createPluginStorage('p-ttl');
    assert.equal(pStore.getPersistenceMode(), 'memory');
    await pStore.set('short', 'gone', { ttlMs: 15 });
    await pStore.set('long', 'kept', { ttlMs: 60000 });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(await pStore.getAll(), { long: 'kept' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
