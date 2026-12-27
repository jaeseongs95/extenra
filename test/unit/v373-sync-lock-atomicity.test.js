'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  installAddonFromGitHub,
  syncPluginDirectoryPreservingData,
  syncInPlacePreservingData,
  sweepStalePluginTempDirs,
  isPidAlive,
  acquirePluginSyncLock,
  releasePluginSyncLock,
} = require('../../src/runtime/main/github-addon-installer');
const { applyHostUpdate } = require('../../src/runtime/main/host-self-updater');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const LINK_TYPE_DIR = process.platform === 'win32' ? 'junction' : 'dir';

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function buildFakeRuntimeArchive({ version = '3.7.3', corruptManifest = false } = {}) {
  const files = {
    'main/init-main.js': `'use strict'; module.exports = { version: '${version}' };\n`,
    'preload/preload-bridge.cjs': "'use strict';\n",
    'renderer/kernel-bundle.cjs': "globalThis.__addonHostKernel = { boot() {} };\n",
    'tools/build-remote-cli.cjs': "'use strict';\n",
  };
  const manifestFiles = {};
  const hasher = crypto.createHash('sha256');
  const keys = Object.keys(files).sort();
  for (const rel of keys) {
    const hex = sha256(files[rel]);
    manifestFiles[rel] = hex;
    hasher.update(`${rel}\0${hex}\n`, 'utf8');
  }
  const buildSha256 = hasher.digest('hex');
  const buildSha8 = corruptManifest ? 'deadbeef' : buildSha256.slice(0, 8);
  const buildManifest = {
    schemaVersion: 1,
    buildSha8,
    buildSha256: corruptManifest ? '0'.repeat(64) : buildSha256,
    fileCount: keys.length,
    files: manifestFiles,
  };
  const tarEntries = [
    { name: `extenra-v${version}/package.json`, content: JSON.stringify({ name: 'extenra', version }) + '\n' },
    { name: `extenra-v${version}/dist/runtime/build-manifest.json`, content: JSON.stringify(buildManifest, null, 2) + '\n' },
  ];
  for (const rel of keys) {
    tarEntries.push({ name: `extenra-v${version}/dist/runtime/${rel}`, content: files[rel] });
  }
  const tarBuf = buildDeterministicTarGz(tarEntries);
  return { tarBuf, buildSha8, buildSha256 };
}

function writeValidLoaderShim(hostDataDir, { hostVersion = '3.7.2', buildSha8 = '11223344' } = {}) {
  const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
  const src = buildHostLoaderScriptSource(
    {
      HOST_DATA_DIR: hostDataDir,
      LOADER_SCRIPT_PATH: loaderPath,
      ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
      PLUGINS_ROOT_DIR: path.join(hostDataDir, 'plugins'),
      CONFIG_JSON_PATH: path.join(hostDataDir, 'mcp_config.json'),
    },
    ANTIGRAVITY_HOST_PROFILE,
    {
      hostVersion,
      buildSha8,
      runtimeEntryDir: path.join(hostDataDir, 'runtime', buildSha8),
    }
  );
  fs.mkdirSync(hostDataDir, { recursive: true });
  fs.writeFileSync(loaderPath, src, 'utf8');
  return loaderPath;
}

test('TC-V373-LOCK-01: isPidAlive, acquirePluginSyncLock, releasePluginSyncLock & stale/symlink/contention guards', () => {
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
});

test('TC-V373-SWEEP-01: sweepStalePluginTempDirs preserves live-PID/fresh dirs and sweeps dead-PID/aged/locked orphans; installAddonFromGitHub honors shared lock', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v373-sweep-'));
  try {
    const pluginsDir = path.join(root, 'plugins');
    const addonsDir = path.join(root, 'addons');
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });

    const liveStage = path.join(pluginsDir, `.demo-addon.extenra-stage.${process.pid}.aaaa1111`);
    const liveBak = path.join(pluginsDir, `.demo-addon.extenra-bak.${process.pid}.bbbb2222`);
    const deadStage = path.join(pluginsDir, '.demo-addon.extenra-stage.99999999.dead1111');
    const freshLegacy = path.join(pluginsDir, '.demo-addon.extenra-stage.legacy');
    fs.mkdirSync(liveStage, { recursive: true });
    fs.mkdirSync(liveBak, { recursive: true });
    fs.mkdirSync(deadStage, { recursive: true });
    fs.mkdirSync(freshLegacy, { recursive: true });
    fs.writeFileSync(path.join(liveBak, 'keep.txt'), 'alive', 'utf8');

    // Unsynchronized sweep (lockHeld: false) keeps live-PID dirs AND fresh non-PID dirs, removes dead-PID dir
    await sweepStalePluginTempDirs(pluginsDir, 'demo-addon', {
      lockHeld: false,
      staleAgeMs: 300000,
      isPidAliveFn: (pid) => pid === process.pid,
      nowFn: () => Date.now(),
    });
    assert.equal(fs.existsSync(liveStage), true);
    assert.equal(fs.existsSync(liveBak), true);
    assert.equal(fs.existsSync(freshLegacy), true);
    assert.equal(fs.existsSync(deadStage), false);

    // Synchronized sweep (lockHeld: true) removes legacy non-PID dir while STILL preserving live-PID dirs from other active processes
    await sweepStalePluginTempDirs(pluginsDir, 'demo-addon', {
      lockHeld: true,
      isPidAliveFn: (pid) => pid === process.pid,
    });
    assert.equal(fs.existsSync(liveStage), true);
    assert.equal(fs.existsSync(liveBak), true);
    assert.equal(fs.existsSync(freshLegacy), false);

    // Missing parentDir returns cleanly; legacy 3rd-arg fs.promises form sweeps expired non-PID dirs; non-matching siblings stay
    await sweepStalePluginTempDirs(path.join(root, 'missing-plugins-parent'), 'demo-addon');
    const unrelatedDir = path.join(pluginsDir, 'other-dir');
    const agedNonPid = path.join(pluginsDir, '.demo-addon.extenra-bak.old-unpid');
    fs.mkdirSync(unrelatedDir, { recursive: true });
    fs.mkdirSync(agedNonPid, { recursive: true });
    await sweepStalePluginTempDirs(pluginsDir, 'demo-addon', fs.promises);
    assert.equal(fs.existsSync(agedNonPid), true);
    assert.equal(fs.existsSync(unrelatedDir), true);
    await sweepStalePluginTempDirs(pluginsDir, 'demo-addon', {
      lockHeld: false,
      staleAgeMs: 1000,
      nowFn: () => Date.now() + 600000,
      isPidAliveFn: (pid) => pid === process.pid,
    });
    assert.equal(fs.existsSync(agedNonPid), false);
    assert.equal(fs.existsSync(unrelatedDir), true);

    // Sync lock contention rejects concurrent syncPluginDirectoryPreservingData & installAddonFromGitHub without touching data/
    const targetPlugin = path.join(pluginsDir, 'busy-plugin');
    fs.mkdirSync(path.join(targetPlugin, 'data'), { recursive: true });
    fs.writeFileSync(path.join(targetPlugin, 'data', 'prefs.json'), '{"safe":true}', 'utf8');
    const stagedSrc = path.join(root, 'staged-src');
    fs.mkdirSync(stagedSrc, { recursive: true });
    fs.writeFileSync(path.join(stagedSrc, 'addon-manifest.v3.json'), '{"pluginId":"busy-plugin","version":"1.0.0"}', 'utf8');

    const heldLock = acquirePluginSyncLock(pluginsDir, 'busy-plugin');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(stagedSrc, targetPlugin),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );

    const manifestObj = {
      schemaVersion: 4,
      pluginId: 'busy-plugin',
      displayName: 'Busy Plugin',
      version: '1.1.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    };
    const pluginTar = buildDeterministicTarGz([
      { name: 'repo-main/addon-manifest.v4.json', content: Buffer.from(JSON.stringify(manifestObj, null, 2) + '\n', 'utf8') },
      { name: 'repo-main/dist/renderer.js', content: Buffer.from('module.exports = () => {};\n', 'utf8') },
    ]);
    const installRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/busy-plugin',
      expectedPluginId: 'busy-plugin',
      addonsDir,
      pluginsRootDir: pluginsDir,
      profile: {
        id: 'antigravity-desktop',
        compatibleHostProfiles: ['antigravity-desktop'],
        supportedCapabilities: ['renderer'],
      },
      hostVersion: '3.7.3',
      trustedSourcesPolicy: {
        schemaVersion: 1,
        mode: 'strict',
        allowPrerelease: false,
        requireImmutableRelease: true,
        requireSignedRelease: false,
        allowUnverifiedBranchTarball: true,
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      },
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: { tag_name: 'v1.1.0', draft: false, prerelease: false, assets: [] },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: pluginTar }),
    });
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'ERR_PLUGIN_SYNC_LOCK_BUSY');
    assert.equal(fs.readFileSync(path.join(targetPlugin, 'data', 'prefs.json'), 'utf8'), '{"safe":true}');
    releasePluginSyncLock(heldLock);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('TC-V373-COPY-CLEANUP-01: syncPluginDirectoryPreservingData cleans stageDir when copyDirectoryContentsNoSymlink throws on fresh & existing installs', async () => {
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
});

test('TC-V373-HOST-ATOM-01: applyHostUpdate cleans stageTmp on staged validation failure, preserves corrupted runtime until swap, and rolls back on loader failure', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v373-hostatom-'));
  try {
    // 1. Corrupted build-manifest in extracted runtime fails before touching pre-existing runtime dir & cleans stageTmp
    const hostDir1 = path.join(root, 'host-corrupt-stage');
    const { tarBuf: badTar, buildSha8 } = buildFakeRuntimeArchive({ version: '3.9.1', corruptManifest: true });
    writeValidLoaderShim(hostDir1, { hostVersion: '3.7.2', buildSha8: '11223344' });
    const preRt1 = path.join(hostDir1, 'runtime', buildSha8);
    fs.mkdirSync(preRt1, { recursive: true });
    fs.writeFileSync(path.join(preRt1, 'keep.txt'), 'before', 'utf8');

    const corruptRes = await applyHostUpdate({
      currentHostVersion: '3.7.2',
      hostDataDir: hostDir1,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.1', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: badTar }),
    });
    assert.equal(corruptRes.ok, false);
    assert.match(String(corruptRes.reason || ''), /^ERR_RUNTIME_/);
    assert.equal(fs.readFileSync(path.join(preRt1, 'keep.txt'), 'utf8'), 'before');
    assert.equal(
      fs.readdirSync(path.join(hostDir1, 'runtime')).some((n) => n.startsWith('.stage.') || n.startsWith('.bak.')),
      false
    );

    // 2. Replacing corrupted pre-existing targetRuntimeDir succeeds atomically with zero .stage/.bak leftovers
    const hostDir2 = path.join(root, 'host-replace-success');
    const { tarBuf: goodTar, buildSha8: goodSha8 } = buildFakeRuntimeArchive({ version: '3.9.2' });
    writeValidLoaderShim(hostDir2, { hostVersion: '3.7.2', buildSha8: '11223344' });
    const preRt2 = path.join(hostDir2, 'runtime', goodSha8);
    fs.mkdirSync(preRt2, { recursive: true });
    fs.writeFileSync(path.join(preRt2, 'stale.txt'), 'corrupt-old', 'utf8');

    const okRes = await applyHostUpdate({
      currentHostVersion: '3.7.2',
      hostDataDir: hostDir2,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.2', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: goodTar }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.version, '3.9.2');
    assert.equal(fs.existsSync(path.join(preRt2, 'stale.txt')), false);
    assert.equal(fs.existsSync(path.join(preRt2, 'main', 'init-main.js')), true);
    assert.equal(
      fs.readdirSync(path.join(hostDir2, 'runtime')).some((n) => n.startsWith('.stage.') || n.startsWith('.bak.')),
      false
    );

    // 3. Catch-block rollback restores pre-existing targetRuntimeDir when backupLoader write fails after swap
    const hostDir3 = path.join(root, 'host-catch-rollback');
    const { tarBuf: tar393, buildSha8: sha393 } = buildFakeRuntimeArchive({ version: '3.9.3' });
    writeValidLoaderShim(hostDir3, { hostVersion: '3.7.2', buildSha8: '11223344' });
    fs.mkdirSync(path.join(hostDir3, 'addon-host-loader.prev.js'), { recursive: true });
    const preRt3 = path.join(hostDir3, 'runtime', sha393);
    fs.mkdirSync(preRt3, { recursive: true });
    fs.writeFileSync(path.join(preRt3, 'stale.txt'), 'catch-restore-me', 'utf8');

    const catchRbRes = await applyHostUpdate({
      currentHostVersion: '3.7.2',
      hostDataDir: hostDir3,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.3', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tar393 }),
    });
    assert.equal(catchRbRes.ok, false);
    assert.equal(catchRbRes.reason, 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK');
    assert.equal(fs.readFileSync(path.join(preRt3, 'stale.txt'), 'utf8'), 'catch-restore-me');
    assert.equal(
      fs.readdirSync(path.join(hostDir3, 'runtime')).some((n) => n.startsWith('.stage.') || n.startsWith('.bak.')),
      false
    );

    // 4. swapErr rollback (2nd rename stageTmp -> targetRuntimeDir fails) restores pre-existing runtimeBackupDir and cleans stageTmp in finally
    const hostDir4 = path.join(root, 'host-swap-err');
    const { tarBuf: tar394, buildSha8: sha394 } = buildFakeRuntimeArchive({ version: '3.9.4' });
    writeValidLoaderShim(hostDir4, { hostVersion: '3.7.2', buildSha8: '11223344' });
    const preRt4 = path.join(hostDir4, 'runtime', sha394);
    fs.mkdirSync(preRt4, { recursive: true });
    fs.writeFileSync(path.join(preRt4, 'stale.txt'), 'swap-err-restore', 'utf8');

    let renameCount4 = 0;
    const swapErrRes = await applyHostUpdate({
      currentHostVersion: '3.7.2',
      hostDataDir: hostDir4,
      fsPromises: {
        ...fs.promises,
        rename: async (src, dst) => {
          renameCount4 += 1;
          if (renameCount4 === 2) {
            throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
          }
          return fs.promises.rename(src, dst);
        },
      },
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.4', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tar394 }),
    });
    assert.equal(swapErrRes.ok, false);
    assert.equal(swapErrRes.reason, 'ERR_HOST_SELF_UPDATE_FAILED');
    assert.equal(fs.readFileSync(path.join(preRt4, 'stale.txt'), 'utf8'), 'swap-err-restore');
    assert.equal(
      fs.readdirSync(path.join(hostDir4, 'runtime')).some((n) => n.startsWith('.stage.') || n.startsWith('.bak.')),
      false
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});

test('TC-V373-INPLACE-DATA-01: syncInPlacePreservingData copies initial stagedDir/data when target data/ is absent, preserves existing data/, and rejects symlinked data/', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v373-inplacedata-'));
  try {
    const stagedDir = path.join(root, 'staged');
    fs.mkdirSync(path.join(stagedDir, 'dist'), { recursive: true });
    fs.mkdirSync(path.join(stagedDir, 'data', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'dist', 'renderer.js'), 'new-code', 'utf8');
    fs.writeFileSync(path.join(stagedDir, 'data', 'defaults.json'), '{"default":true}', 'utf8');
    fs.writeFileSync(path.join(stagedDir, 'data', 'nested', 'seed.txt'), 'seed-value', 'utf8');

    // 1. Target has NO data/ directory -> stagedDir/data MUST be copied cleanly (matches atomic-swap parity)
    const noDataTarget = path.join(root, 'target-no-data');
    fs.mkdirSync(path.join(noDataTarget, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(noDataTarget, 'dist', 'renderer.js'), 'old-code', 'utf8');
    fs.writeFileSync(path.join(noDataTarget, 'stale.txt'), 'remove-me', 'utf8');

    await syncInPlacePreservingData(stagedDir, noDataTarget);
    assert.equal(fs.readFileSync(path.join(noDataTarget, 'dist', 'renderer.js'), 'utf8'), 'new-code');
    assert.equal(fs.existsSync(path.join(noDataTarget, 'stale.txt')), false);
    assert.equal(fs.readFileSync(path.join(noDataTarget, 'data', 'defaults.json'), 'utf8'), '{"default":true}');
    assert.equal(fs.readFileSync(path.join(noDataTarget, 'data', 'nested', 'seed.txt'), 'utf8'), 'seed-value');

    // 2. Target ALREADY has data/ directory -> existing data/ MUST be preserved untouched
    const hasDataTarget = path.join(root, 'target-has-data');
    fs.mkdirSync(path.join(hasDataTarget, 'data'), { recursive: true });
    fs.writeFileSync(path.join(hasDataTarget, 'data', 'user.json'), '{"user":42}', 'utf8');
    fs.writeFileSync(path.join(hasDataTarget, 'data', 'defaults.json'), '{"default":false}', 'utf8');

    await syncInPlacePreservingData(stagedDir, hasDataTarget);
    assert.equal(fs.readFileSync(path.join(hasDataTarget, 'data', 'user.json'), 'utf8'), '{"user":42}');
    assert.equal(fs.readFileSync(path.join(hasDataTarget, 'data', 'defaults.json'), 'utf8'), '{"default":false}');
    assert.equal(fs.existsSync(path.join(hasDataTarget, 'data', 'nested')), false);

    // 3. Target data/ is a symlink/junction -> fails closed with ERR_SYMLINK_NOT_ALLOWED
    const extData = path.join(root, 'ext-data');
    fs.mkdirSync(extData, { recursive: true });
    fs.writeFileSync(path.join(extData, 'secret.txt'), 'untouched', 'utf8');
    const symDataTarget = path.join(root, 'target-sym-data');
    fs.mkdirSync(symDataTarget, { recursive: true });
    fs.symlinkSync(extData, path.join(symDataTarget, 'data'), LINK_TYPE_DIR);
    await assert.rejects(
      () => syncInPlacePreservingData(stagedDir, symDataTarget),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    assert.equal(fs.readFileSync(path.join(extData, 'secret.txt'), 'utf8'), 'untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
});
