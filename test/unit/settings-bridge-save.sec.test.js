'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  writeSettingsFileSnapshot,
} = require('./settings-bridge-save.helpers');
veridgerKind('SEC');

test('writeSettingsFileSnapshot rejects file symlink (explicit skip on unprivileged Windows EPERM)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0002', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-save-sym-'));
  try {
    const outsidePath = path.join(dir, 'outside-target.json');
    fs.writeFileSync(outsidePath, '{"protected":true}\n', 'utf8');
    const symlinkPath = path.join(dir, 'symlink_settings.json');
    try {
      fs.symlinkSync(outsidePath, symlinkPath);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        t.skip(`File symlink creation skipped due to OS privilege (${err.code})`);
        return;
      }
      throw err;
    }
    const symRes = writeSettingsFileSnapshot(dir, { fileName: 'symlink_settings.json', maxBytes: 1024 }, '{"a":1}');
    assert.equal(symRes.ok, false);
    assert.equal(symRes.reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');
    assert.equal(fs.readFileSync(outsidePath, 'utf8'), '{"protected":true}\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
