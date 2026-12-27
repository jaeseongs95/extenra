'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CORE_ERROR_CODES,
  CONFIG_SCOPE_KINDS,
  CONFIG_SNAPSHOT_STATUSES,
  ACCESS_MODES,
  TRUST_LEVELS,
  LOCK_ERROR_CODES,
} = require('../../src/core/domain-enums');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const {
  readPluginFilesScopeSnapshot,
  readPluginFilesScopeSnapshotAsync,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
const { verifyOrigBackupStrict } = require('../../src/adapters/electron/asar-patcher');
const {
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  unlinkTempNoFollowSafe,
} = require('../../src/adapters/fs-safety');
const { EventEmitter } = require('node:events');
const {
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
} = require('../../src/runtime/shared/renderer-bundle-snapshot');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  enqueueLockPathOp,
  withExclusiveFileLockSync,
  withExclusiveFileLockAsync,
} = require('../../src/adapters/fs-lock-atomic');

function makeTempDir(prefix) {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function makeFakeStat({
  isFile = false,
  isDirectory = false,
  isSymbolicLink = false,
  size = 0,
  nlink = 1,
  dev = 1,
  ino = 100,
  mtimeMs = Date.now(),
  bigint = false,
} = {}) {
  const numOrBig = (v) => (bigint ? BigInt(v) : Number(v));
  return {
    isFile: () => isFile,
    isDirectory: () => isDirectory,
    isSymbolicLink: () => isSymbolicLink,
    size: numOrBig(size),
    nlink: numOrBig(nlink),
    dev: numOrBig(dev),
    ino: numOrBig(ino),
    mtimeMs,
  };
}

function makeFsError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function createSyncOnlyFsProxy() {
  const proxy = {};
  for (const key of Object.keys(fs)) {
    if (key === 'promises') continue;
    proxy[key] = typeof fs[key] === 'function' ? fs[key].bind(fs) : fs[key];
  }
  return proxy;
}

function createRealFsWrapper(overrides = {}) {
  const fspBase = {};
  for (const key of Object.keys(fs.promises)) {
    fspBase[key] = typeof fs.promises[key] === 'function' ? fs.promises[key].bind(fs.promises) : fs.promises[key];
  }
  const syncBase = createSyncOnlyFsProxy();
  return {
    ...syncBase,
    ...(overrides.sync || {}),
    promises: {
      ...fspBase,
      ...(overrides.promises || {}),
    },
  };
}

function buildOversizedRemotePrefsJson(targetMaxBytes = 65536) {
  const addons = {};
  let i = 0;
  let payload = '';
  while (true) {
    const id = `com.example.addon-${String(i).padStart(4, '0')}`;
    addons[id] = { enabled: true, updatedAt: '2026-01-01T00:00:00.000Z' };
    const next = JSON.stringify({ schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z', addons }, null, 2) + '\n';
    if (Buffer.byteLength(next, 'utf8') > targetMaxBytes - 40) {
      delete addons[id];
      payload = JSON.stringify({ schemaVersion: 1, updatedAt: '2026-01-01T00:00:00.000Z', addons }, null, 2) + '\n';
      break;
    }
    i += 1;
  }
  assert.ok(Buffer.byteLength(payload, 'utf8') <= targetMaxBytes);
  return payload;
}

function buildOversizedHostPrefsJson(targetMaxBytes = 16384) {
  const netApprovals = {};
  let i = 0;
  let payload = '';
  while (true) {
    const id = `com.example.net-${String(i).padStart(4, '0')}`;
    netApprovals[id] = {
      approvedHttpsHosts: [`api-${i}.example.com`, `cdn-${i}.example.com`],
      loopbackPorts: [18000 + (i % 1000)],
    };
    const next =
      JSON.stringify(
        { schemaVersion: 1, hostLocale: 'en', netApprovals, updatedAt: '2026-01-01T00:00:00.000Z' },
        null,
        2
      ) + '\n';
    if (Buffer.byteLength(next, 'utf8') > targetMaxBytes - 60) {
      delete netApprovals[id];
      payload =
        JSON.stringify(
          { schemaVersion: 1, hostLocale: 'en', netApprovals, updatedAt: '2026-01-01T00:00:00.000Z' },
          null,
          2
        ) + '\n';
      break;
    }
    i += 1;
  }
  assert.ok(Buffer.byteLength(payload, 'utf8') <= targetMaxBytes);
  return payload;
}

function createTrustedBundleFixture(rootDir, pluginId, { withMainHook = true, brokenMainHook = false } = {}) {
  const addonsDir = path.join(rootDir, 'addons');
  const pluginsRootDir = path.join(rootDir, 'plugins');
  const pluginDir = path.join(pluginsRootDir, pluginId);
  const srcDir = path.join(pluginDir, 'src');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = function () { return 1; };\n', 'utf8');

  const entry = {
    rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
  };
  if (withMainHook) {
    entry.mainHookScript = 'main-hook.js';
    if (!brokenMainHook) {
      fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), 'module.exports = {};\n', 'utf8');
    } else {
      fs.mkdirSync(path.join(pluginDir, 'main-hook.js'));
    }
  }

  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId,
    displayName: 'Trusted Fixture',
    version: '1.0.0',
    trustLevel: TRUST_LEVELS.TRUSTED,
    capabilities: ['renderer'],
    entry,
  };
  fs.writeFileSync(path.join(addonsDir, `${pluginId}.json`), JSON.stringify(manifest, null, 2), 'utf8');
  return { addonsDir, pluginsRootDir, pluginDir, manifest };
}

// ============================================================================
// 1. host-admin-service: async remote bridge, clipboard, prefs, and trust
// ============================================================================

test('host-admin-service: rotateRemoteBridgeTokenAsync handles unavailable server, sync fallback, and failure propagation', async () => {
  const svcNoBridge = createHostAdminService({});
  const resMissing = await svcNoBridge.rotateRemoteBridgeTokenAsync();
  assert.equal(resMissing.ok, false);
  assert.equal(resMissing.reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');
  assert.ok(resMissing.state && typeof resMissing.state === 'object');

  const svcIncompleteBridge = createHostAdminService({ remoteBridgeServer: {} });
  const resIncomplete = await svcIncompleteBridge.rotateRemoteBridgeTokenAsync();
  assert.equal(resIncomplete.ok, false);
  assert.equal(resIncomplete.reason, 'ERR_REMOTE_BRIDGE_UNAVAILABLE');

  let syncRotateCalls = 0;
  let syncStatusCalls = 0;
  const svcSyncFallback = createHostAdminService({
    remoteBridgeServer: {
      rotateToken() {
        syncRotateCalls += 1;
        return { ok: true, reason: null };
      },
      getStatus(opts) {
        syncStatusCalls += 1;
        assert.equal(opts.includeSecrets, false);
        return { enabled: true, running: false, tokenHint: 'abc123...9999' };
      },
    },
  });
  const resSyncOk = await svcSyncFallback.rotateRemoteBridgeTokenAsync();
  assert.equal(resSyncOk.ok, true);
  assert.equal(resSyncOk.reason, null);
  assert.equal(syncRotateCalls, 1);
  assert.ok(syncStatusCalls >= 1);
  assert.equal(resSyncOk.remoteBridge.tokenHint, 'abc123...9999');

  const svcFail = createHostAdminService({
    remoteBridgeServer: {
      async rotateTokenAsync() {
        return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY' };
      },
      async getStatusAsync() {
        return { enabled: true, running: false };
      },
    },
  });
  const resFail = await svcFail.rotateRemoteBridgeTokenAsync();
  assert.equal(resFail.ok, false);
  assert.equal(resFail.reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
});

test('host-admin-service: copyRemotePairingCodeAsync and copyRemoteBundleUpdateUrlAsync enforce availability, missing secrets, sync fallback, and clipboard write errors', async () => {
  const diags = [];
  const recordDiag = (level, event, detail) => diags.push({ level, event, detail });

  // Unavailable remoteBridgeServer
  const svcNoBridge = createHostAdminService({ writeClipboardText: () => {}, recordDiag });
  assert.deepEqual(await svcNoBridge.copyRemotePairingCodeAsync(), {
    ok: false,
    reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE',
  });
  assert.deepEqual(await svcNoBridge.copyRemoteBundleUpdateUrlAsync(), {
    ok: false,
    reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE',
  });

  // Bridge object missing both getStatusAsync and getStatus
  const svcEmptyBridge = createHostAdminService({
    remoteBridgeServer: {},
    writeClipboardText: () => {},
    recordDiag,
  });
  assert.deepEqual(await svcEmptyBridge.copyRemotePairingCodeAsync(), {
    ok: false,
    reason: 'ERR_REMOTE_BRIDGE_UNAVAILABLE',
  });

  // Unavailable clipboard writer
  const svcNoClip = createHostAdminService({
    remoteBridgeServer: { async getStatusAsync() { return { pairingCode: 'PAIR-1', bundleUpdateUrl: 'http://127.0.0.1/b.js' }; } },
    writeClipboardText: null,
    recordDiag,
  });
  assert.deepEqual(await svcNoClip.copyRemotePairingCodeAsync(), {
    ok: false,
    reason: 'ERR_CLIPBOARD_UNAVAILABLE',
  });
  assert.deepEqual(await svcNoClip.copyRemoteBundleUpdateUrlAsync(), {
    ok: false,
    reason: 'ERR_CLIPBOARD_UNAVAILABLE',
  });

  // Sync getStatus fallback + missing value + success
  const copied = [];
  let statusPayload = { pairingCode: '', bundleUpdateUrl: null };
  const svcSyncBridge = createHostAdminService({
    remoteBridgeServer: {
      getStatus(opts) {
        assert.equal(opts.includeSecrets, true);
        return statusPayload;
      },
    },
    writeClipboardText: (txt) => copied.push(txt),
    recordDiag,
  });
  assert.deepEqual(await svcSyncBridge.copyRemotePairingCodeAsync(), {
    ok: false,
    reason: 'ERR_REMOTE_PAIRING_CODE_UNAVAILABLE',
  });
  assert.deepEqual(await svcSyncBridge.copyRemoteBundleUpdateUrlAsync(), {
    ok: false,
    reason: 'ERR_REMOTE_BUNDLE_URL_UNAVAILABLE',
  });
  assert.equal(copied.length, 0);

  statusPayload = {
    pairingCode: 'EXTENRA-PAIR-TOKEN',
    bundleUpdateUrl: 'http://127.0.0.1:41234/bundle/tok/app.user.js',
  };
  assert.deepEqual(await svcSyncBridge.copyRemotePairingCodeAsync(), { ok: true, reason: null });
  assert.deepEqual(await svcSyncBridge.copyRemoteBundleUpdateUrlAsync(), { ok: true, reason: null });
  assert.deepEqual(copied, ['EXTENRA-PAIR-TOKEN', 'http://127.0.0.1:41234/bundle/tok/app.user.js']);

  // Clipboard write throws on async bundle update URL + pairing code
  const svcClipThrow = createHostAdminService({
    remoteBridgeServer: {
      async getStatusAsync() {
        return {
          pairingCode: 'PAIR-ERR',
          bundleUpdateUrl: 'http://127.0.0.1:41234/bundle/tok/app.user.js',
        };
      },
    },
    writeClipboardText: () => {
      throw new Error('clipboard backend unavailable');
    },
    recordDiag,
  });
  assert.deepEqual(await svcClipThrow.copyRemotePairingCodeAsync(), {
    ok: false,
    reason: 'ERR_CLIPBOARD_WRITE_FAILED',
  });
  assert.deepEqual(await svcClipThrow.copyRemoteBundleUpdateUrlAsync(), {
    ok: false,
    reason: 'ERR_CLIPBOARD_WRITE_FAILED',
  });
  assert.ok(diags.some((d) => d.event === 'REMOTE_PAIRING_COPY_ERR'));
  assert.ok(diags.some((d) => d.event === 'REMOTE_BUNDLE_URL_COPY_ERR'));
});

test('host-admin-service: setRemoteAddonPreference sync & async reject invalid pluginId, missing/unsafe path, lock errors, and oversized writes', async () => {
  const tmpDir = makeTempDir('extenra-admin-rprefs-');
  try {
    const diags = [];
    const recordDiag = (level, event, detail) => diags.push({ level, event, detail });

    // Missing path + invalid pluginId
    const svcMissing = createHostAdminService({ remotePrefsPath: null, addonsDir: null, recordDiag });
    assert.deepEqual(await svcMissing.setRemoteAddonPreferenceAsync('../bad', true), {
      ok: false,
      reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID,
      state: null,
    });
    const syncMissing = svcMissing.setRemoteAddonPreference('com.example.a', false);
    assert.deepEqual(syncMissing, { ok: false, reason: 'ERR_REMOTE_PREFS_PATH_MISSING', state: null });
    const asyncMissing = await svcMissing.setRemoteAddonPreferenceAsync('com.example.a', false);
    assert.deepEqual(asyncMissing, { ok: false, reason: 'ERR_REMOTE_PREFS_PATH_MISSING', state: null });

    // Unsafe platform path (UNC)
    const svcUnsafe = createHostAdminService({
      remotePrefsPath: '\\\\untrusted-host\\share\\remote-preferences.json',
      recordDiag,
    });
    assert.deepEqual(svcUnsafe.setRemoteAddonPreference('com.example.a', true), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
      state: null,
    });
    assert.deepEqual(await svcUnsafe.setRemoteAddonPreferenceAsync('com.example.a', true), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
      state: null,
    });

    // Active lock busy (legacy regular file lock -> immediate LOCK_BUSY without retry sleep)
    const busyPrefsPath = path.join(tmpDir, 'busy-remote-prefs.json');
    const initialContent = JSON.stringify({ schemaVersion: 1, addons: { 'com.example.keep': { enabled: true } } });
    fs.writeFileSync(busyPrefsPath, initialContent, 'utf8');
    fs.writeFileSync(`${path.resolve(busyPrefsPath)}.lock`, 'held', 'utf8');
    const svcBusy = createHostAdminService({ remotePrefsPath: busyPrefsPath, recordDiag });
    assert.deepEqual(svcBusy.setRemoteAddonPreference('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_LOCK_BUSY',
      state: null,
    });
    assert.deepEqual(await svcBusy.setRemoteAddonPreferenceAsync('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_LOCK_BUSY',
      state: null,
    });
    assert.equal(fs.readFileSync(busyPrefsPath, 'utf8'), initialContent);

    // Lock sentinel directory -> SYMLINK_REJECTED -> ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK
    const sentinelPrefsPath = path.join(tmpDir, 'sentinel-remote-prefs.json');
    fs.mkdirSync(`${path.resolve(sentinelPrefsPath)}.lock.target`);
    const svcSentinel = createHostAdminService({ remotePrefsPath: sentinelPrefsPath, recordDiag });
    assert.deepEqual(svcSentinel.setRemoteAddonPreference('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
      state: null,
    });
    assert.deepEqual(await svcSentinel.setRemoteAddonPreferenceAsync('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK',
      state: null,
    });

    // Lock FS error (overlong basename) -> ERR_REMOTE_PREFS_WRITE_FAILED
    const overlongPrefsPath = path.join(tmpDir, `${'r'.repeat(300)}.json`);
    const svcFsErr = createHostAdminService({ remotePrefsPath: overlongPrefsPath, recordDiag });
    assert.deepEqual(svcFsErr.setRemoteAddonPreference('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_WRITE_FAILED',
      state: null,
    });
    assert.deepEqual(await svcFsErr.setRemoteAddonPreferenceAsync('com.example.a', false), {
      ok: false,
      reason: 'ERR_REMOTE_PREFS_WRITE_FAILED',
      state: null,
    });

    // Oversized write failure (existing file just under 64 KiB cap; adding new addon exceeds cap)
    const bigPrefsPath = path.join(tmpDir, 'big-remote-prefs.json');
    const bigContent = buildOversizedRemotePrefsJson(65536);
    fs.writeFileSync(bigPrefsPath, bigContent, 'utf8');
    const svcBig = createHostAdminService({ remotePrefsPath: bigPrefsPath, recordDiag });
    const bigSyncRes = svcBig.setRemoteAddonPreference('com.example.overflow-addon-entry', false);
    assert.deepEqual(bigSyncRes, { ok: false, reason: 'ERR_REMOTE_PREFS_TOO_LARGE', state: null });
    const bigAsyncRes = await svcBig.setRemoteAddonPreferenceAsync('com.example.overflow-addon-entry', false);
    assert.deepEqual(bigAsyncRes, { ok: false, reason: 'ERR_REMOTE_PREFS_TOO_LARGE', state: null });
    assert.equal(fs.readFileSync(bigPrefsPath, 'utf8'), bigContent);

    // Corrupt existing JSON fails read step cleanly
    const corruptPrefsPath = path.join(tmpDir, 'corrupt-remote-prefs.json');
    fs.writeFileSync(corruptPrefsPath, '{broken json', 'utf8');
    const svcCorrupt = createHostAdminService({ remotePrefsPath: corruptPrefsPath, recordDiag });
    const corruptAsync = await svcCorrupt.setRemoteAddonPreferenceAsync('com.example.a', true);
    assert.equal(corruptAsync.ok, false);
    assert.equal(corruptAsync.reason, 'ERR_REMOTE_PREFS_READ_FAILED');
    assert.equal(corruptAsync.state, null);

    assert.ok(diags.filter((d) => d.event === 'REMOTE_PREFS_WRITE_ERR').length >= 10);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host-admin-service: setHostLocale sync & async reject invalid locale, missing/unsafe path, lock errors, and oversized writes', async () => {
  const tmpDir = makeTempDir('extenra-admin-hlocale-');
  try {
    const diags = [];
    const recordDiag = (level, event, detail) => diags.push({ level, event, detail });

    // Missing path + invalid locale
    const svcMissing = createHostAdminService({ hostPrefsPath: null, addonsDir: null, recordDiag });
    assert.deepEqual(await svcMissing.setHostLocaleAsync('invalid_locale!'), {
      ok: false,
      reason: 'ERR_INVALID_HOST_LOCALE',
      hostLocale: null,
    });
    assert.deepEqual(svcMissing.setHostLocale('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_PATH_MISSING',
      hostLocale: null,
    });
    assert.deepEqual(await svcMissing.setHostLocaleAsync('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_PATH_MISSING',
      hostLocale: null,
    });

    // Unsafe platform path
    const svcUnsafe = createHostAdminService({
      hostPrefsPath: path.join(tmpDir, 'CON.json'),
      recordDiag,
    });
    assert.deepEqual(svcUnsafe.setHostLocale('en'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      hostLocale: null,
    });
    assert.deepEqual(await svcUnsafe.setHostLocaleAsync('en'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      hostLocale: null,
    });

    // Lock busy
    const busyPath = path.join(tmpDir, 'busy-host-prefs.json');
    fs.writeFileSync(`${path.resolve(busyPath)}.lock`, 'held', 'utf8');
    const svcBusy = createHostAdminService({ hostPrefsPath: busyPath, recordDiag });
    assert.deepEqual(svcBusy.setHostLocale('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_LOCK_BUSY',
      hostLocale: null,
    });
    assert.deepEqual(await svcBusy.setHostLocaleAsync('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_LOCK_BUSY',
      hostLocale: null,
    });

    // Lock sentinel directory -> SYMLINK_REJECTED
    const sentinelPath = path.join(tmpDir, 'sentinel-host-prefs.json');
    fs.mkdirSync(`${path.resolve(sentinelPath)}.lock.target`);
    const svcSentinel = createHostAdminService({ hostPrefsPath: sentinelPath, recordDiag });
    assert.deepEqual(svcSentinel.setHostLocale('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      hostLocale: null,
    });
    assert.deepEqual(await svcSentinel.setHostLocaleAsync('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      hostLocale: null,
    });

    // Lock FS error (overlong basename)
    const overlongPath = path.join(tmpDir, `${'h'.repeat(300)}.json`);
    const svcFsErr = createHostAdminService({ hostPrefsPath: overlongPath, recordDiag });
    assert.deepEqual(svcFsErr.setHostLocale('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_WRITE_FAILED',
      hostLocale: null,
    });
    assert.deepEqual(await svcFsErr.setHostLocaleAsync('ko'), {
      ok: false,
      reason: 'ERR_HOST_PREFS_WRITE_FAILED',
      hostLocale: null,
    });

    // Oversized write failure (host prefs near 16 KiB limit; longer locale tag pushes over limit)
    const bigHostPath = path.join(tmpDir, 'big-host-prefs.json');
    const parsedBig = JSON.parse(buildOversizedHostPrefsJson(16384));
    const padKey = 'com.example.pad';
    parsedBig.netApprovals[padKey] = { approvedHttpsHosts: ['a.example.com'], loopbackPorts: [] };
    let tuned = JSON.stringify(parsedBig, null, 2) + '\n';
    while (Buffer.byteLength(tuned, 'utf8') > 16384) {
      const keys = Object.keys(parsedBig.netApprovals).filter((k) => k !== padKey);
      delete parsedBig.netApprovals[keys[keys.length - 1]];
      tuned = JSON.stringify(parsedBig, null, 2) + '\n';
    }
    // Add valid public FQDN hosts until within 8 bytes of the 16384-byte limit
    let padIdx = 0;
    while (16384 - Buffer.byteLength(tuned, 'utf8') > 60 && padIdx < 10) {
      parsedBig.netApprovals[padKey].approvedHttpsHosts.push(`pad-${padIdx}-${'x'.repeat(20)}.example.com`);
      tuned = JSON.stringify(parsedBig, null, 2) + '\n';
      padIdx += 1;
    }
    const slack = 16384 - Buffer.byteLength(tuned, 'utf8');
    if (slack > 4) {
      const firstHost = parsedBig.netApprovals[padKey].approvedHttpsHosts[0];
      const grow = Math.min(50, slack - 4);
      parsedBig.netApprovals[padKey].approvedHttpsHosts[0] = `${'p'.repeat(grow)}${firstHost}`;
      tuned = JSON.stringify(parsedBig, null, 2) + '\n';
    }
    fs.writeFileSync(bigHostPath, tuned, 'utf8');
    assert.ok(Buffer.byteLength(tuned, 'utf8') <= 16384);
    assert.ok(Buffer.byteLength(tuned, 'utf8') >= 16370);

    const svcBig = createHostAdminService({ hostPrefsPath: bigHostPath, recordDiag });
    const longLocale = 'zh-Hans-CN-variant1-variant2';
    assert.deepEqual(svcBig.setHostLocale(longLocale), {
      ok: false,
      reason: 'ERR_HOST_PREFS_TOO_LARGE',
      hostLocale: null,
    });
    assert.deepEqual(await svcBig.setHostLocaleAsync(longLocale), {
      ok: false,
      reason: 'ERR_HOST_PREFS_TOO_LARGE',
      hostLocale: null,
    });
    assert.equal(fs.readFileSync(bigHostPath, 'utf8'), tuned);
    assert.ok(diags.some((d) => d.event === 'HOST_PREFS_WRITE_ERR'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host-admin-service: getPluginNetApprovalsAsync and setPluginNetApprovals sync & async enforce validation, persistence, lock, and size boundaries', async () => {
  const tmpDir = makeTempDir('extenra-admin-netapp-');
  try {
    const diags = [];
    const recordDiag = (level, event, detail) => diags.push({ level, event, detail });

    // Happy path async persistence, locale preservation, and empty-clear removal
    const validPath = path.join(tmpDir, 'host-preferences.json');
    const svcValid = createHostAdminService({ hostPrefsPath: validPath, recordDiag });
    assert.deepEqual(await svcValid.getPluginNetApprovalsAsync('../bad'), {
      approvedHttpsHosts: [],
      loopbackPorts: [],
    });
    assert.deepEqual(await svcValid.setPluginNetApprovalsAsync('../bad', { approvedHttpsHosts: ['api.example.com'] }), {
      ok: false,
      reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID,
      approvals: null,
    });

    const localeRes = await svcValid.setHostLocaleAsync('ko');
    assert.equal(localeRes.ok, true);
    const setRes = await svcValid.setPluginNetApprovalsAsync('com.example.net', {
      approvedHttpsHosts: ['https://api.example.com', 'api.example.com'],
      loopbackPorts: [18123, 80],
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.reason, null);
    assert.equal(setRes.pluginId, 'com.example.net');
    assert.deepEqual(setRes.approvals, {
      approvedHttpsHosts: ['api.example.com'],
      loopbackPorts: [18123],
    });
    assert.deepEqual(await svcValid.getPluginNetApprovalsAsync('com.example.net'), {
      approvedHttpsHosts: ['api.example.com'],
      loopbackPorts: [18123],
    });
    assert.equal(await svcValid.getHostLocaleAsync(), 'ko');

    // Empty approvals clears entry while preserving hostLocale
    const clearRes = await svcValid.setPluginNetApprovalsAsync('com.example.net', {
      approvedHttpsHosts: [],
      loopbackPorts: [],
    });
    assert.equal(clearRes.ok, true);
    assert.deepEqual(await svcValid.getPluginNetApprovalsAsync('com.example.net'), {
      approvedHttpsHosts: [],
      loopbackPorts: [],
    });
    assert.equal(await svcValid.getHostLocaleAsync(), 'ko');

    // Missing & unsafe paths
    const svcMissing = createHostAdminService({ hostPrefsPath: null, addonsDir: null, recordDiag });
    assert.deepEqual(svcMissing.setPluginNetApprovals('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_PATH_MISSING',
      approvals: null,
    });
    assert.deepEqual(await svcMissing.setPluginNetApprovalsAsync('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_PATH_MISSING',
      approvals: null,
    });

    const svcUnsafe = createHostAdminService({
      hostPrefsPath: '\\\\server\\share\\host-preferences.json',
      recordDiag,
    });
    assert.deepEqual(await svcUnsafe.setPluginNetApprovalsAsync('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      approvals: null,
    });

    // Lock busy, sentinel, and FS error (sync & async)
    const busyPath = path.join(tmpDir, 'busy-net.json');
    fs.writeFileSync(`${path.resolve(busyPath)}.lock`, 'held', 'utf8');
    const svcBusy = createHostAdminService({ hostPrefsPath: busyPath, recordDiag });
    assert.deepEqual(svcBusy.setPluginNetApprovals('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_LOCK_BUSY',
      approvals: null,
    });
    assert.deepEqual(await svcBusy.setPluginNetApprovalsAsync('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_LOCK_BUSY',
      approvals: null,
    });

    const sentinelPath = path.join(tmpDir, 'sentinel-net.json');
    fs.mkdirSync(`${path.resolve(sentinelPath)}.lock.target`);
    const svcSentinel = createHostAdminService({ hostPrefsPath: sentinelPath, recordDiag });
    assert.deepEqual(svcSentinel.setPluginNetApprovals('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      approvals: null,
    });
    assert.deepEqual(await svcSentinel.setPluginNetApprovalsAsync('com.example.net', { loopbackPorts: [18123] }), {
      ok: false,
      reason: 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK',
      approvals: null,
    });

    // Corrupt JSON existing file fails closed on read without overwriting
    const corruptPath = path.join(tmpDir, 'corrupt-net.json');
    fs.writeFileSync(corruptPath, '{bad json', 'utf8');
    const svcCorrupt = createHostAdminService({ hostPrefsPath: corruptPath, recordDiag });
    const corruptRes = await svcCorrupt.setPluginNetApprovalsAsync('com.example.net', { loopbackPorts: [18123] });
    assert.equal(corruptRes.ok, false);
    assert.equal(corruptRes.reason, 'ERR_HOST_PREFS_READ_FAILED');
    assert.equal(fs.readFileSync(corruptPath, 'utf8'), '{bad json');

    // Oversized write failure
    const bigPath = path.join(tmpDir, 'big-net.json');
    const bigContent = buildOversizedHostPrefsJson(16384);
    fs.writeFileSync(bigPath, bigContent, 'utf8');
    const svcBig = createHostAdminService({ hostPrefsPath: bigPath, recordDiag });
    const bigSync = svcBig.setPluginNetApprovals('com.example.overflow', {
      approvedHttpsHosts: ['overflow-host-1.example.com', 'overflow-host-2.example.com'],
      loopbackPorts: [18123],
    });
    assert.deepEqual(bigSync, { ok: false, reason: 'ERR_HOST_PREFS_TOO_LARGE', approvals: null });
    const bigAsync = await svcBig.setPluginNetApprovalsAsync('com.example.overflow', {
      approvedHttpsHosts: ['overflow-host-1.example.com', 'overflow-host-2.example.com'],
      loopbackPorts: [18123],
    });
    assert.deepEqual(bigAsync, { ok: false, reason: 'ERR_HOST_PREFS_TOO_LARGE', approvals: null });
    assert.equal(fs.readFileSync(bigPath, 'utf8'), bigContent);
    assert.ok(diags.some((d) => d && d.event === 'HOST_PREFS_WRITE_ERR'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host-admin-service: isPluginPendingTrustApprovalAsync, lockless trust mutation, and sync updateManager fallbacks', async () => {
  const tmpDir = makeTempDir('extenra-admin-trust-');
  try {
    const pluginId = 'com.example.trusted-async';
    const { addonsDir, pluginsRootDir } = createTrustedBundleFixture(tmpDir, pluginId, { withMainHook: true });
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');

    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
    });

    assert.equal(await svc.isPluginPendingTrustApprovalAsync(''), false);
    assert.equal(await svc.isPluginPendingTrustApprovalAsync('../bad'), false);
    assert.equal(await svc.isPluginPendingTrustApprovalAsync('com.example.missing'), false);
    assert.equal(await svc.isPluginPendingTrustApprovalAsync(pluginId), true);

    const approveRes = await svc.approveAddonTrust(pluginId);
    assert.equal(approveRes.ok, true);
    assert.equal(await svc.isPluginPendingTrustApprovalAsync(pluginId), false);

    // Broken mainHookScript (directory instead of file) fails closed as pending trust approval
    const brokenId = 'com.example.broken-hook';
    createTrustedBundleFixture(tmpDir, brokenId, { withMainHook: true, brokenMainHook: true });
    assert.equal(await svc.isPluginPendingTrustApprovalAsync(brokenId), true);

    // Lockless trust policy revoke when addonsDir & addonsLockPath are null
    const locklessPolicyPath = path.join(tmpDir, 'lockless-policy.json');
    fs.writeFileSync(
      locklessPolicyPath,
      JSON.stringify({ schemaVersion: 2, approved: { [pluginId]: { pluginId, version: '1.0.0' } } }),
      'utf8'
    );
    let syncBindCalls = 0;
    let syncSourcesCalls = 0;
    const svcLockless = createHostAdminService({
      addonsDir: null,
      addonsLockPath: null,
      trustPolicyPath: locklessPolicyPath,
      updateManager: {
        getStatus: () => ({}),
        getCachedState: () => ({ plugins: {}, host: null }),
        bindPluginSource(id, url) {
          syncBindCalls += 1;
          return { ok: true, pluginId: id, repoUrl: url };
        },
        updateTrustedSources(patch) {
          syncSourcesCalls += 1;
          return { ok: true, trustedSources: patch };
        },
      },
    });
    const revokeRes = await svcLockless.revokeAddonTrust(pluginId);
    assert.equal(revokeRes.ok, true);
    assert.equal(revokeRes.revoked, true);

    const bindRes = await svcLockless.bindPluginUpdateSourceAsync(pluginId, 'https://github.com/org/repo');
    assert.equal(bindRes.ok, true);
    assert.equal(syncBindCalls, 1);

    const sourcesRes = await svcLockless.updateTrustedSourcesAsync({ allowPrerelease: false });
    assert.equal(sourcesRes.ok, true);
    assert.equal(syncSourcesCalls, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. config-bridge: async plugin-files, sibling meta, and bridge error boundaries
// ============================================================================

test('config-bridge: readPluginFilesScopeSnapshotAsync handles sync fallback, invalid specs, missing root, and root stat/ancestor/realpath/readdir errors', async () => {
  const tmpDir = makeTempDir('extenra-cfg-pf-root-');
  try {
    const pluginDir = path.join(tmpDir, 'alpha');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'settings.json'), JSON.stringify({ enabled: true }), 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'meta.json'), JSON.stringify({ name: 'Alpha Plugin', version: '2.1.0' }), 'utf8');

    // Sync-only fsImpl fallback
    const syncOnlySnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: 'settings.json', metaFileName: 'meta.json' },
      65536,
      { fsImpl: createSyncOnlyFsProxy() }
    );
    assert.equal(syncOnlySnap.ok, true);
    assert.equal(syncOnlySnap.status, CONFIG_SNAPSHOT_STATUSES.OK);
    assert.equal(syncOnlySnap.items.length, 1);
    assert.deepEqual(syncOnlySnap.items[0].meta, { displayName: 'Alpha Plugin', version: '2.1.0' });

    // Invalid spec (traversal fileName / unsafe rootDir)
    const invalidSpec = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: '../escape.json' },
      65536
    );
    assert.equal(invalidSpec.ok, false);
    assert.equal(invalidSpec.reason, 'ERR_CONFIG_SCOPE_INVALID');

    // Missing root directory
    const missingRoot = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: path.join(tmpDir, 'does-not-exist'), fileName: 'settings.json' },
      65536
    );
    assert.equal(missingRoot.ok, true);
    assert.equal(missingRoot.status, CONFIG_SNAPSHOT_STATUSES.MISSING);

    // Root lstat non-ENOENT error
    const resolvedTmp = path.resolve(tmpDir);
    const statFailFs = createRealFsWrapper({
      promises: {
        lstat: async (p, opts) => {
          if (path.resolve(p) === resolvedTmp) throw makeFsError('EACCES', 'denied');
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const statFailSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: 'settings.json' },
      65536,
      { fsImpl: statFailFs }
    );
    assert.equal(statFailSnap.ok, false);
    assert.equal(statFailSnap.reason, 'ERR_CONFIG_STAT_FAILED');

    // Root is symlink (via DI stub)
    const symlinkRootFs = createRealFsWrapper({
      promises: {
        lstat: async (p, opts) => {
          if (path.resolve(p) === resolvedTmp) return makeFakeStat({ isSymbolicLink: true });
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const symRootSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: 'settings.json' },
      65536,
      { fsImpl: symlinkRootFs }
    );
    assert.equal(symRootSnap.ok, false);
    assert.equal(symRootSnap.reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');

    // Root is regular file (not directory)
    const fileRoot = path.join(tmpDir, 'regular-file.txt');
    fs.writeFileSync(fileRoot, 'hello', 'utf8');
    const notDirSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: fileRoot, fileName: 'settings.json' },
      65536
    );
    assert.equal(notDirSnap.ok, false);
    assert.equal(notDirSnap.reason, 'ERR_CONFIG_NOT_DIRECTORY');

    // Unsafe ancestor symlink on root
    const nestedRoot = path.join(tmpDir, 'sub', 'plugins');
    fs.mkdirSync(nestedRoot, { recursive: true });
    const subDirResolved = path.resolve(path.join(tmpDir, 'sub'));
    const ancestorSymFs = createRealFsWrapper({
      promises: {
        lstat: async (p, opts) => {
          if (path.resolve(p) === subDirResolved) return makeFakeStat({ isSymbolicLink: true });
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const ancestorSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: nestedRoot, fileName: 'settings.json' },
      65536,
      { fsImpl: ancestorSymFs }
    );
    assert.equal(ancestorSnap.ok, false);
    assert.equal(ancestorSnap.reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');

    // Root realpath failure
    const realpathFailFs = createRealFsWrapper({
      promises: {
        realpath: async (p) => {
          if (path.resolve(p) === resolvedTmp) throw makeFsError('EIO', 'realpath failed');
          return fs.promises.realpath(p);
        },
      },
    });
    const rpFailSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: 'settings.json' },
      65536,
      { fsImpl: realpathFailFs }
    );
    assert.equal(rpFailSnap.ok, false);
    assert.equal(rpFailSnap.reason, 'ERR_CONFIG_REALPATH_FAILED');

    // Root readdir failure
    const readdirFailFs = createRealFsWrapper({
      promises: {
        readdir: async () => {
          throw makeFsError('EACCES', 'cannot list');
        },
      },
    });
    const rdFailSnap = await readPluginFilesScopeSnapshotAsync(
      'plugins',
      { kind: CONFIG_SCOPE_KINDS.PLUGIN_FILES, rootDir: tmpDir, fileName: 'settings.json' },
      65536,
      { fsImpl: readdirFailFs }
    );
    assert.equal(rdFailSnap.ok, false);
    assert.equal(rdFailSnap.reason, 'ERR_CONFIG_READ_FAILED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('config-bridge: readPluginFilesScopeSnapshotAsync enforces per-entry symlink, escape, reserved, stat, size, TOCTOU, truncation, and sibling meta boundaries', async () => {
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
});

test('config-bridge: createConfigBridge readScopeForPluginAsync falls back without fs.promises and catches unexpected runtime errors', async () => {
  const tmpDir = makeTempDir('extenra-cfg-bridge-async-');
  try {
    const filePath = path.join(tmpDir, 'app.json');
    fs.writeFileSync(filePath, JSON.stringify({ theme: 'dark' }), 'utf8');
    const binding = {
      scopes: [{ scopeId: 'main', access: ACCESS_MODES.READ_ONLY, maxBytes: 4096 }],
    };

    // Sync-only fsImpl fallback
    const syncBridge = createConfigBridge({
      configScopes: {
        main: { kind: CONFIG_SCOPE_KINDS.FILE, access: ACCESS_MODES.READ_ONLY, path: filePath },
      },
      fsImpl: createSyncOnlyFsProxy(),
    });
    const fallbackRes = await syncBridge.readScopeForPluginAsync('com.example.p', binding, 'main');
    assert.equal(fallbackRes.ok, true);
    assert.deepEqual(fallbackRes.data, { theme: 'dark' });

    // Unexpected throw inside async readScopeForPluginAsync try block
    const diags = [];
    const throwingReserved = [];
    Object.defineProperty(throwingReserved, '0', {
      enumerable: true,
      get() {
        throw new Error('unexpected getter failure');
      },
    });
    throwingReserved.length = 1;

    const errBridge = createConfigBridge({
      configScopes: {
        main: { kind: CONFIG_SCOPE_KINDS.FILE, access: ACCESS_MODES.READ_ONLY, path: filePath },
      },
      reservedFilePaths: throwingReserved,
      recordDiag: (level, event, detail) => diags.push({ level, event, detail }),
    });
    const errRes = await errBridge.readScopeForPluginAsync('com.example.p', binding, 'main');
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, CONFIG_SNAPSHOT_STATUSES.ERROR);
    assert.equal(errRes.reason, 'ERR_CONFIG_READ_FAILED');
    assert.ok(diags.some((d) => d.event === 'CONFIG_BRIDGE_READ_ERR'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. remote-bridge-server: locking, tokenEpoch concurrency, unsafe path, dispose
// ============================================================================

test('remote-bridge-server: in-memory rotateToken and unsafe configPath rejection preserve tokens', async () => {
  const memBridge = createRemoteBridgeServer({ configPath: null });
  const before = memBridge.getStatus({ includeSecrets: true });
  const rotRes = memBridge.rotateToken();
  assert.equal(rotRes.ok, true);
  assert.equal(rotRes.reason, null);
  assert.notEqual(rotRes.status.token, before.token);
  assert.notEqual(rotRes.status.bundleToken, before.bundleToken);
  await memBridge.dispose();

  const unsafeBridge = createRemoteBridgeServer({
    configPath: '\\\\untrusted-server\\share\\remote-bridge.json',
  });
  const unsafeBefore = unsafeBridge.getStatus({ includeSecrets: true });
  const cfgRes = await unsafeBridge.configure({ publicUrl: 'https://example.test' });
  assert.equal(cfgRes.ok, false);
  assert.equal(cfgRes.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

  const syncRotRes = unsafeBridge.rotateToken();
  assert.equal(syncRotRes.ok, false);
  assert.equal(syncRotRes.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

  const asyncRotRes = await unsafeBridge.rotateTokenAsync();
  assert.equal(asyncRotRes.ok, false);
  assert.equal(asyncRotRes.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

  const unsafeAfter = unsafeBridge.getStatus({ includeSecrets: true });
  assert.equal(unsafeAfter.token, unsafeBefore.token);
  assert.equal(unsafeAfter.bundleToken, unsafeBefore.bundleToken);
  await unsafeBridge.dispose();
});

test('remote-bridge-server: lock busy, sentinel symlink rejection, and lock FS error propagate cleanly', async () => {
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
});

test('remote-bridge-server: concurrent sync rotateToken during in-flight configure preserves latest tokens across retries and final fallback write', async () => {
  const tmpDir = makeTempDir('extenra-rb-rmw-');
  const origWriteFile = fs.promises.writeFile;
  try {
    const cfgPath = path.join(tmpDir, 'remote-bridge.json');
    const bridge = createRemoteBridgeServer({ configPath: cfgPath });
    const seedRes = await bridge.configure({ enabled: false, allowedOrigins: ['https://seed.example.test'] });
    assert.equal(seedRes.ok, true);

    // Case A: single rotateToken during configure triggers epoch mismatch retry and preserves both updates
    let rotatedOnce = null;
    fs.promises.writeFile = async function patchedWriteOnce(target, data, options) {
      if (
        !rotatedOnce &&
        typeof target === 'string' &&
        target.startsWith(path.join(tmpDir, '.remote-bridge.')) &&
        target.endsWith('.tmp')
      ) {
        rotatedOnce = bridge.rotateToken();
      }
      return origWriteFile.call(this, target, data, options);
    };

    const cfgA = await bridge.configure({ enabled: false, allowedOrigins: ['https://after-one.example.test'] });
    fs.promises.writeFile = origWriteFile;
    assert.equal(cfgA.ok, true);
    assert.equal(rotatedOnce.ok, false);
    assert.equal(rotatedOnce.reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
    const diskA = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.deepEqual(diskA.allowedOrigins, ['https://after-one.example.test']);
    assert.equal(cfgA.status.token, diskA.token);
    assert.equal(cfgA.status.bundleToken, diskA.bundleToken);

    // Case B: concurrent sync rotateToken calls during configure fail closed without mutating in-memory tokens
    let rotations = 0;
    let lastRot = null;
    fs.promises.writeFile = async function patchedWriteFour(target, data, options) {
      if (
        rotations < 4 &&
        typeof target === 'string' &&
        target.startsWith(path.join(tmpDir, '.remote-bridge.')) &&
        target.endsWith('.tmp')
      ) {
        rotations += 1;
        lastRot = bridge.rotateToken();
      }
      return origWriteFile.call(this, target, data, options);
    };

    const cfgB = await bridge.configure({ enabled: false, allowedOrigins: ['https://after-four.example.test'] });
    fs.promises.writeFile = origWriteFile;
    assert.equal(cfgB.ok, true);
    assert.ok(rotations >= 1);
    assert.equal(lastRot.ok, false);
    assert.equal(lastRot.reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
    const diskB = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(diskB.token, cfgB.status.token);
    assert.equal(diskB.bundleToken, lastRot.status.bundleToken);
    assert.deepEqual(diskB.allowedOrigins, ['https://after-four.example.test']);
    assert.equal(cfgB.status.token, lastRot.status.token);

    await bridge.dispose();
  } finally {
    fs.promises.writeFile = origWriteFile;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('remote-bridge-server: disposed guard, save failure propagation, and startup bundleToken persistence', async () => {
  const tmpDir = makeTempDir('extenra-rb-dispose-');
  try {
    // Save failure propagation on rotateTokenAsync when configPath becomes a directory
    const dirTargetCfgPath = path.join(tmpDir, 'dir-as-config.json');
    const failBridge = createRemoteBridgeServer({ configPath: dirTargetCfgPath });
    const beforeFail = failBridge.getStatus({ includeSecrets: true });
    fs.mkdirSync(dirTargetCfgPath);
    const rotFail = await failBridge.rotateTokenAsync();
    assert.equal(rotFail.ok, false);
    assert.equal(rotFail.reason, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
    assert.equal(failBridge.getStatus({ includeSecrets: true }).token, beforeFail.token);

    // Disposed guard across start, configure, rotateToken, and rotateTokenAsync
    await failBridge.dispose();
    assert.equal((await failBridge.start()).reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    assert.equal((await failBridge.configure({ enabled: false })).reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    assert.equal(failBridge.rotateToken().reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    assert.equal((await failBridge.rotateTokenAsync()).reason, 'ERR_REMOTE_BRIDGE_DISPOSED');

    // Startup best-effort persistence when config file lacks bundleToken
    const legacyCfgPath = path.join(tmpDir, 'legacy-no-bundle-token.json');
    const validToken = 'a'.repeat(48);
    fs.writeFileSync(
      legacyCfgPath,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        bindHost: '127.0.0.1',
        port: 0,
        token: validToken,
        allowedOrigins: [],
      }),
      'utf8'
    );
    const legacyBridge = createRemoteBridgeServer({ configPath: legacyCfgPath });
    try {
      const startRes = await legacyBridge.start();
      assert.equal(startRes.ok, true);
      const persisted = JSON.parse(fs.readFileSync(legacyCfgPath, 'utf8'));
      assert.equal(persisted.token, validToken);
      assert.equal(typeof persisted.bundleToken, 'string');
      assert.ok(persisted.bundleToken.length >= 32);
    } finally {
      await legacyBridge.dispose();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. plugin-storage-store: TOCTOU reads, quota, unsafe paths, write cleanup
// ============================================================================

test('plugin-storage-store: readBucketAsync maps TOCTOU symlink, hardlink, non-regular, quota, and I/O failures plus sync fallback', async () => {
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
});

test('plugin-storage-store: writeBucketAsync enforces post-normalization quota, unsafe path/ancestor, dir/stat failure, and temp cleanup', async () => {
  const tmpDir = makeTempDir('extenra-pstore-write-');
  try {
    const pluginId = 'com.example.kv';

    // 1. Post-normalization byte quota overflow: rawJson <= 1024 bytes, but adding "exp":null exceeds 1024 bytes
    const baseObj = { k: { v: 'x'.repeat(1005) } };
    const rawJson = JSON.stringify(baseObj);
    const normalizedJson = JSON.stringify({ k: { v: baseObj.k.v, exp: null } });
    assert.ok(Buffer.byteLength(rawJson, 'utf8') <= 1024);
    assert.ok(Buffer.byteLength(normalizedJson, 'utf8') > 1024);

    const store = createPluginStorageStore({ storageDir: tmpDir });
    const postNormRes = await store.writeBucketAsync(pluginId, rawJson, { maxBytes: 1024 });
    assert.deepEqual(postNormRes, {
      ok: false,
      data: null,
      sha256: null,
      reason: 'ERR_STORAGE_QUOTA_EXCEEDED',
    });
    assert.equal(fs.existsSync(path.join(tmpDir, `${pluginId}.json`)), false);

    // 2. Unsafe platform storageDir
    const unsafeStore = createPluginStorageStore({ storageDir: '\\\\server\\share\\storage' });
    assert.deepEqual(await unsafeStore.writeBucketAsync(pluginId, '{}'), {
      ok: false,
      data: null,
      sha256: null,
      reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN',
    });

    // 3. Unsafe ancestor directory (pre-mkdir)
    const nestedDir = path.join(tmpDir, 'parent', 'child');
    const parentResolved = path.resolve(path.join(tmpDir, 'parent'));
    fs.mkdirSync(parentResolved, { recursive: true });
    const symAncestorFs = createRealFsWrapper({
      promises: {
        lstat: async (p, opts) => {
          if (path.resolve(p) === parentResolved) return makeFakeStat({ isSymbolicLink: true, bigint: true });
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const symAncestorStore = createPluginStorageStore({ storageDir: nestedDir, fsImpl: symAncestorFs });
    assert.deepEqual(await symAncestorStore.readBucketAsync(pluginId), {
      ok: false,
      data: null,
      reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN',
    });

    // 4. Post-mkdir unsafe ancestor TOCTOU
    const postMkdirDir = path.join(tmpDir, 'post-parent', 'fresh-child');
    const postParentResolved = path.resolve(path.join(tmpDir, 'post-parent'));
    fs.mkdirSync(postParentResolved, { recursive: true });
    let mkdirCalled = false;
    const postMkdirFs = createRealFsWrapper({
      promises: {
        mkdir: async (p, opts) => {
          mkdirCalled = true;
          return fs.promises.mkdir(p, opts);
        },
        lstat: async (p, opts) => {
          if (mkdirCalled && path.resolve(p) === postParentResolved) {
            return makeFakeStat({ isSymbolicLink: true, bigint: true });
          }
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const postMkdirStore = createPluginStorageStore({ storageDir: postMkdirDir, fsImpl: postMkdirFs });
    assert.deepEqual(await postMkdirStore.writeBucketAsync(pluginId, '{}'), {
      ok: false,
      data: null,
      sha256: null,
      reason: 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN',
    });

    // 5. ensureSafeStorageDirAsync throws -> ERR_STORAGE_DIR_FAILED
    const dirFailFs = createRealFsWrapper({
      promises: {
        mkdir: async () => {
          throw makeFsError('EACCES', 'mkdir denied');
        },
      },
    });
    const dirFailStore = createPluginStorageStore({
      storageDir: path.join(tmpDir, 'cannot-create'),
      fsImpl: dirFailFs,
    });
    assert.deepEqual(await dirFailStore.readBucketAsync(pluginId), {
      ok: false,
      data: null,
      reason: 'ERR_STORAGE_DIR_FAILED',
    });

    // 6. Plugin file lstat throws non-ENOENT -> ERR_STORAGE_STAT_FAILED
    const realTmp = fs.realpathSync.native(tmpDir);
    const targetFile = path.join(realTmp, `${pluginId}.json`);
    const fileStatFailFs = createRealFsWrapper({
      promises: {
        lstat: async (p, opts) => {
          if (path.resolve(p) === targetFile) throw makeFsError('EACCES', 'stat denied');
          return fs.promises.lstat(p, opts);
        },
      },
    });
    const fileStatFailStore = createPluginStorageStore({ storageDir: tmpDir, fsImpl: fileStatFailFs });
    assert.deepEqual(await fileStatFailStore.writeBucketAsync(pluginId, '{}'), {
      ok: false,
      data: null,
      sha256: null,
      reason: 'ERR_STORAGE_STAT_FAILED',
    });

    // 7. Rename failure after temp file creation cleans up temp file and preserves prior bucket data
    const initialWrite = await store.writeBucketAsync(pluginId, JSON.stringify({ keep: { v: 'original', exp: null } }));
    assert.equal(initialWrite.ok, true);

    const renameFailFs = createRealFsWrapper({
      promises: {
        rename: async () => {
          throw makeFsError('EIO', 'rename failed');
        },
      },
    });
    const renameFailStore = createPluginStorageStore({ storageDir: tmpDir, fsImpl: renameFailFs });
    const writeFailRes = await renameFailStore.writeBucketAsync(
      pluginId,
      JSON.stringify({ keep: { v: 'corrupted', exp: null } })
    );
    assert.deepEqual(writeFailRes, {
      ok: false,
      data: null,
      sha256: null,
      reason: 'ERR_STORAGE_WRITE_FAILED',
    });

    // Verify zero leftover .tmp. files and original data preserved
    const remainingFiles = fs.readdirSync(tmpDir);
    assert.deepEqual(
      remainingFiles.filter((name) => name.includes('.tmp.')),
      []
    );
    const afterRead = await store.readBucketAsync(pluginId);
    assert.equal(afterRead.ok, true);
    assert.equal(Object.getPrototypeOf(afterRead.data), null);
    assert.deepEqual({ ...afterRead.data }, { keep: { v: 'original', exp: null } });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. fs-lock-atomic: queue rejection recovery, contention, corrupt owner, wrappers
// ============================================================================

test('fs-lock-atomic: enqueueLockPathOp cleans up queue after rejection and continues running queued tasks', async () => {
  const lockKey = path.join(os.tmpdir(), 'extenra-queue-recovery.lock');
  // Isolated rejection cleans up its own queue entry without leaking or stalling future tasks
  await assert.rejects(
    enqueueLockPathOp(lockKey, async () => {
      throw new Error('boom-solo');
    }),
    /boom-solo/
  );

  // Rejection while a second task is already queued still runs the queued follower
  const order = [];
  const p1 = enqueueLockPathOp(lockKey, async () => {
    order.push('t1');
    throw new Error('boom-t1');
  });
  const p2 = enqueueLockPathOp(lockKey, async () => {
    order.push('t2');
    return 'ok-t2';
  });

  await assert.rejects(p1, /boom-t1/);
  assert.equal(await p2, 'ok-t2');
  assert.deepEqual(order, ['t1', 't2']);

  // Subsequent call after queue settles also runs cleanly
  const res3 = await enqueueLockPathOp(lockKey, async () => 'ok-t3');
  assert.equal(res3, 'ok-t3');
});

test('fs-lock-atomic: acquireExclusiveLockDetailedAsync contention exhaustion, corrupt owner preservation, and release fallbacks', async () => {
  const tmpDir = makeTempDir('extenra-lock-atomic-');
  try {
    // 1. Contention exhaustion: mkdir always throws EEXIST while lstat sees ENOENT -> exits loop with LOCK_BUSY
    const busyLoopPath = path.join(tmpDir, 'contended.lock');
    const contendedFsp = {
      ...fs.promises,
      lstat: async (p, opts) => {
        if (path.resolve(p) === path.resolve(busyLoopPath)) throw makeFsError('ENOENT', 'gone');
        return fs.promises.lstat(p, opts);
      },
      mkdir: async (p, opts) => {
        if (path.resolve(p) === path.resolve(busyLoopPath)) throw makeFsError('EEXIST', 'exists');
        return fs.promises.mkdir(p, opts);
      },
    };
    const contendedRes = await acquireExclusiveLockDetailedAsync(busyLoopPath, 30000, {
      fsPromises: contendedFsp,
      retryDelaysMs: [1, 1],
    });
    assert.equal(contendedRes.ok, false);
    assert.equal(contendedRes.code, LOCK_ERROR_CODES.LOCK_BUSY);

    // 2. Corrupt owner.json before async release -> parse error caught, lock dir NOT blindly deleted
    const corruptLockPath = path.join(tmpDir, 'corrupt-owner.lock');
    const acqCorrupt = await acquireExclusiveLockDetailedAsync(corruptLockPath, 30000);
    assert.equal(acqCorrupt.ok, true);
    fs.writeFileSync(path.join(corruptLockPath, 'owner.json'), '{not-json', 'utf8');
    await releaseExclusiveLockAsync(corruptLockPath, acqCorrupt.token);
    assert.equal(fs.existsSync(corruptLockPath), true);

    // 3. releaseExclusiveLockAsync with null token, wrong lockPath, and sync-acquired lock fallback
    await releaseExclusiveLockAsync(corruptLockPath, null);
    const syncLockPath = path.join(tmpDir, 'sync-acquired.lock');
    const syncAcq = acquireExclusiveLockDetailed(syncLockPath, 30000);
    assert.equal(syncAcq.ok, true);
    // Mismatched lockPath must NOT release the lock
    await releaseExclusiveLockAsync(path.join(tmpDir, 'different.lock'), syncAcq.token);
    assert.equal(fs.existsSync(syncLockPath), true);
    // Matching lockPath invokes sync release fallback and removes lock dir
    await releaseExclusiveLockAsync(syncLockPath, syncAcq.token);
    assert.equal(fs.existsSync(syncLockPath), false);

    // 4. Cleanup rmdir failure during releaseExclusiveLockAsync is swallowed safely
    const rmdirErrLockPath = path.join(tmpDir, 'rmdir-err.lock');
    const acqRmdirErr = await acquireExclusiveLockDetailedAsync(rmdirErrLockPath, 30000, {
      fsPromises: {
        ...fs.promises,
        rmdir: async () => {
          throw makeFsError('EIO', 'rmdir failed');
        },
      },
    });
    assert.equal(acqRmdirErr.ok, true);
    await releaseExclusiveLockAsync(rmdirErrLockPath, acqRmdirErr.token);
    // Verify lock token was removed from active handles (second release is a safe no-op)
    await releaseExclusiveLockAsync(rmdirErrLockPath, acqRmdirErr.token);
    // Ensure sync release helper also tolerates already-released token
    releaseExclusiveLock(rmdirErrLockPath, acqRmdirErr.token);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fs-lock-atomic: withExclusiveFileLockSync and withExclusiveFileLockAsync default/custom lock errors and in-process serialization', async () => {
  const tmpDir = makeTempDir('extenra-with-lock-');
  try {
    const busyLockPath = path.join(tmpDir, 'busy-wrapper.lock');
    fs.writeFileSync(busyLockPath, 'active-legacy-lock', 'utf8');

    let ranSync = false;
    const syncDefaultErr = withExclusiveFileLockSync(busyLockPath, () => {
      ranSync = true;
      return { ok: true };
    });
    assert.equal(ranSync, false);
    assert.equal(syncDefaultErr.ok, false);
    assert.equal(syncDefaultErr.reason, LOCK_ERROR_CODES.LOCK_BUSY);

    const syncMappedErr = withExclusiveFileLockSync(
      busyLockPath,
      () => ({ ok: true }),
      { onLockError: (lr) => ({ ok: false, mapped: lr.code }) }
    );
    assert.deepEqual(syncMappedErr, { ok: false, mapped: LOCK_ERROR_CODES.LOCK_BUSY });

    let ranAsync = false;
    const asyncDefaultErr = await withExclusiveFileLockAsync(busyLockPath, async () => {
      ranAsync = true;
      return { ok: true };
    });
    assert.equal(ranAsync, false);
    assert.equal(asyncDefaultErr.ok, false);
    assert.equal(asyncDefaultErr.reason, LOCK_ERROR_CODES.LOCK_BUSY);

    const asyncMappedErr = await withExclusiveFileLockAsync(
      busyLockPath,
      async () => ({ ok: true }),
      { onLockError: (lr) => ({ ok: false, mapped: lr.code }) }
    );
    assert.deepEqual(asyncMappedErr, { ok: false, mapped: LOCK_ERROR_CODES.LOCK_BUSY });

    // In-process serialization: two concurrent async tasks on the same lock path never overlap
    const serialLockPath = path.join(tmpDir, 'serial.lock');
    let active = 0;
    let maxActive = 0;
    let resolveFirstEntered;
    const firstEntered = new Promise((r) => {
      resolveFirstEntered = r;
    });
    let releaseFirst;
    const firstHold = new Promise((r) => {
      releaseFirst = r;
    });
    const p1 = withExclusiveFileLockAsync(serialLockPath, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      resolveFirstEntered();
      await firstHold;
      active -= 1;
      return 'first';
    });
    await firstEntered;
    const p2 = withExclusiveFileLockAsync(serialLockPath, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      active -= 1;
      return 'second';
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(active, 1, 'second task must wait until first lock holder releases');
    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1, 'first');
    assert.equal(r2, 'second');
    assert.equal(maxActive, 1);
    assert.equal(fs.existsSync(serialLockPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 6. secrets-vault, update-manager, and renderer-bundle-snapshot error bounds
// ============================================================================

test('secrets-vault: lock error mapping rejects LOCK_BUSY, sentinel symlink, and lock FS failures cleanly', async () => {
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
});

test('update-manager: plugin-sources unsafe path and lock error mappings fail closed across sync and async paths', async () => {
  const tmpDir = makeTempDir('extenra-updmgr-lock-');
  try {
    const validSrc = { source: { owner: 'octocat', repo: 'demo-addon' } };

    // 1. Unsafe platform pluginSourcesPath
    const unsafeMgr = createUpdateManager({
      pluginSourcesPath: '\\\\server\\share\\plugin-sources.json',
      updateStatePath: path.join(tmpDir, 'update-state.json'),
      disableScheduler: true,
    });
    const unsafeSync = unsafeMgr.recordPluginSource('com.example.upd', validSrc);
    assert.equal(unsafeSync.ok, false);
    assert.equal(unsafeSync.reason, 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK');
    const unsafeAsync = await unsafeMgr.recordPluginSourceAsync('com.example.upd', validSrc);
    assert.equal(unsafeAsync.ok, false);
    assert.equal(unsafeAsync.reason, 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK');
    unsafeMgr.dispose();

    // 2. Lock error mappings (LOCK_BUSY, SYMLINK_REJECTED, FS_ERROR)
    const sourcesPath = path.join(tmpDir, 'plugin-sources.json');
    const lockPath = `${sourcesPath}.lock`;
    const statePath = path.join(tmpDir, 'update-state.json');
    const stateLockPath = `${statePath}.lock`;
    const diags = [];
    const mgr = createUpdateManager({
      pluginSourcesPath: sourcesPath,
      updateStatePath: statePath,
      fetchJson: async () => ({ ok: false, status: 404 }),
      recordDiag: (level, event, detail) => diags.push({ level, event, detail }),
      disableScheduler: true,
    });

    const held = acquireExclusiveLockDetailed(lockPath, { ownerMeta: { pid: process.pid, host: 'test' } });
    assert.equal(held.ok, true);
    try {
      const busySync = mgr.recordPluginSource('com.example.upd', validSrc);
      assert.equal(busySync.ok, false);
      assert.equal(busySync.reason, 'ERR_PLUGIN_SOURCES_LOCK_BUSY');
      const busyAsync = await mgr.recordPluginSourceAsync('com.example.upd', validSrc);
      assert.equal(busyAsync.ok, false);
      assert.equal(busyAsync.reason, 'ERR_PLUGIN_SOURCES_LOCK_BUSY');
    } finally {
      releaseExclusiveLock(lockPath, held.token);
    }

    const decoyDir = path.join(tmpDir, 'src-lock-decoy');
    fs.mkdirSync(decoyDir, { recursive: true });
    fs.symlinkSync(decoyDir, lockPath, 'junction');
    try {
      const symSync = mgr.recordPluginSource('com.example.upd', validSrc);
      assert.equal(symSync.ok, false);
      assert.equal(symSync.reason, 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK');
    } finally {
      fs.rmSync(lockPath, { recursive: true, force: true });
    }

    const fileAsDir = path.join(tmpDir, 'blocked-parent');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    const fsErrMgr = createUpdateManager({
      pluginSourcesPath: path.join(fileAsDir, 'plugin-sources.json'),
      updateStatePath: statePath,
      disableScheduler: true,
    });
    const fsErrRes = fsErrMgr.recordPluginSource('com.example.upd', validSrc);
    assert.equal(fsErrRes.ok, false);
    assert.equal(fsErrRes.reason, 'ERR_PLUGIN_SOURCES_NON_REGULAR_OR_SYMLINK');
    fsErrMgr.dispose();

    // 3. State lock busy during checkAllUpdates records UPDATE_STATE_WRITE_ERR diagnostic without throwing
    const heldState = acquireExclusiveLockDetailed(stateLockPath, { ownerMeta: { pid: process.pid, host: 'test' } });
    assert.equal(heldState.ok, true);
    try {
      await mgr.checkAllUpdates({ force: true });
    } finally {
      releaseExclusiveLock(stateLockPath, heldState.token);
    }
    assert.ok(diags.some((d) => d && d.event === 'UPDATE_STATE_WRITE_ERR'));
    mgr.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('renderer-bundle-snapshot: rejects real hardlinked mainHookScript, escaping path, and overlapping root across sync/async', async () => {
  const tmpDir = makeTempDir('extenra-snap-edge-');
  try {
    const srcDir = path.join(tmpDir, 'src');
    const hookDir = path.join(tmpDir, 'hooks');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(hookDir, { recursive: true });
    const entryFile = path.join(srcDir, 'index.js');
    const hookFile = path.join(hookDir, 'main.js');
    const hookHardlink = path.join(hookDir, 'main-link.js');
    fs.writeFileSync(entryFile, 'module.exports = function mount() {};\n', 'utf8');
    fs.writeFileSync(hookFile, 'module.exports = function onInit() {};\n', 'utf8');
    fs.linkSync(hookFile, hookHardlink);
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

    // 1. Real hardlinked mainHookScript (nlink=2) fails closed in sync and async snapshot
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, spec, { mainHookScript: 'hooks/main-link.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(tmpDir, spec, { mainHookScript: 'hooks/main-link.js' }),
      /ERR_BUNDLE_SYMLINK_ESCAPE/
    );

    // 2. Escaping relative mainHookScript fails closed with ERR_BUNDLE_UNSAFE_PATH
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, spec, { mainHookScript: '../outside.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(tmpDir, spec, { mainHookScript: '../outside.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );

    // 3. Trailing-dot segment in mainHookScript fails closed with ERR_BUNDLE_UNSAFE_PATH
    assert.throws(
      () => snapshotRendererBundleInMemory(tmpDir, spec, { mainHookScript: 'hooks./main.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    await assert.rejects(
      () => snapshotRendererBundleInMemoryAsync(tmpDir, spec, { mainHookScript: 'hooks./main.js' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );

    // 4. computeBundleStatVector / Async succeeds cleanly on valid bundle and returns null when root vanishes
    const svOk = computeBundleStatVector(tmpDir, spec);
    assert.equal(Boolean(svOk && svOk.anomaly), false);
    const svAsyncOk = await computeBundleStatVectorAsync(tmpDir, spec);
    assert.equal(Boolean(svAsyncOk && svAsyncOk.anomaly), false);
    assert.equal(computeBundleStatVector(path.join(tmpDir, 'missing'), spec), null);
    assert.equal(await computeBundleStatVectorAsync(path.join(tmpDir, 'missing'), spec), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('config-bridge: backup write failures unlink partial .bak files so restoreBackupForPlugin remains healthy across sync and async', async () => {
  const tmpDir = makeTempDir('extenra-cfg-bak-cleanup-');
  try {
    const scopeFile = path.join(tmpDir, 'mcp.json');
    const backupDir = path.join(tmpDir, 'backups');
    fs.writeFileSync(scopeFile, '{"v":1}\n', 'utf8');

    const binding = { scopes: [{ scopeId: 'mcp', access: ACCESS_MODES.READ_WRITE, maxBytes: 4096 }] };
    const scopes = {
      mcp: {
        kind: CONFIG_SCOPE_KINDS.FILE,
        access: ACCESS_MODES.READ_WRITE,
        path: scopeFile,
        backupDir,
        maxBackups: 5,
        maxBytes: 4096,
      },
    };

    // 1. Seed one valid backup ({"v":1}) while updating scope to {"v":2}
    const baseBridge = createConfigBridge({ configScopes: scopes });
    const seedRes = await baseBridge.writeScopeForPluginAsync('p1', binding, 'mcp', '{"v":2}\n');
    assert.equal(seedRes.ok, true);
    const seedList = await baseBridge.listBackupsForPluginAsync('p1', binding, 'mcp');
    assert.equal(seedList.ok, true);
    assert.equal(seedList.backups.length, 1);
    assert.ok(seedList.backups[0].sizeBytes > 0);
    const originalBackupName = seedList.backups[0].fileName;

    // 2. Async backup write ENOSPC after 'wx' creation must unlink the 0-byte .bak file
    const asyncFailFs = createRealFsWrapper({
      promises: {
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).endsWith('.bak')) {
            return {
              writeFile: async () => {
                throw makeFsError('ENOSPC', 'disk full');
              },
              sync: async () => {},
              close: () => fh.close(),
            };
          }
          return fh;
        },
      },
    });
    const asyncFailBridge = createConfigBridge({ configScopes: scopes, fsImpl: asyncFailFs });
    const asyncFailRes = await asyncFailBridge.writeScopeForPluginAsync('p1', binding, 'mcp', '{"v":3}\n');
    assert.equal(asyncFailRes.ok, false);
    assert.equal(asyncFailRes.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // 3. Sync backup write ENOSPC after 'wx' creation must also unlink the 0-byte .bak file
    let openedBakFd = null;
    const syncFailFs = createRealFsWrapper({
      sync: {
        openSync(p, flags, mode) {
          const fd = fs.openSync(p, flags, mode);
          if (String(p).endsWith('.bak')) openedBakFd = fd;
          return fd;
        },
        writeSync(fd, buf, offset, length, position) {
          if (openedBakFd !== null && fd === openedBakFd) {
            throw makeFsError('ENOSPC', 'disk full');
          }
          return fs.writeSync(fd, buf, offset, length, position);
        },
        closeSync(fd) {
          if (fd === openedBakFd) openedBakFd = null;
          return fs.closeSync(fd);
        },
      },
    });
    const syncFailBridge = createConfigBridge({ configScopes: scopes, fsImpl: syncFailFs });
    const syncFailRes = syncFailBridge.writeScopeForPlugin('p1', binding, 'mcp', '{"v":4}\n');
    assert.equal(syncFailRes.ok, false);
    assert.equal(syncFailRes.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // 4. Sync backup short-write (0 bytes written) fails closed and unlinks the partial .bak file
    let shortBakFd = null;
    const shortWriteFs = createRealFsWrapper({
      sync: {
        openSync(p, flags, mode) {
          const fd = fs.openSync(p, flags, mode);
          if (String(p).endsWith('.bak')) shortBakFd = fd;
          return fd;
        },
        writeSync(fd, buf, offset, length, position) {
          if (shortBakFd !== null && fd === shortBakFd) return 0;
          return fs.writeSync(fd, buf, offset, length, position);
        },
        closeSync(fd) {
          if (fd === shortBakFd) shortBakFd = null;
          return fs.closeSync(fd);
        },
      },
    });
    const shortWriteBridge = createConfigBridge({ configScopes: scopes, fsImpl: shortWriteFs });
    const shortWriteRes = shortWriteBridge.writeScopeForPlugin('p1', binding, 'mcp', '{"v":5}\n');
    assert.equal(shortWriteRes.ok, false);
    assert.equal(shortWriteRes.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // 5. Zero 0-byte .bak files remain; default restoreBackupForPlugin succeeds cleanly
    const afterList = await baseBridge.listBackupsForPluginAsync('p1', binding, 'mcp');
    assert.equal(afterList.ok, true);
    assert.equal(afterList.backups.length, 1);
    assert.equal(afterList.backups[0].fileName, originalBackupName);
    assert.ok(afterList.backups[0].sizeBytes > 0);

    const restoreRes = await baseBridge.restoreBackupForPlugin('p1', binding, 'mcp');
    assert.equal(restoreRes.ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(scopeFile, 'utf8')), { v: 1 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('fs-safety: writeAtomicUtf8FileSafe and writeAtomicUtf8FileSafeAsync enforce identical retryCount parity and cleanup helpers', async () => {
  const tmpDir = makeTempDir('extenra-fs-retry-parity-');
  try {
    async function runParityCase(retryCount, busyFailures) {
      let syncCalls = 0;
      const syncTarget = path.join(tmpDir, `sync-r${retryCount}-b${busyFailures}.json`);
      const syncFs = createRealFsWrapper({
        sync: {
          renameSync(src, dst) {
            syncCalls += 1;
            if (syncCalls <= busyFailures) throw makeFsError('EBUSY', 'busy');
            return fs.renameSync(src, dst);
          },
        },
      });
      const syncRes = writeAtomicUtf8FileSafe(syncTarget, '{"mode":"sync"}\n', {
        fsImpl: syncFs,
        retryCount,
      });

      let asyncCalls = 0;
      const asyncTarget = path.join(tmpDir, `async-r${retryCount}-b${busyFailures}.json`);
      const asyncFs = createRealFsWrapper({
        promises: {
          async rename(src, dst) {
            asyncCalls += 1;
            if (asyncCalls <= busyFailures) throw makeFsError('EBUSY', 'busy');
            return fs.promises.rename(src, dst);
          },
        },
      });
      const asyncRes = await writeAtomicUtf8FileSafeAsync(asyncTarget, '{"mode":"async"}\n', {
        fsImpl: asyncFs,
        retryCount,
      });

      assert.deepEqual(syncRes, asyncRes);
      assert.equal(syncCalls, asyncCalls);
      return { res: syncRes, calls: syncCalls, syncTarget, asyncTarget };
    }

    // retryCount: 0 -> 1 total attempt (0 retries)
    const r0b1 = await runParityCase(0, 1);
    assert.equal(r0b1.res.ok, false);
    assert.equal(r0b1.res.reason, 'ERR_ATOMIC_FILE_WRITE_FAILED');
    assert.equal(r0b1.calls, 1);

    // retryCount: 1 -> 2 total attempts (1 initial + 1 retry)
    const r1b1 = await runParityCase(1, 1);
    assert.equal(r1b1.res.ok, true);
    assert.equal(r1b1.calls, 2);
    assert.equal(fs.readFileSync(r1b1.syncTarget, 'utf8'), '{"mode":"sync"}\n');
    assert.equal(fs.readFileSync(r1b1.asyncTarget, 'utf8'), '{"mode":"async"}\n');

    const r1b2 = await runParityCase(1, 2);
    assert.equal(r1b2.res.ok, false);
    assert.equal(r1b2.res.reason, 'ERR_ATOMIC_FILE_WRITE_FAILED');
    assert.equal(r1b2.calls, 2);

    // retryCount: 4 (default) -> 5 total attempts (1 initial + 4 retries)
    const r4b4 = await runParityCase(4, 4);
    assert.equal(r4b4.res.ok, true);
    assert.equal(r4b4.calls, 5);

    // Verify no leftover .tmp files after failed retries
    const leftovers = fs.readdirSync(tmpDir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);

    // Verify best-effort close, chmod, and unlinkTempNoFollowSafe error paths do not mask outcomes
    const sampleFile = path.join(tmpDir, 'sample.txt');
    fs.writeFileSync(sampleFile, 'hello', 'utf8');
    const noisyCloseSyncFs = createRealFsWrapper({
      sync: {
        closeSync(fd) {
          fs.closeSync(fd);
          throw makeFsError('EIO', 'close noise');
        },
      },
    });
    const readSyncOk = readFileBoundedNoFollowSync(sampleFile, { maxBytes: 1024, encoding: 'utf8', fsImpl: noisyCloseSyncFs });
    assert.equal(readSyncOk.ok, true);
    assert.equal(readSyncOk.text, 'hello');

    const noisyCloseAsyncFs = createRealFsWrapper({
      promises: {
        async open(p, flags) {
          const fh = await fs.promises.open(p, flags);
          return {
            stat: (opts) => fh.stat(opts),
            read: (...args) => fh.read(...args),
            close: async () => {
              await fh.close();
              throw makeFsError('EIO', 'async close noise');
            },
          };
        },
      },
    });
    const readAsyncOk = await readFileBoundedNoFollowAsync(sampleFile, {
      maxBytes: 1024,
      encoding: 'utf8',
      fsPromises: noisyCloseAsyncFs.promises,
    });
    assert.equal(readAsyncOk.ok, true);
    assert.equal(readAsyncOk.text, 'hello');

    const noisyChmodTarget = path.join(tmpDir, 'chmod-noisy.txt');
    const noisyChmodFs = createRealFsWrapper({
      sync: {
        chmodSync() {
          throw makeFsError('EPERM', 'chmod unsupported');
        },
      },
    });
    assert.equal(
      writeAtomicUtf8FileSafe(noisyChmodTarget, 'ok', { fsImpl: noisyChmodFs, chmodAfterRename: true }).ok,
      true
    );

    const unlinkTarget = path.join(tmpDir, 'unlink-me.tmp');
    fs.writeFileSync(unlinkTarget, 'x', 'utf8');
    assert.equal(unlinkTempNoFollowSafe('', fs), false);
    assert.equal(
      unlinkTempNoFollowSafe(
        unlinkTarget,
        createRealFsWrapper({
          sync: {
            unlinkSync() {
              throw makeFsError('EACCES', 'locked');
            },
          },
        })
      ),
      false
    );
    assert.equal(unlinkTempNoFollowSafe(unlinkTarget, fs), true);
    assert.equal(unlinkTempNoFollowSafe(unlinkTarget, fs), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host-admin-service & electron-addon-store-port: async GitHub install passes loadRawManifestsAsync without invoking sync loader', async () => {
  const tmpDir = makeTempDir('extenra-async-manifest-wire-');
  try {
    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    let syncLoaderCalls = 0;
    let asyncLoaderCalls = 0;
    const syncLoader = () => {
      syncLoaderCalls += 1;
      return [];
    };
    const asyncLoader = async () => {
      asyncLoaderCalls += 1;
      return [];
    };

    let capturedInstallerArgs = null;
    const svcWithAsync = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      loadRawManifests: syncLoader,
      loadRawManifestsAsync: asyncLoader,
      githubInstaller: async (args) => {
        capturedInstallerArgs = args;
        if (typeof args.loadRawManifestsAsync === 'function') {
          await args.loadRawManifestsAsync(args.addonsDir);
        }
        return { ok: true, pluginId: 'demo.async', trustLevel: TRUST_LEVELS.RESTRICTED };
      },
    });
    const resAsync = await svcWithAsync.installAddonFromGitHub('https://github.com/acme/demo');
    assert.equal(resAsync.ok, true);
    assert.ok(capturedInstallerArgs);
    const hasSync = typeof capturedInstallerArgs.loadRawManifests === 'function';
    const hasAsync = typeof capturedInstallerArgs.loadRawManifestsAsync === 'function';
    assert.equal(hasSync, false);
    assert.equal(hasAsync, true);
    assert.equal(capturedInstallerArgs.loadRawManifestsAsync, asyncLoader);
    assert.equal(syncLoaderCalls, 0);
    assert.ok(asyncLoaderCalls >= 1);

    // Sync-only legacy caller fallback still forwards loadRawManifests when loadRawManifestsAsync is omitted
    let legacyCapturedArgs = null;
    const svcLegacy = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      loadRawManifests: syncLoader,
      githubInstaller: async (args) => {
        legacyCapturedArgs = args;
        return { ok: true, pluginId: 'demo.legacy', trustLevel: TRUST_LEVELS.RESTRICTED };
      },
    });
    const resLegacy = await svcLegacy.installAddonFromGitHub('https://github.com/acme/legacy');
    assert.equal(resLegacy.ok, true);
    assert.equal(legacyCapturedArgs.loadRawManifests, syncLoader);
    assert.equal(legacyCapturedArgs.loadRawManifestsAsync, null);

    // electron-addon-store-port checkUpdates wires loadRawManifestsAsync without sync readdirSync on addonsDir
    const port = createElectronAddonStorePort();
    const ctx = {
      activeProfile: { id: 'antigravity-desktop', surface: 'desktop' },
      paths: {
        HOST_DATA_DIR: tmpDir,
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: pluginsRootDir,
        ADDONS_LOCK_PATH: path.join(tmpDir, 'addons.lock'),
      },
    };
    const origReaddirSync = fs.readdirSync;
    const syncAddonsDirHits = [];
    fs.readdirSync = function spyReaddirSync(target, ...rest) {
      if (typeof target === 'string' && path.resolve(target) === path.resolve(addonsDir)) {
        syncAddonsDirHits.push(target);
      }
      return origReaddirSync.call(fs, target, ...rest);
    };
    try {
      const updRes = await port.checkUpdates(ctx, {
        fetchJson: async () => ({ ok: false, status: 404 }),
      });
      assert.equal(typeof updRes, 'object');
      assert.deepEqual(syncAddonsDirHits, []);
    } finally {
      fs.readdirSync = origReaddirSync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('settings-bridge: watcher refresh runs asynchronously with coalesced re-entrancy and disposal safety', async () => {
  const tmpDir = makeTempDir('extenra-settings-async-watch-');
  let bridge = null;
  try {
    const filePath = path.join(tmpDir, 'prefs.json');
    fs.writeFileSync(filePath, JSON.stringify({ step: 1 }), 'utf8');

    let watchListener = null;
    let activeWatcher = null;
    let syncOpenCalls = 0;
    let asyncOpenCalls = 0;
    let maxConcurrentAsyncOpens = 0;
    let currentAsyncOpens = 0;
    let gateRelease = null;
    let gateArmed = false;
    let gateEnteredResolve = null;
    const armGate = () => {
      gateArmed = true;
      return new Promise((resolve) => {
        gateEnteredResolve = resolve;
      });
    };
    const waitForStep = async (expectedStep, label) => {
      // Bounded poll for real timer-driven debounce/reconnect refresh (debounceMs/watcherReconnectBaseMs = 15ms)
      const deadline = Date.now() + 2000;
      while (bridge.getLastSnapshot('p1').data.step !== expectedStep && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 5));
      }
      assert.equal(bridge.getLastSnapshot('p1').data.step, expectedStep, label);
    };

    const asyncWatchFs = createRealFsWrapper({
      sync: {
        watch(_dir, _opts, listener) {
          watchListener = listener;
          const emitter = new EventEmitter();
          emitter.close = () => {};
          activeWatcher = emitter;
          return emitter;
        },
        openSync(...args) {
          syncOpenCalls += 1;
          return fs.openSync(...args);
        },
      },
      promises: {
        async open(p, flags, mode) {
          asyncOpenCalls += 1;
          currentAsyncOpens += 1;
          if (currentAsyncOpens > maxConcurrentAsyncOpens) {
            maxConcurrentAsyncOpens = currentAsyncOpens;
          }
          try {
            if (gateArmed && path.resolve(String(p)) === path.resolve(filePath)) {
              gateArmed = false;
              await new Promise((resolve) => {
                gateRelease = resolve;
                if (gateEnteredResolve) {
                  const notify = gateEnteredResolve;
                  gateEnteredResolve = null;
                  notify();
                }
              });
            }
            return await fs.promises.open(p, flags, mode);
          } finally {
            currentAsyncOpens -= 1;
          }
        },
      },
    });

    const snapshots = [];
    const diags = [];
    bridge = createSettingsBridge({
      settingsDataDir: tmpDir,
      debounceMs: 15,
      watcherReconnectBaseMs: 15,
      watcherReconnectMaxMs: 30,
      fsImpl: asyncWatchFs,
      onSnapshotChange: (pluginId, snap) => snapshots.push({ pluginId, step: snap.data?.step, revision: snap.revision }),
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
    });

    const initSnap = await bridge.readSnapshotForPluginAsync('p1', { fileName: 'prefs.json', maxBytes: 4096 });
    assert.equal(initSnap.status, 'ok');
    assert.equal(initSnap.data.step, 1);
    assert.equal(syncOpenCalls, 0);
    assert.ok(watchListener);

    // 1. Overlapping async refreshes coalesce without concurrent re-entrancy
    const firstGateEntered = armGate();
    fs.writeFileSync(filePath, JSON.stringify({ step: 2 }), 'utf8');
    const firstRefresh = bridge.refreshNowAsync();
    await firstGateEntered;
    assert.equal(typeof gateRelease, 'function');

    // Queue a second refresh while first is in-flight and update file to step 3
    fs.writeFileSync(filePath, JSON.stringify({ step: 3 }), 'utf8');
    const secondRefresh = bridge.refreshNowAsync();
    gateRelease();
    gateRelease = null;

    const [changedFirst, changedSecond] = await Promise.all([firstRefresh, secondRefresh]);
    assert.ok(changedFirst >= 1);
    assert.equal(changedSecond, changedFirst);
    assert.equal(maxConcurrentAsyncOpens, 1);
    assert.equal(syncOpenCalls, 0);
    assert.equal(bridge.getLastSnapshot('p1').data.step, 3);

    // 2. Debounced watch event executes async refresh without sync openSync
    fs.writeFileSync(filePath, JSON.stringify({ step: 4 }), 'utf8');
    const asyncOpensBeforeWatch = asyncOpenCalls;
    watchListener('change', 'prefs.json');
    await waitForStep(4, 'debounced watch refresh step 4');
    assert.equal(syncOpenCalls, 0);
    assert.ok(asyncOpenCalls > asyncOpensBeforeWatch);

    // 3. Watcher error + async reconnect recovery refreshes asynchronously
    fs.writeFileSync(filePath, JSON.stringify({ step: 5 }), 'utf8');
    activeWatcher.emit('error', makeFsError('EIO', 'watch error'));
    await waitForStep(5, 'watcher reconnect refresh step 5');
    assert.equal(syncOpenCalls, 0);
    assert.ok(diags.some((d) => d.code === 'SETTINGS_BRIDGE_WATCH_ERR'));

    // 4. Disposing while an async refresh is in-flight suppresses post-dispose emissions
    const disposeGateEntered = armGate();
    fs.writeFileSync(filePath, JSON.stringify({ step: 6 }), 'utf8');
    const countBeforeDispose = snapshots.length;
    const inflightBeforeDispose = bridge.refreshNowAsync();
    await disposeGateEntered;
    bridge.dispose();
    if (gateRelease) gateRelease();
    await inflightBeforeDispose;
    assert.equal(snapshots.length, countBeforeDispose);
    assert.equal(await bridge.refreshNowAsync(), 0);
  } finally {
    if (bridge) bridge.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('asar-patcher: verifyOrigBackupStrict rejects prototype-polluting metadata JSON via parseSafeJson', async () => {
  const tmpDir = makeTempDir('extenra-asar-safe-meta-');
  try {
    const asar = require('@electron/asar');
    const crypto = require('node:crypto');
    const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
    const srcDir = path.join(tmpDir, 'src');
    const mainRel = ANTIGRAVITY_HOST_PROFILE.asarEntryPath || 'dist/main.js';
    const mainFull = path.join(srcDir, mainRel);
    fs.mkdirSync(path.dirname(mainFull), { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'package.json'), JSON.stringify({ name: 'desktop-host', version: '1.0.0' }), 'utf8');
    fs.writeFileSync(
      mainFull,
      ["'use strict';", "const electron_1 = require('electron');", ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget, '  void contents;', '});', ''].join('\n'),
      'utf8'
    );
    const origAsar = path.join(tmpDir, 'app.1.0.0.orig');
    await asar.createPackage(srcDir, origAsar);
    const stat = fs.statSync(origAsar);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(origAsar)).digest('hex');

    // Control: valid metadata succeeds
    const validMeta = `${origAsar}.valid.json`;
    fs.writeFileSync(validMeta, JSON.stringify({ sha256: sha, bytes: stat.size }), 'utf8');
    assert.equal(verifyOrigBackupStrict(origAsar, validMeta, '1.0.0', ANTIGRAVITY_HOST_PROFILE).ok, true);

    // Prototype-polluting metadata fails closed via parseSafeJson
    const protoMeta = `${origAsar}.proto.json`;
    fs.writeFileSync(
      protoMeta,
      `{"__proto__":{"polluted":true},"sha256":"${sha}","bytes":${stat.size}}`,
      'utf8'
    );
    const res = verifyOrigBackupStrict(origAsar, protoMeta, '1.0.0', ANTIGRAVITY_HOST_PROFILE);
    assert.equal(res.ok, false);
    assert.equal(res.status, 'ERR_ORIG_META_CORRUPTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
