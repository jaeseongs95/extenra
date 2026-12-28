'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  net,
  path,
  writeAtomicUtf8FileSafe,
  createLoopbackPortAllocator,
  createRemoteBridgeServer,
  createNetFetchBroker,
  snapshotRendererBundleInMemory,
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
} = require('./v396-hardening-and-concurrency.helpers');
veridgerKind('UNIT');

test('TC-V396-01: writeAtomicUtf8FileSafe and loopback-port-allocator return fail-closed and roll back when mkdir/lstat throws ENOSPC/EACCES', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0223', async () => {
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
}));

test('TC-V396-02: @extenra/sdk preserves dangerous candidates across conditional branches/loops and detects bracket String.fromCodePoint & AssignmentPattern via unified Acorn AST', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0224', () => {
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
}));

test('TC-V396-03: remote-bridge-server statSignature and cache-miss path reject ancestor junction swap preserving inode/mtime/size', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0225', async () => {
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
}));

test('TC-V396-04: manifest-validator and @extenra/sdk reject colon ADS streams and Windows reserved device names', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0226', () => {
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
}));

test('TC-V396-05: net-fetch-broker abortRequest normalizes requestId >128 chars identically to fetchForPlugin', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0227', async () => {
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
}));

test('TC-V396-09: storage-v3 serializes TTL expiry persistence through enqueueBucketOp without racing concurrent set/setMany', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0228', async () => {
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
}));

test('TC-V396-10: TEST_CASES has Korean counterpart linked cleanly from guide indexes without retired V1 spec', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0229', () => {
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
}));
