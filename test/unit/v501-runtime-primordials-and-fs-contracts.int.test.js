'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  writeFileScopeSnapshotAsync,
  writeSettingsFileSnapshotAsync,
  createSecretsVault,
  createRemoteHostTransport,
  createHostRuntimeController,
  EventEmitter,
  resolvePluginSyncTempRoot,
  makeTempDir,
  rmSafe,
  runIsolatedNodeCjs,
} = require('./v501-runtime-primordials-and-fs-contracts.helpers');
veridgerKind('INT');

test('github-addon-installer resolvePluginSyncTempRoot detects cross-volume BigIntStats dev (100n vs 200n) and falls back to parentDir', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0005', () => {
  const tmpDir = makeTempDir('extenra-xdev-bigint-');
  try {
    const parentDir = path.join(tmpDir, 'plugins');
    const syncWorkDir = path.join(tmpDir, '.extenra-plugin-sync');
    fs.mkdirSync(parentDir, { recursive: true });

    const makeDevStat = (devBigInt) => ({
      isSymbolicLink: () => false,
      isDirectory: () => true,
      isFile: () => false,
      dev: devBigInt,
      ino: 1234n,
      nlink: 1n,
      size: 0n,
    });

    const resolvedParent = path.resolve(parentDir);
    const resolvedSyncWork = path.resolve(syncWorkDir);
    const xdevFs = {
      ...fs,
      lstatSync(p, opts) {
        const rp = path.resolve(p);
        if (rp === resolvedParent) return makeDevStat(100n);
        if (rp === resolvedSyncWork) return makeDevStat(200n);
        return fs.lstatSync(p, opts);
      },
    };

    const chosen = resolvePluginSyncTempRoot(parentDir, {
      fsSync: xdevFs,
    });
    assert.equal(path.resolve(chosen), resolvedParent);
  } finally {
    rmSafe(tmpDir);
  }
}));

test('Shared-realm kernel and remote bundles resist Boolean, Promise.species, Object.prototype.get, Response, and AbortController tampering', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0006', async () => {
  const kernelBundlePath = path.join(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const kRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
globalThis.document = {
  documentElement: { lang: 'en', getAttribute: () => null, setAttribute: () => {} },
  body: { appendChild: () => {}, removeChild: () => {}, contains: () => false },
  createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, remove: () => {}, textContent: '' }),
  createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
};
if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = globalThis.Event;
globalThis.window = globalThis;
globalThis.self = globalThis;
require(payload.kernelBundlePath);
const hits = { bool: 0, species: 0, objGet: 0 };
const origBool = globalThis.Boolean;
const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
const origObjGetDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'get');
try {
  globalThis.Boolean = function () { hits.bool += 1; return false; };
  Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { hits.species += 1; return Promise; } });
  Object.defineProperty(Object.prototype, 'get', { configurable: true, get() { hits.objGet += 1; return undefined; } });
  const k = globalThis.__addonHostKernel;
  const booted = k.boot({ hostVersion: '5.0.1', buildSha8: 'testsha8', profile: { id: 'test-desktop' } });
  const hardened = k.hardenPromise(Promise.resolve('ok'));
  const ok = origBool(booted && typeof booted === 'object' && hardened && typeof hardened.then === 'function');
  writeOut(origJsonStringify({ ok, hits }) + '\\n');
} finally {
  globalThis.Boolean = origBool;
  if (origSpeciesDesc) Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
  else delete Promise[Symbol.species];
  if (origObjGetDesc) Object.defineProperty(Object.prototype, 'get', origObjGetDesc);
  else delete Object.prototype.get;
}
`,
    { kernelBundlePath }
  );
  assert.equal(kRes.ok, true);
  assert.deepEqual({ ...kRes.hits }, { bool: 0, species: 0, objGet: 0 });

  // Remote transport Response.prototype & AbortController.prototype resilience
  const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
  const origRespText = Response.prototype.text;
  const origRespStatusDesc = Object.getOwnPropertyDescriptor(Response.prototype, 'status');
  const origAcAbort = AbortController.prototype.abort;
  const hits = { text: 0, status: 0, abort: 0 };
  try {
    const store = new Map();
    const prebuiltSecretResp = new Response(JSON.stringify({ ok: true, value: 'SECRET_OK' }), { status: 200 });
    let callIdx = 0;
    const transport = createRemoteHostTransport({
      storagePort: {
        getValue: (k) => (store.has(k) ? store.get(k) : null),
        setValue: (k, v) => store.set(k, v),
        removeValue: (k) => store.delete(k),
      },
      fetchFn: async () => {
        callIdx += 1;
        return callIdx === 1
          ? new Response(JSON.stringify({ ok: true, hostVersion: '5.0.1' }), { status: 200 })
          : prebuiltSecretResp;
      },
    });
    await transport.connect({ baseUrl: 'http://127.0.0.1:19384', token: 'a'.repeat(32) });

    Response.prototype.text = function () { hits.text += 1; return Promise.resolve('{"ok":false}'); };
    Object.defineProperty(Response.prototype, 'status', {
      configurable: true,
      get() { hits.status += 1; return 500; },
    });
    AbortController.prototype.abort = function () { hits.abort += 1; };

    const secRes = await transport.secretsGet('demo-plugin', 'apiKey');
    assert.equal(secRes.ok, true);
    assert.equal(secRes.value, 'SECRET_OK');
    assert.deepEqual(hits, { text: 0, status: 0, abort: 0 });
  } finally {
    Response.prototype.text = origRespText;
    if (origRespStatusDesc) Object.defineProperty(Response.prototype, 'status', origRespStatusDesc);
    AbortController.prototype.abort = origAcAbort;
  }
}));

test('Release packer, remote AST/header guards, net-fetch abort/timeout/DNS, update-manager stores, bundle size caps, and controller delegations enforce fail-closed boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0007', async () => {
  const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
  const { verifyRemoteBundleAst, normalizeHostLibUrl } = require('../../scripts/build-remote');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { snapshotPluginBundleInMemory, snapshotPluginBundleInMemoryAsync } = require('../../src/runtime/main/trust-verifier');
  const { readSettingsFileSnapshotAsync, writeSettingsFileSnapshotAsync } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');

  const tmpDir = makeTempDir('extenra-final-boundaries-');
  try {
    // 1. pack-runtime-release: unsafe UNC outDir, hardlink entry in dist/runtime
    const fakeRepo = path.join(tmpDir, 'fake-repo');
    const fakeRt = path.join(fakeRepo, 'dist', 'runtime');
    fs.mkdirSync(path.dirname(fakeRt), { recursive: true });
    fs.cpSync(path.join(__dirname, '..', '..', 'dist', 'runtime'), fakeRt, { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'package.json'), JSON.stringify({ name: 'extenra', version: '5.0.1' }), 'utf8');
    const seedRt = path.join(tmpDir, 'rt-seed.js');
    fs.writeFileSync(seedRt, '// seed\n', 'utf8');
    fs.linkSync(seedRt, path.join(fakeRt, 'linked.js'));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir: path.join(tmpDir, 'out-hl') }),
      /ERR_DIST_RUNTIME_INTEGRITY:ERR_RUNTIME_FILE_UNLISTED:linked\.js/
    );
    fs.unlinkSync(path.join(fakeRt, 'linked.js'));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir: '\\\\evil\\share\\rel' }),
      /ERR_UNSAFE_RELEASE_PATH/
    );

    // 2. build-remote: verifyRemoteBundleAst eval-alias & constructor call, and control-char hostLibUrl rejection
    const evalAliasAst = verifyRemoteBundleAst('const myEval = eval; myEval("1");');
    assert.equal(evalAliasAst.ok, false);
    assert.ok(evalAliasAst.violations.some((v) => v.includes('FORBIDDEN_EVAL_ALIAS')));
    const ctorAst = verifyRemoteBundleAst('({}).constructor("return 1")();');
    assert.equal(ctorAst.ok, false);
    assert.ok(ctorAst.violations.some((v) => v.includes('FORBIDDEN_CONSTRUCTOR_CALL')));
    assert.throws(
      () => normalizeHostLibUrl('https://example.com/lib.js\n// @grant unsafe', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );
    assert.throws(
      () => normalizeHostLibUrl('https://user:pass@example.com/lib.js', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );
    assert.throws(
      () => normalizeHostLibUrl('https://example.com/lib.js#badhash', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );

    // 3. net-fetch-broker: pre-aborted signal, mid-DNS abort, empty DNS records, timeout expiry, and throwing abort controller isolation
    const netBinding = { pluginId: 'demo.net', httpsHosts: ['example.com'], localLoopback: [], allowLoopback: false };
    const brokerPreAbort = createNetFetchBroker({
      lookupFn: async () => [{ address: '140.82.121.6', family: 4 }],
    });
    const preAc = new AbortController();
    preAc.abort();
    const preAbRes = await brokerPreAbort.fetchForPlugin(netBinding, 'https://example.com/a', { signal: preAc.signal });
    assert.equal(preAbRes.ok, false);
    assert.equal(preAbRes.reason, 'ERR_NET_ABORTED');
    assert.equal(preAbRes.aborted, true);

    let releaseSlowDns = null;
    const brokerDnsAbort = createNetFetchBroker({
      lookupFn: () => new Promise((resolve) => { releaseSlowDns = () => resolve([{ address: '140.82.121.6', family: 4 }]); }),
    });
    const dnsAc = new AbortController();
    const dnsAbP = brokerDnsAbort.fetchForPlugin(netBinding, 'https://example.com/dns', { signal: dnsAc.signal });
    await new Promise((r) => setTimeout(r, 10));
    dnsAc.abort();
    const dnsAbRes = await dnsAbP;
    assert.equal(dnsAbRes.ok, false);
    assert.equal(dnsAbRes.reason, 'ERR_NET_ABORTED');
    if (releaseSlowDns) releaseSlowDns();

    const brokerEmptyDns = createNetFetchBroker({
      lookupFn: async () => [],
    });
    const emptyDnsRes = await brokerEmptyDns.fetchForPlugin(netBinding, 'https://example.com/empty');
    assert.equal(emptyDnsRes.ok, false);

    const brokerTimeout = createNetFetchBroker({
      lookupFn: async () => [{ address: '140.82.121.6', family: 4 }],
      httpsModule: {
        request: () => {
          const req = new EventEmitter();
          req.setTimeout = (_ms, cb) => {
            if (typeof cb === 'function') process.nextTick(cb);
          };
          req.destroy = () => {};
          req.end = () => {};
          return req;
        },
      },
    });
    const timeoutRes = await brokerTimeout.fetchForPlugin(netBinding, 'https://example.com/slow', { timeoutMs: 500 });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.reason, 'ERR_NET_TIMEOUT');

    // 4. update-manager: unsafe path fail-closed, in-memory trusted sources without file & missing file, and disposed checkAllUpdates
    const umUnsafe = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: '\\\\evil\\share\\data',
      trustedSourcesPath: '\\\\evil\\share\\trusted-sources.json',
      disableScheduler: true,
    });
    assert.equal(umUnsafe.getTrustedSources().allowUnlisted, undefined);
    const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
    const umMem = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: null,
      trustedSourcesPath: null,
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      disableScheduler: true,
    });
    assert.equal(umMem.getTrustedSources().policy.schemaVersion, 1);
    assert.equal(umMem.updateTrustedSources({ allowCustomRepos: true }).ok, false);
    umMem.dispose();
    const dispChk = await umMem.checkAllUpdates();
    assert.equal(dispChk.ok, false);

    const umMissingPolicy = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: path.join(tmpDir, 'um-missing'),
      trustedSourcesPath: path.join(tmpDir, 'um-missing', 'trusted-sources.json'),
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      disableScheduler: true,
    });
    assert.equal(umMissingPolicy.getTrustedSources().policy.schemaVersion, 1);
    assert.equal(umMissingPolicy.updateTrustedSources({ trustedOwners: ['jaeseongs95'] }).ok, true);
    umMissingPolicy.dispose();

    // 5. trust-verifier: bundle single-file TOO_LARGE & hardlink rejection (sync & async)
    const bigPlugDir = path.join(tmpDir, 'big-plug');
    fs.mkdirSync(bigPlugDir, { recursive: true });
    fs.writeFileSync(path.join(bigPlugDir, 'huge.js'), Buffer.alloc(8 * 1024 * 1024 + 64, 0x20));
    assert.throws(() => snapshotPluginBundleInMemory(bigPlugDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bigPlugDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    fs.unlinkSync(path.join(bigPlugDir, 'huge.js'));
    fs.linkSync(seedRt, path.join(bigPlugDir, 'linked.js'));
    assert.throws(() => snapshotPluginBundleInMemory(bigPlugDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bigPlugDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(path.join(bigPlugDir, 'linked.js'));

    // 6. settings-bridge, config-bridge, and secrets-vault async realpath escape, reserved path, and depth boundaries
    const sbDir = path.join(tmpDir, 'sb-esc');
    fs.mkdirSync(sbDir, { recursive: true });
    fs.writeFileSync(path.join(sbDir, 'app.json'), '{"a":1}', 'utf8');
    const escapeRpFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.basename(String(p)) === 'app.json') return path.join(tmpDir, 'outside.json');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'app.json' }, { fsImpl: escapeRpFs })).reason,
      'ERR_SETTINGS_REALPATH_ESCAPE'
    );
    assert.equal(
      (
        await readSettingsFileSnapshotAsync(
          sbDir,
          { fileName: 'app.json' },
          { reservedFilePaths: [path.join(sbDir, 'nonexistent-reserved.json'), path.join(sbDir, 'app.json')] }
        )
      ).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );
    assert.equal(
      (
        await writeSettingsFileSnapshotAsync(
          sbDir,
          { fileName: 'app.json' },
          '{"a":2}',
          {
            fsImpl: {
              promises: {
                ...fs.promises,
                async chmod() { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
              },
            },
          }
        )
      ).ok,
      true
    );

    const cfgFile = path.join(tmpDir, 'cfg-depth', 'c.json');
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: '\\\\evil\\share\\c.json', maxBytes: 4096 }, 4096, '{}')).ok,
      false
    );
    let flipCfgCount = 0;
    const flipCfgFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(path.dirname(cfgFile))) {
            flipCfgCount += 1;
            if (flipCfgCount === 1) return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{}', {}, { fsImpl: flipCfgFs })).reason,
      'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
    );

    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vBinding = { maxKeys: 4, maxBytes: 1024, allowRead: true };
    const unsafeVault = createSecretsVault({ vaultPath: '\\\\evil\\share\\v.json', safeStorage: fakeSafeStorage });
    assert.equal((await unsafeVault.deleteSecretAsync('demo.net', vBinding, 'k')).ok, false);
    const vEscapePath = path.join(sbDir, 'vault-esc.json');
    fs.writeFileSync(vEscapePath, '{"schemaVersion":1,"plugins":{}}', 'utf8');
    const escVault = createSecretsVault({
      vaultPath: vEscapePath,
      safeStorage: fakeSafeStorage,
      fsImpl: {
        promises: {
          ...fs.promises,
          async realpath(p) {
            if (path.basename(String(p)) === 'vault-esc.json') return path.join(tmpDir, 'outside-vault.json');
            return fs.promises.realpath(p);
          },
        },
      },
    });
    assert.equal((await escVault.deleteSecretAsync('demo.net', vBinding, 'k')).reason, 'ERR_SECRETS_VAULT_PATH_ESCAPE');

    // 7. init-main controller admin/bridge/update delegation methods
    const initAddons = path.join(tmpDir, 'init-addons');
    const initPlugins = path.join(tmpDir, 'init-plugins');
    const initData = path.join(tmpDir, 'init-data');
    fs.mkdirSync(initAddons, { recursive: true });
    fs.mkdirSync(initPlugins, { recursive: true });
    fs.mkdirSync(initData, { recursive: true });
    const appStub = new EventEmitter();
    appStub.isReady = () => true;
    appStub.whenReady = () => Promise.resolve();
    const ctrl = createHostRuntimeController(
      {
        addonsDir: initAddons,
        pluginsRootDir: initPlugins,
        settingsDataDir: initData,
        trustPolicyPath: path.join(initData, 'trust-policy.json'),
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        profile: { id: 'test-host', supportedCapabilities: ['renderer'] },
      },
      {
        app: appStub,
        session: { defaultSession: { registerPreloadScript: () => 'p1' } },
        ipcMain: { on: () => {}, handle: () => {}, removeHandler: () => {} },
        disableUpdateScheduler: true,
      }
    );
    ctrl.start();
    assert.equal((await ctrl.configureRemoteBridge({ enabled: false })).ok, true);
    assert.equal(ctrl.rotateRemoteBridgeToken().ok, true);
    assert.equal(ctrl.copyRemoteBundleUpdateUrl().ok, false);
    assert.equal((await ctrl.rebuildRemoteBundle()).ok, false);
    assert.equal(ctrl.setRemoteAddonPreference('bad id!', true).ok, false);
    assert.equal(ctrl.bindPluginUpdateSource('bad id!', 'https://github.com/a/b').ok, false);
    assert.equal(ctrl.updateTrustedSources({ allowCustomRepos: false }).ok, true);
    assert.equal(ctrl.refreshSettingsBridge('missing.plugin'), 0);
    assert.equal((await ctrl.applyHostUpdate()).ok, false);
    assert.equal((await ctrl.applyPluginUpdate('missing.plugin')).ok, false);
    await ctrl.dispose();
  } finally {
    rmSafe(tmpDir);
  }
}));
