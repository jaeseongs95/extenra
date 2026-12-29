'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  readSettingsFileSnapshot,
  createSettingsBridge,
} = require('./v2-settings-bridge.helpers');
veridgerKind('SEC');

test('TC-V21-003: settings-bridge.js enforces missing, size cap, non-regular, symlink, reserved path, proto guard, and SHA-256 dedupe', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0003', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0179'], async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-settings-bridge-unit-'));
  try {
    // Missing file
    const missing = readSettingsFileSnapshot(tmpDir, { fileName: 'my_settings.json', maxBytes: 4096 });
    assert.equal(missing.status, 'missing');
    assert.equal(missing.data, null);
    assert.equal(missing.reason, 'ERR_SETTINGS_FILE_MISSING');

    // Directory masquerading as file
    fs.mkdirSync(path.join(tmpDir, 'dir_settings.json'));
    const dirSnap = readSettingsFileSnapshot(tmpDir, { fileName: 'dir_settings.json', maxBytes: 4096 });
    assert.equal(dirSnap.status, 'error');
    assert.equal(dirSnap.reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');

    // Oversized file
    fs.writeFileSync(path.join(tmpDir, 'big_settings.json'), JSON.stringify({ pad: 'x'.repeat(2048) }), 'utf8');
    const bigSnap = readSettingsFileSnapshot(tmpDir, { fileName: 'big_settings.json', maxBytes: 1024 });
    assert.equal(bigSnap.status, 'error');
    assert.equal(bigSnap.reason, 'ERR_SETTINGS_FILE_TOO_LARGE');

    // Corrupt JSON, array JSON, and __proto__ JSON
    fs.writeFileSync(path.join(tmpDir, 'corrupt.json'), '{bad', 'utf8');
    assert.equal(readSettingsFileSnapshot(tmpDir, { fileName: 'corrupt.json' }).reason, 'ERR_SETTINGS_INVALID_JSON');

    fs.writeFileSync(path.join(tmpDir, 'arr.json'), '[1,2,3]', 'utf8');
    assert.equal(readSettingsFileSnapshot(tmpDir, { fileName: 'arr.json' }).reason, 'ERR_SETTINGS_MUST_BE_OBJECT');

    fs.writeFileSync(path.join(tmpDir, 'proto.json'), '{"__proto__":{"polluted":true}}', 'utf8');
    assert.equal(
      readSettingsFileSnapshot(tmpDir, { fileName: 'proto.json' }).reason,
      'ERR_SETTINGS_UNSAFE_PROTO_KEY'
    );

    // Runtime reservedFilePaths check
    const customReserved = path.join(tmpDir, 'custom_reserved.json');
    fs.writeFileSync(customReserved, '{"secret":true}', 'utf8');
    const resSnap = readSettingsFileSnapshot(
      tmpDir,
      { fileName: 'custom_reserved.json' },
      { reservedFilePaths: [customReserved] }
    );
    assert.equal(resSnap.status, 'error');
    assert.equal(resSnap.reason, 'ERR_SETTINGS_RESERVED_PATH');

    // Symlink/junction rejection (NTFS junction runs unconditionally on Windows without elevation)
    const outsideDir = path.join(tmpDir, 'outside_dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.json'), '{"secret":true}', 'utf8');
    const juncPath = path.join(tmpDir, 'junc_settings.json');
    fs.symlinkSync(outsideDir, juncPath, process.platform === 'win32' ? 'junction' : 'dir');
    const juncSnap = readSettingsFileSnapshot(tmpDir, { fileName: 'junc_settings.json' });
    assert.equal(juncSnap.status, 'error');
    assert.equal(juncSnap.reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');
    assert.equal(juncSnap.data, null);

    // Optional file symlink test in an isolated subtest with explicit skip if OS denies symlink privilege
    await t.test('file symlink settings file rejected', (sub) => {
      const outsideFile = path.join(tmpDir, 'outside_target.txt');
      const symPath = path.join(tmpDir, 'sym_settings.json');
      fs.writeFileSync(outsideFile, '{"ok":true}', 'utf8');
      try {
        fs.symlinkSync(outsideFile, symPath);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          sub.skip(`File symlink read check skipped (${err.code}); junction check asserted above`);
          return;
        }
        throw err;
      }
      const symSnap = readSettingsFileSnapshot(tmpDir, { fileName: 'sym_settings.json' });
      assert.equal(symSnap.status, 'error');
      assert.equal(symSnap.reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');
      assert.equal(symSnap.data, null);
    });

    // Bridge lifecycle: SHA-256 deduplication, monotonic revision, watcher open/close
    const pushed = [];
    const bridge = createSettingsBridge({
      settingsDataDir: tmpDir,
      debounceMs: 25,
      onSnapshotChange: (pluginId, snap) => pushed.push({ pluginId, snap }),
    });
    const cfgPath = path.join(tmpDir, 'live_cfg.json');
    fs.writeFileSync(cfgPath, '{"enabled":false,"provider":"local-llm"}', 'utf8');

    const init = bridge.readSnapshotForPlugin('p-trusted', { fileName: 'live_cfg.json', maxBytes: 4096 });
    assert.equal(init.status, 'ok');
    assert.equal(init.revision, 1);
    assert.deepEqual(init.data, { enabled: false, provider: 'local-llm' });
    assert.equal(bridge.getStatus().watcherActive, true);
    assert.equal(pushed.length, 0);

    // Same bytes -> ZERO push, revision unchanged
    fs.writeFileSync(cfgPath, '{"enabled":false,"provider":"local-llm"}', 'utf8');
    assert.equal(bridge.refreshNow(), 0);
    assert.equal(pushed.length, 0);

    // Changed bytes -> push once, revision increments to 2
    fs.writeFileSync(cfgPath, '{"enabled":true,"provider":"local-llm"}', 'utf8');
    assert.equal(bridge.refreshNow(), 1);
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].pluginId, 'p-trusted');
    assert.equal(pushed[0].snap.revision, 2);
    assert.equal(pushed[0].snap.data.enabled, true);

    // Unbinding all plugins closes watcher immediately
    bridge.syncPlugins([]);
    assert.equal(bridge.getStatus().watcherActive, false);
    assert.equal(bridge.getStatus().boundPluginCount, 0);
    bridge.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
