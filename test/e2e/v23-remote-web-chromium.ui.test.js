'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  execFileSync,
  CI_ELECTRON_FLAGS,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  buildDistRemote,
  snapshotRendererBundleInMemory,
  ELECTRON_BIN,
  CLICK_SHADOW_TRUSTED_HELPER,
} = require('./v23-remote-web-chromium.helpers');
veridgerKind('UI');

test(
  'TC-RW-E2E (Real Chromium): packed AddonManifest.v4 plugins + ShadowRoot CSS isolation + Drawer Escape + settingsBridge persistence across reload + disallowed-origin abort',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0003', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v23-rw-e2e-'));
    try {
      const pluginsRootDir = path.join(tmpDir, 'plugins');
      const addonsDir = path.join(tmpDir, 'addons.d');
      const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
      const distRemoteDir = path.join(tmpDir, 'dist-remote');
      fs.mkdirSync(addonsDir, { recursive: true });

      // Plugin 1: existing antigravity-desktop restricted renderer plugin (NO manifest edits for remote-web!)
      const p1Dir = path.join(pluginsRootDir, 'rw-status-addon');
      fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(p1Dir, 'src', 'index.js'),
        `
        module.exports = function activate(addonHost) {
        const slotEl = addonHost.ui.mountCanvas('rw-status-addon.bar');
        const label = document.createElement('span');
        label.className = 'rw-label';
        label.textContent = 'RW_STATUS_OK:' + addonHost.env.surface;
        slotEl.appendChild(label);
        addonHost.ui.injectStyle('rw-style', '.rw-label { color: rgb(20, 140, 60); } body { background: rgb(255, 0, 0) !important; }', { slotId: 'rw-status-addon.bar' });
        addonHost.ui.registerSettingsPage({
          id: 'rw-tab',
          title: 'RW Status Settings',
          getSchema: () => ({ type: 'text', text: 'RW Status Settings' }),
        });
        };
        `,
        'utf8'
      );
      fs.writeFileSync(
        path.join(addonsDir, 'rw-status-addon.json'),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: 'rw-status-addon',
          displayName: 'RW Status Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
          capabilities: ['renderer'],
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
          uiSlots: [{ slot: 'status-bar', slotId: 'rw-status-addon.bar', anchor: 'status-bar', shadow: true }],
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        }),
        'utf8'
      );

      // Plugin 2: dual-capability (renderer + mainHook) trusted + pinned with settingsBridge
      const p2Dir = path.join(pluginsRootDir, 'rw-dual-settings');
      fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
      const p2RendererSrc = `
        module.exports = function activate(addonHost) {
        const initial = addonHost.settingsBridge.getSettings();
        document.documentElement.setAttribute('data-rw-init-theme', initial && initial.data ? String(initial.data.theme) : 'none');
        addonHost.settingsBridge.onSettingsChange((snap) => {
          document.documentElement.setAttribute('data-rw-live-theme', snap && snap.data ? String(snap.data.theme) : 'none');
        });
        const slotEl = addonHost.ui.mountCanvas('rw-dual-settings.sidebar');
        if (slotEl) {
          slotEl.textContent = 'DUAL_RENDERER_OK:' + (initial && initial.data ? initial.data.theme : 'none');
        }
        addonHost.ui.registerCommand('save-midnight', {
          label: 'Save Midnight',
          async run() {
            const res = await addonHost.settingsBridge.saveSettings({ theme: 'midnight', count: 42 });
            document.documentElement.setAttribute('data-rw-save-ok', String(Boolean(res && res.ok)));
            return res;
          },
        });
        };
      `;
      fs.writeFileSync(path.join(p2Dir, 'src', 'index.js'), p2RendererSrc, 'utf8');
      fs.writeFileSync(path.join(p2Dir, 'main-hook.js'), 'throw new Error("MAIN_HOOK_MUST_NOT_RUN_ON_WEB");\n', 'utf8');
      const p2BundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
      fs.writeFileSync(
        path.join(addonsDir, 'rw-dual-settings.json'),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: 'rw-dual-settings',
          displayName: 'RW Dual Settings',
          version: '2.0.0',
          trustLevel: 'trusted',
          compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.3.0' },
          capabilities: ['renderer', 'mainHook'],
          entry: { rendererBundle: p2BundleSpec, mainHookScript: 'main-hook.js' },
          uiSlots: [{ slot: 'sidebar', slotId: 'rw-dual-settings.sidebar', anchor: 'sidebar', shadow: true }],
          isolation: { noTranslate: true, i18nSelfManaged: true },
          settingsBridge: { fileName: 'rw-dual-settings.json', maxBytes: 4096 },
          loadOrder: 20,
        }),
        'utf8'
      );
      fs.writeFileSync(path.join(tmpDir, 'rw-dual-settings.json'), JSON.stringify({ theme: 'packed-default', count: 1 }), 'utf8');
      fs.writeFileSync(
        trustPolicyPath,
        JSON.stringify({
          schemaVersion: 2,
          approved: {
            'rw-dual-settings': {
              pluginId: 'rw-dual-settings',
              version: '2.0.0',
              rendererMode: 'bundle',
              rendererBundleSha256: snapshotRendererBundleInMemory(p2Dir, p2BundleSpec, { mainHookScript: 'main-hook.js' }).bundleSha256,
            },
          },
        }),
        'utf8'
      );

      const built = buildDistRemote({
        targetDir: distRemoteDir,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        noAddons: false,
        addonsDir,
        pluginsRootDir,
        configJsonPath: null,
        trustPolicyPath,
        settingsDataDir: tmpDir,
        includeSettingsSnapshots: true,
        hostVersion: '2.3.0',
      });
      assert.equal(built.ok, true);
      assert.equal(built.buildManifest.addonCount, 2);
      assert.deepEqual(built.buildManifest.skippedMainHookPlugins, ['rw-dual-settings']);
      assert.equal(built.buildManifest.extension.manifestVersion, 3);
      assert.equal(built.buildManifest.extension.world, 'ISOLATED');
      assert.equal('bookmarklet' in built.buildManifest, false);
      assert.equal(fs.existsSync(path.join(distRemoteDir, 'bookmarklet.txt')), false);

      const extManifestPath = path.join(distRemoteDir, 'extension', 'manifest.json');
      const extContentScriptPath = path.join(distRemoteDir, 'extension', 'content-script.js');
      const userscriptPath = path.join(distRemoteDir, 'antigravity-remote.user.js');
      const extManifest = JSON.parse(fs.readFileSync(extManifestPath, 'utf8'));
      assert.equal(extManifest.manifest_version, 3);
      assert.equal(extManifest.content_scripts[0].world, 'ISOLATED');
      assert.equal(extManifest.content_scripts[0].all_frames, false);
      assert.deepEqual(extManifest.permissions, ['storage']);
      assert.equal('host_permissions' in extManifest, false);

      const runnerPath = path.join(tmpDir, 'chromium-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { collectRemoteWebAddons } = require(${JSON.stringify(path.resolve(__dirname, '../../src/adapters/remote-web/addon-collector'))});
const { buildRemoteRuntimeBundleSource, buildExtensionContentScriptSource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

${CLICK_SHADOW_TRUSTED_HELPER}

async function waitFor(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

function startServer(html) {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "require-trusted-types-for 'script'; script-src 'nonce-e2e123' 'unsafe-inline'; object-src 'none'; base-uri 'self'; worker-src 'self'",
      });
      res.end(html);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

app.whenReady().then(async () => {
  const allowed = await startServer(
    '<!doctype html><html><body style="background: rgb(255, 255, 255);"><div data-testid="status-bar"></div></body></html>'
  );
  const blocked = await startServer(
    '<!doctype html><html><body><div data-testid="status-bar"></div></body></html>'
  );
  const liveProfile = { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [allowed.origin] };
  const liveCol = collectRemoteWebAddons({
    profile: liveProfile,
    addonsDir: ${JSON.stringify(addonsDir)},
    pluginsRootDir: ${JSON.stringify(pluginsRootDir)},
    trustPolicyPath: ${JSON.stringify(trustPolicyPath)},
    settingsDataDir: ${JSON.stringify(tmpDir)},
    includeSettingsSnapshots: true,
    hostVersion: '2.3.0',
  });
  const liveRuntime = buildRemoteRuntimeBundleSource({
    profile: liveProfile,
    packedAddons: liveCol.addons,
    allowLoopbackHttp: true,
  });
  const extContentCode = buildExtensionContentScriptSource(liveRuntime);
  const userscriptCode = extContentCode;

  const win = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  try {
    await win.loadURL(allowed.origin + '/workspace');
    await ensureInputReady(win);
    // Inject MV3 extension content-script.js into Chromium Isolated World 998 under strict TrustedTypes + nonce CSP
    // (content-script auto-boots via sealed publicFacade.bootRemoteWebHost() with ZERO runtime overrides)
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: extContentCode }]);
    await new Promise((r) => setTimeout(r, 150));

    const bootBase = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
      {
        code:
          '(async () => {' +
          'const res = await globalThis.__addonHostRemoteRuntime.bootRemoteWebHost();' +
          'const statusHost = document.querySelector(\\'[data-addon-host-slot="rw-status-addon.bar"]\\');' +
          'const statusLabel = statusHost && statusHost.shadowRoot && statusHost.shadowRoot.querySelector(".rw-label");' +
          'const labelColor = statusLabel ? getComputedStyle(statusLabel).color : null;' +
          'const bodyBg = getComputedStyle(document.body).backgroundColor;' +
          'const drawerHost = document.getElementById("remote-addon-host-drawer-root");' +
          'return {' +
          '  ok: res.ok,' +
          '  controllerExposed: res.controller !== null,' +
          '  drawerShadowClosed: Boolean(drawerHost && drawerHost.shadowRoot === null),' +
          '  profileId: globalThis.__addonHostRemoteRuntime.REMOTE_WEB_PROFILE.id,' +
          '  statusText: statusLabel ? statusLabel.textContent : null,' +
          '  labelColor,' +
          '  bodyBg,' +
          '  initTheme: document.documentElement.getAttribute("data-rw-init-theme"),' +
          '};' +
          '})()',
      },
    ]);

    const blockedSyntheticOpen = await evalInClosedDrawerShadow(
      win,
      \`function() {
        const pill = this.querySelector('.rah-pill');
        const panel = this.querySelector('#rah-drawer-panel');
        pill.click();
        return panel.hasAttribute('hidden');
      }\`
    );

    let firstBoot = { ...bootBase, blockedSyntheticOpen };
    if (bootBase.ok) {
      let openedAfterClick = false;
      for (let attempt = 0; attempt < 3 && !openedAfterClick; attempt += 1) {
        await clickShadowTrusted(win, 998, '.rah-pill', 0);
        openedAfterClick = await evalInClosedDrawerShadow(
          win,
          \`function() {
            const p = this.querySelector('#rah-drawer-panel');
            return Boolean(p && !p.hasAttribute('hidden'));
          }\`
        );
      }
      await clickShadowTrusted(win, 998, '[data-host-action-plugin="rw-dual-settings"][data-host-action-id="save-midnight"]', 0);
      await clickShadowTrusted(win, 998, '.rah-tab', 1);
      const tabText = await evalInClosedDrawerShadow(
        win,
        \`function() {
          const tabLabel = this.querySelector('.rah-tab-label');
          return tabLabel ? tabLabel.textContent : null;
        }\`
      );
      const afterTab = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
        {
          code:
            '(() => ({' +
            '  liveTheme: document.documentElement.getAttribute("data-rw-live-theme"),' +
            '  saveOk: document.documentElement.getAttribute("data-rw-save-ok") === "true",' +
            '}))()',
        },
      ]);
      firstBoot = { ...firstBoot, openedAfterClick, tabText, ...afterTab };
    }

    // Verify MAIN world cannot see ISOLATED world runtime globals
    const pageWorldSeesGlobals = await win.webContents.executeJavaScript(
      'Boolean(globalThis.__addonHostKernel || globalThis.__addonHostRemoteRuntime)'
    );

    // Inject userscript in MAIN world afterwards and prove cross-world duplicate-boot guard prevents double mount
    await win.webContents.executeJavaScript(userscriptCode);
    await new Promise((r) => setTimeout(r, 120));
    const crossWorldAttempt = await win.webContents.executeJavaScript(
      '(async () => {' +
        'const res = await globalThis.__addonHostRemoteRuntime.bootRemoteWebHost();' +
        'return {' +
        '  ok: res.ok,' +
        '  alreadyBooted: Boolean(res.alreadyBooted),' +
        '  drawerCount: document.querySelectorAll("#remote-addon-host-drawer-root").length,' +
        '};' +
      '})()'
    );

    try { win.setOpacity(0); } catch (opErr) { console.warn('[e2e-setOpacity]', opErr && opErr.message ? opErr.message : opErr); }
    win.showInactive();
    win.webContents.focus();
    await win.webContents.executeJavaScript(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
    );
    const drawerClosedByEscape = await waitFor(async () => {
      win.webContents.focus();
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      await new Promise((r) => setTimeout(r, 80));
      return evalInClosedDrawerShadow(
        win,
        \`function() {
          const p = this.querySelector('#rah-drawer-panel');
          return Boolean(p && p.hasAttribute('hidden'));
        }\`
      );
    }, 3000);

    await win.loadURL(allowed.origin + '/workspace');
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: extContentCode }]);
    await new Promise((r) => setTimeout(r, 150));
    const afterReload = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
      {
        code:
          '(async () => {' +
          'const res = await globalThis.__addonHostRemoteRuntime.bootRemoteWebHost();' +
          'return { ok: res.ok, initThemeAfterReload: document.documentElement.getAttribute("data-rw-init-theme") };' +
          '})()',
      },
    ]);

    await win.loadURL(blocked.origin + '/evil');
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: extContentCode }]);
    await new Promise((r) => setTimeout(r, 150));
    const onBlocked = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
      {
        code:
          '(async () => {' +
          'const res = await globalThis.__addonHostRemoteRuntime.bootRemoteWebHost();' +
          'return {' +
          '  ok: res.ok,' +
          '  reason: res.reason,' +
          '  hasDrawer: Boolean(document.getElementById("remote-addon-host-drawer-root")),' +
          '  hasSlot: Boolean(document.querySelector("[data-addon-host-owner]")),' +
          '};' +
          '})()',
      },
    ]);

    process.stdout.write(
      JSON.stringify({ firstBoot, pageWorldSeesGlobals, crossWorldAttempt, drawerClosedByEscape, afterReload, onBlocked }) + '\\n'
    );
    win.destroy();
    allowed.srv.close();
    blocked.srv.close();
    app.exit(0);
  } catch (err) {
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    allowed.srv.close();
    blocked.srv.close();
    app.exit(1);
  }
});
`,
        'utf8'
      );

      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const args = [...CI_ELECTRON_FLAGS, runnerPath];

      const rawOut = execFileSync(ELECTRON_BIN, args, {
        env,
        encoding: 'utf8',
        timeout: 45000,
      });

      const lastLine = rawOut.trim().split(/\r?\n/).pop();
      const result = JSON.parse(lastLine);

      assert.equal(result.firstBoot.ok, true);
      assert.equal(result.firstBoot.controllerExposed, false, 'REG: publicFacade must never return privileged controller');
      assert.equal(result.firstBoot.drawerShadowClosed, true, 'REG: Remote Web drawer must use closed Shadow DOM');
      assert.equal(result.firstBoot.profileId, 'antigravity-remote-web');
      assert.equal(result.firstBoot.statusText, 'RW_STATUS_OK:remote-web');
      assert.equal(result.firstBoot.labelColor, 'rgb(20, 140, 60)');
      assert.equal(result.firstBoot.bodyBg, 'rgb(255, 255, 255)', 'ShadowRoot CSS isolation must protect document.body');
      assert.equal(result.firstBoot.blockedSyntheticOpen, true, 'Synthetic ev.isTrusted===false click must not open Remote Host drawer');
      assert.equal(result.firstBoot.openedAfterClick, true);
      assert.equal(result.firstBoot.tabText, 'RW Status Settings');
      assert.equal(result.firstBoot.initTheme, 'packed-default');
      assert.equal(result.firstBoot.liveTheme, 'midnight');
      assert.equal(result.firstBoot.saveOk, true);

      assert.equal(result.pageWorldSeesGlobals, false, 'ISOLATED world extension must not expose runtime globals to page MAIN world');
      assert.equal(result.crossWorldAttempt.ok, true);
      assert.equal(result.crossWorldAttempt.alreadyBooted, true);
      assert.equal(result.crossWorldAttempt.drawerCount, 1);

      assert.equal(result.drawerClosedByEscape, true, 'Escape key must close Remote Host drawer');

      assert.equal(result.afterReload.ok, true);
      assert.equal(result.afterReload.initThemeAfterReload, 'midnight', 'Saved settings must persist in localStorage across reload');

      assert.equal(result.onBlocked.ok, false);
      assert.equal(result.onBlocked.reason, 'ERR_ORIGIN_NOT_ALLOWED');
      assert.equal(result.onBlocked.hasDrawer, false);
      assert.equal(result.onBlocked.hasSlot, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  })
);
