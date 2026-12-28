'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const zlib = require('node:zlib');

const { execFile, execFileSync, spawnSync } = require('node:child_process');

const acorn = require('acorn');

const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');

const { verifyRemoteBundleAst, buildRemoteRuntimeBundleSource, buildAddonUserscript } = require('../../scripts/build-remote');

const {
  REMOTE_WRAPPER_PARAMS,
  preprocessModuleSource,
  emitRegisterModulesFunctionSource,
} = require('../../src/runtime/shared/plugin-module-emitter');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const {
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
} = require('../../src/runtime/shared/renderer-bundle-snapshot');

const {
  readVerifiedRendererBundleAsync,
  loadVerifiedMainHookModule,
} = require('../../src/runtime/main/trust-verifier');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { evaluateTrustDecision } = require('../../src/core/trust-policy-port');

const { isStrictDiagnosticCode } = require('../../src/core/diagnostic-normalizer');

const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');

const { validateAddonManifest, validateRendererBundleStaticSpec } = require('../../src/core/manifest-validator');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');

const { transpileSingleEsmModule, transpileEsmTreeToCjsDir } = require('../../packages/sdk/src/esm-cjs-transpiler');

const agAddonCli = require('../../packages/sdk/bin/ag-addon');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const REMOTE_PARAM_STR = REMOTE_WRAPPER_PARAMS.join(', ');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = makeTempDir('extenra-t-');
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

async function waitForCondition(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return predicate();
}

function resolveNpmCliScript() {
  const candidates = [];
  if (typeof process.env.npm_execpath === 'string' && /\.(?:c|m)?js$/i.test(process.env.npm_execpath)) {
    candidates.push(process.env.npm_execpath);
  }
  const nodeDir = path.dirname(process.execPath);
  candidates.push(
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  );
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function extractTarGzToDir(tgzPath, destDir) {
  const tarBuf = zlib.gunzipSync(fs.readFileSync(tgzPath));
  const entries = [];
  let offset = 0;
  let pendingLongName = null;
  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;
    let allZero = true;
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeStr = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const size = sizeStr ? Number.parseInt(sizeStr, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const body = tarBuf.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === 'L') {
      pendingLongName = body.toString('utf8').replace(/\0.*$/, '');
      continue;
    }
    if (typeFlag === 'x' || typeFlag === 'g') {
      const paxText = body.toString('utf8');
      const m = /\bpath=([^\n]+)/.exec(paxText);
      if (m && typeFlag === 'x') pendingLongName = m[1];
      continue;
    }
    const relPath = pendingLongName || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    pendingLongName = null;
    const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized.includes('..')) continue;
    entries.push(normalized);
    const outPath = path.join(destDir, ...normalized.split('/'));
    if (typeFlag === '5' || normalized.endsWith('/')) {
      fs.mkdirSync(outPath, { recursive: true });
    } else if (typeFlag === '0' || typeFlag === '\0') {
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, body);
    }
  }
  return entries;
}

async function runWithZeroSyncSpy(label, fn) {
  const syncKeys = Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function');
  const orig = Object.create(null);
  const hits = [];
  for (const k of syncKeys) {
    orig[k] = fs[k];
    fs[k] = function (...args) {
      hits.push(k);
      return orig[k].apply(this, args);
    };
  }
  try {
    const res = await fn();
    assert.deepEqual(hits, [], `${label} must execute 0 fs.*Sync calls`);
    return res;
  } finally {
    for (const k of syncKeys) fs[k] = orig[k];
  }
}

function createV4Manifest(overrides = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'com.example.boundary',
    displayName: 'Boundary Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    isolation: {
      noTranslate: true,
      i18nSelfManaged: false,
    },
    ...overrides,
  };
}

function createMinimalMockDocForKernel() {
  return {
    documentElement: {
      setAttribute() {},
      removeAttribute() {},
      getAttribute() { return null; },
    },
    body: {
      appendChild() {},
      removeChild() {},
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() {
      return {
        style: {},
        setAttribute() {},
        removeAttribute() {},
        getAttribute() { return null; },
        appendChild() {},
        removeChild() {},
        remove() {},
        addEventListener() {},
        removeEventListener() {},
      };
    },
  };
}

function createKernelForTest() {
  const errors = [];
  const kernel = createRendererKernel(createMinimalMockDocForKernel(), undefined);
  const token = 'v600-test-kernel-token-0123456789';
  const bootRes = kernel.boot({
    surface: 'desktop',
    hostToken: token,
    hostBridge: {
      setPortalClaim: () => {},
      saveSettings: async () => ({ ok: true }),
      reportError: (pluginId, detail) => errors.push({ pluginId, detail }),
      ping: async () => ({ ok: true }),
    },
  });
  assert.equal(bootRes && bootRes.ok, true, `createKernelForTest boot failed: ${JSON.stringify(bootRes)}`);
  return { kernel, token, errors };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  zlib,
  execFile,
  execFileSync,
  spawnSync,
  acorn,
  analyzeModuleGraph,
  verifyRemoteBundleAst,
  buildRemoteRuntimeBundleSource,
  buildAddonUserscript,
  REMOTE_WRAPPER_PARAMS,
  preprocessModuleSource,
  emitRegisterModulesFunctionSource,
  createRendererKernel,
  createStorageV3,
  createSchemaUiController,
  createToastAndDialogManager,
  snapshotRendererBundleInMemory,
  snapshotRendererBundleInMemoryAsync,
  computeBundleStatVector,
  readVerifiedRendererBundleAsync,
  loadVerifiedMainHookModule,
  createHostAdminService,
  evaluateTrustDecision,
  isStrictDiagnosticCode,
  packRuntimeRelease,
  validateAddonManifest,
  validateRendererBundleStaticSpec,
  normalizeManifest,
  createNodeFileSystemPort,
  registerAddon,
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
  agAddonCli,
  createTestHost,
  REMOTE_PARAM_STR,
  makeTempDir,
  runIsolatedNodeCjs,
  waitForCondition,
  resolveNpmCliScript,
  extractTarGzToDir,
  runWithZeroSyncSpy,
  createV4Manifest,
  createMinimalMockDocForKernel,
  createKernelForTest,
};
