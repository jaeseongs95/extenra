'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  syncPluginDirectoryPreservingData,
  isPidAlive,
  acquirePluginSyncLock,
  releasePluginSyncLock,
  LINK_TYPE_DIR,
} = require('./v373-sync-lock-atomicity.helpers');
veridgerKind('SEC');

test('TC-V373-LOCK-01: isPidAlive, acquirePluginSyncLock, releasePluginSyncLock & stale/symlink/contention guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0066', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v373-lock-'));
  try {
    assert.equal(isPidAlive(process.pid), true);
    assert.equal(isPidAlive(0), false);
    assert.equal(isPidAlive(-10), false);
    assert.equal(isPidAlive(NaN), false);
    assert.equal(isPidAlive(99999999), false);

    // 1. Live lock prevents concurrent acquisition (ERR_PLUGIN_SYNC_LOCK_BUSY)
    const now = 1_700_000_000_000;
    const lock1 = acquirePluginSyncLock(root, 'demo-plugin', { nowFn: () => now });
    assert.ok(fs.existsSync(lock1.lockPath));
    assert.throws(
      () => acquirePluginSyncLock(root, 'demo-plugin', { nowFn: () => now + 5000 }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );

    // Wrong token holder cannot delete lock1
    releasePluginSyncLock({ lockPath: lock1.lockPath, token: 'wrong-token', fsSync: fs });
    assert.equal(fs.existsSync(lock1.lockPath), true);

    // Correct token holder releases lock1 cleanly
    releasePluginSyncLock(lock1);
    assert.equal(fs.existsSync(lock1.lockPath), false);
    releasePluginSyncLock(null);

    // 2. Dead PID lock is reclaimed automatically
    const deadLockPath = path.join(root, '.dead-pid-plugin.extenra-sync.lock');
    fs.writeFileSync(deadLockPath, JSON.stringify({ pid: 99999999, token: 'deadtok', acquiredAt: now }), 'utf8');
    const lockReclaimed = acquirePluginSyncLock(root, 'dead-pid-plugin', {
      isPidAliveFn: () => false,
      nowFn: () => now + 100,
    });
    assert.notEqual(lockReclaimed.token, 'deadtok');
    releasePluginSyncLock(lockReclaimed);

    // 3. Live PID but expired age (> staleMs) is also reclaimed safely
    const staleAgePath = path.join(root, '.stale-age-plugin.extenra-sync.lock');
    fs.writeFileSync(staleAgePath, JSON.stringify({ pid: process.pid, token: 'oldtok', acquiredAt: now - 120000 }), 'utf8');
    const lockExpired = acquirePluginSyncLock(root, 'stale-age-plugin', {
      staleMs: 60000,
      isPidAliveFn: () => true,
      nowFn: () => now,
    });
    assert.notEqual(lockExpired.token, 'oldtok');
    releasePluginSyncLock(lockExpired);

    // 4. Malformed lock JSON with missing PID relies on mtime/acquiredAt -> reclaimed when stale, busy when fresh
    const corruptLockPath = path.join(root, '.corrupt-plugin.extenra-sync.lock');
    fs.writeFileSync(corruptLockPath, '{not-json', 'utf8');
    assert.throws(
      () => acquirePluginSyncLock(root, 'corrupt-plugin', { staleMs: 60000, nowFn: () => Date.now() }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
    const lockCorruptReclaimed = acquirePluginSyncLock(root, 'corrupt-plugin', {
      staleMs: 1000,
      nowFn: () => Date.now() + 100000,
    });
    releasePluginSyncLock(lockCorruptReclaimed);

    // 5. Directory or junction/symlink at lock path fails closed with ERR_SYMLINK_NOT_ALLOWED
    const dirLockPath = path.join(root, '.dir-plugin.extenra-sync.lock');
    fs.mkdirSync(dirLockPath, { recursive: true });
    assert.throws(
      () => acquirePluginSyncLock(root, 'dir-plugin'),
      /ERR_SYMLINK_NOT_ALLOWED/
    );

    const extTarget = path.join(root, 'ext-target');
    fs.mkdirSync(extTarget, { recursive: true });
    const symLockPath = path.join(root, '.sym-plugin.extenra-sync.lock');
    fs.symlinkSync(extTarget, symLockPath, LINK_TYPE_DIR);
    assert.throws(
      () => acquirePluginSyncLock(root, 'sym-plugin'),
      /ERR_SYMLINK_NOT_ALLOWED/
    );

    // 6. Non-EEXIST write failure rethrows directly; vanished lock race retries; double stale EEXIST fails closed; racing symlink throws
    assert.throws(
      () =>
        acquirePluginSyncLock(root, 'eacces-plugin', {
          fsSync: {
            mkdirSync() {},
            lstatSync() {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            },
            writeFileSync() {
              throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
            },
          },
        }),
      /EACCES/
    );

    let raceWriteCalls = 0;
    const raceHandle = acquirePluginSyncLock(root, 'race-vanish-plugin', {
      fsSync: {
        ...fs,
        lstatSync(p) {
          if (raceWriteCalls === 1 && String(p).endsWith('.extenra-sync.lock')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          }
          return fs.lstatSync(p);
        },
        openSync(p, flags, mode) {
          if (String(p).endsWith('.extenra-sync.lock') && flags === 'wx') {
            raceWriteCalls += 1;
            if (raceWriteCalls === 1) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
          }
          return fs.openSync(p, flags, mode);
        },
      },
    });
    assert.equal(raceWriteCalls, 2);
    releasePluginSyncLock(raceHandle);

    assert.throws(
      () =>
        acquirePluginSyncLock(root, 'double-eexist-plugin', {
          isPidAliveFn: () => false,
          fsSync: {
            mkdirSync() {},
            lstatSync(p) {
              if (!String(p).endsWith('.extenra-sync.lock')) return fs.lstatSync(p);
              return { isSymbolicLink: () => false, isFile: () => true, mtimeMs: 0 };
            },
            readFileSync() {
              return JSON.stringify({ pid: 99999999, token: 't', acquiredAt: 0 });
            },
            unlinkSync() {},
            writeFileSync() {
              throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
            },
          },
        }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );

    let symRaceChecks = 0;
    assert.throws(
      () =>
        acquirePluginSyncLock(root, 'race-sym-plugin', {
          fsSync: {
            mkdirSync() {},
            lstatSync() {
              symRaceChecks += 1;
              if (symRaceChecks === 1) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
              return { isSymbolicLink: () => true, isFile: () => false };
            },
            writeFileSync() {
              throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
            },
          },
        }),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

test('TC-V373-COPY-CLEANUP-01: syncPluginDirectoryPreservingData cleans stageDir when copyDirectoryContentsNoSymlink throws on fresh & existing installs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0067', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v373-copyfail-'));
  try {
    const pluginsDir = path.join(root, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });

    const badStaged = path.join(root, 'bad-staged');
    fs.mkdirSync(badStaged, { recursive: true });
    fs.writeFileSync(path.join(badStaged, 'ok.js'), 'ok', 'utf8');
    fs.writeFileSync(path.join(badStaged, 'boom.js'), 'boom', 'utf8');

    const failOnBoomFs = {
      ...fs,
      writeFileSync(p, data, opts) {
        if (path.basename(String(p)).startsWith('.boom.js.tmp.')) {
          throw Object.assign(new Error('ENOSPC: disk full'), { code: 'ENOSPC' });
        }
        return fs.writeFileSync(p, data, opts);
      },
    };

    // 1. Fresh install copy failure cleans stageDir and lock
    const freshTarget = path.join(pluginsDir, 'fresh-fail');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(badStaged, freshTarget, { fsSync: failOnBoomFs }),
      /ENOSPC/
    );
    assert.deepEqual(fs.readdirSync(pluginsDir), []);

    // 2. Existing target copy failure cleans stageDir, does NOT fall back to in-place overwrite, and leaves target intact
    const existingTarget = path.join(pluginsDir, 'existing-fail');
    fs.mkdirSync(path.join(existingTarget, 'data'), { recursive: true });
    fs.writeFileSync(path.join(existingTarget, 'ok.js'), 'original-ok', 'utf8');
    fs.writeFileSync(path.join(existingTarget, 'data', 'cfg.json'), '{"v":1}', 'utf8');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(badStaged, existingTarget, { fsSync: failOnBoomFs }),
      /ENOSPC/
    );
    assert.deepEqual(fs.readdirSync(pluginsDir), ['existing-fail']);
    assert.equal(fs.readFileSync(path.join(existingTarget, 'ok.js'), 'utf8'), 'original-ok');
    assert.equal(fs.readFileSync(path.join(existingTarget, 'data', 'cfg.json'), 'utf8'), '{"v":1}');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));
