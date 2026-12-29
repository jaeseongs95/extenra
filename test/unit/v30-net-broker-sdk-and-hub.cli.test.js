'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  defineAddon,
  h,
  createTestHost,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
} = require('./v30-net-broker-sdk-and-hub.helpers');
veridgerKind('CLI');

test('TC-V30-11: @extenra/sdk parity harness (Desktop vs Remote Web) and extenra-addon / ag-addon CLI init/check/pack', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0014', async () => {
  const addon = defineAddon({
    setup(ctx) {
      ctx.ui.registerStatusItem({ id: 'btn', label: ctx.env.surface });
      ctx.ui.openPopup({
        title: 'Demo',
        tree: h('stack', { id: 'r' }, [h('text', { id: 't', text: ctx.env.surface })]),
      });
    },
  });
  const manifest = {
    schemaVersion: 4,
    pluginId: 'parity-addon',
    displayName: 'Parity Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: {
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434] },
      configBridge: { scopes: [{ scopeId: 'host:cfg', access: 'ro' }] },
    },
  };

  const desktopHost = createTestHost({ surface: 'desktop' });
  const remoteHost = createTestHost({ surface: 'remote-web' });
  const dCtx = await desktopHost.mountPlugin(manifest, addon.setup);
  const rCtx = await remoteHost.mountPlugin(manifest, addon.setup);

  assert.equal(dCtx.env.surface, 'desktop');
  assert.equal(dCtx.env.capabilities.hasLocalLoopback, true);
  assert.ok(dCtx.configBridge);

  assert.equal(rCtx.env.surface, 'remote-web');
  assert.equal(rCtx.env.capabilities.hasLocalLoopback, false);
  assert.equal(rCtx.configBridge, undefined);

  // CLI init -> check -> pack + unsafe sink detection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdk-cli-'));
  try {
    const initRes = cmdInit(tmpDir, 'demo-sdk-addon');
    assert.equal(initRes.ok, true);
    const checkOk = cmdCheck(tmpDir);
    assert.equal(checkOk.ok, true);
    const packOk = cmdBuildOrPack(tmpDir, 'pack');
    assert.equal(packOk.ok, true);
    assert.ok(fs.existsSync(path.join(tmpDir, 'dist', 'SHA256SUMS.txt')));

    // Inject unsafe innerHTML sink -> check MUST fail
    fs.appendFileSync(path.join(tmpDir, 'src', 'index.js'), '\ndocument.body.innerHTML = "xss";\n', 'utf8');
    const checkBad = cmdCheck(tmpDir);
    assert.equal(checkBad.ok, false);
    assert.ok(checkBad.errors.some((e) => /Unsafe DOM\/eval sink/i.test(e)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
