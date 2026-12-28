'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  crypto,
  REPO_ROOT,
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  releaseExclusiveLock,
  packRuntimeRelease,
  makeTempDir,
  cleanupDir,
  createSecretsVault,
  createElectronHostLifecyclePort,
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectoryAsync,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  ANTIGRAVITY_HOST_PROFILE,
} = require('./v501-boundary-regression.helpers');
veridgerKind('SEC');

test('fs-safety: TOCTOU inode/hardlink/symlink/growth detection, macOS /var allowance, and async ancestor helpers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0125', async () => {
  const tmp = makeTempDir('extenra-fs-toctou-');
  try {
    assert.equal(isUnsafePlatformPath('/\\server\\share\\file.json'), true);
    assert.equal(hasTrailingDotOrSpaceSegment(null), false);

    await assert.rejects(() => lstatSafeNoFollowAsync('\\\\server\\share\\x'), /ERR_UNSAFE_PLATFORM_PATH/);
    assert.equal(await hasUnsafeAncestorDirectoryAsync('\\\\server\\share\\x'), true);

    // OS-neutral /var -> /private/var system alias symlink is allowed only when readlink resolves to /private/var
    const darwinFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync(p) {
        if (p === '/var') return 'private/var';
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      },
    };
    const darwinFsPromises = {
      async lstat(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      async readlink(p) {
        if (p === '/var') return 'private/var';
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      },
    };
    assert.equal(
      hasUnsafeAncestorDirectory('/var/extenra-test/file.json', { fsImpl: darwinFs }),
      false
    );
    assert.equal(
      await hasUnsafeAncestorDirectoryAsync('/var/extenra-test/file.json', {
        fsPromises: darwinFsPromises,
      }),
      false
    );
    if (path.sep === '/') {
      assert.equal(
        hasUnsafeAncestorDirectory('/var/extenra-test/file.json', {
          fsImpl: { ...darwinFs, readlinkSync: () => '/evil/var' },
        }),
        true
      );
      assert.equal(
        await hasUnsafeAncestorDirectoryAsync('/var/extenra-test/file.json', {
          fsPromises: { ...darwinFsPromises, async readlink() { return '/evil/var'; } },
        }),
        true
      );
    }

    const filePath = path.join(tmp, 'target.json');
    fs.writeFileSync(filePath, '{"ok":true}', 'utf8');

    // TOCTOU: fstat inode differs from pre-open lstat -> SYMLINK
    const makeStat = (over = {}) => ({
      isSymbolicLink: () => false,
      isFile: () => true,
      isDirectory: () => false,
      nlink: 1,
      size: 10,
      dev: 1,
      ino: 100,
      ...over,
    });
    const dirStat = { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };

    const swapInoSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ ino: 100 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ ino: 200 }),
        closeSync: () => {},
      },
    });
    assert.equal(swapInoSync.ok, false);
    assert.equal(swapInoSync.kind, 'SYMLINK');

    const swapHlSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ nlink: 1 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ nlink: 2 }),
        closeSync: () => {},
      },
    });
    assert.equal(swapHlSync.ok, false);
    assert.equal(swapHlSync.kind, 'HARDLINK');

    const swapSymSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat() : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ isSymbolicLink: () => true }),
        closeSync: () => {},
      },
    });
    assert.equal(swapSymSync.ok, false);
    assert.equal(swapSymSync.kind, 'SYMLINK');

    // TOCTOU: file grows beyond maxBytes during readSync -> TOO_LARGE
    const growSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 8,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ size: 4 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ size: 4 }),
        readSync: (_fd, buf, offset, len) => {
          buf.fill(0x61, offset, offset + len);
          return len;
        },
        closeSync: () => {},
      },
    });
    assert.equal(growSync.ok, false);
    assert.equal(growSync.kind, 'TOO_LARGE');

    // Async TOCTOU inode swap & growth
    const swapInoAsync = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 64,
      fsPromises: {
        lstat: async (p) => (p === filePath ? makeStat({ ino: 100 }) : dirStat),
        open: async () => ({
          stat: async () => makeStat({ ino: 200 }),
          close: async () => {},
        }),
      },
    });
    assert.equal(swapInoAsync.ok, false);
    assert.equal(swapInoAsync.kind, 'SYMLINK');

    const growAsync = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 8,
      fsPromises: {
        lstat: async (p) => (p === filePath ? makeStat({ size: 4 }) : dirStat),
        open: async () => ({
          stat: async () => makeStat({ size: 4 }),
          read: async (buf, offset, len) => {
            buf.fill(0x61, offset, offset + len);
            return { bytesRead: len };
          },
          close: async () => {},
        }),
      },
    });
    assert.equal(growAsync.ok, false);
    assert.equal(growAsync.kind, 'TOO_LARGE');
  } finally {
    cleanupDir(tmp);
  }
}));

test('secrets-vault async & asar-patcher & fs-lock-atomic & pack-runtime-release in-process: enforce hardlink/symlink/Ed25519 invariants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0126', async () => {
  const tmp = makeTempDir('extenra-inproc-sec-');
  try {
    // 1. secrets-vault async delete missing + hardlink rejection on async set/delete
    const vaultPath = path.join(tmp, 'vault.json');
    const hlPath = path.join(tmp, 'vault-hl.json');
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const binding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const vault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage });
    const setOk = await vault.setSecretAsync('demo-addon', binding, 'k1', 'v1');
    assert.equal(setOk.ok, true);
    const delMissingAsync = await vault.deleteSecretAsync('demo-addon', binding, 'absent');
    assert.equal(delMissingAsync.ok, true);
    assert.equal(delMissingAsync.deleted, false);

    fs.linkSync(vaultPath, hlPath);
    const hlVault = createSecretsVault({ vaultPath: hlPath, safeStorage: mockSafeStorage });
    const setHlAsync = await hlVault.setSecretAsync('demo-addon', binding, 'k2', 'v2');
    assert.equal(setHlAsync.ok, false);
    assert.equal(setHlAsync.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    const delHlAsync = await hlVault.deleteSecretAsync('demo-addon', binding, 'k1');
    assert.equal(delHlAsync.ok, false);
    assert.equal(delHlAsync.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');

    // 2. asar-patcher rejects junction/symlink app.asar and app.asar.orig fail-closed
    const realTarget = path.join(tmp, 'asar-target');
    const juncAsar = path.join(tmp, 'app.asar');
    const origAsar = path.join(tmp, 'app.asar.orig');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.symlinkSync(realTarget, juncAsar, 'junction');
    const installSym = installAsarAddonHost(
      {
        ASAR_PATH: juncAsar,
        ORIG_ASAR_PATH: origAsar,
        LOADER_SCRIPT_PATH: path.join(tmp, 'loader.js'),
      },
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.equal(installSym.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');

    const rollbackSym = rollbackAsarAddonHost(
      {
        ASAR_PATH: juncAsar,
        ORIG_ASAR_PATH: origAsar,
      },
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.equal(rollbackSym.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');

    // 3. fs-lock-atomic: releaseExclusiveLock with hardlinked & corrupt owner.json refuses foreign release
    const lockPath = path.join(tmp, 'owner-check.lock');
    fs.mkdirSync(lockPath);
    fs.writeFileSync(path.join(lockPath, 'owner.json'), '{bad-json', 'utf8');
    releaseExclusiveLock(lockPath, 'foreign-token');
    assert.equal(fs.existsSync(lockPath), true);
    const origOwner = path.join(tmp, 'orig-owner.json');
    fs.writeFileSync(origOwner, JSON.stringify({ token: 'foreign-token' }), 'utf8');
    fs.unlinkSync(path.join(lockPath, 'owner.json'));
    fs.linkSync(origOwner, path.join(lockPath, 'owner.json'));
    releaseExclusiveLock(lockPath, 'foreign-token');
    assert.equal(fs.existsSync(lockPath), true);
    fs.rmSync(lockPath, { recursive: true, force: true });

    // 4. packRuntimeRelease in-process with Ed25519 privateKeyPem exercises signing & tarball emission directly
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const inProcOut = path.join(tmp, 'inproc-release');
    const packed = packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: inProcOut, privateKeyPem });
    assert.equal(packed.ok, true);
    assert.equal(fs.existsSync(path.join(inProcOut, 'SHA256SUMS.txt.sig')), true);
  } finally {
    cleanupDir(tmp);
  }
}));

test('cross-platform path & lifecycle safety: assertPathTreeNoSymlink canonical alias fallback and loader ENOTDIR lock release', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0127', () => {
  const { assertPathTreeNoSymlink } = require('../../src/runtime/main/github-addon-installer');
  const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
  const tmp = makeTempDir('extenra-xplat-');
  const origRealpath = fs.realpathSync;
  const origLstat = fs.lstatSync;
  try {
    // 1. Simulate macOS /var -> /private/var alias where realpathSync(baseDir) differs from path.resolve(baseDir)
    const realRoot = path.join(tmp, 'private-base');
    const aliasBase = path.join(tmp, 'alias-base');
    fs.mkdirSync(path.join(realRoot, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(realRoot, 'sub', 'ok.txt'), 'ok', 'utf8');
    fs.realpathSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(aliasBase)) {
        return realRoot;
      }
      return origRealpath.call(fs, p, ...rest);
    };
    const res = assertPathTreeNoSymlink(aliasBase, path.join(aliasBase, 'sub', 'ok.txt'));
    assert.equal(res.realBase, realRoot);
    assert.equal(res.resolved, path.join(realRoot, 'sub', 'ok.txt'));
    assert.throws(
      () => assertPathTreeNoSymlink(aliasBase, path.join(tmp, 'outside', 'evil.txt')),
      /ERR_PATH_ESCAPES_BASE_DIR/
    );
    fs.realpathSync = origRealpath;

    // 2. Simulate POSIX ENOTDIR from lstatSync(LOADER_SCRIPT_PATH) and verify lock is released cleanly
    const lockPath = path.join(tmp, 'addons.lock');
    const loaderPath = path.join(tmp, 'blocker', 'addon-host-loader.js');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(loaderPath)) {
        const err = new Error('ENOTDIR: not a directory');
        err.code = 'ENOTDIR';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    });
    const port = createElectronHostLifecyclePort({
      transport: { patchAsar: () => ({ ok: true }) },
      distRuntimeDir: path.join(tmp, 'dist-rt'),
      cliEntryPath: null,
    });
    const installRes = port.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        HOST_DATA_DIR: tmp,
        ADDONS_DIR: path.join(tmp, 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(tmp, 'plugins'),
        ADDONS_LOCK_PATH: lockPath,
        LOADER_SCRIPT_PATH: loaderPath,
        RUNTIME_DIR: path.join(tmp, 'runtime'),
        ASAR_PATH: null,
      },
    });
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(installRes.ok, false);
    assert.equal(installRes.phase, 'LOADER_STAGE_FAILED');
    assert.equal(installRes.reason, 'ENOTDIR');
    assert.equal(fs.existsSync(lockPath), false, 'lock must be released after ENOTDIR');
  } finally {
    fs.realpathSync = origRealpath;
    Reflect.set(fs, 'lstatSync', origLstat);
    cleanupDir(tmp);
  }
}));
