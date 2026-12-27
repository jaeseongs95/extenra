'use strict';

/**
 * Extenra v3.9.6 — Regression Suite for Boundary Hardening, Concurrency & SDK Parity.
 *
 * Covers:
 * - TC-V396-01: fs-safety writeAtomicUtf8FileSafe & loopback-port-allocator fail-closed OS error rollback
 * - TC-V396-02: @extenra/sdk branch/loop/nested-scope union bindings, String['fromCodePoint'], & AssignmentPattern parity
 * - TC-V396-03: remote-bridge-server ancestor junction invalidation on cached & uncached plugin resolution
 * - TC-V396-04: manifest-validator & @extenra/sdk NTFS ADS colon and Windows reserved device name rejections
 * - TC-V396-05: net-fetch-broker long requestId abort normalization (>128 chars)
 * - TC-V396-06: trust-verifier snapshotPluginBundleInMemory symlink/junction pre-check prior to realpathSync
 * - TC-V396-07: fs-lock-atomic 0o700 dir mode & update-survival-hook no-follow ACK/cancel handling (zero existsSync)
 * - TC-V396-08: addon-release.yml empty string input guard & 3.9.6 pin
 * - TC-V396-09: storage-v3 TTL expiry cleanup serialization through enqueueBucketOp with concurrent writes
 * - TC-V396-10: bilingual reference doc parity (SPEC_ADDON_MANIFEST_V1.ko.md, TEST_CASES.ko.md, guide links)
 */

const test = require('node:test');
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

// ============================================================================
// TC-V396-01: fs-safety & loopback-port-allocator fail-closed mkdir/lstat rollback
// ============================================================================
test('TC-V396-01: writeAtomicUtf8FileSafe and loopback-port-allocator return fail-closed and roll back when mkdir/lstat throws ENOSPC/EACCES', async () => {
  const root = makeTmp('extenra-v396-alloc-');
  try {
    // 1. Direct writeAtomicUtf8FileSafe pre-write mkdirSync failure (throwOnError false & true)
    const failingFs = {
      ...fs,
      mkdirSync() {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      },
    };
    const resFalse = writeAtomicUtf8FileSafe(path.join(root, 'sub', 'a.json'), '{}', {
      fsImpl: failingFs,
      throwOnError: false,
    });
    assert.equal(resFalse.ok, false);
    assert.equal(resFalse.reason, 'ERR_ATOMIC_FILE_WRITE_FAILED');
    assert.equal(resFalse.reason.includes('ENOSPC'), false);
    assert.throws(
      () => writeAtomicUtf8FileSafe(path.join(root, 'sub', 'a.json'), '{}', { fsImpl: failingFs, throwOnError: true }),
      /ENOSPC/
    );

    // 2. Allocator compensation: port-allocations.json succeeds, port-leases mkdirSync throws EACCES -> must roll back disk & memory
    const hostDataDir = path.join(root, 'host-data');
    fs.mkdirSync(hostDataDir, { recursive: true });
    const allocFile = path.join(hostDataDir, 'port-allocations.json');
    const portLeasesDir = path.join(hostDataDir, 'port-leases');

    const allocator = createLoopbackPortAllocator({
      hostDataDir,
      hostPid: 1001,
      hostInstanceId: 'inst-v396',
      probePortFn: async (port) => ({ ok: true, port: port || 49152 }),
    });

    const origMkdirAsync = fs.promises.mkdir;
    fs.promises.mkdir = async (targetPath, opts) => {
      if (path.resolve(String(targetPath)) === path.resolve(portLeasesDir)) {
        const err = new Error('EACCES: permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return origMkdirAsync.call(fs.promises, targetPath, opts);
    };
    let allocRes;
    try {
      allocRes = await allocator.allocateForPlugin(
        {
          pluginId: 'plug-a',
          trustLevel: 'trusted',
          allowLoopback: true,
          localLoopback: ['api'],
          preferredPortByTarget: { api: 49200 },
        },
        'api'
      );
    } finally {
      fs.promises.mkdir = origMkdirAsync;
    }

    assert.equal(allocRes.ok, false);
    assert.equal(allocRes.reason, 'ERR_PORT_LEASE_WRITE_FAILED');
    assert.equal(String(allocRes.reason || '').includes('EACCES'), false);
    assert.equal(fs.existsSync(allocFile), false, 'compensating rollback must remove port-allocations.json on failure');
    assert.equal(allocator.getStatus().leaseCount, 0, 'in-memory leasesByKey must roll back on persistence exception');

    // 3. persistSnapshotAsync catches lstat errors inside portLeasesDir check as well
    const origLstatAsync = fs.promises.lstat;
    fs.promises.lstat = async (targetPath, ...rest) => {
      if (path.resolve(String(targetPath)) === path.resolve(portLeasesDir)) {
        const err = new Error('EACCES: stat blocked');
        err.code = 'EACCES';
        throw err;
      }
      return origLstatAsync.call(fs.promises, targetPath, ...rest);
    };
    let statFailRes;
    try {
      statFailRes = await allocator.allocateForPlugin(
        {
          pluginId: 'plug-a',
          trustLevel: 'trusted',
          allowLoopback: true,
          localLoopback: ['api'],
          preferredPortByTarget: { api: 49201 },
        },
        'api'
      );
    } finally {
      fs.promises.lstat = origLstatAsync;
    }
    assert.equal(statFailRes.ok, false);
    assert.equal(statFailRes.reason, 'ERR_PORT_ALLOC_STAT_FAILED');
    assert.equal(allocator.getStatus().leaseCount, 0);
    await allocator.dispose();
  } finally {
    rmDirSafe(root);
  }
});

// ============================================================================
// TC-V396-02: @extenra/sdk branch/loop union tracking, String['fromCodePoint'], & AssignmentPattern
// ============================================================================
test('TC-V396-02: @extenra/sdk preserves dangerous candidates across conditional branches/loops and detects bracket String.fromCodePoint & AssignmentPattern via unified Acorn AST', () => {
  const dangerousVectors = [
    'let k = "innerHTML"; if (false) { k = "safe"; } el[k] = x;',
    'let k = "innerHTML"; if (cond) { k = "textContent"; } else { k = "title"; } el[k] = x;',
    'let f = "eval"; if (0) { f = getSafe(); } globalThis[f]("1");',
    'let R = Reflect; if (false) { R = null; } const { apply } = R; apply(fn, null, []);',
    'let k = "innerHTML"; if (cond) k = "safe"; el[k] = x;',
    'let k = "eval"; false && (k = "safe"); globalThis[k]("1");',
    'let k = "eval"; while (false) { k = "safe"; } globalThis[k]("1");',
    'let k = "eval"; for (let i = 0; false; i++) { k = "safe"; } globalThis[k]("1");',
    'let k = "eval"; do { k = "safe"; } while (false); globalThis[k]("1");',
    'let k = "eval"; try { risk(); } catch (_e) { k = "safe"; } globalThis[k]("1");',
    'let k = "eval"; cond ? (k = "safe") : null; globalThis[k]("1");',
    'let k = "eval"; nullish ?? (k = "safe"); globalThis[k]("1");',
    'let k = "eval"; if (cond) k = "safe"; else k = "safe2"; globalThis[k]("1");',
    'let k = "eval"; function dead() { k = "safe"; } globalThis[k]("1");',
    'let k = "eval"; function shadowed() { let k = "safe"; log(k); } globalThis[k]("1");',
    'globalThis[String["fromCodePoint"](101, 118, 97, 108)]("1");',
    'globalThis[String?.["fromCharCode"](101, 118, 97, 108)]("1");',
    'globalThis[String["from" + "CodePoint"](101, 118, 97, 108)]("1");',
    'function run(R = Reflect) { const { apply } = R; apply(fn, null, []); }',
    'const arrow = (R = Reflect) => { const { get } = R; get(obj, "eval"); };',
    'function runStr(k = "eval") { globalThis[k]("1"); }',
    'let k = "eval"; k = dynamicVal(); globalThis[k]();',
  ];
  for (const code of dangerousVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
  }

  const benignVectors = [
    'let mode = "eval"; mode = "safeName"; if (a === "eval") { log(mode); }',
    'let k = "eval"; k = dynamicVal(); handlers[k]();',
    'let k = "eval"; k = "safeName"; el.setAttribute("data-mode", k);',
    'function localOnly() { let inner = "eval"; inner = "safeName"; el.setAttribute("data-mode", inner); }',
    'function localUninit() { let inner; inner = "eval"; inner = "safeName"; el.setAttribute("data-mode", inner); }',
    'const obj = { if: 1, else: 2, while: 3, function: 4 };',
  ];
  for (const code of benignVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }
});

// ============================================================================
// TC-V396-03: remote-bridge-server ancestor junction invalidation
// ============================================================================
test('TC-V396-03: remote-bridge-server statSignature and cache-miss path reject ancestor junction swap preserving inode/mtime/size', async () => {
  const root = makeTmp('extenra-v396-rbs-');
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsDir = path.join(root, 'plugins');
    const outsideDir = path.join(root, 'outside');
    const plugDir = path.join(pluginsDir, 'swap-plug');
    const plugBundleRoot = path.join(plugDir, 'src');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(plugBundleRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const rendererPath = path.join(plugBundleRoot, 'index.js');
    fs.writeFileSync(rendererPath, 'module.exports = function() {};\n', 'utf8');
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const manifestObj = {
      schemaVersion: 4,
      pluginId: 'swap-plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
      settingsBridge: { fileName: 'swap.json' },
    };
    const manifestPath = path.join(addonsDir, 'swap-plug.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifestObj), 'utf8');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    const rSha = snapshotRendererBundleInMemory(plugDir, bundleSpec).bundleSha256;
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'swap-plug': { pluginId: 'swap-plug', version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: rSha },
        },
      }),
      'utf8'
    );

    let planCalls = 0;
    const freePort = await new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => {
        const p = s.address().port;
        s.close(() => resolve(p));
      });
    });

    const bridge = createRemoteBridgeServer({
      configPath: path.join(root, 'remote-bridge.json'),
      configJsonPath: path.join(root, 'missing-config.json'),
      addonsDir,
      trustPolicyPath,
      strictTrustPolicy: true,
      planCurrentAddons: () => {
        planCalls += 1;
        return {
          active: [
            {
              pluginId: 'swap-plug',
              source: manifestPath,
              manifest: manifestObj,
              resolvedEntries: { pluginRootDir: plugDir, rendererBundleRoot: plugBundleRoot },
            },
          ],
          disabled: [],
          rejected: [],
        };
      },
      readCurrentPolicy: () => JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8')),
      settingsBridge: { readSnapshotForPlugin: () => ({ status: 'ok', data: { hello: 1 } }) },
    });

    const authHeader = `Bearer ${bridge.getStatus({ includeSecrets: true }).token}`;
    const cfgRes = await bridge.configure({ enabled: true, port: freePort, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);
    const actualPort = cfgRes.status.listeningPort;

    const callSettings = async () => {
      const res = await fetch(`http://127.0.0.1:${actualPort}/v1/settings/read`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pluginId: 'swap-plug' }),
      });
      return res.json();
    };

    const r1 = await callSettings();
    assert.equal(r1.ok, true);
    assert.equal(planCalls, 1);

    // Move plugins/swap-plug outside and replace with a junction preserving file inode/mtime/size
    const movedPlugDir = path.join(outsideDir, 'moved-swap-plug');
    fs.renameSync(plugDir, movedPlugDir);
    fs.symlinkSync(movedPlugDir, plugDir, LINK_DIR_TYPE);

    const r2 = await callSettings();
    assert.equal(r2.ok, false, 'junctioned ancestor directory must invalidate cache and fail closed');
    assert.equal(r2.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
    assert.equal(planCalls, 2);

    await bridge.dispose();
  } finally {
    rmDirSafe(root);
  }
});

// ============================================================================
// TC-V396-04: manifest-validator & @extenra/sdk NTFS ADS colon & reserved device rejections
// ============================================================================
test('TC-V396-04: manifest-validator and @extenra/sdk reject colon ADS streams and Windows reserved device names', () => {
  const root = makeTmp('extenra-v396-manifest-');
  try {
    const plugDir = path.join(root, 'plugins', 'ads-plug');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'console.log(1);\n', 'utf8');
    const fsPort = createNodeFileSystemPort();

    const badRelPaths = [
      'src/index.js:hidden',
      'src/index.js:$DATA',
      'src/CON.js',
      'src/NUL .js',
      'aux',
      'src/LPT1.txt',
      'com1./index.js',
    ];
    for (const rel of badRelPaths) {
      const portableRes = resolveConfinedScriptPath(rel, plugDir, { checkExists: false });
      assert.equal(portableRes.ok, false, `portable resolveConfinedScriptPath must reject ${rel}`);
      assert.equal(portableRes.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

      const manifestRes = validateAddonManifest(
        {
          schemaVersion: 4,
          pluginId: 'ads-plug',
          displayName: 'ADS Plug',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['mainHook'],
          entry: { mainHookScript: rel },
        },
        {
          pluginsRootDir,
          fsPort,
          checkFilesExist: true,
        }
      );
      assert.equal(manifestRes.ok, false, `validateAddonManifest must reject ${rel}`);
      assert.equal(manifestRes.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR', `expected entry confinement rejection for ${rel}`);

      const bundleManifestRes = validateAddonManifest(
        {
          schemaVersion: 4,
          pluginId: 'ads-plug',
          displayName: 'ADS Plug',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: rel, format: 'cjs' } },
        },
        {
          pluginsRootDir,
          fsPort,
          checkFilesExist: true,
        }
      );
      assert.equal(bundleManifestRes.ok, false, `validateAddonManifest rendererBundle must reject ${rel}`);

      const sdkRes = resolveContainedRelativePath(plugDir, rel, { mustExist: false, label: 'rendererBundle' });
      assert.equal(sdkRes.ok, false, `ag-addon resolveContainedRelativePath must reject ${rel}`);
    }

    const validManifestRes = validateAddonManifest(
      {
        schemaVersion: 4,
        pluginId: 'ads-plug',
        displayName: 'ADS Plug',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      },
      {
        pluginsRootDir,
        fsPort,
        checkFilesExist: true,
      }
    );
    assert.equal(validManifestRes.ok, true, 'validateAddonManifest with checkFilesExist:true must accept existing safe entry');

    const missingManifestRes = validateAddonManifest(
      {
        schemaVersion: 4,
        pluginId: 'ads-plug',
        displayName: 'ADS Plug',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' } },
      },
      {
        pluginsRootDir,
        fsPort,
        checkFilesExist: true,
      }
    );
    assert.equal(missingManifestRes.ok, false, 'validateAddonManifest with checkFilesExist:true must reject missing file');
    assert.equal(missingManifestRes.reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');

    const okRes = resolveContainedRelativePath(plugDir, 'src/index.js', { mustExist: true, label: 'rendererScript' });
    assert.equal(okRes.ok, true);
  } finally {
    rmDirSafe(root);
  }
});

// ============================================================================
// TC-V396-05: net-fetch-broker >128-char requestId abort normalization
// ============================================================================
test('TC-V396-05: net-fetch-broker abortRequest normalizes requestId >128 chars identically to fetchForPlugin', async () => {
  const pendingReqCallbacks = [];
  const mockHttps = {
    request(_opts, cb) {
      pendingReqCallbacks.push(cb);
      return {
        on() {},
        setTimeout() {},
        write() {},
        end() {},
        destroy() {},
      };
    },
  };
  const broker = createNetFetchBroker({
    httpsModule: mockHttps,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const longRequestId = `req-${'x'.repeat(170)}-tail`;
  assert.ok(longRequestId.length > 128);

  const fetchPromise = broker.fetchForPlugin(
    { pluginId: 'net-plug', httpsHosts: ['api.example.com'] },
    'https://api.example.com/stream',
    { requestId: longRequestId }
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(broker.abortRequest(longRequestId), true, 'abortRequest must match sliced 128-char key');
  const res = await fetchPromise;
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_NET_ABORTED');
  assert.equal(res.aborted, true);
  assert.equal(broker.abortRequest(''), false);
  assert.equal(broker.abortRequest(longRequestId), false);
});

// ============================================================================
// TC-V396-06: trust-verifier snapshotPluginBundleInMemory symlink pre-check before realpathSync
// ============================================================================
test('TC-V396-06: snapshotPluginBundleInMemory rejects symlink/junction entries before calling fs.realpathSync', () => {
  const root = makeTmp('extenra-v396-bundle-');
  try {
    const plugDir = path.join(root, 'bundle-plug');
    const outsideDir = path.join(root, 'outside');
    fs.mkdirSync(plugDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'main.js'), 'module.exports = {};\n', 'utf8');
    const juncChild = path.join(plugDir, 'linked-sub');
    fs.symlinkSync(outsideDir, juncChild, LINK_DIR_TYPE);

    const realpathCalls = [];
    const origRealpathSync = fs.realpathSync;
    fs.realpathSync = (targetPath, ...args) => {
      realpathCalls.push(String(targetPath));
      return origRealpathSync.call(fs, targetPath, ...args);
    };
    try {
      assert.throws(() => snapshotPluginBundleInMemory(plugDir), /ERR_BUNDLE_SYMLINK_ESCAPE:linked-sub/);
    } finally {
      fs.realpathSync = origRealpathSync;
    }
    assert.equal(
      realpathCalls.some((p) => path.resolve(p) === path.resolve(juncChild)),
      false,
      'fs.realpathSync must never be called on symlink/junction entries'
    );
  } finally {
    rmDirSafe(root);
  }
});

// ============================================================================
// TC-V396-07: fs-lock-atomic 0o700 mode & update-survival-hook symlink-safe ACK/cancel (no existsSync)
// ============================================================================
test('TC-V396-07: fs-lock-atomic enforces 0o700 mkdirSync and update-survival-hook avoids existsSync while using atomic cancel', async (t) => {
  const root = makeTmp('extenra-v396-hook-');
  try {
    // 1. fs-lock-atomic mkdirSync mode: 0o700
    const seenMkdirModes = [];
    const origMkdirSync = fs.mkdirSync;
    fs.mkdirSync = (target, opts) => {
      if (String(target).startsWith(root)) {
        seenMkdirModes.push(opts && opts.mode);
      }
      return origMkdirSync.call(fs, target, opts);
    };
    try {
      const lockFile = path.join(root, 'lock-dir', 'addons.lock');
      const lockRes = acquireExclusiveLockDetailed(lockFile, 5000);
      assert.equal(lockRes.ok, true);
      releaseExclusiveLock(lockFile, lockRes.token);
      writeAtomicSync(path.join(root, 'atomic-dir', 'state.json'), '{"ok":true}\n');
    } finally {
      fs.mkdirSync = origMkdirSync;
    }
    assert.ok(seenMkdirModes.length >= 2);
    assert.ok(seenMkdirModes.every((m) => m === 0o700), 'mkdirSync in fs-lock-atomic must pass mode: 0o700');

    // 2. update-survival-hook source hygiene (zero fs.existsSync) & runtime ACK/cancel behavior
    const hookSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'main', 'update-survival-hook.js'), 'utf8');
    assert.equal(hookSrc.includes('fs.existsSync'), false, 'update-survival-hook.js must not call fs.existsSync');

    const hostDataDir = path.join(root, 'host-data');
    const cliEntryPath = path.join(root, 'addon-host.js');
    const externalBinDir = path.join(hostDataDir, 'bin');
    const nodeBinName = process.platform === 'win32' ? 'node.exe' : 'node';
    const nodeExecPath = path.join(externalBinDir, nodeBinName);
    fs.mkdirSync(externalBinDir, { recursive: true });
    fs.writeFileSync(cliEntryPath, '// cli\n', 'utf8');
    fs.writeFileSync(nodeExecPath, 'bin', 'utf8');
    fs.writeFileSync(
      path.join(hostDataDir, 'host-cli.json'),
      JSON.stringify({ cliEntryPath, nodeExecPath }),
      'utf8'
    );

    const fakeOrig = () => {};
    let quitCalls = [];
    const fakeUpdaterMod = {
      autoUpdater: {
        quitAndInstall(isSilent, isForceRunAfter) {
          quitCalls.push({ isSilent, isForceRunAfter });
        },
      },
    };
    const fakeModuleApi = {
      _load: () => fakeUpdaterMod,
      _cache: {},
    };
    let capturedAckPath = null;
    let capturedCancelPath = null;
    let symAckPath = null;
    let symCancelPath = null;
    let ackPathSeen = null;
    let cancelWrittenDuringTimeout = false;
    const origLstatSync = fs.lstatSync;
    try {
      // 2a. Always-active symlink ACK rejection (regular file with READY:evil\n reported as symlink by lstatSync)
      //     Ensures mutation removing isSafeRegularFile(ackFilePath) fails RED even on unprivileged Windows!
      const hook = createUpdateSurvivalHook({
        updateSurvival: {
          updaterModule: 'electron-updater',
          method: 'quitAndInstall',
          platforms: [process.platform],
          ackTimeoutMs: 30,
          waitTimeoutMs: 500,
        },
        hostDataDir,
        platform: process.platform,
        moduleApi: fakeModuleApi,
        spawnFn(_bin, args) {
          const ackIdx = args.indexOf('--ack-file');
          const ackPath = args[ackIdx + 1];
          capturedAckPath = ackPath;
          capturedCancelPath = `${ackPath}.cancel`;
          fs.writeFileSync(ackPath, 'READY:evil\n', 'utf8');
          Reflect.set(fs, 'lstatSync', (p, ...rest) => {
            if (typeof p === 'string' && path.resolve(p).toLowerCase() === path.resolve(ackPath).toLowerCase()) {
              return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
            }
            return origLstatSync.call(fs, p, ...rest);
          });
          return {
            pid: 99999,
            on() {},
            unref() {},
            kill() {},
          };
        },
        sleepSyncFn() {},
      });

      assert.equal(hook.install(), true);
      const loaded = fakeModuleApi._load('electron-updater', null, false);
      loaded.autoUpdater.quitAndInstall(true, true);
      Reflect.set(fs, 'lstatSync', origLstatSync);
      assert.equal(quitCalls.length, 1);
      assert.equal(quitCalls[0].isForceRunAfter, true, 'must reject symlinked READY ACK and fail open on timeout');
      assert.equal(hook.getStatus().lastHandoff.reason, 'ERR_RECONCILE_ACK_TIMEOUT');
      assert.ok(capturedCancelPath);
      cancelWrittenDuringTimeout = fs.existsSync(capturedCancelPath) && fs.readFileSync(capturedCancelPath, 'utf8') === 'CANCEL\n';
      assert.equal(cancelWrittenDuringTimeout, true, 'atomic cancel file must be written on ACK timeout');

      // 2b. Real OS file-symlink pointing to a READY file (explicit skip on unprivileged Windows EPERM)
      await t.test('rejects real OS file symlink pointing to READY ACK file', (sub) => {
        const outsideAckFile = path.join(root, 'outside-ack-ready.txt');
        fs.writeFileSync(outsideAckFile, 'READY:symlink-evil\n', 'utf8');
        let symlinkErr = null;
        const symQuitCalls = [];
        const symModApi = {
          _load: () => ({ autoUpdater: { quitAndInstall: (s, f) => symQuitCalls.push({ s, f }) } }),
          _cache: {},
        };
        const symHook = createUpdateSurvivalHook({
          updateSurvival: {
            updaterModule: 'electron-updater',
            method: 'quitAndInstall',
            platforms: [process.platform],
            ackTimeoutMs: 30,
            waitTimeoutMs: 500,
          },
          hostDataDir,
          platform: process.platform,
          moduleApi: symModApi,
          spawnFn(_bin, args) {
            symAckPath = args[args.indexOf('--ack-file') + 1];
            symCancelPath = `${symAckPath}.cancel`;
            try {
              fs.symlinkSync(outsideAckFile, symAckPath, 'file');
            } catch (err) {
              symlinkErr = err;
            }
            return { pid: 99998, on() {}, unref() {}, kill() {} };
          },
          sleepSyncFn() {},
        });
        assert.equal(symHook.install(), true);
        symModApi._load('electron-updater', null, false).autoUpdater.quitAndInstall(true, true);
        symHook.dispose();
        if (symlinkErr) {
          if (symlinkErr.code === 'EPERM' || symlinkErr.code === 'EACCES') {
            sub.skip(`File symlink creation requires elevated privilege on this platform (${symlinkErr.code})`);
            return;
          }
          throw symlinkErr;
        }
        assert.equal(symQuitCalls.length, 1);
        assert.equal(symQuitCalls[0].f, true, 'real OS file symlink READY ACK must be rejected');
        assert.equal(symHook.getStatus().lastHandoff.reason, 'ERR_RECONCILE_ACK_TIMEOUT');
      });

      // Now test clean READY ACK path removes ACK file afterwards and suppresses isForceRunAfter
      quitCalls = [];
      const modApi2 = { _load: () => ({ autoUpdater: { quitAndInstall: (s, f) => quitCalls.push({ s, f }) } }), _cache: {} };
      const hook2 = createUpdateSurvivalHook({
        updateSurvival: {
          updaterModule: 'electron-updater',
          method: 'quitAndInstall',
          platforms: [process.platform],
          ackTimeoutMs: 50,
          waitTimeoutMs: 500,
        },
        hostDataDir,
        platform: process.platform,
        moduleApi: modApi2,
        spawnFn(_bin, args) {
          ackPathSeen = args[args.indexOf('--ack-file') + 1];
          fs.writeFileSync(ackPathSeen, 'READY:1234\n', 'utf8');
          return { pid: 1234, on() {}, unref() {}, kill() {} };
        },
        sleepSyncFn() {},
      });
      assert.equal(hook2.install(), true);
      const loaded2 = modApi2._load('electron-updater', null, false);
      loaded2.autoUpdater.quitAndInstall(true, true);
      assert.equal(quitCalls.length, 1);
      assert.equal(quitCalls[0].f, false, 'armed handoff must suppress isForceRunAfter');
      assert.ok(ackPathSeen);
      assert.equal(fs.existsSync(ackPathSeen), false, 'ACK file must be removed safely after handoff');
      hook.dispose();
      hook2.dispose();
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
      for (const tmpArtifact of [
        capturedAckPath,
        capturedCancelPath,
        symAckPath,
        symCancelPath,
        ackPathSeen,
        ackPathSeen ? `${ackPathSeen}.cancel` : null,
      ]) {
        if (!tmpArtifact) continue;
        try {
          const st = fs.lstatSync(tmpArtifact);
          if (st.isSymbolicLink() || st.isFile()) {
            fs.unlinkSync(tmpArtifact);
          } else {
            fs.rmSync(tmpArtifact, { recursive: true, force: true });
          }
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
      }
      for (const pCheck of [capturedAckPath, capturedCancelPath, symAckPath, symCancelPath]) {
        if (!pCheck) continue;
        let stillExists = false;
        try { fs.lstatSync(pCheck); stillExists = true; } catch (stErr) { if (stErr && stErr.code !== 'ENOENT') throw stErr; }
        assert.equal(stillExists, false, `${pCheck} must be cleaned from shared os.tmpdir()`);
      }
    }
  } finally {
    rmDirSafe(root);
  }
});

// ============================================================================
// TC-V396-08: addon-release.yml blocks empty string "" addon-dir & pins current SDK version
// ============================================================================
test('TC-V396-08: addon-release.yml rejects empty string addon-dir, pins Node 24 upload-artifact, and uses lockfile-installed SDK CLI', () => {
  const wf = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'), 'utf8');
  assert.ok(wf.includes('""|-*|/*|..|../*|*/..|*/../*'));
  assert.ok(wf.includes('timeout-minutes:'));
  assert.ok(wf.includes('npm ci'));
  assert.ok(wf.includes('npm exec --no -- extenra-addon check -- "$ADDON_DIR"'));
  assert.ok(wf.includes('npm exec --no -- extenra-addon pack -- "$ADDON_DIR"'));
  assert.ok(wf.includes('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9'));
  assert.equal(wf.includes('npx --yes @extenra/sdk'), false);
});

// ============================================================================
// TC-V396-09: storage-v3 serializes TTL expiry persistence via enqueueBucketOp
// ============================================================================
test('TC-V396-09: storage-v3 serializes TTL expiry persistence through enqueueBucketOp without racing concurrent set/setMany', async () => {
  let activeWrites = 0;
  let maxConcurrentWrites = 0;
  let releasePendingWrite = null;
  let lastPersistedJson = '{}';
  let writeCallCount = 0;

  const coord = createStorageV3({}, {
    getHostBridge: () => ({
      writePluginStorage(_pluginId, rawJson) {
        writeCallCount += 1;
        activeWrites += 1;
        if (activeWrites > maxConcurrentWrites) maxConcurrentWrites = activeWrites;
        if (writeCallCount === 2) {
          return new Promise((resolve) => {
            releasePendingWrite = () => {
              activeWrites -= 1;
              lastPersistedJson = rawJson;
              resolve({ ok: true });
            };
          });
        }
        activeWrites -= 1;
        lastPersistedJson = rawJson;
        return Promise.resolve({ ok: true });
      },
    }),
  });

  const storage = coord.createPluginStorage('ttl-plug', { namespace: 'ttl-plug', maxBytes: 4096 });
  // Write short-lived expired key (ttlMs=25) and wait for expiry
  await storage.set('old', 'expired-val', { ttlMs: 25 });
  await new Promise((r) => setTimeout(r, 40));

  // Trigger in-flight set() write + concurrent TTL-pruning reads
  const freshSetP = storage.set('fresh', 'alive-val');
  for (let tick = 0; tick < 20 && !releasePendingWrite; tick += 1) {
    await Promise.resolve();
  }
  assert.ok(releasePendingWrite, 'pending set() write must be active inside writePluginStorage');
  const getP = storage.get('old');
  const getAllP = storage.getAll();
  const keysP = storage.keys();
  const hasP = storage.has('old');
  const quotaP = storage.getQuota();

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(maxConcurrentWrites, 1, 'TTL expiry persistence must wait for enqueueBucketOp instead of running concurrently');
  assert.ok(releasePendingWrite, 'pending set() write must be active');
  releasePendingWrite();

  await Promise.all([freshSetP, getP, getAllP, keysP, hasP, quotaP]);
  assert.equal(maxConcurrentWrites, 1, 'at most one writePluginStorage call may execute at a time');
  const persisted = JSON.parse(lastPersistedJson);
  assert.equal(persisted.fresh.v, 'alive-val', 'fresh write must never be overwritten by stale expiry snapshot');
  assert.equal(Object.hasOwn(persisted, 'old'), false, 'expired key must be pruned');
  assert.equal(await storage.get('fresh'), 'alive-val');
});

// ============================================================================
// TC-V396-10: Bilingual reference docs (TEST_CASES.ko.md & guide links; retired V1 spec removed)
// ============================================================================
test('TC-V396-10: TEST_CASES has Korean counterpart linked cleanly from guide indexes without retired V1 spec', () => {
  const tcKo = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TEST_CASES.ko.md'), 'utf8');
  const tcEn = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TEST_CASES.md'), 'utf8');
  const guideEn = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'guide.md'), 'utf8');
  const guideKo = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'guide.ko.md'), 'utf8');

  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'docs', 'SPEC_ADDON_MANIFEST_V1.md')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'docs', 'SPEC_ADDON_MANIFEST_V1.ko.md')), false);
  assert.ok(tcEn.includes('[한국어](TEST_CASES.ko.md)'));
  assert.ok(tcKo.includes('[English](TEST_CASES.md)'));
  assert.ok(guideEn.includes('(TEST_CASES.md)'));
  assert.ok(guideKo.includes('(TEST_CASES.ko.md)'));
  assert.equal(guideEn.includes('SPEC_ADDON_MANIFEST_V1'), false);
  assert.equal(guideKo.includes('SPEC_ADDON_MANIFEST_V1'), false);
});
