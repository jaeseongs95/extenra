'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  os,
  path,
  Module,
  createHostRuntimeController,
  makeTempDir,
  rmSafe,
} = require('./v501-sink-analyzer-and-boundaries.helpers');
veridgerKind('INT');

test('createHostRuntimeController avoids eager require("electron") when core DI deps are supplied', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0008', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0010'], () => {
  const origLoad = Module._load;
  let electronLoadCount = 0;
  const mockElectron = {
    app: {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
      removeListener() {},
      getVersion: () => '1.0.0',
      getPath: () => os.tmpdir(),
    },
    session: { defaultSession: null },
    ipcMain: { handle() {}, removeHandler() {}, on() {}, removeListener() {} },
    safeStorage: null,
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      electronLoadCount += 1;
      return mockElectron;
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const tmpDir = makeTempDir('extenra-init-di-');
  try {
    const cfg = {
      addonsDir: path.join(tmpDir, 'addons'),
      pluginsDir: path.join(tmpDir, 'plugins'),
      dataDir: path.join(tmpDir, 'data'),
      runtimeDir: path.join(tmpDir, 'runtime'),
      hostVersion: '5.0.1',
    };
    const ctrl = createHostRuntimeController(cfg, {
      app: mockElectron.app,
      session: mockElectron.session,
      ipcMain: mockElectron.ipcMain,
    });
    assert.ok(ctrl && typeof ctrl.start === 'function');
    assert.equal(electronLoadCount, 0, 'Must not call require("electron") when app, session, and ipcMain are injected');

    // When core DI deps are omitted, lazy fallback loads electron on demand
    const ctrlFallback = createHostRuntimeController(cfg, {});
    assert.ok(ctrlFallback && typeof ctrlFallback.start === 'function');
    assert.equal(electronLoadCount, 1, 'Fallback path should lazily load electron once when DI deps are absent');
  } finally {
    Module._load = origLoad;
    rmSafe(tmpDir);
  }
}));
