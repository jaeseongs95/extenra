'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');

const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const netPolicy = require('../../src/core/net-policy');

const manifestValidator = require('../../src/core/manifest-validator');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
} = require('../../src/adapters/fs-lock-atomic');

const { createCliApp } = require('../../src/cli/main');

const addonHostBin = require('../../bin/addon-host');

const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');

const {
  resolveTrustPolicyPaths,
  createElectronTrustPolicyPort,
} = require('../../src/adapters/electron/trust-policy-store');

const hostLoaderBuilder = require('../../src/adapters/electron/host-loader-builder');

const asarPatcher = require('../../src/adapters/electron/asar-patcher');

const lifecyclePortMod = require('../../src/adapters/electron/electron-host-lifecycle-port');

const updateReconciler = require('../../src/adapters/electron/update-reconciler');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const buildRuntime = require('../../scripts/build-runtime');

const buildHub = require('../../scripts/build-hub');

function makeTmpDir(prefix = 'extenra-v339-cov-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function isNodeTestProtocolChunk(s) {
  return /^(?:TAP version |# Subtest:|ok \d+|not ok \d+|\d+\.\.\d+|  ---|\.\.\.|# tests |# suites |# pass |# fail |# cancelled |# skipped |# todo |# duration_ms )/.test(s);
}

function captureStdout(fn) {
  const chunks = [];
  const origWrite = process.stdout.write;
  process.stdout.write = function wrappedStdoutWrite(chunk, encoding, cb) {
    const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (isNodeTestProtocolChunk(s)) {
      return origWrite.call(process.stdout, chunk, encoding, cb);
    }
    chunks.push(s);
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    process.stdout.write = origWrite;
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(() => {
      process.stdout.write = origWrite;
    }).then((value) => ({ value, output: chunks.join('') }));
  }
  process.stdout.write = origWrite;
  return { value: result, output: chunks.join('') };
}

function createTempAsar(dir, filesObj, asarFilename = 'app.asar') {
  const rootFiles = {};
  const chunks = [];
  let offset = 0;
  for (const [rel, content] of Object.entries(filesObj)) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const entry = {
      size: buf.length,
      offset: String(offset),
      integrity: {
        algorithm: 'SHA256',
        hash,
        blockSize: 4 * 1024 * 1024,
        blocks: [hash],
      },
    };
    const parts = rel.split('/');
    let node = rootFiles;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node[parts[i]]) node[parts[i]] = { files: {} };
      node = node[parts[i]].files;
    }
    node[parts[parts.length - 1]] = entry;
    chunks.push(buf);
    offset += buf.length;
  }
  const headerStrBuf = Buffer.from(JSON.stringify({ files: rootFiles }), 'utf8');
  const aligned = Math.ceil(headerStrBuf.length / 4) * 4;
  const u8 = 4 + aligned;
  const u4 = 4 + u8;
  const hdr = Buffer.alloc(8 + u4, 0);
  hdr.writeUInt32LE(4, 0);
  hdr.writeUInt32LE(u4, 4);
  hdr.writeUInt32LE(u8, 8);
  hdr.writeUInt32LE(headerStrBuf.length, 12);
  headerStrBuf.copy(hdr, 16);
  const asarPath = path.join(dir, asarFilename);
  fs.mkdirSync(path.dirname(asarPath), { recursive: true });
  fs.writeFileSync(asarPath, Buffer.concat([hdr, ...chunks]));
  return asarPath;
}

function makeTestProfile(overrides = {}) {
  return Object.freeze({
    ...ANTIGRAVITY_HOST_PROFILE,
    ...overrides,
  });
}

function makeIsolatedPaths(rootDir, overrides = {}) {
  const hostDataDir = path.join(rootDir, 'host-data');
  const pluginsRoot = path.join(rootDir, 'plugins');
  const addonsDir = path.join(hostDataDir, 'addons.d');
  const backupsDir = path.join(hostDataDir, 'backups');
  const runtimeDir = path.join(hostDataDir, 'runtime');
  const resDir = path.join(rootDir, 'app', 'resources');
  fs.mkdirSync(hostDataDir, { recursive: true });
  fs.mkdirSync(pluginsRoot, { recursive: true });
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });
  return {
    HOME_DIR: rootDir,
    HOST_DATA_DIR: hostDataDir,
    PLUGINS_ROOT_DIR: pluginsRoot,
    CONFIG_JSON_PATH: path.join(rootDir, 'config.json'),
    ADDONS_DIR: addonsDir,
    ADDONS_LOCK_PATH: path.join(hostDataDir, 'addon-host-addons.lock'),
    LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
    ASAR_PATH: path.join(resDir, 'app.asar'),
    ASAR_LOCK_PATH: path.join(hostDataDir, 'addon-host-asar.lock'),
    BACKUPS_DIR: backupsDir,
    TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
    RECONCILE_STATE_PATH: path.join(hostDataDir, 'reconcile-state.json'),
    RUNTIME_DIR: runtimeDir,
    APP_EXECUTABLE_PATH: path.join(rootDir, 'app', 'Antigravity.exe'),
    ...overrides,
  };
}

function makePureMainJs() {
  return [
    '"use strict";',
    '// Header comment line 1 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 2 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 3 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 4 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 5 with plenty of ASCII padding for exact size headroom calculation',
    `const electron_1 = { app: { on: function() {} } };`,
    ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget,
    '  return _event || contents;',
    '});',
    '',
  ].join('\n');
}

function makeValidV3Manifest(pluginId = 'demo-plugin', overrides = {}) {
  return {
    schemaVersion: 4,
    pluginId,
    displayName: 'Demo Plugin',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    ...overrides,
  };
}

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  spawnSync,
  acorn,
  REPO_ROOT,
  netPolicy,
  manifestValidator,
  createNodeFileSystemPort,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  createCliApp,
  addonHostBin,
  createElectronAddonStorePort,
  resolveTrustPolicyPaths,
  createElectronTrustPolicyPort,
  hostLoaderBuilder,
  asarPatcher,
  lifecyclePortMod,
  updateReconciler,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createTestHost,
  buildRuntime,
  buildHub,
  makeTmpDir,
  rmSafe,
  isNodeTestProtocolChunk,
  captureStdout,
  createTempAsar,
  makeTestProfile,
  makeIsolatedPaths,
  makePureMainJs,
  makeValidV3Manifest,
  httpGetText,
};
