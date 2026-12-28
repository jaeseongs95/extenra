'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const acorn = require('../../packages/sdk/dist/acorn.cjs');
const emitter = require('../../src/runtime/shared/plugin-module-emitter');
const { createTestHost, TEST_HOST_SURFACE } = require('../../packages/sdk/src/test-host');
const { transpileSingleEsmModule } = require('../../packages/sdk/src/esm-cjs-transpiler');
const { resolveContainedRelativePath } = require('../../packages/sdk/bin/ag-addon');
const buildRemote = require('../../scripts/build-remote');
const browserSdk = require('../../packages/sdk/src/browser');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function writeFiles(rootDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createValidManifest(pluginId = 'com.example.v605') {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId,
    displayName: pluginId,
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    isolation: {
      noTranslate: true,
      i18nSelfManaged: false,
    },
  };
}

function listTestHostTempDirs() {
  return new Set(
    fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('extenra-test-host-'))
  );
}

test('plugin-module-emitter removes node:vm and validates strict-mode FunctionBody via Acorn', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0504', () => {
  const emitterPath = path.join(REPO_ROOT, 'src', 'runtime', 'shared', 'plugin-module-emitter.js');
  const emitterSrc = fs.readFileSync(emitterPath, 'utf8');
  assert.equal(/node:vm/.test(emitterSrc), false, 'plugin-module-emitter must not import node:vm');
  assert.equal(/compileFunction/.test(emitterSrc), false, 'plugin-module-emitter must not call compileFunction');

  // Valid desktop and remote CJS module bodies (including early return and trailing line comment)
  assert.doesNotThrow(() =>
    emitter.validateModuleFunctionBodySyntax(
      'if (!exports) return;\nexports.ok = 1;\n// trailing comment',
      emitter.DESKTOP_WRAPPER_PARAMS,
      'ok.js'
    )
  );
  assert.doesNotThrow(() =>
    emitter.validateModuleFunctionBodySyntax(
      'module.exports = function setup() { return 42; };',
      emitter.REMOTE_WRAPPER_PARAMS,
      'remote.js'
    )
  );

  // Syntax errors, wrapper/return breakouts, strict-mode violations
  const badBodies = [
    'const = ;',
    '}); (function(){',
    '}); globalThis.pwned = 1; //',
    '}); return 1; ({',
    '/* unclosed block comment',
    'with ({}) {}',
    'var eval = 1;',
    'var arguments = 1;',
    'const n = 010;',
    'delete undeclaredVar;',
    'await Promise.resolve(1);',
    'import x from "./x.js";',
    'export const x = 1;',
  ];
  for (const body of badBodies) {
    assert.throws(
      () => emitter.validateModuleFunctionBodySyntax(body, emitter.DESKTOP_WRAPPER_PARAMS, 'bad.js'),
      /ERR_BUNDLE_SYNTAX_INVALID/,
      `Expected rejection for module body: ${body}`
    );
  }

  // Wrapper parameter validation: duplicate, strict-mode reserved, injection
  for (const badParams of [
    ['a', 'a'],
    ['arguments'],
    ['eval'],
    ['a) {}; (function(b'],
  ]) {
    assert.throws(
      () => emitter.validateModuleFunctionBodySyntax('exports.x = 1;', badParams, 'params.js'),
      /ERR_BUNDLE_SYNTAX_INVALID/,
      `Expected rejection for wrapperParams: ${JSON.stringify(badParams)}`
    );
  }

  // Custom parseFn injection is honored and AST shape is strictly enforced
  let calls = 0;
  assert.doesNotThrow(() =>
    emitter.validateModuleFunctionBodySyntax(
      'exports.ok = true;',
      emitter.DESKTOP_WRAPPER_PARAMS,
      'custom.js',
      (src, opts) => {
        calls += 1;
        return acorn.parse(src, opts);
      }
    )
  );
  assert.equal(calls, 1);

  assert.throws(
    () =>
      emitter.validateModuleFunctionBodySyntax(
        'exports.ok = true;',
        emitter.DESKTOP_WRAPPER_PARAMS,
        'spoof.js',
        () => ({ type: 'Program', body: [] })
      ),
    /unexpected-wrapper-ast/
  );

  // emitRegisterModulesFunctionSource still succeeds end-to-end with Acorn
  const emitted = emitter.emitRegisterModulesFunctionSource(
    { files: new Map([['index.js', { buf: Buffer.from('exports.v = 1;\n', 'utf8') }]]) },
    { surface: emitter.EMITTER_SURFACES.DESKTOP }
  );
  assert.match(emitted, /^function\(__defineJs, __defineJson\)/);
}));

test('test-host removes node:vm, mounts desktop/remote-web plugins, and leaves zero temp dirs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0505', async () => {
  const testHostPath = path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'test-host.js');
  const testHostSrc = fs.readFileSync(testHostPath, 'utf8');
  assert.equal(/node:vm/.test(testHostSrc), false, 'test-host must not import node:vm');
  assert.equal(/compileFunction/.test(testHostSrc), false, 'test-host must not call compileFunction');

  const tmpDir = makeTempDir('extenra-v605-testhost-');
  const beforeTmpDirs = listTestHostTempDirs();
  try {
    const pluginDir = path.join(tmpDir, 'valid-plugin');
    writeFiles(pluginDir, {
      'addon-manifest.json': JSON.stringify(createValidManifest('com.example.v605valid'), null, 2),
      'src/label.js': "module.exports = (surface) => 'V605:' + surface;\n",
      'src/index.js': [
        "'use strict';",
        "const fmt = require('./label.js');",
        'module.exports = function setup(ctx) {',
        "  ctx.ui.registerStatusItem({ id: 'v605', label: fmt(ctx.env.surface) });",
        '};',
        '',
      ].join('\n'),
    });

    for (const surface of [TEST_HOST_SURFACE.DESKTOP, TEST_HOST_SURFACE.REMOTE_WEB]) {
      const host = createTestHost({ surface });
      const mounted = await host.mountPluginDir(pluginDir);
      assert.equal(mounted.ok, true);
      assert.equal(mounted.pluginId, 'com.example.v605valid');
      const items = host.getStatusItems();
      assert.equal(items.length, 1);
      assert.equal(items[0].label, `V605:${surface}`);
      host.disposePlugin('com.example.v605valid');
    }

    // Raw JS string bundle must be rejected; factory map throw still leaves zero temp dirs
    const boomHost = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });
    await assert.rejects(
      () =>
        boomHost.mountPlugin(createValidManifest('com.example.v605raw'), {
          'index.js': "module.exports = () => { throw new Error('v605-raw'); };\n",
        }),
      /ERR_DYNAMIC_SOURCE_EXECUTION_FORBIDDEN/
    );
    await assert.rejects(
      () =>
        boomHost.mountPlugin(createValidManifest('com.example.v605boom'), {
          'index.js': (mod) => {
            mod.exports = () => {
              throw new Error('v605-boom');
            };
          },
        }),
      /v605-boom/
    );

    const afterTmpDirs = listTestHostTempDirs();
    const leaked = [...afterTmpDirs].filter((name) => !beforeTmpDirs.has(name));
    assert.deepEqual(leaked, [], `Leaked temp directories: ${leaked.join(', ')}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('test-host mountPluginDir blocks traversal, UNC, reserved names, junctions, hardlinks, and oversized manifests', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0506', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0628'], async (t) => {
  const tmpDir = makeTempDir('extenra-v605-manifest-');
  try {
    const pluginDir = path.join(tmpDir, 'plugin');
    const outsideManifest = path.join(tmpDir, 'outside.json');
    const outsideDir = path.join(tmpDir, 'outside-dir');
    writeFiles(pluginDir, {
      'src/index.js': 'module.exports = () => {};\n',
    });
    fs.writeFileSync(outsideManifest, JSON.stringify(createValidManifest('com.example.outside')), 'utf8');
    writeFiles(outsideDir, {
      'addon-manifest.json': JSON.stringify(createValidManifest('com.example.junc')),
      'src/index.js': 'module.exports = () => {};\n',
    });

    const host = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });

    // Unsafe explicit manifest paths
    for (const badManifest of [
      '../outside.json',
      '\\/host/share/addon-manifest.json',
      '/\\host/share/addon-manifest.json',
      '\\\\host\\share\\addon-manifest.json',
      '//host/share/addon-manifest.json',
      'CON.json',
      'nul.json',
      'sub/LPT1.json',
      'manifest.txt',
      '',
    ]) {
      await assert.rejects(
        () => host.mountPluginDir(pluginDir, { manifest: badManifest }),
        /ERR_INVALID_MANIFEST_PATH/,
        `Expected rejection for explicit manifest: ${JSON.stringify(badManifest)}`
      );
    }

    // Unsafe pluginDir itself
    await assert.rejects(
      () => host.mountPluginDir('\\/host/share/plugin'),
      /ERR_INVALID_MANIFEST_PATH/
    );
    await assert.rejects(
      () => host.mountPluginDir(path.join(tmpDir, 'CON')),
      /ERR_INVALID_MANIFEST_PATH/
    );

    // NTFS junction (unprivileged on Windows) / directory symlink escape in explicit manifest path
    const juncPath = path.join(pluginDir, 'junc-dir');
    fs.symlinkSync(outsideDir, juncPath, 'junction');
    try {
      await assert.rejects(
        () => host.mountPluginDir(pluginDir, { manifest: 'junc-dir/addon-manifest.json' }),
        /ERR_INVALID_MANIFEST_PATH/
      );
    } finally {
      fs.rmSync(juncPath, { recursive: true, force: true });
    }

    // Hardlink manifest (both explicit and auto-detected)
    const hardlinkManifest = path.join(pluginDir, 'addon-manifest.json');
    const hardlinkTwin = path.join(tmpDir, 'twin-manifest.json');
    fs.writeFileSync(hardlinkManifest, JSON.stringify(createValidManifest('com.example.hl')), 'utf8');
    fs.linkSync(hardlinkManifest, hardlinkTwin);
    try {
      await assert.rejects(
        () => host.mountPluginDir(pluginDir),
        /ERR_INVALID_MANIFEST_PATH/
      );
      await assert.rejects(
        () => host.mountPluginDir(pluginDir, { manifest: 'addon-manifest.json' }),
        /ERR_INVALID_MANIFEST_PATH/
      );
    } finally {
      fs.unlinkSync(hardlinkManifest);
      fs.unlinkSync(hardlinkTwin);
    }

    // Oversized manifest (> 512 KiB) for both auto-detected and explicit
    const oversizedJson = JSON.stringify({
      ...createValidManifest('com.example.big'),
      description: 'x'.repeat(512 * 1024 + 1024),
    });
    const bigManifest = path.join(pluginDir, 'addon-manifest.json');
    fs.writeFileSync(bigManifest, oversizedJson, 'utf8');
    try {
      await assert.rejects(
        () => host.mountPluginDir(pluginDir),
        /ERR_INVALID_MANIFEST_PATH:manifest-too-large/
      );
      await assert.rejects(
        () => host.mountPluginDir(pluginDir, { manifest: 'addon-manifest.json' }),
        /ERR_INVALID_MANIFEST_PATH:manifest-too-large/
      );
    } finally {
      fs.unlinkSync(bigManifest);
    }

    // File symlink manifest in isolated subtest so parent test stays green when unprivileged Windows returns EPERM
    await t.test('file symlink manifest rejected', async (st) => {
      const symManifest = path.join(pluginDir, 'addon-manifest.json');
      try {
        fs.symlinkSync(outsideManifest, symManifest, 'file');
      } catch (symErr) {
        if (symErr && symErr.code === 'EPERM') {
          st.skip('Unprivileged environment returned EPERM for file symlink; junction escape was verified above.');
          return;
        }
        throw symErr;
      }
      try {
        await assert.rejects(
          () => host.mountPluginDir(pluginDir),
          /ERR_INVALID_MANIFEST_PATH/
        );
      } finally {
        fs.unlinkSync(symManifest);
      }
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('esm-cjs-transpiler rejects dangerous import, local, and export binding names', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0507', () => {
  const allFiles = new Set(['entry.mjs', 'dep.mjs', 'cfg.json']);
  const cases = [
    ['import { __proto__ } from "./dep.mjs";', /dangerous-import-name:__proto__/],
    ['import { constructor } from "./dep.mjs";', /dangerous-import-name:constructor/],
    ['import { prototype } from "./dep.mjs";', /dangerous-import-name:prototype/],
    ['import { constructor as safe } from "./dep.mjs";', /dangerous-import-name:constructor/],
    ['import { safe as prototype } from "./dep.mjs";', /dangerous-import-name:prototype/],
    ['import __proto__ from "./cfg.json";', /dangerous-import-name:__proto__/],
    ['import * as constructor from "./dep.mjs";', /dangerous-import-name:constructor/],
    ['export { constructor as safe } from "./dep.mjs";', /dangerous-import-name:constructor/],
    ['export { safe as __proto__ } from "./dep.mjs";', /dangerous-export-name:__proto__/],
    ['export const __proto__ = 1;', /dangerous-export-name:__proto__/],
    ['export default function __proto__() {}', /dangerous-export-name:__proto__/],
    ['const constructor = 1;', /dangerous-local-name:constructor/],
    ['function prototype() {}', /dangerous-local-name:prototype/],
  ];
  for (const [src, re] of cases) {
    assert.throws(
      () => transpileSingleEsmModule(src, 'entry.mjs', allFiles, acorn),
      re,
      `Expected dangerous binding rejection for: ${src}`
    );
  }

  // Class constructor method remains allowed
  const okRes = transpileSingleEsmModule(
    'export class Widget { constructor(v) { this.v = v; } }',
    'entry.mjs',
    allFiles,
    acorn
  );
  assert.match(okRes.cjsSource, /exports\.Widget = Widget;/);
}));

test('ag-addon narrows FS probe catches and rethrows unexpected errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0508', () => {
  const tmpDir = makeTempDir('extenra-v605-agaddon-');
  try {
    const manifestPath = path.join(tmpDir, 'addon-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(createValidManifest('com.example.probe')), 'utf8');

    const origLstatDesc = Object.getOwnPropertyDescriptor(fs, 'lstatSync');
    const origLstat = fs.lstatSync;
    Object.defineProperty(fs, 'lstatSync', {
      configurable: true,
      writable: true,
      value: (p, opts) => {
        if (String(p).endsWith('addon-manifest.json') && opts && opts.bigint) {
          const err = new Error('Simulated EIO');
          err.code = 'EIO';
          throw err;
        }
        return origLstat.call(fs, p, opts);
      },
    });
    let res;
    try {
      res = resolveContainedRelativePath(tmpDir, 'addon-manifest.json', { mustExist: true });
    } finally {
      if (origLstatDesc) {
        Object.defineProperty(fs, 'lstatSync', origLstatDesc);
      } else {
        Reflect.deleteProperty(fs, 'lstatSync');
      }
    }
    assert.equal(res.ok, false);
    assert.match(res.error, /Simulated EIO/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('build-remote fails fast on unknown CLI flags, drops dead helpers, and splits userscriptPrefix on U+2028/U+2029', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0509', () => {
  // Dead unused helpers removed
  const buildRemoteSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'build-remote.js'), 'utf8');
  assert.equal(/function\s+isFunctionConstructorRef\b/.test(buildRemoteSrc), false);
  assert.equal(/function\s+isEvalRef\b/.test(buildRemoteSrc), false);

  // Unknown flag and missing flag value fail fast
  assert.throws(() => buildRemote.parseCliArgs(['--out', 'dist']), /ERR_UNKNOWN_CLI_FLAG:--out/);
  assert.throws(() => buildRemote.parseCliArgs(['--out-dir']), /ERR_MISSING_CLI_FLAG_VALUE:--out-dir/);

  const cliRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-remote.js'), '--out', 'dist'], {
    encoding: 'utf8',
  });
  assert.notEqual(cliRun.status, 0);
  assert.match(cliRun.stderr, /ERR_UNKNOWN_CLI_FLAG:--out/);

  // U+2028 / U+2029 rejected in userscript header fields and split in userscriptPrefix check
  assert.throws(() => buildRemote.sanitizeUserscriptHeaderValue('ok\u2028//evil', 'namespace'), /header|control|line/i);
  assert.throws(() => buildRemote.sanitizeUserscriptHeaderValue('ok\u2029//evil', 'namespace'), /header|control|line/i);
  // Direct buildDistRemote verification: generated userscript header prefix contains zero bare non-comment lines when split on U+2028/U+2029
  const builtSrc = buildRemote.buildUserscriptSource('/* body */', {
    version: '1.0.0',
    profile: { displayName: 'Demo', allowedOrigins: ['https://example.com'] },
  });
  const extBody = '/* body */';
  const bodyIdx = builtSrc.indexOf(extBody);
  const userscriptPrefix = bodyIdx > 0 ? builtSrc.slice(0, bodyIdx) : null;
  assert.ok(userscriptPrefix !== null && userscriptPrefix.length > 0, 'Expected non-empty userscriptPrefix');
  assert.equal(
    userscriptPrefix.split(/\r\n|\r|\n|\u2028|\u2029/).every((line) => line.trim() === '' || line.trim().startsWith('//')),
    true
  );
  for (const sep of ['\u2028', '\u2029']) {
    assert.throws(
      () => buildRemote.sanitizeUserscriptHeaderValue(`ok${sep}//evil`, 'version'),
      /ERR_UNSAFE_USERSCRIPT_HEADER:version/
    );
    assert.throws(
      () => buildRemote.normalizeUserscriptNamespace(`https://example.com/${sep}//evil`),
      /ERR_UNSAFE_USERSCRIPT_HEADER:namespace/
    );
    assert.throws(
      () => buildRemote.buildUserscriptMetaHeader({ version: `1.0.0${sep}// @grant unsafeWindow` }),
      /ERR_UNSAFE_USERSCRIPT_HEADER:version/
    );
    assert.throws(
      () =>
        buildRemote.buildUserscriptMetaHeader({
          version: '1.0.0',
          profile: {
            displayName: `Demo${sep}// @grant unsafeWindow`,
            allowedOrigins: ['https://example.com'],
          },
        }),
      /ERR_UNSAFE_USERSCRIPT_HEADER:profileDisplayName/
    );
    assert.throws(
      () =>
        buildRemote.buildUserscriptSource('/* body */', {
          version: '1.0.0',
          profile: {
            displayName: 'Demo',
            allowedOrigins: [`https://example.com${sep}//evil`],
          },
        }),
      /ERR_UNSAFE_USERSCRIPT_HEADER:matchOrigin/
    );
  }
}));

test('build-runtime loads bundled acorn.cjs even when bare acorn cannot be resolved', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0510', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-acorn-probe-'));
  const probePath = path.join(tmpDir, 'probe.cjs');
  try {
    fs.writeFileSync(
      probePath,
      [
        "'use strict';",
        "const Module = require('node:module');",
        'const origResolve = Module._resolveFilename;',
        'Module._resolveFilename = function(request, parent, isMain, options) {',
        "  if (request === 'acorn') {",
        '    const err = new Error("Cannot find module \'acorn\'");',
        "    err.code = 'MODULE_NOT_FOUND';",
        '    throw err;',
        '  }',
        '  return origResolve.call(this, request, parent, isMain, options);',
        '};',
        `const buildRuntime = require(${JSON.stringify(path.join(REPO_ROOT, 'scripts', 'build-runtime.js'))});`,
        `const viols = buildRuntime.scanAstZeroDepFile(${JSON.stringify(path.join(REPO_ROOT, 'src', 'runtime', 'shared', 'plugin-module-emitter.js'))}, { rootDir: ${JSON.stringify(REPO_ROOT)} });`,
        'process.stdout.write(JSON.stringify({ ok: true, viols }));',
      ].join('\n'),
      'utf8'
    );
    const out = execFileSync(process.execPath, [probePath], { encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.viols, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('browser.h keeps prototype-pollution key filtering intact', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0511', () => {
  const node = browserSdk.h('stack', { id: 'ok', ['__proto__']: { evil: 1 }, constructor: 'bad', prototype: 'bad' }, [
    browserSdk.h('text', { text: 'hello' }),
  ]);
  assert.equal(node.type, 'stack');
  assert.equal(node.id, 'ok');
  assert.equal(Object.hasOwn(node, 'constructor'), false);
  assert.equal(Object.hasOwn(node, 'prototype'), false);
  assert.equal(node.evil, undefined);
  assert.equal(node.children.length, 1);
}));
