'use strict';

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

module.exports = {
  assert,
  fs,
  os,
  path,
  CORE_ERROR_CODES,
  CONFIG_SCOPE_KINDS,
  CONFIG_SNAPSHOT_STATUSES,
  ACCESS_MODES,
  TRUST_LEVELS,
  LOCK_ERROR_CODES,
  createHostAdminService,
  readPluginFilesScopeSnapshot,
  readPluginFilesScopeSnapshotAsync,
  createConfigBridge,
  createRemoteBridgeServer,
  createPluginStorageStore,
  createSecretsVault,
  createUpdateManager,
  createSettingsBridge,
  createElectronAddonStorePort,
  verifyOrigBackupStrict,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  unlinkTempNoFollowSafe,
  EventEmitter,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  computeBundleStatVectorAsync,
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  enqueueLockPathOp,
  withExclusiveFileLockSync,
  withExclusiveFileLockAsync,
  makeTempDir,
  makeFakeStat,
  makeFsError,
  createSyncOnlyFsProxy,
  createRealFsWrapper,
  buildOversizedRemotePrefsJson,
  buildOversizedHostPrefsJson,
  createTrustedBundleFixture,
};
