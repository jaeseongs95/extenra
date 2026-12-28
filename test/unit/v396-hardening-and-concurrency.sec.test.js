'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  snapshotPluginBundleInMemory,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  createUpdateSurvivalHook,
  REPO_ROOT,
  LINK_DIR_TYPE,
  makeTmp,
  rmDirSafe,
} = require('./v396-hardening-and-concurrency.helpers');
veridgerKind('SEC');

test('TC-V396-06: snapshotPluginBundleInMemory rejects symlink/junction entries before calling fs.realpathSync', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0103', () => {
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
}));

test('TC-V396-07: fs-lock-atomic enforces 0o700 mkdirSync and update-survival-hook avoids existsSync while using atomic cancel', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0104', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0188'], async (t) => {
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
}));
