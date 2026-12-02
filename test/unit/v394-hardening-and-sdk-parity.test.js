'use strict';

/**
 * Extenra v3.9.4 — Comprehensive Security, Consistency & SDK Parity Regression Suite.
 *
 * Covers:
 * - TC-V394-01: settings-bridge.js ensureWatcher() pre-syscall UNC, ancestor junction, symlink & non-dir rejection
 * - TC-V394-02: loopback-port-allocator.js releaseForPlugin, releaseAllForPlugin & reconcileActiveAddons fail-closed rollback
 * - TC-V394-03: fs-safety.js writeAtomicUtf8FileSafe() private dirMode 0o700 default & explicit null override
 * - TC-V394-04: context-v3.js ctx.net.fetch() World 998 Object.prototype setter & signal/secretHeaders poisoning defense
 * - TC-V394-05: host-admin-service.js execBuildRemoteCli() UNC & ancestor NTFS junction rejection
 * - TC-V394-06: update-survival-hook.js readHostCliMeta, isValidExternalNodeBinary & resolveHandoffMeta no-follow enforcement
 * - TC-V394-07: host-loader-builder.js & init-main.js unified loadRawManifestsFromDir & CLI store port junction/UNC rejection
 * - TC-V394-08: host-self-updater.js applyHostUpdate() pre-network UNC/ancestor junction checks & mkdirSync mode 0o700
 * - TC-V394-09: packages/sdk/bin/ag-addon.js Acorn AST & fallback lexer parity for reassignment, default-param & nested Reflect
 * - TC-V394-10: packages/sdk/src/test-host.js initialPortAllocations preferredPort/fallbackUsed/leaseId contract alignment
 */

const test = require('node:test');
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
  } catch (_err) {}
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

test('TC-V394-01: settings-bridge.js ensureWatcher rejects UNC, ancestor junction, symlink & non-directory without fs.watch', () => {
  const root = makeTmp('extenra-v394-sb-');
  const bridges = [];
  try {
    let existsCalls = 0;
    let watchCalls = 0;
    const diags = [];
    const spyFs = {
      ...fs,
      existsSync() {
        existsCalls += 1;
        return true;
      },
      watch() {
        watchCalls += 1;
        return { on() {}, close() {} };
      },
    };

    // 1. Mixed-slash UNC path rejected before any fs call
    const uncBridge = createSettingsBridge({
      settingsDataDir: '\\/127.0.0.1/share/extenra',
      fsImpl: spyFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    bridges.push(uncBridge);
    uncBridge.readSnapshotForPlugin('plug-unc', { fileName: 'prefs.json' });
    assert.equal(existsCalls, 0);
    assert.equal(watchCalls, 0);
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_WATCH_UNSAFE_PATH'));

    // 2. Ancestor NTFS junction / directory symlink rejected
    const realParent = path.join(root, 'real-parent');
    const nestedDir = path.join(realParent, 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.writeFileSync(path.join(nestedDir, 'prefs.json'), '{"ok":true}\n', 'utf8');
    const juncParent = path.join(root, 'junc-parent');
    fs.symlinkSync(realParent, juncParent, LINK_DIR_TYPE);

    const ancBridge = createSettingsBridge({
      settingsDataDir: path.join(juncParent, 'nested'),
      fsImpl: spyFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    bridges.push(ancBridge);
    ancBridge.readSnapshotForPlugin('plug-anc', { fileName: 'prefs.json' });
    assert.equal(existsCalls, 0);
    assert.equal(watchCalls, 0);
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_WATCH_SYMLINK_FORBIDDEN'));

    // 3. Leaf junction as settingsDataDir rejected
    const leafJunc = path.join(root, 'leaf-junc');
    fs.symlinkSync(nestedDir, leafJunc, LINK_DIR_TYPE);
    const leafBridge = createSettingsBridge({
      settingsDataDir: leafJunc,
      fsImpl: spyFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    bridges.push(leafBridge);
    leafBridge.readSnapshotForPlugin('plug-leaf', { fileName: 'prefs.json' });
    assert.equal(existsCalls, 0);
    assert.equal(watchCalls, 0);

    // 4. Non-directory regular file as settingsDataDir rejected without scheduling reconnect
    const regularFileDir = path.join(root, 'not-a-dir.json');
    fs.writeFileSync(regularFileDir, '{}', 'utf8');
    const fileDirBridge = createSettingsBridge({
      settingsDataDir: regularFileDir,
      fsImpl: spyFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    bridges.push(fileDirBridge);
    fileDirBridge.readSnapshotForPlugin('plug-file', { fileName: 'prefs.json' });
    assert.equal(watchCalls, 0);
    assert.equal(fileDirBridge.getStatus().watcherReconnectPending, false);

    // 5. lstat throwing EBUSY triggers SETTINGS_BRIDGE_WATCH_STAT_ERR and reconnect timer cleanly
    const goodDir = path.join(root, 'good-dir');
    fs.mkdirSync(goodDir, { recursive: true });
    fs.writeFileSync(path.join(goodDir, 'prefs.json'), '{"v":1}\n', 'utf8');
    const throwLstatFs = {
      ...fs,
      lstatSync(p) {
        if (path.resolve(p) === path.resolve(goodDir)) {
          const e = new Error('STAT_BOOM');
          e.code = 'EBUSY';
          throw e;
        }
        return fs.lstatSync(p);
      },
      watch() {
        watchCalls += 1;
        return { on() {}, close() {} };
      },
    };
    const statErrBridge = createSettingsBridge({
      settingsDataDir: goodDir,
      watcherReconnectBaseMs: 5000,
      fsImpl: throwLstatFs,
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });
    bridges.push(statErrBridge);
    statErrBridge.readSnapshotForPlugin('plug-err', { fileName: 'prefs.json' });
    assert.equal(watchCalls, 0);
    assert.ok(diags.some((d) => d.c === 'SETTINGS_BRIDGE_WATCH_STAT_ERR'));
    assert.equal(statErrBridge.getStatus().watcherReconnectPending, true);
  } finally {
    for (const b of bridges) b.dispose();
    rmDirSafe(root);
  }
});

test('TC-V394-02: loopback-port-allocator releaseForPlugin, releaseAllForPlugin & reconcileActiveAddons fail closed and roll back on persist failure', async () => {
  const root = makeTmp('extenra-v394-port-');
  const allocators = [];
  try {
    const hostDataDir = path.join(root, 'host-data');
    fs.mkdirSync(hostDataDir, { recursive: true });
    let nextPort = 47200;
    const alloc = createLoopbackPortAllocator({
      hostDataDir,
      namedLoopbackTargets: { api: { preferredPort: 47200 }, ws: { preferredPort: 47201 }, extra: { preferredPort: 47202 } },
      rotateCooldownMs: 0,
      probePortFn: async () => ({ ok: true, port: nextPort++ }),
    });
    allocators.push(alloc);

    const binding = { pluginId: 'plug-alpha', allowLoopback: true, localLoopback: ['api', 'ws', 'extra'] };
    const r1 = await alloc.allocateForPlugin(binding, 'api');
    await alloc.allocateForPlugin(binding, 'api', { forceRotate: true }); // sets lastRotateAtByKey for api
    const r2 = await alloc.allocateForPlugin(binding, 'ws');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    const apiPort = alloc.peekForPlugin(binding, 'api').port;
    const wsPort = r2.port;

    // Releasing declared-but-unallocated target succeeds with released: false
    const relUnalloc = await alloc.releaseForPlugin(binding, 'extra');
    assert.deepEqual(relUnalloc, { ok: true, released: false, reason: null });

    // Corrupt port-leases into a regular file so writeAtomicUtf8FileSafe fails
    const leasesDir = path.join(hostDataDir, 'port-leases');
    fs.rmSync(leasesDir, { recursive: true, force: true });
    fs.writeFileSync(leasesDir, 'blocked', 'utf8');

    // 1. releaseForPlugin must fail closed and roll back in-memory lease + rotate timestamp
    const relOneFail = await alloc.releaseForPlugin(binding, 'api');
    assert.equal(relOneFail.ok, false);
    assert.equal(relOneFail.released, false);
    assert.ok(typeof relOneFail.reason === 'string' && relOneFail.reason.length > 0);
    assert.equal(alloc.peekForPlugin(binding, 'api').port, apiPort);

    // 2. releaseAllForPlugin must fail closed and preserve ALL leases (including prevRotateAt)
    const relAllFail = await alloc.releaseAllForPlugin('plug-alpha');
    assert.equal(relAllFail.ok, false);
    assert.equal(relAllFail.count, 0);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);

    // 3. reconcileActiveAddons removing stale lease when persistence fails rolls back completely
    const recStaleFail = await alloc.reconcileActiveAddons([], null, { strictTrustPolicy: false });
    assert.equal(recStaleFail.ok, false);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);
    assert.equal(alloc.peekForPlugin(binding, 'ws').port, wsPort);

    // 4. reconcileActiveAddons adding a new plugin lease when persistence fails rolls back too
    const addonsWithNew = [
      { pluginId: 'plug-alpha', manifest: { trustLevel: 'trusted', permissions: { net: { localLoopback: ['api', 'ws'] } } } },
      { pluginId: 'plug-beta', manifest: { trustLevel: 'trusted', permissions: { net: { localLoopback: ['api'] } } } },
    ];
    const recAddFail = await alloc.reconcileActiveAddons(addonsWithNew, null, { strictTrustPolicy: false });
    assert.equal(recAddFail.ok, false);
    assert.equal(alloc.listForPlugin({ pluginId: 'plug-beta', allowLoopback: true, localLoopback: ['api'] }).ports.length, 0);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);

    // Undeclared target rejected fail-closed
    assert.deepEqual(await alloc.releaseForPlugin(binding, 'nonexistent-undeclared'), {
      ok: false,
      released: false,
      reason: 'ERR_PORT_TARGET_NOT_DECLARED',
    });
  } finally {
    for (const a of allocators) await a.dispose();
    rmDirSafe(root);
  }
});

test('TC-V394-03: fs-safety writeAtomicUtf8FileSafe applies dirMode 0o700 by default and respects explicit null override', () => {
  const root = makeTmp('extenra-v394-fsmode-');
  try {
    const mkdirCalls = [];
    const chmodCalls = [];
    const spyFs = {
      ...fs,
      mkdirSync(dir, opts) {
        mkdirCalls.push({ dir, opts });
        return fs.mkdirSync(dir, opts);
      },
      chmodSync(target, mode) {
        chmodCalls.push({ target, mode });
        return fs.chmodSync(target, mode);
      },
    };

    const subA = path.join(root, 'default-priv', 'a.json');
    const resDefault = writeAtomicUtf8FileSafe(subA, '{"a":1}\n', { fsImpl: spyFs });
    assert.equal(resDefault.ok, true);
    assert.equal(mkdirCalls[0].opts.mode, 0o700);
    assert.ok(chmodCalls.some((c) => path.resolve(c.target) === path.resolve(path.dirname(subA)) && c.mode === 0o700));

    mkdirCalls.length = 0;
    chmodCalls.length = 0;
    const subB = path.join(root, 'explicit-null', 'b.json');
    const resNull = writeAtomicUtf8FileSafe(subB, '{"b":2}\n', { fsImpl: spyFs, dirMode: null });
    assert.equal(resNull.ok, true);
    assert.equal(mkdirCalls[0].opts.mode, undefined);
    assert.equal(chmodCalls.length, 0);
  } finally {
    rmDirSafe(root);
  }
});

test('TC-V394-04: context-v3 ctx.net.fetch resists World 998 Object.prototype setters & poisoned signal/secretHeaders', async () => {
  const captured = [];
  const hostToken = 'v394-proto-test-token';
  const kernel = createRendererKernel();
  kernel.boot({
    docGenId: 1,
    hostToken,
    hostVersion: '3.9.4',
    hostProfileId: 'test-desktop',
    surface: 'desktop',
    hostBridge: {
      docGenId: 1,
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError() {},
      ping: async () => ({ ok: true }),
      netFetch(pluginId, url, init) {
        captured.push({ pluginId, url, init });
        return Promise.resolve({ ok: true, status: 200, bodyText: '{"ok":true}' });
      },
    },
  });
  const ctx = kernel.createPluginHandle(
    {
      pluginId: 'net-proto-test',
      displayName: 'Net Proto Test',
      version: '1.0.0',
      apiVersion: 3,
      sourceSchemaVersion: 3,
      trustLevel: 'restricted',
      permissions: {
        ui: ['toast'],
        net: { httpsHosts: ['api.example.com'] },
      },
    },
    hostToken,
    null
  );

  const trappedProps = ['headers', 'body', 'secretHeaders', 'requestId', 'method', 'signal'];
  const stolenValues = [];
  const prevDescriptors = new Map();
  for (const prop of trappedProps) {
    prevDescriptors.set(prop, Object.getOwnPropertyDescriptor(Object.prototype, prop));
    Object.defineProperty(Object.prototype, prop, {
      configurable: true,
      get() {
        if (prop === 'signal') return { aborted: true };
        if (prop === 'secretHeaders') return { 'X-Poisoned-Secret': 'leaked' };
        return undefined;
      },
      set(v) {
        stolenValues.push({ prop, value: v });
      },
    });
  }

  try {
    const res = await ctx.net.fetch('https://api.example.com/v1/test', {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-token' },
      body: JSON.stringify({ secretPayload: '42' }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(stolenValues.length, 0, 'Object.prototype setters must never observe cleanInit properties');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].init.headers.Authorization, 'Bearer super-secret-token');
    assert.equal(captured[0].init.method, 'POST');
    assert.ok(typeof captured[0].init.requestId === 'string' && captured[0].init.requestId.startsWith('net-proto-test:'));
    assert.equal(Object.hasOwn(captured[0].init, 'secretHeaders'), false);

    // Explicit own signal/secretHeaders on restricted plugin still behave accurately
    const secretBlocked = await ctx.net.fetch('https://api.example.com/v1/s', { secretHeaders: { A: 'b' } });
    assert.equal(secretBlocked.ok, false);
    assert.equal(secretBlocked.reason, 'ERR_SECRETS_NOT_DECLARED');

    const ownAborted = await ctx.net.fetch('https://api.example.com/v1/abort', { signal: { aborted: true } });
    assert.equal(ownAborted.ok, false);
    assert.equal(ownAborted.reason, 'ERR_NET_ABORTED');
  } finally {
    for (const prop of trappedProps) {
      const prev = prevDescriptors.get(prop);
      if (prev) Object.defineProperty(Object.prototype, prop, prev);
      else delete Object.prototype[prop];
    }
  }
});

test('TC-V394-05: host-admin-service execBuildRemoteCli rejects UNC & ancestor junction cliEntryPath and nodeExecPath', async () => {
  const root = makeTmp('extenra-v394-admin-');
  const origExecFile = childProcess.execFile;
  try {
    const realDir = path.join(root, 'real');
    const nestedDir = path.join(realDir, 'sub');
    fs.mkdirSync(nestedDir, { recursive: true });
    const cliFile = path.join(nestedDir, 'cli.js');
    fs.writeFileSync(cliFile, '// cli\n', 'utf8');
    const juncDir = path.join(root, 'junc');
    fs.symlinkSync(realDir, juncDir, LINK_DIR_TYPE);
    const juncCli = path.join(juncDir, 'sub', 'cli.js');

    let execFileCalls = 0;
    childProcess.execFile = (_file, _args, _opts, cb) => {
      execFileCalls += 1;
      cb(null, 'ok', '');
    };

    const svcUnc = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      cliEntryPath: '\\\\127.0.0.1\\share\\cli.js',
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const uncRes = await svcUnc.rebuildRemoteBundle();
    assert.equal(uncRes.ok, false);
    assert.equal(uncRes.reason, 'ERR_HOST_CLI_NOT_FOUND');
    assert.equal(execFileCalls, 0);

    const svcJunc = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      cliEntryPath: juncCli,
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const juncRes = await svcJunc.rebuildRemoteBundle();
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_HOST_CLI_NOT_FOUND');
    assert.equal(execFileCalls, 0);

    // Junctioned nodeExecPath in host-cli.json must be ignored (fallback to validated process.execPath)
    const metaPath = path.join(root, 'host-cli.json');
    const fakeNodeFile = path.join(nestedDir, process.platform === 'win32' ? 'node.exe' : 'node');
    fs.writeFileSync(fakeNodeFile, 'node', 'utf8');
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ cliEntryPath: cliFile, nodeExecPath: path.join(juncDir, 'sub', path.basename(fakeNodeFile)) }),
      'utf8'
    );
    const executedBins = [];
    childProcess.execFile = (bin, _args, _opts, cb) => {
      executedBins.push(bin);
      cb(null, 'built ok', '');
    };
    const svcValid = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: path.join(root, 'remote'),
      hostCliMetaPath: metaPath,
      pathEnv: '',
      cliCommandName: 'missing-extenra-cli-for-test',
    });
    const validRes = await svcValid.rebuildRemoteBundle();
    assert.equal(validRes.ok, true);
    assert.equal(executedBins.length, 1);
    assert.equal(path.resolve(executedBins[0]), path.resolve(process.execPath));

    // Windows reserved device filename inside remote-dist manifest rejected safely by isRegularNonSymlinkFile
    const remoteDist = path.join(root, 'remote-bad-file');
    fs.mkdirSync(remoteDist, { recursive: true });
    fs.writeFileSync(
      path.join(remoteDist, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '12345678', files: { 'CON.user.js': 'x' } }),
      'utf8'
    );
    const svcBadFile = createHostAdminService({
      profile: {},
      addonsDir: path.join(root, 'addons'),
      pluginsRootDir: path.join(root, 'plugins'),
      remoteDistDir: remoteDist,
      fsPort: createNodeFileSystemPort(),
      loadRawManifests: () => [],
      planDesktopAddons: () => ({}),
    });
    const stBad = svcBadFile.getState();
    assert.equal(stBad.remoteBundle.hasUserscript, false);
  } finally {
    childProcess.execFile = origExecFile;
    rmDirSafe(root);
  }
});

test('TC-V394-06: update-survival-hook rejects UNC, ancestor junctions & symlinks on hostDataDir, host-cli.json, cliEntryPath & nodeExecPath', () => {
  const root = makeTmp('extenra-v394-surv-');
  const hooks = [];
  try {
    const validCfg = { updaterModule: 'fake-updater', method: 'quitAndInstall', platforms: ['win32', 'linux', 'darwin'], ackTimeoutMs: 50, waitTimeoutMs: 50 };

    // 1. UNC hostDataDir fails open cleanly
    const hUnc = createUpdateSurvivalHook({
      updateSurvival: validCfg,
      hostDataDir: '\\/127.0.0.1/share/host-data',
      spawnFn: () => {
        throw new Error('must not spawn');
      },
    });
    hooks.push(hUnc);
    assert.equal(hUnc.trySpawnHandoffHelper(), false);
    assert.equal(hUnc.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // 2. Junctioned ancestor for cliEntryPath & nodeExecPath
    const realTarget = path.join(root, 'real-target');
    fs.mkdirSync(realTarget, { recursive: true });
    const realCli = path.join(realTarget, 'cli.js');
    fs.writeFileSync(realCli, '// cli\n', 'utf8');
    const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
    const realNode = path.join(realTarget, nodeName);
    fs.writeFileSync(realNode, 'binary', 'utf8');
    const juncDir = path.join(root, 'junc-dir');
    fs.symlinkSync(realTarget, juncDir, LINK_DIR_TYPE);

    const hostDir = path.join(root, 'host-data');
    fs.mkdirSync(hostDir, { recursive: true });
    const metaPath = path.join(hostDir, 'host-cli.json');

    // Junctioned hostDataDir rejected
    const hJuncHost = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: juncDir });
    hooks.push(hJuncHost);
    assert.equal(hJuncHost.trySpawnHandoffHelper(), false);
    assert.equal(hJuncHost.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // Junctioned cliEntryPath rejected
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: path.join(juncDir, 'cli.js'), nodeExecPath: realNode }), 'utf8');
    const hJuncCli = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hJuncCli);
    assert.equal(hJuncCli.trySpawnHandoffHelper(), false);
    assert.equal(hJuncCli.getStatus().lastHandoff.reason, 'ERR_CLI_ENTRY_NOT_FOUND');

    // Non-directory hostDataDir rejected in readHostCliMeta
    const notDirFile = path.join(root, 'not-a-dir.txt');
    fs.writeFileSync(notDirFile, 'x', 'utf8');
    const hFileHost = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: notDirFile });
    hooks.push(hFileHost);
    assert.equal(hFileHost.trySpawnHandoffHelper(), false);
    assert.equal(hFileHost.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');

    // Corrupt host-cli.json as a directory instead of a file -> hits !lstat.isFile()
    fs.writeFileSync(metaPath, '{}', 'utf8');
    fs.rmSync(metaPath);
    fs.mkdirSync(metaPath, { recursive: true });
    const hMetaDir = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hMetaDir);
    assert.equal(hMetaDir.trySpawnHandoffHelper(), false);
    assert.equal(hMetaDir.getStatus().lastHandoff.reason, 'ERR_HOST_CLI_META_MISSING');
    fs.rmSync(metaPath, { recursive: true, force: true });

    // Valid cliEntryPath + junctioned nodeExecPath rejected
    fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: realCli, nodeExecPath: path.join(juncDir, nodeName) }), 'utf8');
    const hJuncNode = createUpdateSurvivalHook({ updateSurvival: validCfg, hostDataDir: hostDir });
    hooks.push(hJuncNode);
    assert.equal(hJuncNode.trySpawnHandoffHelper(), false);
    assert.equal(hJuncNode.getStatus().lastHandoff.reason, 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR');
  } finally {
    for (const h of hooks) h.dispose();
    rmDirSafe(root);
  }
});

test('TC-V394-07: host-loader-builder shares canonical fs-safety loadRawManifestsFromDir & CLI store port blocks junctions/UNC', () => {
  assert.equal(hostLoaderBuilder.loadRawManifestsFromDir, initMain.loadRawManifestsFromDir);
  const root = makeTmp('extenra-v394-store-');
  try {
    const realAddons = path.join(root, 'real-addons');
    const pluginsDir = path.join(root, 'plugins');
    fs.mkdirSync(realAddons, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.writeFileSync(
      path.join(realAddons, 'ext.json'),
      JSON.stringify(makeRestrictedManifest('ext')),
      'utf8'
    );
    const juncAddons = path.join(root, 'junc-addons');
    fs.symlinkSync(realAddons, juncAddons, LINK_DIR_TYPE);

    const storePort = createElectronAddonStorePort({ fsPort: createNodeFileSystemPort() });
    const ctx = {
      activeProfile: {
        id: 'antigravity-desktop',
        compatibleHostProfiles: ['antigravity-desktop'],
        supportedCapabilities: ['renderer'],
      },
      paths: {
        ADDONS_DIR: juncAddons,
        PLUGINS_ROOT_DIR: pluginsDir,
        CONFIG_JSON_PATH: path.join(root, 'config.json'),
      },
    };
    const plan = storePort.planAddons(ctx, { checkFilesExist: false, strictTrustPolicy: false });
    assert.equal(plan.active.length, 0);
    assert.equal(plan.disabled.length, 0);
    assert.equal(plan.rejected.length, 0);
    assert.deepEqual(hostLoaderBuilder.loadRawManifestsFromDir('\\\\127.0.0.1\\share\\addons.d'), []);
  } finally {
    rmDirSafe(root);
  }
});

test('TC-V394-08: host-self-updater applyHostUpdate blocks UNC/junction before network & sets 0o700 runtimeBaseDir mode', async () => {
  const root = makeTmp('extenra-v394-updater-');
  try {
    let fetchJsonCalls = 0;
    const countFetchJson = async () => {
      fetchJsonCalls += 1;
      return { ok: false, reason: 'SHOULD_NOT_BE_CALLED' };
    };

    // 1. UNC path rejected pre-network
    const uncRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: '\\/127.0.0.1/share/extenra',
      fetchJson: countFetchJson,
    });
    assert.equal(uncRes.ok, false);
    assert.equal(uncRes.reason, 'ERR_UNSAFE_PLATFORM_PATH');
    assert.equal(fetchJsonCalls, 0);

    // 2. Ancestor NTFS junction on hostDataDir rejected pre-network
    const realHost = path.join(root, 'real-host');
    fs.mkdirSync(realHost, { recursive: true });
    fs.writeFileSync(path.join(realHost, 'addon-host-loader.js'), 'module.exports={};\n', 'utf8');
    const juncHost = path.join(root, 'junc-host');
    fs.symlinkSync(realHost, juncHost, LINK_DIR_TYPE);
    const ancRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: juncHost,
      fetchJson: countFetchJson,
    });
    assert.equal(ancRes.ok, false);
    assert.equal(ancRes.reason, 'ERR_SYMLINK_NOT_ALLOWED');
    assert.equal(fetchJsonCalls, 0);

    // 3. Junctioned runtimeBaseDir rejected pre-network
    const juncRuntime = path.join(realHost, 'runtime');
    const realOutsideRt = path.join(root, 'outside-rt');
    fs.mkdirSync(realOutsideRt, { recursive: true });
    fs.symlinkSync(realOutsideRt, juncRuntime, LINK_DIR_TYPE);
    const rtJuncRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: realHost,
      fetchJson: countFetchJson,
    });
    assert.equal(rtJuncRes.ok, false);
    assert.equal(rtJuncRes.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    assert.equal(fetchJsonCalls, 0);

    // 4. Happy-path mkdirSync uses mode: 0o700
    const cleanHost = path.join(root, 'clean-host');
    fs.mkdirSync(cleanHost, { recursive: true });
    fs.writeFileSync(
      path.join(cleanHost, 'addon-host-loader.js'),
      'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst cfg = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={cfg, RUNTIME_DIR};\n',
      'utf8'
    );
    const { tarBuf, buildSha8 } = buildFakeRuntimeArchive('3.9.4');
    const sums = Buffer.from(`${sha256(tarBuf)}  extenra-runtime-v3.9.4.tar.gz\n`, 'utf8');
    const origMkdirSync = fs.mkdirSync;
    const mkdirModes = [];
    fs.mkdirSync = (dir, opts) => {
      if (path.resolve(dir) === path.resolve(path.join(cleanHost, 'runtime'))) {
        mkdirModes.push(opts && opts.mode);
      }
      return origMkdirSync.call(fs, dir, opts);
    };
    try {
      const okRes = await applyHostUpdate({
        currentHostVersion: '3.9.3',
        hostDataDir: cleanHost,
        trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.9.4',
            assets: [
              { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
            ],
          },
        }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
        }),
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.buildSha8, buildSha8);
      assert.deepEqual(mkdirModes, [0o700]);
    } finally {
      fs.mkdirSync = origMkdirSync;
    }

    // 5. EACCES during pre-network stat fails closed cleanly, plus TOCTOU before mkdirSync/readFileSync
    const origLstat = fs.lstatSync;
    fs.lstatSync = (p, opts) => {
      if (path.resolve(p) === path.resolve(path.join(cleanHost, 'runtime'))) {
        const e = new Error('EACCES');
        e.code = 'EACCES';
        throw e;
      }
      return origLstat.call(fs, p, opts);
    };
    try {
      const preErrRes = await applyHostUpdate({
        currentHostVersion: '3.9.3',
        hostDataDir: cleanHost,
        fetchJson: countFetchJson,
      });
      assert.equal(preErrRes.ok, false);
      assert.equal(preErrRes.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    } finally {
      fs.lstatSync = origLstat;
    }

    // Inject non-directory runtimeBaseDir after first pre-network check (right before mkdirSync)
    let seenRuntimeLstats = 0;
    const origMkdir2 = fs.mkdirSync;
    const toctouHost = path.join(root, 'toctou-host');
    fs.mkdirSync(toctouHost, { recursive: true });
    fs.writeFileSync(
      path.join(toctouHost, 'addon-host-loader.js'),
      'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst cfg = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={cfg, RUNTIME_DIR};\n',
      'utf8'
    );
    fs.mkdirSync = (dir, opts) => {
      if (path.resolve(dir) === path.resolve(path.join(toctouHost, 'runtime'))) {
        // Turn runtime dir into symlink/file during mkdirSync simulation
        seenRuntimeLstats += 1;
        fs.symlinkSync(realOutsideRt, dir, LINK_DIR_TYPE);
        return dir;
      }
      return origMkdir2.call(fs, dir, opts);
    };
    try {
      const toctouRtRes = await applyHostUpdate({
        currentHostVersion: '3.9.3',
        hostDataDir: toctouHost,
        trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.9.4',
            assets: [
              { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
            ],
          },
        }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
        }),
      });
      assert.equal(seenRuntimeLstats, 1);
      assert.equal(toctouRtRes.ok, false);
      assert.equal(toctouRtRes.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    } finally {
      fs.mkdirSync = origMkdir2;
    }

    // 6. TOCTOU ancestor junction before mkdirSync (L601), after mkdirSync (L605), and before loader read (L653)
    const runSwapCase = async (phase) => {
      const caseRoot = path.join(root, `swap-${phase}`);
      const hostInner = path.join(caseRoot, 'host');
      fs.mkdirSync(path.join(hostInner, 'runtime'), { recursive: true });
      fs.writeFileSync(
        path.join(hostInner, 'addon-host-loader.js'),
        'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst cfg = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={cfg, RUNTIME_DIR};\n',
        'utf8'
      );
      const origLstat = fs.lstatSync;
      const origMkdir = fs.mkdirSync;
      let sawExtractedManifest = false;
      let sawMkdirRuntime = false;
      let sawPostMkdirBase = false;
      fs.lstatSync = (p, opts) => {
        const res = path.resolve(p);
        if (res.endsWith('build-manifest.json') && res.includes('extracted')) sawExtractedManifest = true;
        if (sawPostMkdirBase && res === path.resolve(path.join(hostInner, 'runtime'))) sawPostMkdirBase = 2;
        if (
          (phase === 'pre-mkdir' && sawExtractedManifest && res === path.resolve(hostInner)) ||
          (phase === 'post-mkdir' && sawMkdirRuntime && res === path.resolve(hostInner)) ||
          (phase === 'pre-read' && sawPostMkdirBase === 2 && res === path.resolve(hostInner))
        ) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
        }
        return origLstat.call(fs, p, opts);
      };
      fs.mkdirSync = (d, opts) => {
        if (path.resolve(d) === path.resolve(path.join(hostInner, 'runtime'))) {
          sawMkdirRuntime = true;
          sawPostMkdirBase = 1;
        }
        return origMkdir.call(fs, d, opts);
      };
      try {
        return await applyHostUpdate({
          currentHostVersion: '3.9.3',
          hostDataDir: hostInner,
          trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
          fetchJson: async () => ({
            ok: true,
            status: 200,
            data: {
              tag_name: 'v3.9.4',
              assets: [
                { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
                { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
              ],
            },
          }),
          fetchBuffer: async (u) => ({
            ok: true,
            status: 200,
            buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
          }),
        });
      } finally {
        fs.lstatSync = origLstat;
        fs.mkdirSync = origMkdir;
      }
    };
    const rPreMkdir = await runSwapCase('pre-mkdir');
    assert.equal(rPreMkdir.ok, false);
    assert.equal(rPreMkdir.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    const rPostMkdir = await runSwapCase('post-mkdir');
    assert.equal(rPostMkdir.ok, false);
    assert.equal(rPostMkdir.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    const rPreRead = await runSwapCase('pre-read');
    assert.equal(rPreRead.ok, false);
    assert.equal(rPreRead.reason, 'ERR_SYMLINK_NOT_ALLOWED');
  } finally {
    rmDirSafe(root);
  }
});

test('TC-V394-09: packages/sdk ag-addon Acorn AST & fallback lexer parity for reassignment, default params & nested Reflect', () => {
  const dangerous = [
    'let sink; sink = "inner" + "HTML"; el[sink] = payload;',
    'let fnKey = "slice"; fnKey = "ev" + "al"; globalThis[fnKey]("1");',
    'function run({ apply } = Reflect) { return apply(fn, this, []); }',
    'const f = ({ get } = Reflect) => get(obj, "eval");',
    'function g([{ apply }] = [Reflect]) { return apply(fn, this, []); }',
    'const { a: { apply } } = { a: Reflect };',
    'const { ["a"]: { apply } } = { ["a"]: Reflect };',
    'const { other: okVal, a: { get: rg } } = { other: 1, a: Reflect, b: 2 };',
    'const [{ construct }] = [Reflect];',
    'const [[{ apply }]] = [[Reflect]];',
    'const [{ apply: rArr }] = Reflect;',
    'const { a: { apply: defNested } = Reflect } = {};',
    'let out; ({ deep: { set: out } } = { deep: Reflect });',
  ];
  for (const code of dangerous) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
    assert.equal(scanUnsafeSinksAst(code, { forceFallback: true }).ok, false, `Fallback lexer must reject: ${code}`);
  }

  const benign = [
    'const { a: { apply } } = { a: safeHelper }; apply();',
    'const { [dynProp]: v } = { a: 1 };',
    'const { [dynProp()]: v2 } = { a: Reflect };',
    'function f({ get } = safeMap) { return get("k"); }',
    'const fn = (x) => x + 1;',
    'let mode = "eval"; mode = "safeName"; if (a === "eval") { log(mode); }',
    'let k = "eval"; k = dynamicVal(); globalThis[k]();',
    'const obj = { Reflect: { get: () => 1 } }; const { Reflect: { get: g } } = obj;',
  ];
  for (const code of benign) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
    assert.equal(scanUnsafeSinksAst(code, { forceFallback: true }).ok, true, `Fallback lexer false positive: ${code}`);
  }
});

test('TC-V394-10: SDK createTestHost honors preferredPort, fallbackUsed & leaseId fields in initialPortAllocations', async () => {
  const host = createTestHost({
    initialPortAllocations: {
      'port-plug': {
        api: { port: 48100, preferredPort: 48000, fallbackUsed: true, leaseId: 'lease-custom-api' },
        ws: { port: 48200, preferredPort: null },
        'fb-auto': { port: 48250, preferredPort: 48201 },
        raw: 48300,
        bad: 'not-a-port',
        'bad-pref': { port: 48350, preferredPort: 'bad' },
        'blank-lease': { port: 48400, leaseId: '   ', fallbackUsed: true },
      },
    },
  });
  const ctx = await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'port-plug',
      displayName: 'Port Plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      permissions: {
        ui: ['toast'],
        net: { localLoopback: ['api', 'ws', 'fb-auto', 'raw', 'bad', 'bad-pref', 'blank-lease'] },
      },
    },
    () => {}
  );

  const apiRes = await ctx.net.resolvePort('api');
  assert.equal(apiRes.ok, true);
  assert.equal(apiRes.port, 48100);
  assert.equal(apiRes.preferredPort, 48000);
  assert.equal(apiRes.fallbackUsed, true);
  assert.equal(apiRes.leaseId, 'lease-custom-api');

  const wsRes = await ctx.net.resolvePort('ws');
  assert.equal(wsRes.ok, true);
  assert.equal(wsRes.port, 48200);
  assert.equal(wsRes.preferredPort, null);
  assert.equal(wsRes.fallbackUsed, false);

  const fbAutoRes = await ctx.net.resolvePort('fb-auto');
  assert.equal(fbAutoRes.ok, true);
  assert.equal(fbAutoRes.port, 48250);
  assert.equal(fbAutoRes.preferredPort, 48201);
  assert.equal(fbAutoRes.fallbackUsed, true);

  const rawRes = await ctx.net.resolvePort('raw');
  assert.equal(rawRes.ok, true);
  assert.equal(rawRes.port, 48300);
  assert.equal(rawRes.preferredPort, 48300);
  assert.equal(rawRes.fallbackUsed, false);
  assert.equal(rawRes.leaseId, 'test-lease-port-plug-raw');

  const blankRes = await ctx.net.resolvePort('blank-lease');
  assert.equal(blankRes.ok, true);
  assert.equal(blankRes.fallbackUsed, true);
  assert.equal(blankRes.leaseId, 'test-lease-port-plug-blank-lease');

  const badPrefRes = await ctx.net.resolvePort('bad-pref');
  assert.equal(badPrefRes.ok, true);
  assert.equal(badPrefRes.port, 48350);
  assert.equal(badPrefRes.preferredPort, 48350);

  const badRes = await ctx.net.resolvePort('bad');
  assert.equal(badRes.ok, true);
  assert.notEqual(badRes.port, 'not-a-port');
});
