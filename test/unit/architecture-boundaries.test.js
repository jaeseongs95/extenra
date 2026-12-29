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
veridgerKind('UNIT');

test('TC-001: src/core/ has zero Antigravity, Electron, or app.asar vendor literals', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0001', () => {
  const coreFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'core'));
  assert.ok(coreFiles.length >= 4);
  const forbidden = [/antigravity/i, /electron/i, /app\.asar/i, /AGY_/, /data-agy-/i];
  for (const file of coreFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbidden) {
      assert.equal(re.test(src), false, `Vendor literal ${re} leaked into core module ${rel}`);
    }
  }
}));

test('TC-001b: src/adapters/electron/ has zero hardcoded Antigravity profile or data-agy-* literals', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0002', () => {
  const adapterFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'adapters', 'electron'));
  assert.ok(adapterFiles.length >= 4);
  const forbidden = [/AGY_STATUSBAR/, /AGY_MCP/, /AGY_KO_THOUGHT/, /antigravity-desktop/, /data-agy-no-translate/];
  for (const file of adapterFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbidden) {
      assert.equal(re.test(src), false, `Hardcoded profile literal ${re} leaked into adapter ${rel}`);
    }
  }
}));

test('TC-001d: electron-addon-store-port has zero coupling to asar-patcher, @electron/asar, or acorn', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0003', () => {
  const storePath = path.join(REPO_ROOT, 'src', 'adapters', 'electron', 'electron-addon-store-port.js');
  const src = fs.readFileSync(storePath, 'utf8');
  for (const re of [/asar-patcher/, /@electron\/asar/, /require\(['"]acorn['"]\)/]) {
    assert.equal(re.test(src), false, `AddonStorePort must not couple to ${re}`);
  }
}));

test('TC-023: src/core/ has zero Node.js fs/path runtime imports (FileSystemPort DIP)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0004', () => {
  const coreFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'core'));
  assert.ok(coreFiles.length >= 5);
  const forbiddenNodeBuiltins = [
    /require\(['"](?:node:)?fs['"]\)/,
    /require\(['"](?:node:)?path['"]\)/,
    /require\(['"](?:node:)?os['"]\)/,
    /require\(['"](?:node:)?child_process['"]\)/,
  ];
  for (const file of coreFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbiddenNodeBuiltins) {
      assert.equal(re.test(src), false, `Node runtime import ${re} leaked into core module ${rel}`);
    }
  }
}));
