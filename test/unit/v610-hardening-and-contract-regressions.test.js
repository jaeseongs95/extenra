'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const {
  normalizeTrustedSourcesPolicy,
  verifyReleaseChecksumsAndSignature,
} = require('../../src/runtime/main/trusted-asset-verifier');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withPatchedProto(proto, key, descriptor, fn) {
  const hadOwn = Object.prototype.hasOwnProperty.call(proto, key);
  const prev = hadOwn ? Object.getOwnPropertyDescriptor(proto, key) : null;
  Object.defineProperty(proto, key, { configurable: true, enumerable: true, ...descriptor });
  try {
    return fn();
  } finally {
    if (hadOwn && prev) Object.defineProperty(proto, key, prev);
    else delete proto[key];
  }
}

test("v6.1.0 core, SDK, and adapter contract hardening regressions", veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0753', async (rootT) => {
  await rootT.test('trusted-asset-verifier rejects empty checksum files and invalid allowedPluginIds entries', async () => {
    for (const emptyText of ['', '   \n', '# comment only\n', 'not-a-valid-sha256-line\n']) {
      const res = await verifyReleaseChecksumsAndSignature({
        releaseAssets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://example.com/SHA256SUMS.txt' }],
        sourceRule: { requireSignature: false },
        policy: { requireSignedRelease: false },
        fetchBufferFn: async () => ({ ok: true, buffer: Buffer.from(emptyText, 'utf8') }),
      });
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_ASSET_CHECKSUM_INVALID');
    }
  
    assert.throws(
      () =>
        normalizeTrustedSourcesPolicy({
          schemaVersion: 1,
          trustedRepos: [{ repo: 'example/demo', allowedPluginIds: 'not-an-array' }],
        }),
      /ERR_TRUSTED_SOURCES_CORRUPTED/
    );
    assert.throws(
      () =>
        normalizeTrustedSourcesPolicy({
          schemaVersion: 1,
          trustedRepos: [{ repo: 'example/demo', allowedPluginIds: ['ok-id', 123] }],
        }),
      /ERR_TRUSTED_SOURCES_CORRUPTED/
    );
  });

  await rootT.test('main-hook-runner tears down active hooks when removed on reconcile', async (t) => {
    const dir = makeTempDir(t, 'extenra-hook-revoke-');
    const pluginDir = path.join(dir, 'revoke-demo');
    fs.mkdirSync(pluginDir, { recursive: true });
    const flagFile = path.join(dir, 'disposed.flag');
    const hookPath = path.join(pluginDir, 'hook.js');
    fs.writeFileSync(
      hookPath,
      `'use strict';\nconst fs = require('node:fs');\nmodule.exports = { activate() {}, dispose() { fs.writeFileSync(${JSON.stringify(flagFile)}, '1', 'utf8'); } };\n`,
      'utf8'
    );
    const runner = createMainHookRunner({
      pluginsRootDir: dir,
      strictTrustPolicy: false,
      mainHookTimeoutMs: 500,
    });
    const addon = {
      pluginId: 'revoke-demo',
      manifest: {
        schemaVersion: 4,
        pluginId: 'revoke-demo',
        displayName: 'Revoke Demo',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['main'],
        entry: { mainHookScript: 'hook.js' },
      },
      resolvedEntries: { mainHookScript: hookPath },
    };
    await runner.reconcile([addon], {});
    assert.deepEqual(runner.getActivePluginIds(), ['revoke-demo']);
    await runner.reconcile([], {});
    assert.deepEqual(runner.getActivePluginIds(), []);
    assert.equal(fs.existsSync(flagFile), true);
    await runner.disposeAll();
  });

  await rootT.test('remote-host-transport ignores polluted Object.prototype.hydrateKey', async () => {
    let protoHydrateCalls = 0;
    await withPatchedProto(
      Object.prototype,
      'hydrateKey',
      {
        value() {
          protoHydrateCalls += 1;
          return Promise.resolve('hijacked');
        },
      },
      async () => {
        const tr = createRemoteHostTransport({
          win: { location: { origin: 'https://remote.example' } },
          storage: { getItem: () => null, setItem() {}, removeItem() {} },
          fetchFn: async () => ({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify({ ok: true }),
          }),
        });
        const res = await tr.hydrate();
        assert.equal(res.configured, false);
        assert.equal(res.connected, false);
        assert.equal(protoHydrateCalls, 0);
      }
    );
  });

  await rootT.test('kernel boot rejects whitespace hostToken, guards reportPluginError, and shadows thenable on TestHarnessV1 DTOs', async () => {
    const host = createTestHost({ surface: 'desktop', locale: 'en' });
    const kernel = createRendererKernel(host.doc, host.win);
  
    for (const badToken of [' '.repeat(24), `tok-${'x'.repeat(16)}\n`, `tok-${'x'.repeat(16)}\t`]) {
      const badRes = kernel.boot({ docGenId: 1, hostToken: badToken, surface: 'desktop' });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.reason, 'ERR_INVALID_HOST_TOKEN');
    }
    assert.throws(() => kernel.reportPluginError('p1', 'err'), /ERR_FORBIDDEN_HOST_TOKEN/);
  
    const validTok = 'valid-kernel-token-0123456789abcdef';
    const okBoot = kernel.boot({ docGenId: 1, hostToken: validTok, surface: 'desktop' });
    assert.equal(okBoot.ok, true);
    kernel.reportPluginError('p1', new Error('recorded-kernel-err'), validTok);
    const recordedErrs = kernel.getErrors(validTok).filter((e) => e && e.pluginId === 'p1');
    assert.equal(recordedErrs.length, 1);
    assert.match(String(recordedErrs[0].detail || ''), /recorded-kernel-err/);
  
    const manifest = {
      schemaVersion: 4,
      pluginId: 'then-guard',
      displayName: 'Then Guard',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: { apiVersion: 3, surfaces: ['desktop'] },
      permissions: { ui: { overlays: true, toasts: true, dialogs: true } },
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
    };
    const ctx = await host.mountPlugin(manifest, (c) => {
      c.ui.showToast({ variant: 'info', title: 'Notice', message: 'Ready' });
    });
    const dlgPromise = ctx.ui.prompt({ title: 'Secret', inputType: 'password', defaultValue: 'hidden-pw' });
    await withPatchedProto(Object.prototype, 'then', { value: (r) => r('HIJACKED') }, async () => {
      const toasts = await host.getToasts();
      const dialogs = await host.getDialogs();
      assert.equal(Array.isArray(toasts) && toasts.length === 1, true);
      assert.equal(Array.isArray(dialogs) && dialogs.length === 1, true);
      assert.equal(dialogs[0].defaultValue, null);
      const toastItem = await toasts[0];
      assert.equal(toastItem.title, 'Notice');
    });
    host.respondDialog(host.getDialogs()[0].id, { action: 'cancel', trusted: true });
    assert.equal(await dlgPromise, null);
  });

  await rootT.test('js-sink-analyzer preserves prototype inheritance, Set.delete invalidation, Proxy post-mutation traps, and single-use plus-assign precision', () => {
    const parse = (src) => acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
  
    const inheritedRead = analyzeEstreeProgram(
      parse("const base = { __proto__: { tag: 'eval' } }; globalThis[base.tag]('1');")
    );
    assert.equal(inheritedRead.ok, false);
  
    const ownOverride = analyzeEstreeProgram(
      parse("const base = { __proto__: { tag: 'eval' }, tag: 'div' }; document.createElement(base.tag);")
    );
    assert.equal(ownOverride.ok, true);
  
    const setDelete = analyzeEstreeProgram(
      parse("const s = new Set(['safe']); s.delete('safe'); s.add('ev' + 'al'); globalThis[[...s][0]]('1');")
    );
    assert.equal(setDelete.ok, false);
  
    const proxyPostMut = analyzeModuleGraph(
      new Map([
        ['p.js', "const h = {}; const p = new Proxy({}, h); h.get = () => globalThis['ev' + 'al']; module.exports = { p };"],
        ['index.js', "const { p } = require('./p.js'); p.run('1');"],
      ]),
      'index.js',
      { acorn }
    );
    assert.equal(proxyPostMut.ok, false);
  
    const singleUsePlus = analyzeModuleGraph(
      new Map([
        ['a.js', "let s = 'd'; function f1(){ s += 'i'; } function f2(){ s += 'v'; } f1(); f2(); exports.v = s;"],
        ['index.js', "const a = require('./a.js'); document.createElement(a.v);"],
      ]),
      'index.js',
      { acorn }
    );
    assert.equal(singleUsePlus.ok, true);
  
    const multiCallPlus = analyzeModuleGraph(
      new Map([
        ['a.js', "let s = 'e'; function add(){ s += 'val'; } add(); add(); exports.v = s;"],
        ['index.js', "const a = require('./a.js'); globalThis[a.v]('1');"],
      ]),
      'index.js',
      { acorn }
    );
    assert.equal(multiCallPlus.ok, false);
  });
}));
