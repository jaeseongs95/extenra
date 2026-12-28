'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  acquirePluginSyncLock,
  releasePluginSyncLock,
  makeTempDir,
} = require('./v501-hardening-followup-regression.helpers');
veridgerKind('SEC');

test('github-addon-installer lock honors injected fsSync for ancestor symlink checks on acquire and release', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0129', () => {
  const tmp = makeTempDir('extenra-sync-lock-inject-');
  try {
    const sub = path.join(tmp, 'virtual-link', 'plugins');
    let lstatCalls = 0;
    const fakeFs = {
      ...fs,
      lstatSync(p, opts) {
        lstatCalls += 1;
        if (path.resolve(String(p)) === path.resolve(path.join(tmp, 'virtual-link'))) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1, ino: 1 };
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.throws(
      () => acquirePluginSyncLock(sub, 'demo-plugin', { fsSync: fakeFs }),
      /ERR_SYMLINK_NOT_ALLOWED/,
      'acquirePluginSyncLock must pass { fsImpl: fsSync } to hasUnsafeAncestorDirectory'
    );
    assert.ok(lstatCalls > 0, 'injected fsSync.lstatSync must be invoked during acquire');

    const realDir = path.join(tmp, 'real-dir');
    fs.mkdirSync(realDir, { recursive: true });
    const handle = acquirePluginSyncLock(realDir, 'demo-plugin');
    let unlinkCalled = false;
    const releaseFakeFs = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(String(p)) === path.resolve(realDir)) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1, ino: 1 };
        }
        return fs.lstatSync(p, opts);
      },
      unlinkSync() {
        unlinkCalled = true;
      },
    };
    releasePluginSyncLock(handle, { fsSync: releaseFakeFs });
    assert.equal(unlinkCalled, false, 'releasePluginSyncLock must abort before unlink when ancestor directory becomes symlink');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
