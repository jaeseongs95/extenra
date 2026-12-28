'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  isReservedSettingsFileName,
  DEFAULT_HOST_PREFS_FILENAME,
  normalizeHostLocaleValue,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  createHostAdminService,
  makeTempDir,
} = require('./v338-host-locale-persistence.helpers');
veridgerKind('SEC');

test('TC-V338-LOCALE-01: host-preferences.json atomic persistence, normalization, security guards, and reserved filename', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0045', () => {
  assert.equal(isReservedSettingsFileName(DEFAULT_HOST_PREFS_FILENAME), true);
  assert.equal(normalizeHostLocaleValue('ko'), 'ko');
  assert.equal(normalizeHostLocaleValue('ko-KR'), 'ko');
  assert.equal(normalizeHostLocaleValue('EN-us'), 'en');
  assert.equal(normalizeHostLocaleValue('ja-JP'), 'ja-JP');
  assert.equal(normalizeHostLocaleValue(''), null);
  assert.equal(normalizeHostLocaleValue('bad locale!'), null);
  assert.equal(normalizeHostLocaleValue(null), null);

  const tmp = makeTempDir('extenra-host-locale-01-');
  try {
    const addonsDir = path.join(tmp, 'addons.d');
    const pluginsDir = path.join(tmp, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    const hostPrefsPath = path.join(tmp, DEFAULT_HOST_PREFS_FILENAME);

    // Missing file returns ok with null hostLocale
    const missing = readHostPreferencesFile(hostPrefsPath);
    assert.equal(missing.ok, true);
    assert.equal(missing.exists, false);
    assert.equal(missing.hostLocale, null);
    assert.equal(readHostPreferencesFile(null).hostLocale, null);
    assert.equal(writeHostPreferencesFileAtomic(null, {}).reason, 'ERR_HOST_PREFS_PATH_MISSING');

    // Directory / non-regular file rejected
    const dirTarget = path.join(tmp, 'not-a-file');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.equal(readHostPreferencesFile(dirTarget).error, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(writeHostPreferencesFileAtomic(dirTarget, { hostLocale: 'ko' }).reason, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');

    // Oversized file rejected on read & write
    const bigPath = path.join(tmp, 'big-host-prefs.json');
    fs.writeFileSync(bigPath, 'x'.repeat(20000), 'utf8');
    assert.equal(readHostPreferencesFile(bigPath).error, 'ERR_HOST_PREFS_TOO_LARGE');
    assert.equal(
      writeHostPreferencesFileAtomic(path.join(tmp, 'big-out.json'), { pad: 'x'.repeat(20000) }).reason,
      'ERR_HOST_PREFS_TOO_LARGE'
    );

    // Invalid root / JSON rejected
    const badRootPath = path.join(tmp, 'bad-root.json');
    fs.writeFileSync(badRootPath, '["not","object"]', 'utf8');
    assert.equal(readHostPreferencesFile(badRootPath).error, 'ERR_HOST_PREFS_INVALID_ROOT');
    const badJsonPath = path.join(tmp, 'bad-json.json');
    fs.writeFileSync(badJsonPath, '{broken', 'utf8');
    assert.equal(readHostPreferencesFile(badJsonPath).ok, false);

    // Service CRUD persists across fresh service instances (simulates app restart)
    const svc1 = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      hostPrefsPath,
    });
    assert.equal(svc1.getHostPrefsPath(), hostPrefsPath);
    assert.equal(svc1.getHostLocale(), null);
    assert.equal(svc1.getState().host.hostLocale, null);

    const invalidRes = svc1.setHostLocale('not valid locale!!');
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.reason, 'ERR_INVALID_HOST_LOCALE');

    const saveKo = svc1.setHostLocale('ko-KR');
    assert.equal(saveKo.ok, true);
    assert.equal(saveKo.hostLocale, 'ko');
    assert.equal(svc1.getHostLocale(), 'ko');
    assert.equal(svc1.getState().host.hostLocale, 'ko');

    // Fresh service instance reads persisted 'ko' from disk
    const svc2 = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      hostPrefsPath,
    });
    assert.equal(svc2.getHostLocale(), 'ko');
    assert.equal(svc2.getState().host.hostLocale, 'ko');

    const saveEn = svc2.setHostLocale('en');
    assert.equal(saveEn.ok, true);
    assert.equal(saveEn.hostLocale, 'en');
    assert.equal(svc1.getHostLocale(), 'en');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
