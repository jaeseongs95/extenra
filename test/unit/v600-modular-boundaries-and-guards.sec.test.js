'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  makeTempDir,
} = require('./v600-modular-boundaries-and-guards.helpers');
veridgerKind('SEC');

test('TC-V600-68: secrets-vault symlink pre-realpath guard, snapshot mainHook junction walk, remote-bridge token-epoch & cross-instance RMW lock, and config-bridge plugin-files zero-sync async', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0197', async () => {
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const {
    snapshotRendererBundleInMemory,
    snapshotRendererBundleInMemoryAsync,
    computeBundleStatVector,
    computeBundleStatVectorAsync,
  } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { writeAtomicSync } = require('../../src/adapters/fs-lock-atomic');

  const tmpDir = makeTempDir('extenra-v600-68-');
  try {
    // 1. secrets-vault: dangling/live symlink rejected BEFORE realpath is ever called
    const vaultPath = path.join(tmpDir, 'vault-sym.json');
    let vaultRpCalls = 0;
    const symFs = {
      ...fs,
      lstatSync: (p, opts) => {
        if (String(p) === vaultPath) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
      realpathSync: (p, opts) => {
        if (String(p) === vaultPath) {
          vaultRpCalls += 1;
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        }
        return fs.realpathSync(p, opts);
      },
      promises: {
        ...fs.promises,
        lstat: async (p, opts) => {
          if (String(p) === vaultPath) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
        realpath: async (p, opts) => {
          if (String(p) === vaultPath) {
            vaultRpCalls += 1;
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return fs.promises.realpath(p, opts);
        },
      },
    };
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const symVault = createSecretsVault({ vaultPath, fsImpl: symFs, safeStorage: fakeSafeStorage });
    const binding = { pluginId: 'com.ex.v68', maxKeys: 32, maxBytes: 4096, allowRead: true };
    const syncSymRes = symVault.setSecret('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(syncSymRes.ok, false);
    assert.equal(syncSymRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    const asyncSymRes = await symVault.setSecretAsync('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(asyncSymRes.ok, false);
    assert.equal(asyncSymRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(vaultRpCalls, 0, 'realpath must never be invoked on symlink vault target');

    // 1b. secrets-vault TOCTOU write-path guard: read phase passes (ENOENT), then write-stage lstat observes dangling symlink BEFORE realpath
    const toctouSyncPath = path.join(tmpDir, 'vault-toctou-sync.json');
    let syncLstatHits = 0;
    let syncRpHits = 0;
    const toctouSyncFs = {
      ...fs,
      lstatSync: (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(toctouSyncPath)) {
          syncLstatHits += 1;
          if (syncLstatHits === 1) {
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
      realpathSync: (p, opts) => {
        if (path.resolve(String(p)) === path.resolve(toctouSyncPath)) {
          syncRpHits += 1;
          const e = new Error('ENOENT');
          e.code = 'ENOENT';
          throw e;
        }
        return fs.realpathSync(p, opts);
      },
    };
    const toctouSyncVault = createSecretsVault({ vaultPath: toctouSyncPath, fsImpl: toctouSyncFs, safeStorage: fakeSafeStorage });
    const toctouSyncRes = toctouSyncVault.setSecret('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(toctouSyncRes.ok, false, 'sync write stage must reject dangling symlink injected after read');
    assert.equal(toctouSyncRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(syncLstatHits, 2, 'sync test must reach prepareVaultWrite lstat stage');
    assert.equal(syncRpHits, 0, 'sync prepareVaultWrite must reject symlink before calling realpathSync');

    const toctouAsyncPath = path.join(tmpDir, 'vault-toctou-async.json');
    let asyncLstatHits = 0;
    let asyncRpHits = 0;
    const toctouAsyncFs = {
      ...fs,
      promises: {
        ...fs.promises,
        lstat: async (p, opts) => {
          if (path.resolve(String(p)) === path.resolve(toctouAsyncPath)) {
            asyncLstatHits += 1;
            if (asyncLstatHits === 1) {
              const e = new Error('ENOENT');
              e.code = 'ENOENT';
              throw e;
            }
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
        realpath: async (p, opts) => {
          if (path.resolve(String(p)) === path.resolve(toctouAsyncPath)) {
            asyncRpHits += 1;
            const e = new Error('ENOENT');
            e.code = 'ENOENT';
            throw e;
          }
          return fs.promises.realpath(p, opts);
        },
      },
    };
    const toctouAsyncVault = createSecretsVault({ vaultPath: toctouAsyncPath, fsImpl: toctouAsyncFs, safeStorage: fakeSafeStorage });
    const toctouAsyncRes = await toctouAsyncVault.setSecretAsync('com.ex.v68', binding, 'tok', 'sec');
    assert.equal(toctouAsyncRes.ok, false, 'async write stage must reject dangling symlink injected after read');
    assert.equal(toctouAsyncRes.reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal(asyncLstatHits, 2, 'async test must reach prepareVaultWriteAsync lstat stage');
    assert.equal(asyncRpHits, 0, 'async prepareVaultWriteAsync must reject symlink before calling realpath');

    // 2. renderer-bundle-snapshot: intermediate directory junction/symlink in mainHookScript rejected in both sync & async
    const plugDir = path.join(tmpDir, 'plug68');
    const outDir = path.join(tmpDir, 'outside-hooks');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(outDir, 'hook.js'), 'module.exports = {};\n', 'utf8');
    const juncPath = path.join(plugDir, 'hooks-link');
    fs.symlinkSync(outDir, juncPath, 'junction');
    const bSpec = { format: 'cjs', rootDir: 'src', entryFile: 'index.js' };
    assert.throws(
      () => snapshotRendererBundleInMemory(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );
    assert.equal(computeBundleStatVector(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }), null);
    assert.equal(await computeBundleStatVectorAsync(plugDir, bSpec, { mainHookScript: 'hooks-link/hook.js' }), null);

    // 3. remote-bridge-server: rotateToken during awaited configure() never resurrects revoked token
    const rbsCfg = path.join(tmpDir, 'rbs-race.json');
    const rbs = createRemoteBridgeServer({ configPath: rbsCfg });
    const cfgPromise = rbs.configure({ enabled: false, allowedOrigins: ['https://one.example'] });
    const rotRes = rbs.rotateToken();
    await cfgPromise;
    assert.equal(rotRes.ok, true);
    const savedRbs = JSON.parse(fs.readFileSync(rbsCfg, 'utf8'));
    assert.equal(savedRbs.token, rotRes.status.token, 'Disk config must preserve rotated token rather than stale pre-rotation token');
    await rbs.dispose();

    // 4. Cross-instance parallel writes to secrets-vault (2 instances x 12) and plugin-sources (2 instances x 8) lose 0 records
    const sharedVaultFile = path.join(tmpDir, 'shared-vault.json');
    const vA = createSecretsVault({ vaultPath: sharedVaultFile, safeStorage: fakeSafeStorage });
    const vB = createSecretsVault({ vaultPath: sharedVaultFile, safeStorage: fakeSafeStorage });
    const vJobs = [
      ...Array.from({ length: 12 }, (_, i) => vA.setSecretAsync('com.ex.v68', binding, `a_${i}`, `va_${i}`)),
      ...Array.from({ length: 12 }, (_, i) => vB.setSecretAsync('com.ex.v68', binding, `b_${i}`, `vb_${i}`)),
    ];
    const vAll = await Promise.all(vJobs);
    assert.equal(vAll.every((r) => r.ok === true), true);
    assert.equal((await vA.listSecretKeysAsync('com.ex.v68', binding)).keys.length, 24);

    const addonsDir = path.join(tmpDir, 'addons68');
    const pluginsRoot = path.join(tmpDir, 'plugins68');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });
    const uA = createUpdateManager({ hostDataDir: tmpDir, addonsDir, pluginsRootDir: pluginsRoot, disableScheduler: true });
    const uB = createUpdateManager({ hostDataDir: tmpDir, addonsDir, pluginsRootDir: pluginsRoot, disableScheduler: true });
    const uJobs = [
      ...Array.from({ length: 8 }, (_, i) => uA.recordPluginSourceAsync(`com.ex.ua${i}`, { source: { owner: 'trusted-owner', repo: `ua-${i}` } })),
      ...Array.from({ length: 8 }, (_, i) => uB.recordPluginSourceAsync(`com.ex.ub${i}`, { source: { owner: 'trusted-owner', repo: `ub-${i}` } })),
    ];
    const uAll = await Promise.all(uJobs);
    assert.equal(uAll.every((r) => r.ok === true), true);
    const psDisk = JSON.parse(fs.readFileSync(path.join(tmpDir, 'plugin-sources.json'), 'utf8'));
    assert.equal(Object.keys(psDisk.plugins).length, 16);
    await uA.dispose();
    await uB.dispose();

    // 5. config-bridge readScopeForPluginAsync('plugin-files') performs 0 sync FS calls & writeAtomicSync rejects hardlinked targets
    const pfDir = path.join(tmpDir, 'pf-scope');
    fs.mkdirSync(path.join(pfDir, 'com.ex.pf68'), { recursive: true });
    fs.writeFileSync(path.join(pfDir, 'com.ex.pf68', 'settings.json'), '{"hello":1}\n', 'utf8');
    let syncFsHits = 0;
    const trackedFs = {
      ...fs,
      lstatSync: (...a) => { syncFsHits += 1; return fs.lstatSync(...a); },
      readdirSync: (...a) => { syncFsHits += 1; return fs.readdirSync(...a); },
      openSync: (...a) => { syncFsHits += 1; return fs.openSync(...a); },
      readFileSync: (...a) => { syncFsHits += 1; return fs.readFileSync(...a); },
      promises: { ...fs.promises },
    };
    const cb68 = createConfigBridge({
      configScopes: { 'demo:pf': { kind: 'plugin-files', rootDir: pfDir, fileName: 'settings.json', access: 'ro', maxBytes: 4096 } },
      fsImpl: trackedFs,
    });
    const pfRes = await cb68.readScopeForPluginAsync('com.ex.pf68', { pluginId: 'com.ex.pf68', scopes: [{ scopeId: 'demo:pf', access: 'ro', maxBytes: 4096 }] }, 'demo:pf');
    assert.equal(pfRes.ok, true);
    assert.equal(syncFsHits, 0, 'readScopeForPluginAsync(plugin-files) must perform 0 sync FS calls');

    const hlOrig = path.join(tmpDir, 'atomic-orig.txt');
    const hlTarget = path.join(tmpDir, 'atomic-hl.txt');
    fs.writeFileSync(hlOrig, 'KEEP', 'utf8');
    fs.linkSync(hlOrig, hlTarget);
    assert.throws(() => writeAtomicSync(hlTarget, 'OVERWRITE'), /ERR_ATOMIC_WRITE_SYMLINK_REJECTED/);
    assert.equal(fs.readFileSync(hlOrig, 'utf8'), 'KEEP');
    fs.unlinkSync(hlTarget);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
