'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  createRemoteBridgeServer,
  createHostAdminService,
  createHostSettingsUi,
  makeFakeDom,
} = require('./v310-unified-remote-host-bridge.helpers');
veridgerKind('UI');

test('TC-V310-04: Desktop host-admin-service + host-settings-ui Remote Bridge & 1-click rebuild + thin shim < 4096 B', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0037', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v310-admin-'));
  const bridgeServer = createRemoteBridgeServer({
    configPath: path.join(tmpDir, 'remote-bridge.json'),
    hostVersion: '3.1.0',
    buildSha8: 'adm31000',
    allowedOrigins: ['https://allowed.example'],
  });
  let rebuildCalls = 0;
  let copiedSecret = null;
  const adminSvc = createHostAdminService({
    hostVersion: '3.1.0',
    buildSha8: 'adm31000',
    profile: { id: 'test-desktop', remoteProfileId: 'test-remote' },
    addonsDir: path.join(tmpDir, 'addons.d'),
    pluginsRootDir: path.join(tmpDir, 'plugins'),
    remoteDistDir: path.join(tmpDir, 'remote-dist'),
    remoteBridgeServer: bridgeServer,
    writeClipboardText: (txt) => {
      copiedSecret = txt;
    },
    runBuildRemote: async ({ outDir }) => {
      rebuildCalls += 1;
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'build-manifest.json'),
        JSON.stringify({ buildSha8: 'rebuilt1', addons: [], files: { 'remote.user.js': 'abc' } }),
        'utf8'
      );
      fs.writeFileSync(path.join(outDir, 'remote.user.js'), '// rebuilt\n', 'utf8');
      return { ok: true };
    },
  });

  try {
    const initState = adminSvc.getState();
    assert.equal(initState.ok, true);
    assert.equal(initState.remoteBridge.enabled, false);
    assert.equal(initState.remoteBundle.canRebuildInApp, true);

    const cfgRes = await adminSvc.configureRemoteBridge({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);
    assert.equal(cfgRes.state.remoteBridge.running, true);
    // SECURITY: Plaintext pairingCode & token MUST NOT be exposed in getState() / IPC snapshots
    assert.equal(cfgRes.state.remoteBridge.pairingCode, undefined);
    assert.equal(cfgRes.state.remoteBridge.token, undefined);
    assert.equal(cfgRes.state.remoteBridge.hasPairingCode, true);
    const copyRes = adminSvc.copyRemotePairingCode();
    assert.equal(copyRes.ok, true);
    assert.ok(typeof copiedSecret === 'string' && copiedSecret.startsWith('ag-bridge-v1:'));

    const rebRes = await adminSvc.rebuildRemoteBundle();
    assert.equal(rebRes.ok, true);
    assert.equal(rebuildCalls, 1);
    assert.equal(rebRes.buildSha8, 'rebuilt1');

    // Verify Desktop UI renders Remote Bridge card + 1-click rebuild button
    const { doc, win } = makeFakeDom();
    const modal = doc.createElement('div');
    const sidebar = doc.createElement('div');
    const b1 = doc.createElement('button');
    b1.textContent = 'General';
    const b2 = doc.createElement('button');
    b2.textContent = 'Account';
    sidebar.appendChild(b1);
    sidebar.appendChild(b2);
    const content = doc.createElement('div');
    const inner = doc.createElement('div');
    inner.textContent = 'Native settings body content that is definitely longer than forty characters';
    content.appendChild(inner);
    modal.appendChild(sidebar);
    modal.appendChild(content);
    doc.body.appendChild(modal);

    const ui = createHostSettingsUi(doc, win, {
      hostBridge: {
        getHostAdminState: () => adminSvc.getState(),
        setRemoteAddonPreference: (pid, en) => adminSvc.setRemoteAddonPreference(pid, en),
        configureRemoteBridge: (p) => adminSvc.configureRemoteBridge(p),
        rotateRemoteBridgeToken: () => adminSvc.rotateRemoteBridgeToken(),
        copyRemotePairingCode: () => adminSvc.copyRemotePairingCode(),
        rebuildRemoteBundle: () => adminSvc.rebuildRemoteBundle(),
      },
    });
    ui.start();
    const navBtn = sidebar.querySelector('[data-addon-host-admin-nav="true"]');
    assert.ok(navBtn);
    navBtn.click();
    await new Promise((r) => setTimeout(r, 20));

    const pane = content.querySelector('[data-addon-host-admin-pane="true"]');
    assert.ok(pane);
    // SECURITY: Admin UI mounts closed Shadow DOM so page/addon scripts see pane.shadowRoot === null
    assert.equal(pane.shadowRoot, null);
    const sr = ui.getClosedShadowRoots()[0];
    assert.ok(sr);
    assert.ok(sr.querySelector('[data-ah-section="remote-bridge"]'));
    assert.ok(sr.querySelector('[data-ah-bridge-toggle="1"]'));
    assert.ok(sr.querySelector('[data-ah-bridge-copy-pairing="1"]'));
    const rebuildBtn = sr.querySelector('[data-ah-action="rebuild-bundle"]');
    assert.ok(rebuildBtn);
    rebuildBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(rebuildCalls, 2);
    ui.dispose();

    // Verify thin shim size stays strictly < 4096 bytes with remoteAllowedOrigins on both Windows & Linux
    const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths(
      process.platform === 'win32'
        ? {
            USERPROFILE: 'C:\\Users\\demo',
            LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
          }
        : {
            HOME: '/home/runner/work/antigravity-addons/antigravity-addons/.tmp-v310',
          }
    );
    const shimSrc = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '3.1.0',
      buildSha8: 'abcd1234',
      runtimeEntryDir: path.join(paths.RUNTIME_DIR, 'abcd1234'),
    });
    assert.ok(Buffer.byteLength(shimSrc, 'utf8') < 4096, `Thin shim too large: ${Buffer.byteLength(shimSrc, 'utf8')} B`);
  } finally {
    await bridgeServer.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
