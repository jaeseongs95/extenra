'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { loadRawManifestsFromDir } = require('../../src/runtime/main/init-main');
const {
  scanUnsafeSinksAst,
  cmdInit,
  cmdBuildOrPack,
} = require('../../packages/sdk/bin/ag-addon');
const { isLinearTimeSafeRegex } = require('../../packages/sdk/src/js-sink-analyzer');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_err) {
    // best-effort cleanup
  }
}

function runProbeInIsolatedProcess(code) {
  const dir = makeTmpDir('extenra-probe-');
  const file = path.join(dir, 'probe.cjs');
  const source = [
    'var hit = false;',
    'var el = {',
    "  setAttribute(name) { var n = String(name).toLowerCase(); if (n.startsWith('on') || n === 'srcdoc') hit = true; },",
    '};',
    "Object.defineProperty(el, 'innerHTML', { configurable: true, set() { hit = true; } });",
    'var doc = {',
    '  write() { hit = true; },',
    '  createElement(tag) { if (String(tag).toLowerCase() === "script") hit = true; return el; },',
    '};',
    'var DocumentCtor = function Document() {};',
    'DocumentCtor.prototype.write = doc.write;',
    'var HTMLDocumentCtor = function HTMLDocument() {};',
    'HTMLDocumentCtor.prototype.write = doc.write;',
    'var ElementCtor = function Element() {};',
    "Object.defineProperty(ElementCtor.prototype, 'innerHTML', { configurable: true, set() { hit = true; } });",
    'var x = "<b>x</b>", d = { value: "<b>x</b>" }, cond = true;',
    'var Document = DocumentCtor, HTMLDocument = HTMLDocumentCtor, Element = ElementCtor, document = doc;',
    'var atob = (s) => Buffer.from(String(s), "base64").toString("latin1");',
    'var setTimeout = (cb) => { if (typeof cb === "string" || (Array.isArray(cb) && typeof cb[0] === "string")) hit = true; };',
    'var __eval = () => { hit = true; };',
    'function FakeFunction() { hit = true; return () => {}; }',
    'FakeFunction.prototype = Function.prototype;',
    'var __env = { el, x, d, cond, Reflect, Object, String, Array, JSON, RegExp, decodeURIComponent, decodeURI, unescape, Document, HTMLDocument, Element, document, atob, setTimeout, Function: FakeFunction, eval: __eval };',
    '__env.globalThis = __env; __env.window = __env; __env.frames = __env; __env.top = __env; __env.parent = __env;',
    '(function(el, x, d, cond, Reflect, Object, String, Array, JSON, RegExp, decodeURIComponent, decodeURI, unescape, Document, HTMLDocument, Element, document, atob, setTimeout, globalThis, window, frames, top, parent, Function, eval) {',
    '  {',
    code,
    '  }',
    '})(__env.el, __env.x, __env.d, __env.cond, __env.Reflect, __env.Object, __env.String, __env.Array, __env.JSON, __env.RegExp, __env.decodeURIComponent, __env.decodeURI, __env.unescape, __env.Document, __env.HTMLDocument, __env.Element, __env.document, __env.atob, __env.setTimeout, __env.globalThis, __env.window, __env.frames, __env.top, __env.parent, __env.Function, __env.eval);',
    'process.stdout.write(JSON.stringify({ hit }));',
  ].join('\n');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 5000 });
    if (res.status !== 0) throw new Error(`Probe exited ${res.status}: ${res.stderr}`);
    return Boolean(JSON.parse(res.stdout).hit);
  } finally {
    rmSafe(dir);
  }
}

function assertBothModes(code, expectedOk, label) {
  const ac = scanUnsafeSinksAst(code);
  assert.equal(ac.ok, expectedOk, `Acorn expected ok=${expectedOk} for ${label}: ${JSON.stringify(ac.violations)}`);
  return { ac };
}

function createV8ProbeRunner() {
  return (code) => runProbeInIsolatedProcess(code);
}

// ============================================================================
// TC-V3103-01: host-admin-service getState() pluginId path traversal & external hash confinement
// ============================================================================
test('TC-V3103-01: host-admin-service getState() rejects traversal/unsafe pluginId before reading files outside pluginsRootDir', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0020', () => {
  const root = makeTmpDir('extenra-v3103-admin-');
  const origReadFile = fs.readFileSync;
  try {
    const addonsDir = path.join(root, 'addons.d');
    const nested = path.join(root, 'a', 'b');
    const pluginsRootDir = path.join(nested, 'plugins');
    const outsideAdminDir = path.join(root, 'a', 'outside-admin');
    const outsideSrcDir = path.join(outsideAdminDir, 'src');
    const secretPath = path.join(outsideSrcDir, 'secret.js');
    const validPluginDir = path.join(pluginsRootDir, 'good-addon');
    const validBundleDir = path.join(validPluginDir, 'src');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.mkdirSync(outsideSrcDir, { recursive: true });
    fs.mkdirSync(validBundleDir, { recursive: true });
    fs.writeFileSync(secretPath, 'module.exports = function() { return "TOP_SECRET_CONTENT"; };\n', 'utf8');
    fs.writeFileSync(path.join(validBundleDir, 'renderer.js'), 'module.exports = function activate() {};\n', 'utf8');

    // Malicious manifest attempting ../ traversal via manifest.pluginId
    fs.writeFileSync(
      path.join(addonsDir, 'evil.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: '../../outside-admin',
        displayName: 'Evil',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: {
          rendererBundle: { rootDir: 'src', entryFile: 'secret.js', format: 'cjs' },
          mainHookScript: 'src/secret.js',
        },
      }),
      'utf8'
    );
    // Windows reserved device name pluginId
    fs.writeFileSync(
      path.join(addonsDir, 'reserved.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'CON',
        displayName: 'Reserved',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'secret.js', format: 'cjs' } },
      }),
      'utf8'
    );
    // Junction planted directly inside pluginsRootDir pointing to outsideAdminDir
    fs.symlinkSync(outsideAdminDir, path.join(pluginsRootDir, 'junc-plugin'), LINK_DIR_TYPE);
    fs.writeFileSync(
      path.join(addonsDir, 'junc.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'junc-plugin',
        displayName: 'Junc',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'secret.js', format: 'cjs' } },
      }),
      'utf8'
    );
    // Valid addon with missing rendererBundle entry (fail-closed sha256: null)
    const missingScriptDir = path.join(pluginsRootDir, 'missing-script-addon');
    fs.mkdirSync(missingScriptDir, { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'missing-script-addon.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'missing-script-addon',
        displayName: 'Missing Script',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'does-not-exist.js', format: 'cjs' } },
      }),
      'utf8'
    );
    // Valid addon control case
    fs.writeFileSync(
      path.join(addonsDir, 'good-addon.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'good-addon',
        displayName: 'Good',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
      }),
      'utf8'
    );

    let secretReadCount = 0;
    fs.readFileSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === secretPath.toLowerCase()) {
        secretReadCount += 1;
      }
      return origReadFile.call(fs, p, ...rest);
    };

    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath: path.join(root, 'trust-policy.json'),
      hostDataDir: root,
      loadRawManifests: loadRawManifestsFromDir,
    });
    const state = svc.getState();
    fs.readFileSync = origReadFile;

    assert.equal(secretReadCount, 0, 'External file outside pluginsRootDir must NEVER be read');
    const byId = new Map(state.addons.map((a) => [a.pluginId, a]));
    assert.equal(byId.get('../../outside-admin').liveRendererBundleSha256, null);
    assert.equal(byId.get('../../outside-admin').liveMainHookBundleSha256, null);
    assert.equal(byId.get('CON').liveRendererBundleSha256, null);
    assert.equal(byId.get('junc-plugin').liveRendererBundleSha256, null);
    assert.equal(byId.get('missing-script-addon').liveRendererBundleSha256, null);
    assert.match(String(byId.get('good-addon').liveRendererBundleSha256), /^[0-9a-f]{64}$/);

    // TOCTOU realpath escape & realpath EACCES in bundle snapshot / inspectContainedPluginDir
    const origRealpath = fs.realpathSync;
    try {
      const goodRenderer = path.join(validBundleDir, 'renderer.js');
      const realGoodRenderer = path.join(origRealpath.call(fs, validBundleDir), 'renderer.js');
      const isTargetRenderer = (p) =>
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === goodRenderer.toLowerCase() ||
          path.resolve(p).toLowerCase() === realGoodRenderer.toLowerCase());
      fs.realpathSync = (p, ...rest) => {
        if (isTargetRenderer(p)) {
          return secretPath;
        }
        return origRealpath.call(fs, p, ...rest);
      };
      const escapedState = svc.getState();
      const escapedGood = escapedState.addons.find((a) => a.pluginId === 'good-addon');
      assert.equal(escapedGood.liveRendererBundleSha256, null, 'realpath escape on rendererBundle must fail closed');

      fs.realpathSync = (p, ...rest) => {
        if (isTargetRenderer(p)) {
          const err = new Error('EACCES child realpath');
          err.code = 'EACCES';
          throw err;
        }
        return origRealpath.call(fs, p, ...rest);
      };
      const childErrState = svc.getState();
      assert.equal(childErrState.addons.find((a) => a.pluginId === 'good-addon').liveRendererBundleSha256, null);

      const realValidPluginDir = origRealpath.call(fs, validPluginDir);
      const isTargetPluginDir = (p) =>
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === validPluginDir.toLowerCase() ||
          path.resolve(p).toLowerCase() === realValidPluginDir.toLowerCase());
      fs.realpathSync = (p, ...rest) => {
        if (isTargetPluginDir(p)) {
          const err = new Error('EACCES realpath');
          err.code = 'EACCES';
          throw err;
        }
        return origRealpath.call(fs, p, ...rest);
      };
      const errState = svc.getState();
      assert.equal(errState.addons.find((a) => a.pluginId === 'good-addon').liveRendererBundleSha256, null);

      fs.realpathSync = (p, ...rest) => {
        if (isTargetPluginDir(p)) {
          return outsideAdminDir;
        }
        return origRealpath.call(fs, p, ...rest);
      };
      const escPluginState = svc.getState();
      assert.equal(escPluginState.addons.find((a) => a.pluginId === 'good-addon').liveRendererBundleSha256, null);
    } finally {
      fs.realpathSync = origRealpath;
    }
  } finally {
    fs.readFileSync = origReadFile;
    rmSafe(root);
  }
}));

// ============================================================================
// TC-V3103-02: ag-addon cmdInit() rejects internal NTFS junctions/symlinks/non-regular entries
//              and README quickstart CLI path executes cleanly
// ============================================================================
test('TC-V3103-02: ag-addon cmdInit rejects internal junctions, symlinks, and non-regular targets; README quickstart works', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0021', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0181'], async (t) => {
  const root = makeTmpDir('extenra-v3103-sdkinit-');
  const outside = makeTmpDir('extenra-v3103-sdkout-');
  const origLstat = fs.lstatSync;
  try {
    // (1) Real NTFS junction / dir symlink at <initDir>/src pointing outside
    const initDir = path.join(root, 'junc-src');
    fs.mkdirSync(initDir, { recursive: true });
    fs.symlinkSync(outside, path.join(initDir, 'src'), LINK_DIR_TYPE);
    const resJuncSrc = cmdInit(initDir, 'pwn-init');
    assert.equal(resJuncSrc.ok, false, 'cmdInit must reject NTFS junction at src/');
    assert.equal(fs.existsSync(path.join(outside, 'index.js')), false, 'No file may be written outside initDir');
    assert.equal(fs.existsSync(path.join(initDir, 'addon-manifest.json')), false, 'Manifest must not be written when src check fails');

    // (2) Regular file blocking src/ directory creation
    const fileAtSrcDir = path.join(root, 'file-at-src');
    fs.mkdirSync(fileAtSrcDir, { recursive: true });
    fs.writeFileSync(path.join(fileAtSrcDir, 'src'), 'not-a-dir', 'utf8');
    const resFileSrc = cmdInit(fileAtSrcDir, 'file-src-id');
    assert.equal(resFileSrc.ok, false);

    // (3) Directory planted at addon-manifest.json (non-regular target file)
    const dirAtManifest = path.join(root, 'dir-at-manifest');
    fs.mkdirSync(path.join(dirAtManifest, 'addon-manifest.json'), { recursive: true });
    const resDirManifest = cmdInit(dirAtManifest, 'dir-manifest-id');
    assert.equal(resDirManifest.ok, false);

    // (4) Symlink stub at addon-manifest.json and src/index.js (works on unprivileged Windows)
    const stubManifestDir = path.join(root, 'stub-manifest');
    fs.mkdirSync(stubManifestDir, { recursive: true });
    const targetManifest = path.join(stubManifestDir, 'addon-manifest.json');
    const realTargetManifest = path.join(fs.realpathSync(stubManifestDir), 'addon-manifest.json');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === targetManifest.toLowerCase() ||
          path.resolve(p).toLowerCase() === realTargetManifest.toLowerCase())
      ) {
        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
      }
      return origLstat.call(fs, p, ...rest);
    });
    const resStubManifest = cmdInit(stubManifestDir, 'stub-m');
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(resStubManifest.ok, false);
    assert.match(resStubManifest.errors[0], /Symlink forbidden/i);

    const stubIndexDir = path.join(root, 'stub-index');
    fs.mkdirSync(path.join(stubIndexDir, 'src'), { recursive: true });
    const targetIndex = path.join(stubIndexDir, 'src', 'index.js');
    const realTargetIndex = path.join(fs.realpathSync(stubIndexDir), 'src', 'index.js');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === targetIndex.toLowerCase() ||
          path.resolve(p).toLowerCase() === realTargetIndex.toLowerCase())
      ) {
        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
      }
      return origLstat.call(fs, p, ...rest);
    });
    const resStubIndex = cmdInit(stubIndexDir, 'stub-i');
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(resStubIndex.ok, false);
    assert.match(resStubIndex.errors[0], /Symlink forbidden/i);

    // (5) Junction at dist/ blocks cmdBuildOrPack
    const validDir = path.join(root, 'valid-addon');
    assert.equal(cmdInit(validDir, 'valid-addon').ok, true);
    fs.symlinkSync(outside, path.join(validDir, 'dist'), LINK_DIR_TYPE);
    const resDistJunc = cmdBuildOrPack(validDir, 'build');
    assert.equal(resDistJunc.ok, false);
    assert.equal(fs.existsSync(path.join(outside, 'addon-manifest.json')), false);

    // (5a) Custom bundle rootDir builds cleanly; blocked nested dist subdir fails closed
    const flatAddonDir = path.join(root, 'flat-renderer-addon');
    assert.equal(cmdInit(flatAddonDir, 'flat-renderer-addon').ok, true);
    fs.mkdirSync(path.join(flatAddonDir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(flatAddonDir, 'app', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
    const flatManifestPath = path.join(flatAddonDir, 'addon-manifest.json');
    const flatManifest = JSON.parse(fs.readFileSync(flatManifestPath, 'utf8'));
    flatManifest.entry.rendererBundle = { rootDir: 'app', entryFile: 'index.js', format: 'cjs' };
    fs.writeFileSync(flatManifestPath, JSON.stringify(flatManifest, null, 2), 'utf8');
    assert.equal(cmdBuildOrPack(flatAddonDir, 'build').ok, true);
    assert.equal(fs.existsSync(path.join(flatAddonDir, 'dist', 'app', 'index.js')), true);

    const blockedNestedDir = path.join(root, 'blocked-nested-dist');
    assert.equal(cmdInit(blockedNestedDir, 'blocked-nested-dist').ok, true);
    fs.writeFileSync(path.join(blockedNestedDir, 'dist'), 'blocking-file', 'utf8');
    const blockedBuild = cmdBuildOrPack(blockedNestedDir, 'build');
    assert.equal(blockedBuild.ok, false);
    assert.match(blockedBuild.errors[0], /non-directory or symlink/i);

    // (5b) EACCES during subdir preparation and relative path inspection fails closed cleanly
    const eaccesSubDir = path.join(root, 'eacces-sub');
    fs.mkdirSync(eaccesSubDir, { recursive: true });
    const realEaccesSubDir = fs.realpathSync(eaccesSubDir);
    const srcTarget = path.join(eaccesSubDir, 'src');
    const realSrcTarget = path.join(realEaccesSubDir, 'src');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === srcTarget.toLowerCase() ||
          path.resolve(p).toLowerCase() === realSrcTarget.toLowerCase())
      ) {
        const err = new Error('EACCES src inspect');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    });
    const resSubErr = cmdInit(eaccesSubDir, 'sub-err');
    assert.equal(resSubErr.ok, false);
    assert.match(resSubErr.errors[0], /Cannot prepare init src directory/i);

    const manifestTarget = path.join(eaccesSubDir, 'addon-manifest.json');
    const realManifestTarget = path.join(realEaccesSubDir, 'addon-manifest.json');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (
        typeof p === 'string' &&
        (path.resolve(p).toLowerCase() === manifestTarget.toLowerCase() ||
          path.resolve(p).toLowerCase() === realManifestTarget.toLowerCase())
      ) {
        const err = new Error('EACCES manifest inspect');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    });
    const resManErr = cmdInit(eaccesSubDir, 'man-err');
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(resManErr.ok, false);
    assert.match(resManErr.errors[0], /Cannot inspect addon-manifest\.json path/i);

    // (6) Real OS file symlink subtest (explicit skip only on unprivileged Windows EPERM)
    await t.test('real OS file symlink at addon-manifest.json is rejected by cmdInit', (st) => {
      const symDir = path.join(root, 'real-sym-init');
      fs.mkdirSync(symDir, { recursive: true });
      const outsideTarget = path.join(outside, 'pwned-manifest.json');
      try {
        fs.symlinkSync(outsideTarget, path.join(symDir, 'addon-manifest.json'), 'file');
      } catch (err) {
        if (process.platform === 'win32' && err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('File symlink creation requires elevated privilege on Windows (EPERM)');
          return;
        }
        throw err;
      }
      const res = cmdInit(symDir, 'sym-init');
      assert.equal(res.ok, false);
      assert.equal(fs.existsSync(outsideTarget), false);
    });

    // (7) README quickstart commands execute cleanly with real packages/sdk/bin/ag-addon.js
    const readmeEn = fs.readFileSync(path.resolve(__dirname, '..', '..', 'README.md'), 'utf8');
    const readmeKo = fs.readFileSync(path.resolve(__dirname, '..', '..', 'README.ko.md'), 'utf8');
    assert.equal(readmeEn.includes('extenra-addon.js'), false, 'README.md must not reference non-existent extenra-addon.js');
    assert.equal(readmeKo.includes('extenra-addon.js'), false, 'README.ko.md must not reference non-existent extenra-addon.js');
    assert.match(readmeEn, /node \.\/packages\/sdk\/bin\/ag-addon\.js init (?:\.\/)?my-first-addon/);
    assert.match(readmeKo, /node \.\/packages\/sdk\/bin\/ag-addon\.js check \.\/my-first-addon/);

    const cliPath = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'bin', 'ag-addon.js');
    const qsDir = path.join(root, 'my-first-addon');
    const initOut = JSON.parse(execFileSync(process.execPath, [cliPath, 'init', qsDir, 'my-first-addon'], { encoding: 'utf8' }));
    const checkOut = JSON.parse(execFileSync(process.execPath, [cliPath, 'check', qsDir], { encoding: 'utf8' }));
    assert.equal(initOut.ok, true);
    assert.equal(checkOut.ok, true);
  } finally {
    Reflect.set(fs, 'lstatSync', origLstat);
    rmSafe(root);
    rmSafe(outside);
  }
}));

// ============================================================================
// TC-V3103-03: Acorn AST yield/await context sensitivity & ES2019+/ES2022 syntax
// ============================================================================
test('TC-V3103-03: Acorn AST parser tracks inAsync/inGenerator contexts on ES2019+/ES2022 syntax', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0022', () => {
  const runProbe = createV8ProbeRunner();
  const contextVectors = [
    ['non-generator yield var', 'function f(){ let yield = "innerHTML"; el[yield] = x; } f();'],
    ['top-level yield setTimeout', 'const yield = setTimeout; yield("alert(1)", 0);'],
    ['top-level await setTimeout', 'const await = setTimeout; await("alert(1)", 0);'],
    ['top-level await concat', 'const await = "inner"; el[await + "HTML"] = x;'],
    ['top-level await createElement', 'const await = document.createElement; await("script");'],
    ['non-async fn inside async fn', 'async function o(){ function inner(){ const await = setTimeout; await("alert(1)", 0); } inner(); } o();'],
    ['non-gen arrow inside gen fn', 'function* o(){ const f = () => { const yield = setTimeout; yield("alert(1)", 0); }; f(); } o().next();'],
    ['non-async arrow inside async fn', 'async function o(){ const inner = () => { const await = setTimeout; await("alert(1)", 0); }; inner(); } o();'],
    ['non-async method inside async fn', 'async function o(){ const obj = { m(){ const await = setTimeout; await("alert(1)", 0); } }; obj.m(); } o();'],
    ['PropertyDefinition resets async context', 'async function o(){ class C { x = (() => { const await = setTimeout; await("alert(1)", 0); })(); } new C(); } o();'],
  ];
  for (const [label, code] of contextVectors) {
    assert.equal(runProbe(code), true, `V8 runtime must confirm sink reachability for ${label}`);
    assertBothModes(code, false, label);
  }

  const validEs2019Plus = [
    ['U+2028 unescaped in string', 'const s = "hello\u2028world";'],
    ['U+2029 unescaped in string', 'const s = "hello\u2029world";'],
    ['ES2022 string export name', 'const ab = 1; export { ab as "a-b" };'],
    ['Astral unicode identifier & private field', 'const \u{1D49C} = 1; class C { #\u{1D49C} = \u{1D49C}; }'],
    ['Module top-level await without external import', 'const load = async () => 1; export const data = await load();'],
    ['Async generator yield & await', 'async function* ag(xs) { for await (const item of xs) { yield await item; } }'],
    ['Uninitialized class field', 'class C { fieldWithoutInit; }'],
    ['Plain named export without alias', 'const ab = 1; export { ab };'],
  ];
  for (const [label, code] of validEs2019Plus) {
    assertBothModes(code, true, label);
  }

  // Static module import / re-export declarations fail closed as external module sinks
  const blockedModuleImports = [
    ['ES2022 string import name', 'import { "a-b" as ab } from "mod";'],
    ['ES2022 string re-export and namespace', 'export { "a-b" as "c-d" } from "mod"; export * as "e-f" from "mod";'],
    ['Static import with top-level await', 'import { load } from "mod"; const data = await load();'],
  ];
  for (const [label, code] of blockedModuleImports) {
    assertBothModes(code, false, `blocked static module sink: ${label}`);
  }

  const invalidSyntax = [
    ['string import without as', 'import { "a-b" } from "mod";'],
    ['string local export without from', 'export { "a-b" as x };'],
    ['import without from keyword', 'import { x } "mod";'],
    ['import from non-string', 'import x from 123;'],
    ['import.meta in script-only with statement', 'with (o) { import.meta; }'],
    ['await without operand in async fn', 'async function f() { await; }'],
  ];
  for (const [label, code] of invalidSyntax) {
    assertBothModes(code, false, `invalid syntax: ${label}`);
  }
}));

// ============================================================================
// TC-V3103-04: Linear-time regex safety guard prevents ReDoS while preserving safe replace folding
// ============================================================================
test('TC-V3103-04: evalStringReplaceLike blocks non-linear ReDoS patterns rapidly while evaluating safe regexes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0023', () => {
  const unsafeRegexes = [
    ['nested star-plus', '(a+)+$', ''],
    ['nested star-star', '(a*)*$', ''],
    ['overlapping alt repeat', '(a|aa)+$', ''],
    ['char class nested repeat', '([a-z]+)+$', ''],
    ['backreference', '(a)\\1+', ''],
    ['named backreference', '(?<g>a)\\k<g>', ''],
    ['lookahead', '(?=a+)a', ''],
    ['lookbehind', '(?<=a+)b', ''],
    ['adjacent repeating quantifiers', 'a+a+$', ''],
    ['large brace quantifier', 'a{1,50}', ''],
    ['excessive length', 'a'.repeat(65), ''],
    ['invalid flags', 'abc', 'z'],
    ['unclosed group', '(abc', ''],
    ['unmatched close paren', 'abc)', ''],
    ['unclosed char class', '[abc', ''],
    ['trailing backslash', 'abc\\', ''],
    ['nested unbounded brace group', '(a{2,})+', ''],
    ['backreference digit 2', '(a)(b)\\2', ''],
  ];
  for (const [label, pat, flags] of unsafeRegexes) {
    assert.equal(isLinearTimeSafeRegex(pat, flags), false, `isLinearTimeSafeRegex must reject ${label}`);
  }

  const safeRegexes = [
    ['literal', 'xx', ''],
    ['global literal', 'x', 'g'],
    ['char class single quant', '[0-9]+', 'g'],
    ['alternation without outer quant', 'foo|bar', 'gi'],
    ['non-capturing simple group', '(?:abc)+', ''],
    ['anchored simple escape', '^_+$', ''],
    ['escaped char class bracket', '[a\\]b]+', 'g'],
    ['unclosed brace literal', 'a{2', ''],
    ['non-numeric brace literal', 'a{abc}', ''],
    ['exact brace repeat', 'a{2}', ''],
    ['unbounded brace repeat', 'a{2,}', ''],
    ['simple digit escape', '\\d+', ''],
  ];
  for (const [label, pat, flags] of safeRegexes) {
    assert.equal(isLinearTimeSafeRegex(pat, flags), true, `isLinearTimeSafeRegex must allow ${label}`);
  }

  // Real ReDoS safety guard: n=40 must skip unsafe regexes without catastrophic backtracking
  // Non-sink expressions stay ok=true rapidly; computed property sinks fail closed via FOLD_OVERFLOW.
  const benignRedosInputs = [
    'const s = ("a".repeat(40) + "b").replace(/(a+)+$/, "");',
    `const s = "${'a'.repeat(40)}b".replace(/(a+)+$/, "");`,
    `const re = new RegExp("(a+)+$"); const s = "${'a'.repeat(40)}b".replace(re, "");`,
  ];
  for (const code of benignRedosInputs) {
    assertBothModes(code, true, 'Benign non-sink ReDoS input skipped safely without hanging');
  }
  const sinkRedosInputs = [
    'el[("a".repeat(40) + "b").replace(/(a+)+$/, "")] = x;',
    `el["${'a'.repeat(40)}b".replace(/(a+)+$/, "")] = x;`,
    `const re = new RegExp("(a+)+$"); el["${'a'.repeat(40)}b".replace(re, "")] = x;`,
  ];
  for (const code of sinkRedosInputs) {
    assertBothModes(code, false, 'ReDoS input flowing into computed property sink must fail closed without hanging');
  }

  // Safe regexes (direct, branching, variable-bound, new RegExp) still fold and catch sinks
  const safeReplaceSinks = [
    ['branching regex', 'el["ixxnerHTML".replace(cond ? /zz/ : /xx/, "n")] = x;'],
    ['variable regex', 'const re = /xx/; el["ixxnerHTML".replace(re, "n")] = x;'],
    ['new RegExp', 'const re = new RegExp("xx", "g"); el["ixxnerHTML".replaceAll(re, "n")] = x;'],
    ['new RegExp default flags', 'const re = new RegExp("xx"); el["ixxnerHTML".replace(re, "n")] = x;'],
    ['deferred regex variable rebinding', 'let re = /zz/; function run() { el["ixxnerHTML".replace(re, "n")] = x; } re = /xx/; run();'],
  ];
  for (const [label, code] of safeReplaceSinks) {
    assertBothModes(code, false, label);
  }
  // Invalid regex pattern inside new RegExp: benign expression stays ok=true without throwing,
  // while sink-bound expression fails closed; non-global replaceAll throws at runtime and stays safe.
  assertBothModes('const re = new RegExp("["); const s = "safe".replace(re, "");', true, 'invalid new RegExp benign expression handled safely');
  assertBothModes('const re = new RegExp("["); el["safe".replace(re, "")] = x;', false, 'invalid new RegExp in sink key fails closed');
  assertBothModes('el["ixxnerHTML".replaceAll(/xx/, "n")] = x;', true, 'non-global regex replaceAll ignored safely');
}));

// ============================================================================
// TC-V3103-05: Comprehensive parity & V8 reachability for REG/REG/REG/REG/REG/REG
// ============================================================================
test('TC-V3103-05: unified analyzer closes all container, meta-call, deferred, decoder, and descriptor bypasses via unified Acorn AST', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0024', () => {
  const runProbe = createV8ProbeRunner();
  const mustBlockAndReach = [
    // REG: array indexing, member/array writes, in-place mutations, LabeledStatement
    ['array ident index', 'const a = ["innerHTML"]; el[a[0]] = x;'],
    ['array literal index', 'el[["innerHTML"][0]] = x;'],
    ['object prop assignment', 'const o = {}; o.k = "innerHTML"; el[o.k] = x;'],
    ['nested object prop assignment', 'const o = { sub: {} }; o.sub.k = "innerHTML"; el[o.sub.k] = x;'],
    ['array element assignment', 'const a = []; a[0] = "innerHTML"; el[a[0]] = x;'],
    ['array push mutation', 'const a = []; a.push("innerHTML"); el[a[0]] = x;'],
    ['array unshift mutation', 'const a = ["textContent"]; a.unshift("innerHTML"); el[a[0]] = x;'],
    ['array splice mutation', 'const a = ["textContent"]; a.splice(0, 1, "innerHTML"); el[a[0]] = x;'],
    ['array fill mutation', 'const a = ["textContent"]; a.fill("innerHTML"); el[a[0]] = x;'],
    ['Object.assign in-place mutation', 'const o = {}; Object.assign(o, { k: "innerHTML" }); el[o.k] = x;'],
    ['LabeledStatement early break preserves sink', 'let k = "innerHTML"; done: { if (cond) break done; k = "textContent"; } el[k] = x;'],

    // REG & REG: Reflect.apply, stored bind+call/apply, String.fromCharCode coercion, String.raw, propagateCallArgs, tagged templates
    ['Reflect.apply.bind setTimeout', 'Reflect.apply.bind(Reflect)(setTimeout, window, ["alert(1)", 0]);'],
    ['Reflect.apply.apply eval', 'Reflect.apply.apply(Reflect, [eval, null, ["1"]]);'],
    ['nested Reflect.apply eval', 'Reflect.apply(Reflect.apply, Reflect, [eval, null, ["1"]]);'],
    ['stored Reflect.set.bind + call', 'const rs = Reflect.set.bind(Reflect); rs.call(null, el, "innerHTML", x);'],
    ['stored Reflect.set.bind + apply', 'const rs = Reflect.set.bind(Reflect); rs.apply(null, [el, "innerHTML", x]);'],
    ['stored fromCharCode.bind + call', 'const f = String.fromCharCode.bind(null, 101, 118); globalThis[f.call(null, 97, 108)]("1");'],
    ['stored fromCodePoint.bind + apply', 'const f = String.fromCodePoint.bind(null, 101, 118); globalThis[f.apply(null, [97, 108])]("1");'],
    ['fromCharCode string numeric coercion', 'globalThis[String.fromCharCode("101", "118", "97", "108")]("1");'],
    ['String.raw call form array', 'el[String.raw({ raw: ["in", "HTML"] }, "ner")] = x;'],
    ['String.raw call form string', 'el[String.raw({ raw: "iTML" }, "nnerH")] = x;'],
    ['propagateCallArgs spread', 'function go(R) { R.set(el, "innerHTML", x); } go(...[Reflect]);'],
    ['propagateCallArgs .call', 'function go(R) { R.set(el, "innerHTML", x); } go.call(null, Reflect);'],
    ['propagateCallArgs .apply', 'function go(R) { R.set(el, "innerHTML", x); } go.apply(null, [Reflect]);'],
    ['propagateCallArgs object method', 'const obj = { run(R) { R.set(el, "innerHTML", x); } }; obj.run(Reflect);'],
    ['propagateCallArgs bound user fn', 'function go(R) { R.set(el, "innerHTML", x); } const g = go.bind(null, Reflect); g();'],
    ['Reflect.apply string evaluator', 'el[Reflect.apply(atob, window, ["aW5uZXJIVE1M"])] = x;'],
    ['Function.prototype.call alias', 'const c = Function.prototype.call; c.call(setTimeout, window, "alert(1)", 0);'],
    ['Function.prototype.apply alias', 'const a = Function.prototype.apply; a.call(eval, null, ["1"]);'],
    ['aliased setTimeout tagged template', 'const st = setTimeout; st`alert(1)`;'],
    ['bound setTimeout tagged template', 'setTimeout.bind(window)`alert(1)`;'],
    ['stored setTimeout.bind + call', 'const b = setTimeout.bind(window); b.call(null, "alert(1)", 0);'],

    // REG: recursive isRecSubset on deferred fn / class field object & array rebinding
    ['deferred fn obj rebind', 'let cfg = { k: "textContent" }; function run() { const { k } = cfg; el[k] = x; } cfg = { k: "innerHTML" }; run();'],
    ['deferred class field obj rebind', 'let cfg = { k: "textContent" }; class C { f = (el[cfg.k] = x); } cfg = { k: "innerHTML" }; new C();'],
    ['deferred fn arr rebind', 'let arr = ["textContent"]; function run() { el[arr[0]] = x; } arr = ["innerHTML"]; run();'],

    // REG: branching array/split, ES2023 methods, coercions, decoders, frames/top/parent, prototype.call/bind
    ['branch array join', 'el[(false ? ["textContent"] : ["innerHTML"]).join("")] = x;'],
    ['branch string split', 'el[(false ? "textContent" : "LMTHrenni").split("").reverse().join("")] = x;'],
    ['Array.toReversed', 'el[["HTML", "inner"].toReversed().join("")] = x;'],
    ['Array.toSpliced', 'el[["textContent"].toSpliced(0, 1, "innerHTML")[0]] = x;'],
    ['Array.with', 'el[["textContent"].with(0, "innerHTML")[0]] = x;'],
    ['Array.at', 'el[["textContent", "innerHTML"].at(-1)] = x;'],
    ['Array.pop', 'el[["textContent", "innerHTML"].pop()] = x;'],
    ['Array.shift', 'el[["innerHTML", "textContent"].shift()] = x;'],
    ['Array.toString', 'el[["innerHTML"].toString()] = x;'],
    ['Array coercion +', 'el["" + ["innerHTML"]] = x;'],
    ['String(str)', 'el[String("innerHTML")] = x;'],
    ['String(arr)', 'el[String(["innerHTML"])] = x;'],
    ['str.toString/valueOf/normalize', 'el["innerHTML".toString().valueOf().normalize("NFC")] = x;'],
    ['frames.atob', 'el[frames.atob("aW5uZXJIVE1M")] = x;'],
    ['top.atob', 'el[top.atob("aW5uZXJIVE1M")] = x;'],
    ['parent.atob', 'el[parent.atob("aW5uZXJIVE1M")] = x;'],
    ['atob.bind + call', 'const a = atob.bind(window); el[a.call(null, "aW5uZXJIVE1M")] = x;'],
    ['decodeURIComponent', 'el[decodeURIComponent("inner%48TML")] = x;'],
    ['decodeURI', 'el[decodeURI("inner%48TML")] = x;'],
    ['unescape', 'el[unescape("inner%48%54%u004d%4c")] = x;'],
    ['JSON.parse string', 'el[JSON.parse("\\"innerHTML\\"")] = x;'],
    ['JSON.parse object', 'const o = JSON.parse("{\\"k\\":\\"innerHTML\\"}"); el[o.k] = x;'],
    ['JSON.parse array', 'el[JSON.parse("[\\"innerHTML\\"]")[0]] = x;'],
    ['String.prototype.concat.call', 'el[String.prototype.concat.call("in", "ner", "HTML")] = x;'],
    ['Array.prototype.join.call', 'el[Array.prototype.join.call(["in", "ner", "HTML"], "")] = x;'],
    ['String.prototype.concat.bind', 'const c = String.prototype.concat.bind("in"); el[c("ner", "HTML")] = x;'],
    ['Array.prototype.join.bind', 'const j = Array.prototype.join.bind(["in", "ner", "HTML"]); el[j("")] = x;'],
    ['Array.prototype.reverse.call', 'el[Array.prototype.reverse.call(["HTML", "inner"]).join("")] = x;'],

    // REG: branching getOwnPropertyDescriptors, >24 key spread, Object.fromEntries, HTMLDocument/window.Document, bound+call DOM/descriptor
    ['25-key spread Object.assign', (() => {
      const keys = Array.from({ length: 25 }, (_, i) => `k${i}: ${i}`).join(', ');
      return `const s = { ${keys}, innerHTML: x }; const s2 = { ...s }; Object.assign(el, s2);`;
    })()],
    ['Object.fromEntries assign', 'Object.assign(el, Object.fromEntries([["innerHTML", x]]));'],
    ['HTMLDocument.prototype.write', 'HTMLDocument.prototype.write.call(document, "x");'],
    ['window.Document.prototype.write', 'window.Document.prototype.write.call(document, "x");'],
    ['createElement bound + call', 'const ce = document.createElement.bind(document); ce.call(null, "script");'],
    ['setAttribute bound + apply', 'const sa = el.setAttribute.bind(el); sa.apply(null, ["onclick", "1"]);'],
    ['createElement tagged template alias', 'const ce = document.createElement; ce`script`;'],
    ['createElement bound tagged template', 'const ce = document.createElement.bind(document); ce`script`;'],
    ['member += compound string assignment', 'const o = { k: "in" }; o.k += "nerHTML"; el[o.k] = x;'],
    ['array pop returns special fn', 'const fn = [setTimeout].pop(); fn("alert(1)", 0);'],
    ['array shift returns special fn', 'const fn = [document.createElement].shift(); fn("script");'],
    ['array at returns Reflect', 'const R = [Reflect].at(0); R.set(el, "innerHTML", x);'],
    ['branching array assigned to ident', 'const a = !cond ? ["textContent"] : ["innerHTML"]; el[a[0]] = x;'],
    ['branching array spread into setTimeout', 'const args = cond ? ["alert(1)", 0] : [() => {}, 0]; setTimeout(...args);'],
    ['string character indexing', 'const s = "innerHTML"; el[s[0]+s[1]+s[2]+s[3]+s[4]+s[5]+s[6]+s[7]+s[8]] = x;'],
    ['Reflect.apply bound decoder', 'const dec = atob.bind(window, "aW5uZXJIVE1M"); el[Reflect.apply(dec, null, [])] = x;'],
    ['Function.prototype.call alias on bound timer', 'const b = setTimeout.bind(window); const c = Function.prototype.call; c.call(b, null, "alert(1)", 0);'],
    ['Reflect.apply Function.prototype.call on bound timer', 'const b = setTimeout.bind(window); Reflect.apply(Function.prototype.call, b, [null, "alert(1)", 0]);'],
    ['bound Object.fromEntries assign', 'const fe = Object.fromEntries.bind(Object, [["innerHTML", x]]); Object.assign(el, fe());'],
    ['Object.assign return value prop lookup', 'const o = Object.assign({}, { k: "innerHTML" }); el[o.k] = x;'],
    ['object bag Document.prototype.write', 'const bag = { D: Document }; bag.D.prototype.write.call(document, "x");'],
    // Namespace destructuring & window-prefixed builtins
    ['destructured String.prototype.concat', 'const { prototype: sp } = String; const { concat } = sp; el[concat.call("in", "nerHTML")] = x;'],
    ['destructured Array.prototype.join', 'const { prototype: ap } = Array; const { join } = ap; el[join.call(["in", "nerHTML"], "")] = x;'],
    ['destructured JSON.parse', 'const { parse } = JSON; el[parse("\\"innerHTML\\"")] = x;'],
    ['destructured Document.prototype.write', 'const { prototype: dp } = Document; dp.write.call(document, "x");'],
    ['destructured window.atob', 'const { atob: dec } = window; el[dec("aW5uZXJIVE1M")] = x;'],
    ['destructured window Array/JSON/Document', 'const { Array: A, JSON: J, Document: D } = window; el[A.prototype.join.call([J.parse("\\"in\\""), "nerHTML"], "")] = x;'],
    ['window.Array.prototype.join.call', 'el[window.Array.prototype.join.call(["in", "nerHTML"], "")] = x;'],
    ['window.JSON.parse', 'el[window.JSON.parse("\\"innerHTML\\"")] = x;'],
    ['window.Object.assign', 'window.Object.assign(el, { innerHTML: x });'],
    ['window.Function constructor', 'window.Function("return 1")();'],
    ['window.window.eval', 'window.window.eval("1");'],
    // Deferred boundCall / fnNode / double-bind / >16-hop fn param rotation widening
    ['deferred boundCall rebinding', 'const safe = () => {}; let f = safe.bind(null); function run() { f("alert(1)", 0); } f = setTimeout.bind(window); run();'],
    ['deferred fnNode rebinding', 'let g = () => {}; function run() { g(Reflect); } g = (R) => R.set(el, "innerHTML", x); run();'],
    ['conditional fn expression call', 'const fn = cond ? ((R) => R.set(el, "innerHTML", x)) : (() => {}); fn(Reflect);'],
    ['double-bound user fn with call', 'function go(R) { R.set(el, "innerHTML", x); } const g1 = go.bind(null); const g2 = g1.bind(null, Reflect); g2.call(null);'],
    ['unconverged 18-hop fn param shift', 'let n = 18; function rot(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13,a14,a15,a16,a17) { el[a17] = x; if (n-- > 0) rot(a17,a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13,a14,a15,a16); } rot("innerHTML","a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q");'],
    // Additional string/array/object coercion & proto boundaries
    ['nested array string coercion', 'const a = [["innerHTML"]]; el["" + a] = x;'],
    ['normalize default NFC', 'el["innerHTML".normalize()] = x;'],
    ['String.prototype.slice.call', 'el[String.prototype.slice.call("xinnerHTML", 1)] = x;'],
    ['str.slice default bounds', 'el["innerHTML".slice()] = x;'],
    ['Array.prototype.flat.call', 'el[Array.prototype.flat.call([["in"], ["nerHTML"]]).join("")] = x;'],
    ['Array.prototype.slice.call with end', 'el[Array.prototype.slice.call(["a", "innerHTML", "b"], 1, 2).join("")] = x;'],
    ['Array.toSpliced default args', 'el[["innerHTML"].toSpliced()[0]] = x;'],
    ['Array.with negative index', 'el[["textContent"].with(-1, "innerHTML")[0]] = x;'],
    ['str.split default no-arg', 'el["innerHTML".split()[0]] = x;'],
    ['Array.join default sep', 'el[["innerHTML"].join()] = x;'],
    ['array string numeric index', 'const a = ["innerHTML"]; el[a["0"]] = x;'],
    ['Reflect.apply bound decoder with forwarded args', 'const dec = atob.bind(window); el[Reflect.apply(dec, null, ["aW5uZXJIVE1M"])] = x;'],
    ['interpolated setTimeout tagged template', 'setTimeout`alert(${1})`;'],
    ['string spread into array', 'el[[..."innerHTML"].join("")] = x;'],
    ['Object.fromEntries 1-elem pair', 'Object.assign(el, Object.fromEntries([["innerHTML"]]));'],
    ['in-place array reverse mutation', 'const a = ["HTML", "inner"]; a.reverse(); el[a.join("")] = x;'],
    ['JSON.parse numeric index into array', 'const idx = JSON.parse("0"); el[["innerHTML"][idx]] = x;'],
  ];

  for (const [label, code] of mustBlockAndReach) {
    assert.equal(runProbe(code), true, `V8 runtime must confirm sink reachability for ${label}`);
    assertBothModes(code, false, label);
  }

  // Non-V8-throw descriptor checks (still must block via unified Acorn AST)
  const mustBlockStatic = [
    ['getOwnPropertyDescriptors ternary', 'Object.getOwnPropertyDescriptors(false ? { a: 1 } : Element.prototype);'],
    ['getOwnPropertyDescriptors logical', 'Object.getOwnPropertyDescriptors({ safe: 1 } && Element.prototype);'],
    ['getOwnPropertyDescriptors spread object', 'Object.getOwnPropertyDescriptors({ ...Element.prototype });'],
    ['getOwnPropertyDescriptors dangerous literal key', 'Object.getOwnPropertyDescriptors({ innerHTML: 1 });'],
    ['defineProperty bound + call', 'const dp = Object.defineProperty.bind(Object); dp.call(null, el, "innerHTML", d);'],
    ['getOwnPropertyDescriptor bound + apply', 'const gd = Object.getOwnPropertyDescriptor.bind(Object); gd.apply(null, [Element.prototype, "innerHTML"]);'],
    ['Object.create dangerous descriptors', 'Object.create(null, { innerHTML: { value: x } });'],
    ['Reflect.construct.bind Function', 'Reflect.construct.bind(Reflect)(Function, ["return 1"]);'],
    ['Object.fromEntries.call assign', 'Object.assign(el, Object.fromEntries.call(Object, [["innerHTML", x]]));'],
    ['String.prototype.split.call reverse', 'el[String.prototype.split.call("LMTHrenni", "").reverse().join("")] = x;'],
    ['Array.prototype.slice.call', 'el[Array.prototype.slice.call(["x", "innerHTML"], 1).join("")] = x;'],
  ];
  for (const [label, code] of mustBlockStatic) {
    assertBothModes(code, false, label);
  }

  // Benign controls must produce zero false positives via unified Acorn AST
  const benignControls = [
    'const o = Object.create(null); Object.assign(o, { label: "ok", onClick: fn });',
    'const d = JSON.parse("{\\"safe\\":\\"textContent\\"}"); el[d.safe] = x;',
    'el[decodeURIComponent("text%43ontent")] = x;',
    'el[["text", "Content"].toReversed().toReversed().join("")] = x;',
    'const s = String("textContent").toString().valueOf().normalize("NFC"); el[s] = x;',
    'Object.getOwnPropertyDescriptors({ safeKey: 1, otherKey: 2 });',
    'const o = Object.fromEntries([["safeKey", 1]]); Object.assign({}, o);',
    'const emptyFe = Object.fromEntries([]); const badPairFe = Object.fromEntries([[]]); Object.assign({}, emptyFe, badPairFe);',
    'const emptyRe = new RegExp(); el["textContent".replace(emptyRe, "")] = x;',
    'const arr = ["textContent"]; arr.unknownMutator("innerHTML"); el[arr[0]] = x;',
    'const badDec = [atob("!!!"), decodeURIComponent("%E0%A4%A"), decodeURI("%E0%A4%A"), JSON.parse("{bad")];',
    'const outOfRange = ["textContent"].with(99, "innerHTML"); el[outOfRange[0]] = x;',
    'const s = "textContent".normalize("INVALID_FORM"); el[s] = x;',
  ];
  for (const code of benignControls) {
    assertBothModes(code, true, `benign control: ${code.slice(0, 50)}`);
  }
}));
