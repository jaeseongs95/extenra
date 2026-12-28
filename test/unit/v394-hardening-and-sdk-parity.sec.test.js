'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  createSettingsBridge,
  LINK_DIR_TYPE,
  makeTmp,
  rmDirSafe,
} = require('./v394-hardening-and-sdk-parity.helpers');
veridgerKind('SEC');

test('TC-V394-01: settings-bridge.js ensureWatcher rejects UNC, ancestor junction, symlink & non-directory without fs.watch', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0090', () => {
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
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(goodDir)) {
          const e = new Error('STAT_BOOM');
          e.code = 'EBUSY';
          throw e;
        }
        return fs.lstatSync(p, opts);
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
}));
