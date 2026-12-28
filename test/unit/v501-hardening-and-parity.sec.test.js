'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  LOCK_ERROR_CODES,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  sdkEntry,
  buildRemote,
  makeTmpDir,
  rmSafe,
} = require('./v501-hardening-and-parity.helpers');
veridgerKind('SEC');

test('TC-V501-09: fs-lock-atomic, fs-safety, build-remote, host-admin-service, and test-host cover security edge branches', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0128', async (t) => {
  const { createHostAdminService, resolveBuildRemoteCommand } = require('../../src/runtime/main/host-admin-service');
  const tmpDir = makeTmpDir('extenra-v501-edges-');
  try {
    // 1. fs-lock-atomic heartbeat refresh + external removal cleanup (mocked timers) + sentinel/owner edges
    t.mock.timers.enable({ apis: ['setInterval'] });
    try {
      const hbLock = path.join(tmpDir, 'hb.lock');
      const acquired = acquireExclusiveLockDetailed(hbLock, 6000);
      assert.equal(acquired.ok, true);
      t.mock.timers.tick(2500);
      assert.equal(fs.existsSync(hbLock), true);
      // Remove lock externally -> next heartbeat stops cleanly without throwing
      fs.rmSync(hbLock, { recursive: true, force: true });
      t.mock.timers.tick(2500);
      releaseExclusiveLock(hbLock, acquired.token);
    } finally {
      t.mock.timers.reset();
    }

    // Legacy non-file sentinel directory at <lockPath>.target rejected
    const sentinelLock = path.join(tmpDir, 'sent.lock');
    fs.mkdirSync(`${sentinelLock}.target`, { recursive: true });
    const sentRes = acquireExclusiveLockDetailed(sentinelLock, 6000);
    assert.equal(sentRes.ok, false);
    assert.equal(sentRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    // 2. fs-safety sync & async ENOENT, NOT_REGULAR (directory), UNSAFE_PATH, headOnly, ELOOP
    assert.equal(readFileBoundedNoFollowSync(path.join(tmpDir, 'missing.json'), { maxBytes: 1024 }).kind, 'ENOENT');
    assert.equal((await readFileBoundedNoFollowAsync(path.join(tmpDir, 'missing.json'), { maxBytes: 1024 })).kind, 'ENOENT');
    assert.equal(readFileBoundedNoFollowSync(tmpDir, { maxBytes: 1024 }).kind, 'NOT_REGULAR');
    assert.equal((await readFileBoundedNoFollowAsync(tmpDir, { maxBytes: 1024 })).kind, 'NOT_REGULAR');
    assert.equal(readFileBoundedNoFollowSync('CONIN$', { maxBytes: 1024 }).kind, 'UNSAFE_PATH');
    assert.equal((await readFileBoundedNoFollowAsync('CONIN$', { maxBytes: 1024 })).kind, 'UNSAFE_PATH');
    const sampleFile = path.join(tmpDir, 'sample.txt');
    fs.writeFileSync(sampleFile, 'hello-world', 'utf8');
    const headSync = readFileBoundedNoFollowSync(sampleFile, { maxBytes: 1024, headOnly: true });
    assert.equal(headSync.ok, true);
    assert.equal(headSync.stat.size, 11n);
    assert.equal(typeof headSync.stat.ino, 'bigint');
    const headAsync = await readFileBoundedNoFollowAsync(sampleFile, { maxBytes: 1024, headOnly: true });
    assert.equal(headAsync.ok, true);
    assert.equal(headAsync.stat.size, 11n);
    assert.equal(typeof headAsync.stat.ino, 'bigint');
    const eloopFs = {
      ...fs,
      openSync() {
        throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' });
      },
    };
    assert.equal(readFileBoundedNoFollowSync(sampleFile, { maxBytes: 1024, fsImpl: eloopFs }).kind, 'SYMLINK');
    const eloopFsPromises = {
      ...fs.promises,
      async open() {
        throw Object.assign(new Error('ELOOP'), { code: 'ELOOP' });
      },
    };
    assert.equal((await readFileBoundedNoFollowAsync(sampleFile, { maxBytes: 1024, fsPromises: eloopFsPromises })).kind, 'SYMLINK');

    // 3. build-remote normalizeUserscriptNamespace & verifyAddonRendererAst edges
    assert.throws(
      () =>
        buildRemote.buildModularAddonUserscriptMetaHeader({
          manifest: { schemaVersion: 3, pluginId: 'ns-bad', displayName: 'NS', version: '1.0.0' },
          hostLibUrl: 'https://cdn.example.com/lib.js',
          namespace: 'javascript:alert(1)',
        }),
      /ERR_INVALID_USERSCRIPT_NAMESPACE/
    );
    assert.throws(
      () =>
        buildRemote.buildModularAddonUserscriptMetaHeader({
          manifest: { schemaVersion: 3, pluginId: 'ns-user', displayName: 'NS', version: '1.0.0' },
          hostLibUrl: 'https://cdn.example.com/lib.js',
          namespace: 'https://user:pass@example.com/ns',
        }),
      /ERR_INVALID_USERSCRIPT_NAMESPACE/
    );
    const parseErrAst = buildRemote.verifyAddonRendererAst('const x = (;', 'broken-addon');
    assert.equal(parseErrAst.ok, false);
    assert.ok(parseErrAst.violations[0].includes('ADDON_AST_PARSE_ERROR'));
    const esmAst = buildRemote.verifyAddonRendererAst('export const ok = 1;', 'esm-addon');
    assert.equal(esmAst.ok, true);

    // 4. host-admin-service .exe direct exec + bad .cmd shim + isPluginPendingTrustApproval
    const exeBinDir = path.join(tmpDir, 'exe-bin');
    fs.mkdirSync(exeBinDir, { recursive: true });
    fs.writeFileSync(path.join(exeBinDir, 'addon-host.exe'), 'MZ', 'utf8');
    const exeResolved = resolveBuildRemoteCommand({
      remoteDistDir: path.join(tmpDir, 'rdist'),
      pathEnv: exeBinDir,
      pathExtEnv: '.EXE;.CMD',
      platform: 'win32',
    });
    assert.equal(exeResolved.source, 'path');
    assert.equal(exeResolved.runnable, true);

    const badShimDir = path.join(tmpDir, 'bad-shim');
    fs.mkdirSync(badShimDir, { recursive: true });
    fs.writeFileSync(path.join(badShimDir, 'addon-host.cmd'), '"%dp0%\\missing.js"\r\n', 'utf8');
    const badShimSvc = createHostAdminService({
      pathEnv: badShimDir,
      pathExtEnv: '.CMD',
      platform: 'win32',
      hostCliMetaPath: path.join(tmpDir, 'nope.json'),
    });
    const badShimRebuild = await badShimSvc.rebuildRemoteBundle();
    assert.equal(badShimRebuild.ok, false);
    assert.equal(badShimRebuild.reason, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');

    const pendAddonsDir = path.join(tmpDir, 'pend-addons');
    const pendPluginsDir = path.join(tmpDir, 'pend-plugins');
    fs.mkdirSync(pendAddonsDir, { recursive: true });
    fs.mkdirSync(path.join(pendPluginsDir, 'tr-p'), { recursive: true });
    fs.writeFileSync(path.join(pendPluginsDir, 'tr-p', 'r.js'), 'console.log(1);\n', 'utf8');
    fs.writeFileSync(path.join(pendPluginsDir, 'tr-p', 'mh.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(pendAddonsDir, 'tr-p.json'),
      JSON.stringify({
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'tr-p',
        displayName: 'Trusted P',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererScript: 'r.js', mainHookScript: 'mh.js' },
      }),
      'utf8'
    );
    const pendSvc = createHostAdminService({
      addonsDir: pendAddonsDir,
      pluginsRootDir: pendPluginsDir,
      trustPolicyPath: path.join(tmpDir, 'empty-policy.json'),
      strictTrustPolicy: true,
    });
    assert.equal(pendSvc.isPluginPendingTrustApproval('INVALID ID!'), false);
    assert.equal(pendSvc.isPluginPendingTrustApproval('tr-p'), true);

    // 5. SDK createTestHost remote-web disconnected & connected port error boundaries
    const rwHostDisconn = sdkEntry.createTestHost({
      surface: 'remote-web',
      remoteBridgeConnected: false,
    });
    const rwCtxDisconn = await rwHostDisconn.mountPlugin(
      {
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'rw-net',
        displayName: 'RW Net',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'dist/renderer.js' },
        permissions: { net: { httpsHosts: [], localLoopback: ['svc'] } },
      },
      () => {}
    );
    assert.equal(rwCtxDisconn.net, undefined, 'remote-web without bridge connection must not bind localLoopback-only net');

    const rwHostConn = sdkEntry.createTestHost({
      surface: 'remote-web',
      remoteBridgeConnected: true,
    });
    const rwCtxConn = await rwHostConn.mountPlugin(
      {
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'rw-net2',
        displayName: 'RW Net 2',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'dist/renderer.js' },
        permissions: { net: { httpsHosts: [], localLoopback: ['svc'] } },
      },
      () => {}
    );
    const missingLease = await rwCtxConn.net.resolvePort('svc');
    assert.equal(missingLease.ok, false);
    assert.equal(missingLease.reason, 'ERR_PORT_LEASE_NOT_FOUND');
    const relNotFound = await rwCtxConn.net.releasePort('svc');
    assert.equal(relNotFound.released, false);
    const listEmpty = await rwCtxConn.net.listPorts();
    assert.equal(listEmpty.ok, true);
    assert.deepEqual(listEmpty.ports, []);
  } finally {
    rmSafe(tmpDir);
  }
}));
