'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  LINK_DIR_TYPE,
  makeTmpDir,
  rmSafe,
} = require('./v3102-audit-invariants-and-scanner-soundness.helpers');
veridgerKind('SEC');

test('TC-V3102-03: ag-addon CLI rejects UNC/reserved paths before fs.* and classifies dangling manifest symlinks as symlink forbidden', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0019', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0180'], async (t) => {
  const root = makeTmpDir('extenra-v3102-sdkcli-');
  const origExists = fs.existsSync;
  const origLstat = fs.lstatSync;
  try {
    let uncReachedFs = false;
    fs.existsSync = (p, ...rest) => {
      if (typeof p === 'string' && /evil\.example/i.test(p)) uncReachedFs = true;
      return origExists.call(fs, p, ...rest);
    };
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (typeof p === 'string' && /evil\.example/i.test(p)) uncReachedFs = true;
      return origLstat.call(fs, p, ...rest);
    });

    const unsafePaths = [
      '\\\\evil.example\\share\\addon',
      '\\/evil.example/share/addon',
      '//evil.example/share/addon',
      'C:relative-drive',
      'CON',
      path.join(root, 'NUL.txt'),
      `${root}\0bad`,
    ];
    for (const bad of unsafePaths) {
      assert.equal(isUnsafeSdkPath(bad), true, `isUnsafeSdkPath must reject: ${bad}`);
      assert.equal(cmdCheck(bad).ok, false);
      assert.equal(cmdInit(bad, 'bad-id').ok, false);
      assert.equal(cmdBuildOrPack(bad, 'build').ok, false);
      assert.equal(resolveContainedRelativePath(bad, 'addon-manifest.json').ok, false);
    }
    fs.existsSync = origExists;
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(uncReachedFs, false, 'UNC paths must NEVER reach fs.existsSync or fs.lstatSync');

    // Ancestor junction rejected in cmdInit & cmdCheck
    const outsideTarget = makeTmpDir('extenra-v3102-sdk-out-');
    try {
      const juncDir = path.join(root, 'junc-parent');
      fs.symlinkSync(outsideTarget, juncDir, LINK_DIR_TYPE);
      const nestedUnderJunc = path.join(juncDir, 'addon');
      assert.equal(cmdInit(nestedUnderJunc, 'junc-addon').ok, false);
      assert.equal(cmdCheck(nestedUnderJunc).ok, false);
    } finally {
      rmSafe(outsideTarget);
    }

    // cmdInit targeting an existing regular file or hitting EACCES must fail closed
    const existingFile = path.join(root, 'not-a-dir.txt');
    fs.writeFileSync(existingFile, 'x', 'utf8');
    const initOnFile = cmdInit(existingFile, 'bad-file-dir');
    assert.equal(initOnFile.ok, false);
    assert.match(initOnFile.errors[0], /non-symlink directory/i);

    const eaccesDir = path.join(root, 'eacces-dir');
    fs.mkdirSync(eaccesDir, { recursive: true });
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === eaccesDir.toLowerCase()) {
        const err = new Error('EACCES root inspect');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    });
    const eaccesInit = cmdInit(eaccesDir, 'bad-eacces');
    const eaccesCheck = cmdCheck(eaccesDir);
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(eaccesInit.ok, false);
    assert.equal(eaccesCheck.ok, false);

    // Dangling symlink addon-manifest.json via lstatSync stub (works on unprivileged Windows)
    const addonDir = path.join(root, 'dangling-stub');
    fs.mkdirSync(addonDir, { recursive: true });
    const manifestPath = path.join(addonDir, 'addon-manifest.json');
    const realManifestPath = path.join(fs.realpathSync(addonDir), 'addon-manifest.json');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === manifestPath.toLowerCase() ||
          path.resolve(p).toLowerCase() === realManifestPath.toLowerCase())
      ) {
        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
      }
      return origLstat.call(fs, p, ...rest);
    });
    const stubRes = cmdCheck(addonDir);
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(stubRes.ok, false);
    assert.match(stubRes.errors[0], /Symlink forbidden/i, 'dangling manifest symlink must NOT be misclassified as Missing');

    // Real OS dangling file symlink subtest (explicit skip only on unprivileged Windows EPERM)
    await t.test('real OS dangling file symlink at addon-manifest.json is rejected as Symlink forbidden', (st) => {
      const realDir = path.join(root, 'dangling-real');
      fs.mkdirSync(realDir, { recursive: true });
      const realManifest = path.join(realDir, 'addon-manifest.json');
      try {
        fs.symlinkSync(path.join(root, 'does-not-exist.json'), realManifest, 'file');
      } catch (err) {
        if (process.platform === 'win32' && err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('File symlink creation requires elevated privilege on Windows (EPERM)');
          return;
        }
        throw err;
      }
      const res = cmdCheck(realDir);
      assert.equal(res.ok, false);
      assert.match(res.errors[0], /Symlink forbidden/i);
    });
  } finally {
    fs.existsSync = origExists;
    Reflect.set(fs, 'lstatSync', origLstat);
    rmSafe(root);
  }
}));
