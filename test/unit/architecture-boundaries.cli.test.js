'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  REPO_ROOT,
  walkJsFiles,
} = require('./architecture-boundaries.helpers');
veridgerKind('CLI');

test('TC-001c: src/cli/ has zero Electron, ASAR, Antigravity, lockfile, or concrete adapter/profile coupling', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0001', () => {
  const cliFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'cli'));
  assert.ok(cliFiles.length >= 1);
  const forbidden = [
    /antigravity/i,
    /electron/i,
    /app\.asar/i,
    /asarHost/i,
    /asarExists/i,
    /origBackup/i,
    /LOADER_SCRIPT_PATH/,
    /PLUGINS_ROOT_DIR/,
    /ctx\.paths/,
    /manifest-validator/,
    /proper-lockfile/,
    /\.\.\/adapters\//,
    /\.\.\/profiles\//,
  ];
  for (const file of cliFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbidden) {
      assert.equal(re.test(src), false, `Concrete/runtime literal ${re} leaked into CLI module ${rel}`);
    }
  }
}));
