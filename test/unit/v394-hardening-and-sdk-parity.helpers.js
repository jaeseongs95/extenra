'use strict';

const assert = require('node:assert/strict');

const childProcess = require('node:child_process');

const crypto = require('node:crypto');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { writeAtomicUtf8FileSafe } = require('../../src/runtime/main/fs-safety');

const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { createUpdateSurvivalHook } = require('../../src/runtime/main/update-survival-hook');

const hostLoaderBuilder = require('../../src/adapters/electron/host-loader-builder');

const initMain = require('../../src/runtime/main/init-main');

const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { applyHostUpdate } = require('../../src/runtime/main/host-self-updater');

const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function rmDirSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function makeRestrictedManifest(pluginId, version = '1.0.0', extra = {}) {
  return {
    schemaVersion: 3,
    pluginId,
    displayName: `Plugin ${pluginId}`,
    version,
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js' },
    ...extra,
  };
}

function buildFakeRuntimeArchive(version = '3.9.4') {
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
  const buildSha8 = buildSha256.slice(0, 8);
  const buildManifest = {
    schemaVersion: 1,
    buildSha8,
    buildSha256,
    fileCount: keys.length,
    files: manifestFiles,
  };
  const prefix = `extenra-v${version}/dist/runtime/`;
  const tarEntries = [
    { name: `extenra-v${version}/package.json`, content: JSON.stringify({ name: 'extenra', version }) },
    { name: `${prefix}build-manifest.json`, content: JSON.stringify(buildManifest, null, 2) },
    ...keys.map((rel) => ({ name: `${prefix}${rel}`, content: files[rel] })),
  ];
  return { tarBuf: buildDeterministicTarGz(tarEntries), buildSha8 };
}

module.exports = {
  assert,
  childProcess,
  crypto,
  fs,
  os,
  path,
  writeAtomicUtf8FileSafe,
  createSettingsBridge,
  createRendererKernel,
  createLoopbackPortAllocator,
  createHostAdminService,
  createUpdateSurvivalHook,
  hostLoaderBuilder,
  initMain,
  createElectronAddonStorePort,
  createNodeFileSystemPort,
  applyHostUpdate,
  buildDeterministicTarGz,
  createDefaultTrustedSourcesPolicy,
  scanUnsafeSinksAst,
  createTestHost,
  LINK_DIR_TYPE,
  makeTmp,
  sha256,
  rmDirSafe,
  makeRestrictedManifest,
  buildFakeRuntimeArchive,
};
