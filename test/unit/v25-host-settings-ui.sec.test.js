'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
} = require('./v25-host-settings-ui.helpers');
veridgerKind('SEC');

test('TC-V25-002: remote-preferences.json atomic persistence, validation & security guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0008', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-prefs-'));
  try {
    const prefsPath = path.join(tmpDir, 'remote-preferences.json');

    const empty = readRemotePreferencesFile(prefsPath);
    assert.equal(empty.ok, true);
    assert.equal(empty.exists, false);
    assert.equal(isAddonEnabledInRemotePreferences(empty, 'any-plugin'), true);

    const wr = writeRemotePreferencesFileAtomic(prefsPath, {
      schemaVersion: 1,
      updatedAt: '2026-11-24T00:00:00.000Z',
      addons: {
        'ko-translator': { enabled: false, updatedAt: '2026-11-24T00:00:00.000Z' },
        'statusbar-ui': { enabled: true, updatedAt: '2026-11-24T00:00:00.000Z' },
      },
    });
    assert.equal(wr.ok, true);

    const loaded = readRemotePreferencesFile(prefsPath);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.exists, true);
    assert.equal(isAddonEnabledInRemotePreferences(loaded, 'ko-translator'), false);
    assert.equal(isAddonEnabledInRemotePreferences(loaded, 'statusbar-ui'), true);
    assert.equal(isAddonEnabledInRemotePreferences(loaded, 'unlisted-plugin'), true);

    // Reject oversized write (>64KB)
    const oversized = writeRemotePreferencesFileAtomic(prefsPath, {
      schemaVersion: 1,
      addons: { big: 'x'.repeat(70000) },
    });
    assert.equal(oversized.ok, false);
    assert.equal(oversized.reason, 'ERR_REMOTE_PREFS_TOO_LARGE');

    // Reject directory path (non-regular file)
    const dirTarget = path.join(tmpDir, 'subdir');
    fs.mkdirSync(dirTarget);
    const dirRead = readRemotePreferencesFile(dirTarget);
    assert.equal(dirRead.ok, false);
    assert.equal(dirRead.error, 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
