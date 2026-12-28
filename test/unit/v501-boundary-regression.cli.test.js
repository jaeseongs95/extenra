'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  crypto,
  REPO_ROOT,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  packRuntimeRelease,
  buildRemote,
  createElectronAddonStorePort,
  LOCK_ERROR_CODES,
  makeTempDir,
  cleanupDir,
  execFileSync,
  createSecretsVault,
  createNetFetchBroker,
  resolveDistAssets,
  startRemoteLanServer,
  createElectronHostLifecyclePort,
  cmdBuildOrPack,
  createHostAdminService,
  ANTIGRAVITY_HOST_PROFILE,
  cmdInit,
  cmdCheck,
  acquireExclusiveLock,
} = require('./v501-boundary-regression.helpers');
veridgerKind('CLI');

test('electron-addon-store-port & electron-host-lifecycle-port & remote-lan-server & pack-runtime-release CLI guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0041', async () => {
  const tmp = makeTempDir('extenra-adapters-');
  try {
    // 1. electron-addon-store-port unregisterManifest removes a Windows NTFS junction safely and skips plain dirs
    const addonsDir = path.join(tmp, 'addons');
    const realTarget = path.join(tmp, 'real-plugin-target');
    const junctionLink = path.join(addonsDir, 'demo-junc.json');
    const plainSubdir = path.join(addonsDir, 'plain-dir.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(realTarget, { recursive: true });
    fs.mkdirSync(plainSubdir, { recursive: true });
    fs.symlinkSync(realTarget, junctionLink, 'junction');
    const storePort = createElectronAddonStorePort({});
    const unregCtx = {
      activeProfile: { id: 'test-host', compatibleHostProfiles: [], supportedCapabilities: [], forbiddenNetHosts: [] },
      paths: {
        ADDONS_DIR: addonsDir,
        ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
        PLUGINS_ROOT_DIR: tmp,
        USER_DATA_DIR: tmp,
      },
    };
    const unregRes = storePort.unregisterManifest(unregCtx, 'demo-junc');
    assert.equal(unregRes.ok, true);
    assert.equal(fs.existsSync(junctionLink), false);
    assert.equal(fs.existsSync(realTarget), true);

    const unregDirRes = storePort.unregisterManifest(unregCtx, 'plain-dir');
    assert.equal(unregDirRes.ok, true);
    assert.equal(fs.existsSync(plainSubdir), true);

    // 2. electron-host-lifecycle-port rejects junctioned addon-loader.js during installHost
    const loaderJunction = path.join(tmp, 'addon-loader.js');
    fs.symlinkSync(realTarget, loaderJunction, 'junction');
    const lifecyclePort = createElectronHostLifecyclePort({});
    const installRes = lifecyclePort.installHost(
      {
        activeProfile: { id: 'test-host', compatibleHostProfiles: [], supportedCapabilities: [], forbiddenNetHosts: [] },
        paths: {
          ADDONS_DIR: addonsDir,
          ADDONS_LOCK_PATH: path.join(tmp, 'life.lock'),
          LOADER_SCRIPT_PATH: loaderJunction,
          ASAR_PATH: path.join(tmp, 'app.asar'),
          ORIG_ASAR_PATH: path.join(tmp, 'app.asar.orig'),
          USER_DATA_DIR: tmp,
        },
      },
      {}
    );
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'ERR_LOADER_SYMLINK_FORBIDDEN');

    // 3. remote-lan-server: missing dist dir throws & IPv6 loopback host formatted with brackets
    assert.throws(() => resolveDistAssets(path.join(tmp, 'does-not-exist')), /ERR_REMOTE_DIST_NOT_FOUND/);

    const distDir = path.join(tmp, 'remote-dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.meta.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(distDir, 'antigravity-remote-host.lib.js'), '/* lib */\n', 'utf8');
    const lanRes = await startRemoteLanServer({
      distDir,
      bindHost: '::1',
      advertiseHost: '::1',
      port: 0,
      ttlSec: 30,
    });
    assert.equal(lanRes && lanRes.ok, true, 'IPv6 loopback LAN server must start cleanly');
    try {
      assert.match(lanRes.installUrl, /http:\/\/\[::1\]:/);
    } finally {
      await lanRes.close();
    }

    // 4. pack-runtime-release CLI rejects unsafe --sign-key UNC path and missing package.json
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            path.join(REPO_ROOT, 'scripts', 'pack-runtime-release.js'),
            '--out-dir',
            path.join(tmp, 'rel-out'),
            '--sign-key',
            '\\\\server\\share\\priv.pem',
          ],
          { stdio: 'pipe' }
        ),
      /ERR_UNSAFE_SIGN_KEY_PATH/
    );

    const emptyRepo = path.join(tmp, 'empty-repo');
    fs.mkdirSync(emptyRepo, { recursive: true });
    assert.throws(
      () => packRuntimeRelease({ repoRoot: emptyRepo, outDir: path.join(tmp, 'rel-out-2') }),
      /ERR_PACKAGE_JSON_READ_FAILED/
    );
  } finally {
    cleanupDir(tmp);
  }
}));

test('pack-runtime-release: signs release via CLI --sign-key Ed25519 and rejects junction ancestors and hardlinked output files', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0042', () => {
  const tmp = makeTempDir('extenra-pack-cli-');
  try {
    // 1. Symlink/junction ancestor rejected fail-closed
    const realBase = path.join(tmp, 'real-base');
    const juncBase = path.join(tmp, 'junc-base');
    fs.mkdirSync(realBase, { recursive: true });
    fs.symlinkSync(realBase, juncBase, 'junction');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: path.join(juncBase, 'out') }),
      /ERR_UNSAFE_RELEASE_PATH:SYMLINK_ANCESTOR/
    );

    // 2. Pre-existing hardlink at target tarball path rejected fail-closed
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const hlOutDir = path.join(tmp, 'hl-out');
    fs.mkdirSync(hlOutDir, { recursive: true });
    const dummyOrig = path.join(tmp, 'dummy.tgz');
    fs.writeFileSync(dummyOrig, 'orig', 'utf8');
    fs.linkSync(dummyOrig, path.join(hlOutDir, `extenra-runtime-v${pkg.version}.tar.gz`));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: hlOutDir }),
      /ERR_UNSAFE_RELEASE_OUTPUT_PATH:SYMLINK_OR_HARDLINK/
    );

    // 3. Real CLI invocation with ephemeral Ed25519 key produces signed SHA256SUMS.txt.sig
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const keyPath = path.join(tmp, 'ephemeral-ed25519.pem');
    fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'utf8');
    const signedOutDir = path.join(tmp, 'signed-out');
    const cliOut = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'scripts', 'pack-runtime-release.js'),
        '--out-dir',
        signedOutDir,
        '--sign-key',
        keyPath,
      ],
      { encoding: 'utf8', stdio: 'pipe' }
    );
    const parsedOut = JSON.parse(cliOut);
    assert.equal(parsedOut.ok, true);
    assert.equal(fs.existsSync(path.join(signedOutDir, 'SHA256SUMS.txt.sig')), true);
  } finally {
    cleanupDir(tmp);
  }
}));

test('ag-addon & fs-lock-atomic & host-admin-service: nested manifest pack, junction lock, newer owner mtime, and failing build-remote CLI', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0043', async () => {
  const tmp = makeTempDir('extenra-cli-lock-admin-');
  try {
    // 1. ag-addon cmdBuildOrPack with nested manifest path under subdir
    const addonRoot = path.join(tmp, 'nested-addon');
    fs.mkdirSync(path.join(addonRoot, 'meta'), { recursive: true });
    fs.mkdirSync(path.join(addonRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(addonRoot, 'src', 'renderer.js'), 'module.exports = function init() {};\n', 'utf8');
    fs.writeFileSync(
      path.join(addonRoot, 'meta', 'addon.manifest.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-nested-pack',
        version: '1.0.0',
        displayName: 'Nested Pack',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const packRes = cmdBuildOrPack(addonRoot, 'pack', { manifest: 'meta/addon.manifest.json' });
    assert.equal(packRes.ok, true);
    assert.equal(fs.existsSync(path.join(addonRoot, 'dist', 'meta', 'addon.manifest.json')), true);

    // 2. fs-lock-atomic: junction at lockPath -> SYMLINK_REJECTED; newer owner.json mtime prevents premature stale reclaim
    const realDir = path.join(tmp, 'real-dir');
    const juncLock = path.join(tmp, 'junc.lock');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, juncLock, 'junction');
    const juncRes = acquireExclusiveLockDetailed(juncLock, { staleMs: 1 });
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    const freshOwnerLock = path.join(tmp, 'fresh-owner.lock');
    fs.mkdirSync(freshOwnerLock);
    const oldDirTime = new Date(Date.now() - 120000);
    fs.writeFileSync(path.join(freshOwnerLock, 'owner.json'), JSON.stringify({ token: 'live', pid: process.pid }), 'utf8');
    fs.utimesSync(freshOwnerLock, oldDirTime, oldDirTime);
    const nowTime = new Date();
    fs.utimesSync(path.join(freshOwnerLock, 'owner.json'), nowTime, nowTime);
    const notStale = acquireExclusiveLockDetailed(freshOwnerLock, { staleMs: 60000 });
    assert.equal(notStale.ok, false);
    assert.equal(notStale.code, LOCK_ERROR_CODES.LOCK_BUSY);

    // 3. host-admin-service: failing build-remote subprocess returns closed ERR_BUILD_REMOTE_EXEC_FAILED
    const fakeCli = path.join(tmp, 'fake-cli.js');
    fs.writeFileSync(fakeCli, 'process.exit(1);\n', 'utf8');
    const admin = createHostAdminService({
      addonsDir: path.join(tmp, 'addons'),
      pluginsRootDir: path.join(tmp, 'plugins'),
      trustPolicyPath: path.join(tmp, 'trust.json'),
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      hostPrefsPath: path.join(tmp, 'host-prefs.json'),
      remoteDistDir: path.join(tmp, 'remote-dist'),
      cliEntryPath: fakeCli,
      childProcess: {
        execFile(_cmd, _args, _opts, cb) {
          cb(new Error('spawn failed'), '', 'secret stderr detail');
        },
      },
    });
    const rebuildRes = await admin.rebuildRemoteBundle();
    assert.equal(rebuildRes.ok, false);
    assert.equal(rebuildRes.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
  } finally {
    cleanupDir(tmp);
  }
}));

test('host-admin-service: detects mainHook bundle drift and executes directly runnable CLI binaries safely', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0044', async () => {
  const tmp = makeTempDir('extenra-admin-mh-');
  try {
    const addonsDir = path.join(tmp, 'addons');
    const pluginsRootDir = path.join(tmp, 'plugins');
    const pluginDir = path.join(pluginsRootDir, 'demo-mh');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'renderer.js'), 'function init() {}\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), 'module.exports = { onReady() {} };\n', 'utf8');
    const manifestObj = {
      schemaVersion: 3,
      pluginId: 'demo-mh',
      version: '1.0.0',
      displayName: 'Demo MainHook',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererScript: 'renderer.js', mainHookScript: 'main-hook.js' },
    };
    fs.writeFileSync(path.join(addonsDir, 'demo-mh.json'), JSON.stringify(manifestObj), 'utf8');
    const rendererSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(pluginDir, 'renderer.js'))).digest('hex');
    const trustPolicyPath = path.join(tmp, 'trust-policy.json');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 1,
        approved: {
          'demo-mh': {
            pluginId: 'demo-mh',
            version: '1.0.0',
            rendererSha256: rendererSha,
            mainHookBundleSha256: '0'.repeat(64),
          },
        },
      }),
      'utf8'
    );

    // Direct executable binary on PATH exercises pathRes.directlyExecutable branch (invalid stub fails closed)
    const binDir = path.join(tmp, 'direct-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const directBinName = process.platform === 'win32' ? 'extenra.exe' : 'extenra';
    const directBinPath = path.join(binDir, directBinName);
    fs.writeFileSync(directBinPath, 'stub', 'utf8');
    if (process.platform !== 'win32') {
      fs.chmodSync(directBinPath, 0o755);
    }
    const admin = createHostAdminService({
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      hostPrefsPath: path.join(tmp, 'host-prefs.json'),
      remoteDistDir: path.join(tmp, 'remote-dist'),
      cliEntryPath: null,
      cliCommandName: 'extenra',
      pathEnv: binDir,
      pathExtEnv: process.platform === 'win32' ? '.EXE' : '',
    });
    assert.equal(admin.isPluginPendingTrustApproval('demo-mh'), true);

    const rb = await admin.rebuildRemoteBundle();
    assert.equal(rb.ok, false);
    assert.equal(rb.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
  } finally {
    cleanupDir(tmp);
  }
}));

test('ag-addon & fs-lock-atomic & net-fetch-broker & build-remote: remaining CLI, lock, abort, and flag boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0045', async () => {
  const tmp = makeTempDir('extenra-last-bounds-');
  try {
    // 1. ag-addon cmdInit error on file blocking dir + cmdCheck on invalid JSON and missing script
    const blockerFile = path.join(tmp, 'file-blocker');
    fs.writeFileSync(blockerFile, 'not-a-dir', 'utf8');
    const initFail = cmdInit(path.join(blockerFile, 'nested'), { pluginId: 'demo-fail' });
    assert.equal(initFail.ok, false);

    const badAddonDir = path.join(tmp, 'bad-json-addon');
    fs.mkdirSync(badAddonDir, { recursive: true });
    fs.writeFileSync(path.join(badAddonDir, 'addon.manifest.json'), '{not-json', 'utf8');
    const checkBadJson = cmdCheck(badAddonDir);
    assert.equal(checkBadJson.ok, false);

    const escapeAddonDir = path.join(tmp, 'escape-addon');
    fs.mkdirSync(escapeAddonDir, { recursive: true });
    fs.writeFileSync(
      path.join(escapeAddonDir, 'addon.manifest.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo-esc',
        version: '1.0.0',
        displayName: 'Esc',
        capabilities: ['renderer'],
        entry: { rendererScript: '../outside.js' },
      }),
      'utf8'
    );
    const checkEsc = cmdCheck(escapeAddonDir);
    assert.equal(checkEsc.ok, false);

    // 2. fs-lock-atomic: empty path -> PATH_MISSING, acquireExclusiveLock busy -> null, writeAtomicSync rejects UNC & junction
    const missingPathRes = acquireExclusiveLockDetailed('');
    assert.equal(missingPathRes.ok, false);
    assert.equal(missingPathRes.code, LOCK_ERROR_CODES.PATH_MISSING);

    const lp = path.join(tmp, 'simple.lock');
    const tok = acquireExclusiveLock(lp, 60000);
    assert.ok(typeof tok === 'string' && tok.length > 0);
    assert.equal(acquireExclusiveLock(lp, 60000), null);
    releaseExclusiveLock(lp, null);
    releaseExclusiveLock(lp, tok);

    assert.throws(() => writeAtomicSync('\\\\server\\share\\file.json', '{}'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);

    // 3. net-fetch-broker: null binding -> ERR_NET_NOT_DECLARED, empty abortRequest -> false
    const broker = createNetFetchBroker({});
    assert.equal(broker.abortRequest(''), false);
    const noBinding = await broker.fetchForPlugin(null, 'https://example.com');
    assert.equal(noBinding.ok, false);
    assert.equal(noBinding.reason, 'ERR_NET_NOT_DECLARED');

    // 4. build-remote parseCliArgs edge flags
    const parsedArgs = buildRemote.parseCliArgs([
      '--no-addons',
      '--out-dir',
      path.join(tmp, 'r-out'),
      '--update-base-url',
      'https://example.com/releases',
    ]);
    assert.equal(parsedArgs.noAddons, true);
    assert.equal(parsedArgs.updateBaseUrl, 'https://example.com/releases');
  } finally {
    cleanupDir(tmp);
  }
}));

test('cli/main, secrets-vault, remote-bridge-server, github-addon-installer, and settings-bridge enforce NTFS junction, hardlink, 64-bit BigInt inode, and diagnostic invariants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0046', async () => {
  const { createCliApp } = require('../../src/cli/main');
  const { syncInPlacePreservingData } = require('../../src/runtime/main/github-addon-installer');
  const { readSettingsFileSnapshot, writeSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
  const tmp = makeTempDir('extenra-fs-bigint-');
  const origLstat = fs.lstatSync;
  try {
    // 1. src/cli/main.js rejects NTFS junctions, hardlinks, and UNC paths on manifest/profile/pubkey loads
    const realDir = path.join(tmp, 'real');
    const juncDir = path.join(tmp, 'junc');
    fs.mkdirSync(realDir, { recursive: true });
    const manifestPath = path.join(realDir, 'addon.manifest.json');
    const manifestHardlink = path.join(tmp, 'manifest-hl.json');
    const pubkeyPath = path.join(realDir, 'key.pem');
    const pubkeyHardlink = path.join(tmp, 'key-hl.pem');
    const profilePath = path.join(realDir, 'prof.js');
    const profileHardlink = path.join(tmp, 'prof-hl.js');
    const validManifest = {
      schemaVersion: 3,
      pluginId: 'demo-cli-fs',
      displayName: 'Demo',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
    };
    fs.writeFileSync(manifestPath, JSON.stringify(validManifest), 'utf8');
    fs.writeFileSync(pubkeyPath, '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----\n', 'utf8');
    fs.writeFileSync(profilePath, 'module.exports = { id: "p" };\n', 'utf8');
    fs.symlinkSync(realDir, juncDir, 'junction');
    fs.linkSync(manifestPath, manifestHardlink);
    fs.linkSync(pubkeyPath, pubkeyHardlink);
    fs.linkSync(profilePath, profileHardlink);

    const stubCli = createCliApp({
      hostLifecycle: {
        validateProfile: (p) => p,
        resolveContext: () => ({ hostProfileId: 'stub' }),
        getHostStatus: () => ({ installed: true }),
        diagnoseHost: () => ({ healthy: true }),
        installHost: () => ({ ok: true }),
        rollbackHost: () => ({ ok: true }),
      },
      addonStore: {
        planAddons: () => ({ active: [], disabled: [], rejected: [], slots: {} }),
        validateManifest: () => ({ ok: true }),
        registerManifest: () => ({ ok: true }),
        unregisterManifest: () => ({ ok: true }),
        manageTrustedSources: () => ({ ok: true }),
      },
      defaultProfile: { id: 'stub' },
    });

    const juncRes = stubCli.validateAddonManifestFile(path.join(juncDir, 'addon.manifest.json'));
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_MANIFEST_SYMLINK_FORBIDDEN');
    const hlRes = stubCli.validateAddonManifestFile(manifestHardlink);
    assert.equal(hlRes.ok, false);
    assert.equal(hlRes.reason, 'ERR_MANIFEST_HARDLINK_FORBIDDEN');
    assert.throws(() => stubCli.loadHostProfileFromFile(path.join(juncDir, 'prof.js')), /ERR_PROFILE_SYMLINK_FORBIDDEN/);
    assert.throws(() => stubCli.loadHostProfileFromFile(profileHardlink), /ERR_PROFILE_SYMLINK_FORBIDDEN/);
    await assert.rejects(
      () => stubCli.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', pubkeyHardlink]),
      /ERR_PUBKEY_HARDLINK_FORBIDDEN/
    );

    // 2. github-addon-installer syncInPlacePreservingData rejects hardlinked target files without overwriting victim
    const stageDir = path.join(tmp, 'stage-plugin');
    const targetDir = path.join(tmp, 'target-plugin');
    const victimFile = path.join(tmp, 'outside-victim.json');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'renderer.js'), '/* NEW_PAYLOAD */\n', 'utf8');
    fs.writeFileSync(victimFile, '{"trusted":true}', 'utf8');
    fs.linkSync(victimFile, path.join(targetDir, 'renderer.js'));
    await assert.rejects(
      () => syncInPlacePreservingData(stageDir, targetDir),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    assert.equal(fs.readFileSync(victimFile, 'utf8'), '{"trusted":true}', 'external hardlink target must never be overwritten');

    // 3. secrets-vault differentiates 64-bit BigInt inodes 2n**53n vs 2n**53n + 1n (no float64 collision stale cache)
    const realTmp = fs.realpathSync(tmp);
    const vaultPath = path.join(realTmp, 'bigint-vault.json');
    let diskPayload = JSON.stringify({
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins: { 'demo-p': { k: { enc: Buffer.from('v1').toString('base64'), byteLen: 2, updatedAt: '2026-01-01T00:00:00Z' } } },
    });
    fs.writeFileSync(vaultPath, diskPayload, 'utf8');
    const resolvedVaultPath = path.resolve(vaultPath);
    let curIno = 2n ** 53n;
    const mockFsVault = {
      ...fs,
      lstatSync(p, opts) {
        const realSt = origLstat.call(fs, p, opts);
        if (path.resolve(String(p)) === resolvedVaultPath) {
          return {
            isSymbolicLink: () => false,
            isFile: () => true,
            isDirectory: () => false,
            dev: 1n,
            ino: opts && opts.bigint ? curIno : Number(curIno),
            nlink: 1n,
            size: BigInt(Buffer.byteLength(diskPayload, 'utf8')),
            mtimeNs: 1000n,
            ctimeNs: 1000n,
            mtimeMs: 1000,
            ctimeMs: 1000,
          };
        }
        return realSt;
      },
      fstatSync(fd, opts) {
        const realSt = fs.fstatSync(fd, opts);
        return {
          isSymbolicLink: () => false,
          isFile: () => true,
          isDirectory: () => false,
          dev: 1n,
          ino: opts && opts.bigint ? curIno : Number(curIno),
          nlink: 1n,
          size: BigInt(Buffer.byteLength(diskPayload, 'utf8')),
          mtimeNs: 1000n,
          ctimeNs: 1000n,
          mtimeMs: 1000,
          ctimeMs: 1000,
        };
      },
    };
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const bigVault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage, fsImpl: mockFsVault });
    const r1 = bigVault.getSecret('demo-p', { maxKeys: 4, maxBytes: 1024, allowRead: true }, 'k');
    assert.equal(r1.ok, true);
    assert.equal(r1.value, 'v1');
    // Swap file with identical byte size & mtimeNs, differing only by 1 in 64-bit inode (2n**53n + 1n)
    diskPayload = JSON.stringify({
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins: { 'demo-p': { k: { enc: Buffer.from('v2').toString('base64'), byteLen: 2, updatedAt: '2026-01-01T00:00:00Z' } } },
    });
    fs.writeFileSync(vaultPath, diskPayload, 'utf8');
    curIno = 2n ** 53n + 1n;
    const r2 = bigVault.getSecret('demo-p', { maxKeys: 4, maxBytes: 1024, allowRead: true }, 'k');
    assert.equal(r2.ok, true);
    assert.equal(r2.value, 'v2', 'secrets-vault must invalidate cache when 64-bit BigInt inode changes by +1 above 2^53');

    // 4. settings-bridge attaches frozen HostDiagnostic on all low-level read/write early failure branches
    const readBadDir = readSettingsFileSnapshot('', { fileName: 's.json' });
    assert.equal(readBadDir.status, 'error');
    assert.equal(readBadDir.reason, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
    assert.equal(Object.isFrozen(readBadDir.diagnostic), true);
    assert.equal(readBadDir.diagnostic.code, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');

    const readReserved = readSettingsFileSnapshot(tmp, { fileName: 'trust-policy.json' });
    assert.equal(readReserved.status, 'error');
    assert.equal(Object.isFrozen(readReserved.diagnostic), true);
    assert.equal(readReserved.diagnostic.code, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');

    const writeBadJson = writeSettingsFileSnapshot(tmp, { fileName: 'ok.json' }, '{bad');
    assert.equal(writeBadJson.ok, false);
    assert.equal(Object.isFrozen(writeBadJson.diagnostic), true);
    assert.equal(writeBadJson.diagnostic.code, 'ERR_SETTINGS_INVALID_JSON');

    const writeEscape = writeSettingsFileSnapshot(tmp, { fileName: '../escape.json' }, '{}');
    assert.equal(writeEscape.ok, false);
    assert.equal(Object.isFrozen(writeEscape.diagnostic), true);
  } finally {
    Reflect.set(fs, 'lstatSync', origLstat);
    cleanupDir(tmp);
  }
}));
