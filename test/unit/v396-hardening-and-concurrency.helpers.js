'use strict';

const assert = require('node:assert/strict');

const crypto = require('node:crypto');

const fs = require('node:fs');

const Module = require('node:module');

const net = require('node:net');

const os = require('node:os');

const path = require('node:path');

const { writeAtomicUtf8FileSafe } = require('../../src/runtime/main/fs-safety');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');

const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const { acquireExclusiveLockDetailed, releaseExclusiveLock, writeAtomicSync } = require('../../src/adapters/fs-lock-atomic');

const { createUpdateSurvivalHook } = require('../../src/runtime/main/update-survival-hook');

const { validateAddonManifest, resolveConfinedScriptPath } = require('../../src/core/manifest-validator');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const { resolveContainedRelativePath, scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const REPO_ROOT = path.resolve(__dirname, '../..');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

module.exports = {
  assert,
  crypto,
  fs,
  Module,
  net,
  os,
  path,
  writeAtomicUtf8FileSafe,
  createLoopbackPortAllocator,
  createRemoteBridgeServer,
  createNetFetchBroker,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  createUpdateSurvivalHook,
  validateAddonManifest,
  resolveConfinedScriptPath,
  createNodeFileSystemPort,
  createStorageV3,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  REPO_ROOT,
  LINK_DIR_TYPE,
  makeTmp,
  rmDirSafe,
  sha256,
};
