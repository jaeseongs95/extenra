'use strict';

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

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  installAddonFromGitHub,
  syncPluginDirectoryPreservingData,
  syncInPlacePreservingData,
  sweepStalePluginTempDirs,
  isPidAlive,
  acquirePluginSyncLock,
  releasePluginSyncLock,
  applyHostUpdate,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  buildDeterministicTarGz,
  LINK_TYPE_DIR,
  sha256,
  buildFakeRuntimeArchive,
  writeValidLoaderShim,
};
