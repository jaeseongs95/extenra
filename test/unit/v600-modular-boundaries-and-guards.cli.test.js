'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  acorn,
  snapshotRendererBundleInMemory,
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
  agAddonCli,
  createTestHost,
  makeTempDir,
  createV4Manifest,
} = require('./v600-modular-boundaries-and-guards.helpers');
veridgerKind('CLI');

test('TC-V600-13: esm-cjs-transpiler, ag-addon CLI options, and test-host mountPlugin/mountPluginDir enforce modular v4 boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0052', async () => {
  const tmpDir = makeTempDir('extenra-v6-sdk-');
  try {
    // 1. ESM transpiler edge cases: export default expression, export default named class/fn, export { a as b }, mutable/mutated export rejections
    const emptyFiles = new Map();
    const exprDef = transpileSingleEsmModule('export default ({ ok: true });', 'a.mjs', emptyFiles, acorn);
    assert.match(exprDef.cjsSource, /exports\.default = \(\{ ok: true \}\);/);

    const namedDef = transpileSingleEsmModule('export default function activate() { return 1; }', 'b.mjs', emptyFiles, acorn);
    assert.match(namedDef.cjsSource, /exports\.default = activate;/);

    const namedList = transpileSingleEsmModule('const alpha = 1;\nexport { alpha as beta };', 'c.mjs', emptyFiles, acorn);
    assert.match(namedList.cjsSource, /exports\.beta = alpha;/);

    assert.throws(
      () => transpileSingleEsmModule('let x = 1; export { x };', 'mut.mjs', emptyFiles, acorn),
      /mutable-or-undeclared-export/
    );
    assert.throws(
      () => transpileSingleEsmModule('function fn() {} fn = 2; export { fn };', 'mut2.mjs', emptyFiles, acorn),
      /mutated-export-binding/
    );

    const cycEsmDir = path.join(tmpDir, 'cyc-esm');
    const cycOutDir = path.join(tmpDir, 'cyc-out');
    fs.mkdirSync(cycEsmDir, { recursive: true });
    fs.writeFileSync(path.join(cycEsmDir, 'a.mjs'), 'import { b } from "./b.mjs"; export const a = b;', 'utf8');
    fs.writeFileSync(path.join(cycEsmDir, 'b.mjs'), 'import { a } from "./a.mjs"; export const b = a;', 'utf8');
    assert.throws(() => transpileEsmTreeToCjsDir(cycEsmDir, cycOutDir, { acorn }), /cyclic-dependency/);

    // 2. ag-addon CLI option validation & --from-esm + mainHookScript packaging
    const projDir = path.join(tmpDir, 'esm-proj');
    fs.mkdirSync(path.join(projDir, 'esm'), { recursive: true });
    fs.mkdirSync(path.join(projDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(projDir, 'esm', 'helper.mjs'), 'export const LABEL = "from-esm";\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'esm', 'index.mjs'),
      'import { LABEL } from "./helper.mjs";\nexport default function setup(ctx) { ctx.events.emit("esm:ready", { label: LABEL }); }\n',
      'utf8'
    );
    fs.writeFileSync(path.join(projDir, 'main', 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(projDir, 'addon-manifest.json'),
      JSON.stringify(
        createV4Manifest({
          pluginId: 'com.example.esmproj',
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          entry: {
            rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
            mainHookScript: 'main/hook.js',
          },
        }),
        null,
        2
      ),
      'utf8'
    );

    // Disallowed --from-esm on check, duplicate --from-esm, overlapping --from-esm=dist or --from-esm=src, double-dash positional
    assert.equal(agAddonCli.runSdkCli(['check', '--from-esm', 'esm', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm', 'esm', '--from-esm', 'esm', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm', 'src', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm=dist', projDir]).ok, false);
    assert.equal(agAddonCli.runSdkCli(['init', '--manifest', 'addon-manifest.json', path.join(tmpDir, 'x')]).ok, false);

    const esmPackRes = agAddonCli.runSdkCli(['pack', '--from-esm', 'esm', '--', projDir]);
    assert.equal(esmPackRes.ok, true, `Expected --from-esm pack ok: ${JSON.stringify(esmPackRes.errors)}`);
    assert.ok(esmPackRes.rendererBundleSha256);
    assert.ok(esmPackRes.mainHookBundleSha256);
    assert.equal(fs.existsSync(path.join(projDir, 'dist', 'SHA256SUMS.txt')), true);

    // 3. test-host mountPlugin (factory map & {modules, entryKey}, desktop + remote-web) rejects raw JS string source
    const desktopHost = createTestHost({ surface: 'desktop' });
    await assert.rejects(
      () =>
        desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.rawstr' }), {
          'index.js': 'module.exports = () => {};',
        }),
      /ERR_DYNAMIC_SOURCE_EXECUTION_FORBIDDEN/
    );
    const mountedObj = await desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.obj' }), {
      'helper.js': (_mod, exports) => {
        exports.msg = 'hello-obj';
      },
      'index.js': (mod, _exports, req) => {
        const h = req('./helper');
        mod.exports = (ctx) => {
          ctx.events.emit('obj:ready', { msg: h.msg });
        };
      },
    });
    assert.equal(mountedObj.ok, true);

    const remoteHost = createTestHost({ surface: 'remote-web' });
    const mountedRemote = await remoteHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.remobj' }), {
      entryKey: 'main.js',
      modules: {
        'main.js': (mod) => {
          mod.exports = (ctx) => {
            ctx.events.emit('rem:ready', { ok: true });
          };
        },
      },
    });
    assert.equal(mountedRemote.ok, true);

    // Execution throw propagates cleanly
    await assert.rejects(
      () =>
        desktopHost.mountPlugin(createV4Manifest({ pluginId: 'com.example.boom' }), {
          'index.js': (mod) => {
            mod.exports = () => {
              throw new Error('mount-boom');
            };
          },
        }),
      /mount-boom/
    );

    // mountPluginDir: explicit manifest path, missing manifest, ambiguous manifest, invalid manifest
    const packedDist = path.join(projDir, 'dist');
    const dirMounted = await desktopHost.mountPluginDir(packedDist, { manifest: 'addon-manifest.json' });
    assert.equal(dirMounted.ok, true);
    assert.equal(dirMounted.rendererBundleSha256, esmPackRes.rendererBundleSha256);

    const emptyDir = path.join(tmpDir, 'empty-dir');
    fs.mkdirSync(emptyDir, { recursive: true });
    await assert.rejects(() => desktopHost.mountPluginDir(emptyDir), /ERR_MANIFEST_FILE_NOT_FOUND/);

    const ambigDir = path.join(tmpDir, 'ambig-dir');
    fs.mkdirSync(ambigDir, { recursive: true });
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.json'), JSON.stringify(createV4Manifest()), 'utf8');
    fs.writeFileSync(path.join(ambigDir, 'addon-manifest.v4.json'), JSON.stringify(createV4Manifest()), 'utf8');
    await assert.rejects(() => desktopHost.mountPluginDir(ambigDir), /ERR_AMBIGUOUS_MANIFEST/);

    const badManDir = path.join(tmpDir, 'bad-man-dir');
    fs.mkdirSync(badManDir, { recursive: true });
    fs.writeFileSync(path.join(badManDir, 'addon-manifest.json'), JSON.stringify({ schemaVersion: 3 }), 'utf8');
    await assert.rejects(() => desktopHost.mountPluginDir(badManDir), /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V600-28: ag-addon CLI option parser edges and trust-verifier readVerifiedRendererBundle failure boundaries fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0053', () => {
  const { readVerifiedRendererBundle } = require('../../src/runtime/main/trust-verifier');
  const tmpDir = makeTempDir('extenra-v6-tv-');
  try {
    // 1. ag-addon CLI option parser error paths (missing option values, duplicates, option-like dir arg, unknown cmd)
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest', '-bad']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['check', '--manifest', 'a.json', '--manifest', 'b.json']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '--from-esm=-bad']).ok, false);
    assert.equal(agAddonCli.runSdkCli(['build', '-not-a-flag']).ok, false);

    // 2. trust-verifier readVerifiedRendererBundle: missing approval, SHA mismatch, missing bundle root, and valid match
    const plugDir = path.join(tmpDir, 'trusted-plug');
    fs.mkdirSync(path.join(plugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'src', 'index.js'), 'module.exports = () => {};\n', 'utf8');
    const manifest = createV4Manifest({
      pluginId: 'com.ex.trustedv4',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
    });
    const snap = snapshotRendererBundleInMemory(plugDir, manifest.entry.rendererBundle);

    const unapprovedRes = readVerifiedRendererBundle(plugDir, manifest, { schemaVersion: 2, approved: {} }, { strictTrustPolicy: true });
    assert.equal(unapprovedRes.ok, false);

    const badShaRes = readVerifiedRendererBundle(
      plugDir,
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: '0'.repeat(64) },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(badShaRes.ok, false);

    const validRes = readVerifiedRendererBundle(
      plugDir,
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: snap.bundleSha256 },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(validRes.ok, true);
    assert.equal(validRes.bundleSha256, snap.bundleSha256);

    const missingDirRes = readVerifiedRendererBundle(
      path.join(tmpDir, 'absent-plug'),
      manifest,
      {
        schemaVersion: 2,
        approved: {
          'com.ex.trustedv4': { rendererBundleSha256: snap.bundleSha256 },
        },
      },
      { strictTrustPolicy: true }
    );
    assert.equal(missingDirRes.ok, false);

    // 3. ag-addon --from-esm rejects hardlinked source file inside esm/
    const hlEsmProj = path.join(tmpDir, 'hl-esm-proj');
    fs.mkdirSync(path.join(hlEsmProj, 'esm'), { recursive: true });
    const esmIdx = path.join(hlEsmProj, 'esm', 'index.mjs');
    fs.writeFileSync(esmIdx, 'export default function() {}\n', 'utf8');
    const hlOutside = path.join(tmpDir, 'hl-outside.mjs');
    fs.linkSync(esmIdx, hlOutside);
    fs.writeFileSync(path.join(hlEsmProj, 'addon-manifest.json'), JSON.stringify(createV4Manifest(), null, 2), 'utf8');
    const hlEsmRes = agAddonCli.cmdBuildOrPack(hlEsmProj, 'build', { fromEsm: 'esm' });
    fs.unlinkSync(hlOutside);
    assert.equal(hlEsmRes.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
