'use strict';

/**
 * Real Chromium E2E Test for Remote Web Addon Host (v2.3.0 — Zero New npm Deps).
 *
 * Launches real Chromium via the already-installed `electron` devDependency
 * (`nodeIntegration: false`, `contextIsolation: true`) against two local HTTP origins:
 *   1. Allowed mock Remote Web origin (`http://127.0.0.1:<allowedPort>/workspace`):
 *      - Packs two compliant `AddonManifest.v4` (`antigravity-desktop`) plugins via `buildDistRemote`.
 *      - Verifies Option B2 ShadowRoot mounting, CSS isolation (`document.body` stays white),
 *        `addonHost.hostProfileId === 'antigravity-remote-web'`, Settings Tab registration,
 *        Shadow-DOM Remote Host Drawer open + keyboard Escape close,
 *        `mainHook` fail-closed skip on dual-capability plugin,
 *        `settingsBridge` initial snapshot + `saveSettings` + live `onSettingsChange` + reload persistence.
 *   2. Disallowed origin (`http://127.0.0.1:<blockedPort>/evil`):
 *      - Verifies fail-closed abort (`ERR_ORIGIN_NOT_ALLOWED`) and ZERO injected DOM nodes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { buildDistRemote, buildAddonUserscript } = require('../../scripts/build-remote');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

let ELECTRON_BIN = null;
try {
  ELECTRON_BIN = require('electron');
} catch (_err) {
  ELECTRON_BIN = null;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

const CLICK_SHADOW_TRUSTED_HELPER = `
async function ensureInputReady(win) {
  try { win.setOpacity(0); } catch (opErr) { console.warn('[e2e-setOpacity]', opErr && opErr.message ? opErr.message : opErr); }
  win.showInactive();
  win.webContents.focus();
  await new Promise((r) => setTimeout(r, 120));
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
  );
}

async function ensureCdp(win) {
  if (!win.webContents.debugger.isAttached()) {
    win.webContents.debugger.attach('1.3');
  }
  await win.webContents.debugger.sendCommand('DOM.enable');
}

function findNodeByIdAttr(node, targetId) {
  if (!node) return null;
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (let i = 0; i < attrs.length; i += 2) {
    if (attrs[i] === 'id' && attrs[i + 1] === targetId) return node;
  }
  for (const ch of node.children || []) {
    const found = findNodeByIdAttr(ch, targetId);
    if (found) return found;
  }
  for (const sr of node.shadowRoots || []) {
    const found = findNodeByIdAttr(sr, targetId);
    if (found) return found;
  }
  return null;
}

async function evalInClosedDrawerShadow(win, fnSource, argValues = []) {
  await ensureCdp(win);
  const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
  const hostNode = findNodeByIdAttr(root, 'remote-addon-host-drawer-root');
  if (!hostNode || !Array.isArray(hostNode.shadowRoots) || hostNode.shadowRoots.length === 0) {
    return null;
  }
  const srNode = hostNode.shadowRoots[0];
  const { object } = await win.webContents.debugger.sendCommand('DOM.resolveNode', { backendNodeId: srNode.backendNodeId });
  const { result, exceptionDetails } = await win.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: fnSource,
    arguments: argValues.map((v) => ({ value: v })),
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error('evalInClosedDrawerShadow failed: ' + JSON.stringify(exceptionDetails));
  }
  return result ? result.value : null;
}

async function clickShadowTrusted(win, _worldId, selector, index = 0) {
  let rect = null;
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    rect = await evalInClosedDrawerShadow(
      win,
      \`function(sel, idx) {
        let els = Array.from(this.querySelectorAll(sel));
        if (els.length <= idx && this.host) {
          els = Array.from(this.host.querySelectorAll(sel));
        }
        const el = els[idx];
        if (!el) return null;
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
      }\`,
      [selector, Number(index)]
    );
    if (rect && rect.width > 0 && rect.height > 0) break;
    await new Promise((r) => setTimeout(r, 40));
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    throw new Error('clickShadowTrusted target not visible: ' + selector + '[' + index + '] -> ' + JSON.stringify(rect));
  }
  win.webContents.focus();
  win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
  win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await new Promise((r) => setTimeout(r, 90));
  await win.webContents.executeJavaScript(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
  );
  return rect;
}
`;

test(
  'TC-RW-E2E (Real Chromium): packed AddonManifest.v4 plugins + ShadowRoot CSS isolation + Drawer Escape + settingsBridge persistence across reload + disallowed-origin abort',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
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
  }
);

test(
  'TC-U6 (Real Chromium — v2.7.0): live 3-policy CSP + ppConfig + modular @require host lib + mobile 390x844 bottom-sheet drawer + clickable Settings Tab & Quick Action',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v27-u6-e2e-'));
    try {
      const distRemoteDir = path.join(tmpDir, 'dist-remote');
      const built = buildDistRemote({
        targetDir: distRemoteDir,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        noAddons: true,
        hostVersion: '2.7.0',
      });
      assert.equal(built.ok, true);

      const hostLibPath = path.join(distRemoteDir, 'antigravity-remote-host.lib.js');
      assert.equal(fs.existsSync(hostLibPath), true);

      const runnerPath = path.join(tmpDir, 'chromium-u6-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { buildHostLibrarySource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

${CLICK_SHADOW_TRUSTED_HELPER}

function startStrictLiveCspServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      // Exact 3-policy intersected CSP pattern matching live antigravity.google.com headers
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': [
          "require-trusted-types-for 'script'; report-uri /_/csp",
          "script-src 'nonce-liveE2E99' 'unsafe-inline'; object-src 'none'; base-uri 'self'",
          "script-src 'nonce-liveE2E99' 'strict-dynamic' https:; object-src 'none'",
        ],
      });
      res.end(
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<script nonce="liveE2E99">window["ppConfig"] = { productName: "GoogleAntigravity", sealIsEnforced: true, deleteIsEnforced: true };</script>' +
        '</head><body><main id="app-root">Remote Workspace</main></body></html>'
      );
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

app.whenReady().then(async () => {
  const target = await startStrictLiveCspServer();
  const win = new BrowserWindow({
    show: false,
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    const lvl = details && details.level;
    if (lvl === 'warning' || lvl === 'error' || (typeof lvl === 'number' && lvl >= 2)) {
      consoleErrors.push(String((details && details.message) || ''));
    }
  });

  try {
    await win.loadURL(target.origin + '/workspace');
    await ensureInputReady(win);
    const hostLibCode = buildHostLibrarySource({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [target.origin] },
      allowLoopbackHttp: true,
    });
    // Load 0-addon host library into Isolated World 998 (matching @inject-into content)
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: hostLibCode }]);

    const bootStep = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
      {
        code: \`(async () => {
          const rt = globalThis.__addonHostRemoteRuntime;
          if (!rt) return { ok: false, reason: 'NO_RUNTIME' };

          // 1. Pre-boot modular registerAddon()
          const reg1 = rt.registerAddon({
            pluginMeta: {
              schemaVersion: 4,
              pluginId: 'u6-mobile-addon',
              displayName: 'Mobile Modular Addon',
              version: '1.0.0',
              trustLevel: 'restricted',
              capabilities: ['renderer'],
              uiSlots: [{ slot: 'modal', slotId: 'u6-mobile-addon.modal', anchor: 'modal', shadow: true }],
            },
            entryKey: 'index.js',
            registerModules(defineJs) {
              defineJs('index.js', function(module) {
                module.exports = function(addonHost) {
                  let count = 0;
                  addonHost.ui.registerCommand('ping-action', {
                    label: 'Ping Mobile',
                    run() {
                      count += 1;
                      document.documentElement.setAttribute('data-u6-action-count', String(count));
                      return { count };
                    },
                  });
                  addonHost.ui.registerSettingsPage({
                    id: 'mobile-settings',
                    title: 'Mobile Settings Modal',
                    getSchema() {
                      return { type: 'text', text: 'U6_MODAL_OPENED' };
                    },
                  });
                };
              });
            },
          });

          const boot = await rt.bootRemoteWebHost();
          if (!boot.ok) return { ok: false, reason: boot.reason };

          const drawerHost = document.getElementById('remote-addon-host-drawer-root');
          return {
            ok: true,
            reg1Queued: reg1.queued,
            drawerShadowClosed: Boolean(drawerHost && drawerHost.shadowRoot === null),
          };
        })()\`,
      },
    ]);

    const pillCheck = bootStep.ok
      ? await evalInClosedDrawerShadow(
          win,
          \`function() {
            const pill = this.querySelector('.rah-pill');
            const pillRect = pill.getBoundingClientRect();
            const panel = this.querySelector('#rah-drawer-panel');
            pill.click();
            return { pillHeight: pillRect.height, blockedSyntheticOpen: panel.hasAttribute('hidden') };
          }\`
        )
      : {};

    let outcome = { ...bootStep, ...pillCheck };
    if (bootStep.ok) {
      await clickShadowTrusted(win, 998, '.rah-pill', 0);
      const panelMetrics = await evalInClosedDrawerShadow(
        win,
        \`function() {
          const panelRect = this.querySelector('#rah-drawer-panel').getBoundingClientRect();
          const actBtn = this.querySelector('[data-host-action-plugin="u6-mobile-addon"][data-host-action-id="ping-action"]');
          const actRect = actBtn ? actBtn.getBoundingClientRect() : null;
          return {
            panelWidth: panelRect.width,
            panelBottom: panelRect.bottom,
            actBtnHeight: actRect ? actRect.height : 0,
          };
        }\`
      );

      await clickShadowTrusted(win, 998, '[data-host-action-plugin="u6-mobile-addon"][data-host-action-id="ping-action"]', 0);
      await clickShadowTrusted(win, 998, '.rah-tab', 1);
      const settingsMetrics = await evalInClosedDrawerShadow(
        win,
        \`function() {
          const settingsBtn = this.querySelector('[data-settings-tab-action="select"]');
          const settingsRect = settingsBtn ? settingsBtn.getBoundingClientRect() : null;
          return { settingsBtnHeight: settingsRect ? settingsRect.height : 0 };
        }\`
      );
      await clickShadowTrusted(win, 998, '[data-settings-tab-action="select"]', 0);

      const drawerHiddenAfterSelect = await evalInClosedDrawerShadow(
        win,
        \`function() {
          return this.querySelector('#rah-drawer-panel').hasAttribute('hidden');
        }\`
      );

      const finalStep = await win.webContents.executeJavaScriptInIsolatedWorld(998, [
        {
          code: \`(async () => {
            const rt = globalThis.__addonHostRemoteRuntime;
            const reg2 = rt.registerAddon({
              pluginMeta: {
                schemaVersion: 4,
                pluginId: 'u6-late-addon',
                displayName: 'Late Dynamic Addon',
                version: '1.0.0',
                trustLevel: 'restricted',
                capabilities: ['renderer'],
                uiSlots: [],
              },
              entryKey: 'index.js',
              registerModules(defineJs) {
                defineJs('index.js', function(module) {
                  module.exports = function() {
                    document.documentElement.setAttribute('data-u6-late-mounted', 'yes');
                  };
                });
              },
            });
            const lateMount = reg2.promise ? await reg2.promise : null;
            return {
              actionCount: document.documentElement.getAttribute('data-u6-action-count'),
              modalOpen: String(Boolean(document.querySelector('dialog[data-addon-host-v3-overlay="modal"][open]'))),
              lateMounted: document.documentElement.getAttribute('data-u6-late-mounted'),
              lateStatus: lateMount ? lateMount.status : null,
            };
          })()\`,
        },
      ]);
      const badgeAfterLate = await evalInClosedDrawerShadow(
        win,
        \`function() {
          const badge = this.querySelector('[data-rah-count-badge]');
          return badge ? badge.textContent : '';
        }\`
      );
      const addonCount = Number(String(badgeAfterLate || '').split('/')[1] || 0);
      outcome = { ...outcome, ...panelMetrics, ...settingsMetrics, drawerHiddenAfterSelect, ...finalStep, addonCount };
    }

    process.stdout.write(JSON.stringify({ outcome, consoleErrors }) + '\\n');
    win.destroy();
    target.srv.close();
    app.exit(0);
  } catch (err) {
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    target.srv.close();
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
      const result = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(result.consoleErrors, [], `Expected 0 console/CSP errors, got: ${JSON.stringify(result.consoleErrors)}`);
      assert.equal(result.outcome.ok, true);
      assert.equal(result.outcome.reg1Queued, true);
      assert.equal(result.outcome.blockedSyntheticOpen, true, 'Synthetic pill.click() must be blocked by isTrusted guard');
      assert.ok(result.outcome.pillHeight >= 44, `Pill touch target must be >= 44px, got ${result.outcome.pillHeight}`);
      assert.ok(result.outcome.panelWidth >= 360, `Mobile 390px bottom-sheet width should span viewport, got ${result.outcome.panelWidth}`);
      assert.ok(result.outcome.actBtnHeight >= 44, `Quick action button must be >= 44px, got ${result.outcome.actBtnHeight}`);
      assert.ok(result.outcome.settingsBtnHeight >= 44, `Settings tab button must be >= 44px, got ${result.outcome.settingsBtnHeight}`);
      assert.equal(result.outcome.actionCount, '1');
      assert.equal(result.outcome.modalOpen, 'true');
      assert.equal(result.outcome.drawerHiddenAfterSelect, true);
      assert.equal(result.outcome.lateMounted, 'yes');
      assert.equal(result.outcome.lateStatus, 'active');
      assert.equal(result.outcome.addonCount, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  'TC-U8 (Real Chromium): two independent @require modular addon Userscripts in separate Isolated Worlds (997 & 998) stay strictly isolated in separate closed Shadow DOM drawers under live 3-policy CSP',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v28-u8-e2e-'));
    try {
      const distRemoteDir = path.join(tmpDir, 'dist-remote');
      const hostBuilt = buildDistRemote({
        targetDir: distRemoteDir,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        noAddons: true,
        hostVersion: '2.8.0',
      });
      assert.equal(hostBuilt.ok, true);
      const hostLibPath = path.join(distRemoteDir, 'antigravity-remote-host.lib.js');

      function writeSamplePlugin(pluginId, displayName, attrPrefix) {
        const dir = path.join(tmpDir, pluginId);
        fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
        const manifestPath = path.join(dir, 'addon.json');
        fs.writeFileSync(
          manifestPath,
          JSON.stringify({
            schemaVersion: 4,
            pluginId,
            displayName,
            version: '1.0.0',
            trustLevel: 'restricted',
            compatibility: {
              hostProfile: 'antigravity-desktop',
              hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
              minHostVersion: '2.3.0',
            },
            capabilities: ['renderer'],
            entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
            uiSlots: [{ slot: 'modal', slotId: `${pluginId}.modal`, anchor: 'modal', shadow: true }],
            isolation: { storageNamespace: pluginId, noTranslate: true, i18nSelfManaged: true },
          })
        );
        fs.writeFileSync(
          path.join(dir, 'src', 'index.js'),
          `module.exports = function activate(addonHost) {
let actCount = 0;
addonHost.ui.registerCommand('act', {
  label: '${displayName} Action',
  run() {
    actCount += 1;
    document.documentElement.setAttribute('data-${attrPrefix}-act', String(actCount));
  },
});
addonHost.ui.registerSettingsPage({
  id: 'prefs',
  title: '${displayName} Settings',
  getSchema() {
    document.documentElement.setAttribute('data-${attrPrefix}-modal', 'true');
    return { type: 'text', text: '${attrPrefix}_MODAL' };
  },
});
document.documentElement.setAttribute('data-${attrPrefix}-mounted', 'yes');
};
`
        );
        return buildAddonUserscript({
          manifestPath,
          pluginDir: dir,
          targetDir: path.join(tmpDir, `out-${pluginId}`),
          updateBaseUrl: `https://github.com/example/${pluginId}/releases/latest/download/`,
        });
      }

      const alphaBuilt = writeSamplePlugin('alpha-mod', 'Alpha Modular', 'alpha');
      const betaBuilt = writeSamplePlugin('beta-mod', 'Beta Modular', 'beta');
      assert.equal(alphaBuilt.ok, true);
      assert.equal(betaBuilt.ok, true);

      const runnerPath = path.join(tmpDir, 'chromium-u8-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { buildHostLibrarySource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

const alphaCode = fs.readFileSync(${JSON.stringify(alphaBuilt.userscriptPath)}, 'utf8');
const betaCode = fs.readFileSync(${JSON.stringify(betaBuilt.userscriptPath)}, 'utf8');
${CLICK_SHADOW_TRUSTED_HELPER}

function startStrictLiveCspServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': [
          "require-trusted-types-for 'script'; report-uri /_/csp",
          "script-src 'nonce-liveU8' 'unsafe-inline'; object-src 'none'; base-uri 'self'",
          "script-src 'nonce-liveU8' 'strict-dynamic' https:; object-src 'none'",
        ],
      });
      res.end(
        '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<script nonce="liveU8">window["ppConfig"] = { productName: "GoogleAntigravity", sealIsEnforced: true };</script>' +
        '</head><body><main id="app-root">Remote Workspace</main></body></html>'
      );
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

app.whenReady().then(async () => {
  const target = await startStrictLiveCspServer();
  const win = new BrowserWindow({
    show: false,
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    const lvl = details && details.level;
    if (lvl === 'warning' || lvl === 'error' || (typeof lvl === 'number' && lvl >= 2)) {
      consoleErrors.push(String((details && details.message) || ''));
    }
  });

  try {
    await win.loadURL(target.origin + '/workspace');
    await ensureInputReady(win);
    const hostLibCode = buildHostLibrarySource({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [target.origin] },
      allowLoopbackHttp: true,
    });

    // Sandbox A (Isolated World 997): @require host lib + alpha-mod.user.js (ZERO runtime boot overrides!)
    await win.webContents.executeJavaScriptInIsolatedWorld(997, [{ code: hostLibCode + '\\n' + alphaCode }]);
    await new Promise((r) => setTimeout(r, 120));

    // Sandbox B (Isolated World 998): @require host lib + beta-mod.user.js (slotted into closed Shadow DOM drawer!)
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: hostLibCode + '\\n' + betaCode }]);
    await new Promise((r) => setTimeout(r, 120));

    const pageWorldSeesGlobals = await win.webContents.executeJavaScript(
      'Boolean(globalThis.__addonHostKernel || globalThis.__addonHostRemoteRuntime)'
    );

    const drawerShadowClosed = await win.webContents.executeJavaScriptInIsolatedWorld(997, [
      { code: 'Boolean(document.getElementById("remote-addon-host-drawer-root") && document.getElementById("remote-addon-host-drawer-root").shadowRoot === null)' },
    ]);

    const preClick = await evalInClosedDrawerShadow(
      win,
      \`function() {
        const pill = this.querySelector('.rah-pill');
        const badgeBefore = this.querySelector('[data-rah-count-badge]').textContent;
        const alphaHasSelf = Boolean(this.querySelector('[data-host-action-plugin="alpha-mod"][data-host-action-id="act"]'));
        const alphaHasBetaLeak = Boolean(this.querySelector('[data-host-action-plugin="beta-mod"]'));
        pill.click();
        const blockedSyntheticOpen = this.querySelector('#rah-drawer-panel').hasAttribute('hidden');
        return { ok: true, badgeBefore, alphaHasSelf, alphaHasBetaLeak, blockedSyntheticOpen };
      }\`
    );

    await ensureCdp(win);
    const findAllClosedDrawerRoots = (node, acc = []) => {
      if (!node) return acc;
      const attrs = Array.isArray(node.attributes) ? node.attributes : [];
      let isHost = false;
      for (let i = 0; i < attrs.length; i += 2) {
        if (attrs[i] === 'data-addon-host-no-translate' && attrs[i + 1] === 'true') {
          isHost = true;
          break;
        }
      }
      if (isHost && Array.isArray(node.shadowRoots) && node.shadowRoots.length > 0) {
        for (const sr of node.shadowRoots) {
          if (sr.shadowRootType === 'closed') acc.push({ hostNode: node, srNode: sr });
        }
      }
      for (const ch of node.children || []) findAllClosedDrawerRoots(ch, acc);
      for (const sr of node.shadowRoots || []) findAllClosedDrawerRoots(sr, acc);
      return acc;
    };
    const evalInShadowNode = async (srNode, fnSource, argValues = []) => {
      const { object } = await win.webContents.debugger.sendCommand('DOM.resolveNode', { backendNodeId: srNode.backendNodeId });
      const { result, exceptionDetails } = await win.webContents.debugger.sendCommand('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: fnSource,
        arguments: argValues.map((v) => ({ value: v })),
        returnByValue: true,
        awaitPromise: true,
      });
      if (exceptionDetails) {
        throw new Error('evalInShadowNode failed: ' + JSON.stringify(exceptionDetails));
      }
      return result ? result.value : null;
    };
    const clickShadowNodeTrusted = async (srNode, selector, index = 0) => {
      let rect = null;
      const deadline = Date.now() + 1500;
      while (Date.now() < deadline) {
        rect = await evalInShadowNode(
          srNode,
          \`function(sel, idx) {
            const els = Array.from(this.querySelectorAll(sel));
            const el = els[idx];
            if (!el) return null;
            if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: r.width, height: r.height };
          }\`,
          [selector, Number(index)]
        );
        if (rect && rect.width > 0 && rect.height > 0) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        throw new Error('clickShadowNodeTrusted target not visible: ' + selector + '[' + index + '] -> ' + JSON.stringify(rect));
      }
      win.webContents.sendInputEvent({ type: 'mouseMove', x: rect.x, y: rect.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 60));
    };

    const { root: cdpRoot } = await win.webContents.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true });
    const allClosedRoots = findAllClosedDrawerRoots(cdpRoot);
    const drawerRoots = [];
    for (const entry of allClosedRoots) {
      const isDrawer = await evalInShadowNode(entry.srNode, 'function() { return Boolean(this.querySelector("#rah-drawer-panel")); }');
      if (isDrawer) drawerRoots.push(entry.srNode);
    }
    const totalClosedDrawerRoots = drawerRoots.length;
    const secondarySr = drawerRoots[drawerRoots.length - 1];

    let outcome = { ...(preClick || { ok: false }), drawerShadowClosed, totalClosedDrawerRoots };
    if (outcome.ok && totalClosedDrawerRoots === 2 && secondarySr) {
      const betaInfo = await evalInShadowNode(
        secondarySr,
        \`function() {
          return {
            betaBadge: this.querySelector('[data-rah-count-badge]').textContent,
            betaHasSelf: Boolean(this.querySelector('[data-host-action-plugin="beta-mod"][data-host-action-id="act"]')),
            betaHasAlphaLeak: Boolean(this.querySelector('[data-host-action-plugin="alpha-mod"]')),
          };
        }\`
      );
      await clickShadowNodeTrusted(secondarySr, '.rah-pill', 0);
      await clickShadowNodeTrusted(secondarySr, '[data-host-action-plugin="beta-mod"][data-host-action-id="act"]', 0);
      await clickShadowNodeTrusted(secondarySr, '.rah-tab', 1);
      await clickShadowNodeTrusted(secondarySr, '[data-settings-tab-plugin="beta-mod"][data-settings-tab-id="prefs"]', 0);
      const closedAfterB = await evalInShadowNode(
        secondarySr,
        \`function() {
          return this.querySelector('#rah-drawer-panel').hasAttribute('hidden');
        }\`
      );
      const postClick = await win.webContents.executeJavaScriptInIsolatedWorld(997, [
        {
          code: \`(() => ({
            drawerCount: document.querySelectorAll('#remote-addon-host-drawer-root').length,
            dockCount: document.querySelectorAll('#remote-addon-host-slot-dock').length,
            mountedAttr: document.documentElement.getAttribute('data-remote-addon-host-plugins'),
            alphaMounted: document.documentElement.getAttribute('data-alpha-mounted'),
            betaMounted: document.documentElement.getAttribute('data-beta-mounted'),
            alphaAct: document.documentElement.getAttribute('data-alpha-act'),
            betaAct: document.documentElement.getAttribute('data-beta-act'),
            alphaModal: document.documentElement.getAttribute('data-alpha-modal'),
            betaModal: document.documentElement.getAttribute('data-beta-modal'),
          }))()\`,
        },
      ]);
      outcome = { ...outcome, ...betaInfo, closedAfterB, ...postClick };
    }

    process.stdout.write(JSON.stringify({ outcome, pageWorldSeesGlobals, consoleErrors }) + '\\n');
    win.destroy();
    target.srv.close();
    app.exit(0);
  } catch (err) {
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    target.srv.close();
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
      const result = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(result.consoleErrors, [], `Expected 0 CSP/console errors, got: ${JSON.stringify(result.consoleErrors)}`);
      assert.equal(result.pageWorldSeesGlobals, false);
      assert.equal(result.outcome.ok, true);
      assert.equal(result.outcome.blockedSyntheticOpen, true, 'Synthetic pill.click() must be blocked by isTrusted guard');
      assert.equal(result.outcome.drawerCount, 1);
      assert.equal(result.outcome.totalClosedDrawerRoots, 2, 'Separate isolated worlds must mount independent closed Shadow DOM drawers');
      assert.equal(result.outcome.dockCount, 1);
      assert.equal(result.outcome.mountedAttr, 'beta-mod', 'Isolated World 998 must not merge unauthenticated peer state from World 997');
      assert.equal(result.outcome.badgeBefore, '1/1');
      assert.equal(result.outcome.alphaHasSelf, true);
      assert.equal(result.outcome.alphaHasBetaLeak, false);
      assert.equal(result.outcome.betaBadge, '1/1');
      assert.equal(result.outcome.betaHasSelf, true);
      assert.equal(result.outcome.betaHasAlphaLeak, false);
      assert.equal(result.outcome.alphaMounted, 'yes');
      assert.equal(result.outcome.betaMounted, 'yes');
      assert.equal(result.outcome.alphaAct, null);
      assert.equal(result.outcome.betaAct, '1');
      assert.equal(result.outcome.alphaModal, null);
      assert.equal(result.outcome.betaModal, 'true');
      assert.equal(result.outcome.closedAfterB, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  'TC-V375-MOBILE-E2E (Real Chromium 390x844): pill clears bottom composer, fallback statusbar stows in drawer and pins safely at bottom above composer with pill lifted cleanly above it, backdrop closes sheet',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v375-mobile-e2e-'));
    try {
      const runnerPath = path.join(tmpDir, 'chromium-mobile-ux-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { buildHostLibrarySource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

${CLICK_SHADOW_TRUSTED_HELPER}

function startMobileChatServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': [
          "require-trusted-types-for 'script'; report-uri /_/csp",
          "script-src 'nonce-liveMob99' 'unsafe-inline'; object-src 'none'; base-uri 'self'",
          "script-src 'nonce-liveMob99' 'strict-dynamic' https:; object-src 'none'",
        ],
      });
      res.end([
        '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1">',
        '<style>',
        '*{box-sizing:border-box}html,body{margin:0;padding:0;height:100%;background:#121316;color:#e5e7eb;font-family:system-ui,-apple-system,sans-serif}',
        'header{position:fixed;top:0;left:0;right:0;height:52px;display:flex;align-items:center;padding:0 16px;background:#181a1f;border-bottom:1px solid #262930;font-weight:600;z-index:10}',
        'main{padding:68px 16px 124px;font-size:14px;line-height:1.6}',
        '.msg{padding:12px 14px;border-radius:12px;background:#1c1f26;margin-bottom:12px}',
        '[data-testid="agent-input-box"]{position:fixed;left:8px;right:8px;bottom:8px;height:100px;background:#1b1e24;border:1px solid #303540;border-radius:16px;padding:10px 12px;display:flex;flex-direction:column;justify-content:space-between;z-index:20}',
        'textarea{width:100%;height:46px;resize:none;border:none;background:transparent;color:#f3f4f6;font-size:14px;outline:none}',
        '.composer-foot{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#9ca3af}',
        '.send-btn{width:32px;height:32px;border-radius:999px;border:none;background:#374151;color:#fff}',
        '</style>',
        '<script nonce="liveMob99">window["ppConfig"]={productName:"GoogleAntigravity",sealIsEnforced:true,deleteIsEnforced:true};</script>',
        '</head><body>',
        '<header>Remote Chat Session</header>',
        '<main><div class="msg">Recent conversation turn cleanly readable above composer and floating pill.</div></main>',
        '<div data-testid="agent-input-box"><textarea id="chat-input" placeholder="Ask anything..."></textarea><div class="composer-foot"><span>+ Gemini Model</span><button class="send-btn" type="button">→</button></div></div>',
        '</body></html>'
      ].join(''));
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

async function saveShot(win, shotDir, fileName) {
  if (!shotDir) return;
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shotDir, fileName), img.toPNG());
}

app.whenReady().then(async () => {
  const target = await startMobileChatServer();
  const shotDir = process.env.EXTENRA_MOBILE_SHOT_DIR || '';
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    const lvl = details && details.level;
    if (lvl === 'warning' || lvl === 'error' || (typeof lvl === 'number' && lvl >= 2)) {
      consoleErrors.push(String((details && details.message) || ''));
    }
  });
  try {
    await win.loadURL(target.origin + '/workspace');
    if (shotDir) {
      win.showInactive();
      win.webContents.focus();
      await new Promise((r) => setTimeout(r, 140));
    } else {
      await ensureInputReady(win);
    }

    const hostLibCode = buildHostLibrarySource({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [target.origin] },
      allowLoopbackHttp: true,
    });
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: hostLibCode }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const rt = globalThis.__addonHostRemoteRuntime;
        rt.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'mobile-statusbar-demo',
            displayName: 'Mobile Statusbar',
            version: '1.0.0',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
            uiSlots: [{ slot: 'status-bar', slotId: 'mobile-statusbar-demo.root', anchor: 'status-bar', shadow: true }],
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function(module) {
              module.exports = function(addonHost) {
                const root = addonHost.ui.mountCanvas('mobile-statusbar-demo.root');
                if (root) {
                  const card = document.createElement('div');
                  card.id = 'mob-sb-widget';
                  card.style.cssText = 'box-sizing:border-box;padding:8px 10px;border-radius:10px;background:#111827;border:1px solid rgba(255,255,255,0.14);color:#e5e7eb;font-size:11.5px;display:flex;justify-content:space-between;align-items:center;gap:8px;width:100%';
                  card.textContent = 'Host Bridge: Connected · Cache 82% · Quota OK';
                  root.appendChild(card);
                }
                for (const act of ['settings', 'quota', 'refresh', 'compact', 'update']) {
                  addonHost.ui.registerCommand('sb-' + act, { label: 'Statusbar: ' + act, run() {} });
                }
              };
            });
          },
        });
        rt.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'mobile-mcp-demo',
            displayName: 'Antigravity MCP Manager',
            version: '4.6.4',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function(module) {
              module.exports = function(addonHost) {
                addonHost.ui.registerCommand('mcp-open', { label: 'MCP: Settings', run() {} });
                addonHost.ui.registerCommand('mcp-sync', { label: 'MCP: Sync', run() {} });
              };
            });
          },
        });
        rt.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'mobile-translator-demo',
            displayName: 'Antigravity KO Translator',
            version: '3.4.3',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function(module) {
              module.exports = function(addonHost) {
                addonHost.ui.registerCommand('ko-toggle', { label: 'Translator: Toggle', run() {} });
                addonHost.ui.registerCommand('ko-settings', { label: 'Translator: Settings', run() {} });
              };
            });
          },
        });
        const boot = await rt.bootRemoteWebHost();
        if (!boot.ok) throw new Error('BOOT_FAILED:' + boot.reason);
      })()\`,
    }]);
    await new Promise((r) => setTimeout(r, 80));

    const sbQuery = '(() => { const el = document.querySelector("[data-remote-addon-host-slot-host=status-bar]")?.firstElementChild; if (!el) return { missing: true, top: 0, bottom: 0, width: 0, height: 0 }; const r = el.getBoundingClientRect(); return { missing: false, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; })()';

    // 1. Closed state measurements + click through to composer textarea
    const composerRect = await win.webContents.executeJavaScript('(() => { const r = document.querySelector("[data-testid=agent-input-box]").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width }; })()');
    const pillRectClosed = await evalInClosedDrawerShadow(win, 'function(){ const r = this.querySelector(".rah-pill").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }');
    const sbRectClosed = await win.webContents.executeJavaScript(sbQuery);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 60, y: Math.round(composerRect.top + 25) });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 60, y: Math.round(composerRect.top + 25), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 60, y: Math.round(composerRect.top + 25), button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 60));
    const composerFocused = await win.webContents.executeJavaScript('document.activeElement && document.activeElement.id === "chat-input"');
    await saveShot(win, shotDir, 'mobile-closed.png');

    // 2. Open drawer state under 3-addon overflow: header & tabs must NEVER collapse to 0px
    await clickShadowTrusted(win, 998, '.rah-pill', 0);
    const panelRectOpen = await evalInClosedDrawerShadow(win, 'function(){ const r = this.querySelector("#rah-drawer-panel").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; }');
    const headerRectOpen = await evalInClosedDrawerShadow(win, 'function(){ const r = this.querySelector(".rah-header").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }');
    const tabsRectOpen = await evalInClosedDrawerShadow(win, 'function(){ const r = this.querySelector(".rah-tabs").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }');
    const bridgeTabRectOpen = await evalInClosedDrawerShadow(win, 'function(){ const el = this.querySelectorAll(".rah-tab")[3]; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height }; }');
    const sbRectOpen = await win.webContents.executeJavaScript(sbQuery);
    await saveShot(win, shotDir, 'mobile-drawer-open.png');

    // Switch to Host Bridge tab and confirm pairing input is visible
    await clickShadowTrusted(win, 998, '.rah-tab', 3);
    const bridgeInputRect = await evalInClosedDrawerShadow(win, 'function(){ const el = this.querySelector("[data-rah-bridge-pairing-input]"); const r = el ? el.getBoundingClientRect() : { width: 0, height: 0 }; return { width: r.width, height: r.height }; }');
    await saveShot(win, shotDir, 'mobile-bridge-tab.png');

    // 3. Pin to bottom above composer + tap backdrop to dismiss drawer
    await clickShadowTrusted(win, 998, '[data-rah-dock-pin-toggle="1"]', 0);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 25, y: 20 });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 25, y: 20, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 25, y: 20, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 120));
    const drawerHiddenAfterBackdrop = await evalInClosedDrawerShadow(win, 'function(){ return this.querySelector("#rah-drawer-panel").hasAttribute("hidden"); }');
    const pillRectPinned = await evalInClosedDrawerShadow(win, 'function(){ const r = this.querySelector(".rah-pill").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, width: r.width, height: r.height }; }');
    const sbRectPinned = await win.webContents.executeJavaScript(sbQuery);
    const dockModePinned = await win.webContents.executeJavaScript('document.getElementById("remote-addon-host-slot-dock").getAttribute("data-rah-dock-mode")');
    await win.webContents.executeJavaScript('document.activeElement && typeof document.activeElement.blur === "function" && document.activeElement.blur()');
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 60, y: Math.round(composerRect.top + 25) });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: 60, y: Math.round(composerRect.top + 25), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: 60, y: Math.round(composerRect.top + 25), button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 60));
    const composerFocusedPinned = await win.webContents.executeJavaScript('document.activeElement && document.activeElement.id === "chat-input"');
    await saveShot(win, shotDir, 'mobile-bottom-pinned.png');

    process.stdout.write(JSON.stringify({
      consoleErrors,
      composerRect,
      pillRectClosed,
      sbRectClosed,
      composerFocused,
      panelRectOpen,
      headerRectOpen,
      tabsRectOpen,
      bridgeTabRectOpen,
      bridgeInputRect,
      sbRectOpen,
      drawerHiddenAfterBackdrop,
      pillRectPinned,
      sbRectPinned,
      dockModePinned,
      composerFocusedPinned,
    }) + '\\n');
    win.destroy();
    target.srv.close();
    app.exit(0);
  } catch (err) {
    if (consoleErrors.length) process.stderr.write('CONSOLE_ERRORS:' + JSON.stringify(consoleErrors) + '\\n');
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    target.srv.close();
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
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(out.consoleErrors, [], `Expected 0 console/CSP errors, got: ${JSON.stringify(out.consoleErrors)}`);
      assert.equal(out.sbRectClosed.missing, false, 'Mounted statusbar slot wrapper must exist');
      assert.ok(out.pillRectClosed.height >= 44, `Pill height >= 44px, got ${out.pillRectClosed.height}`);
      assert.ok(
        out.pillRectClosed.bottom <= out.composerRect.top,
        `Closed pill (${out.pillRectClosed.bottom}) must sit cleanly above composer (${out.composerRect.top})`
      );
      assert.equal(out.sbRectClosed.height, 0, 'Stowed fallback statusbar must take 0px while drawer is closed');
      assert.equal(out.composerFocused, true, 'Composer textarea underneath transparent .rah-shell must remain directly clickable');
      assert.ok(out.panelRectOpen.width >= 360, `Mobile drawer width must span viewport, got ${out.panelRectOpen.width}`);
      assert.ok(out.headerRectOpen.height >= 44, `Drawer header must not collapse under addon overflow, got ${out.headerRectOpen.height}`);
      assert.ok(out.tabsRectOpen.height >= 44, `Tab strip (.rah-tabs) must not collapse under 3-addon overflow, got ${out.tabsRectOpen.height}`);
      assert.ok(
        out.bridgeTabRectOpen.height >= 44 && out.bridgeTabRectOpen.width >= 50 && out.bridgeTabRectOpen.right <= out.panelRectOpen.right + 2,
        `Host Bridge tab must remain visible inside drawer bounds (${JSON.stringify(out.bridgeTabRectOpen)} vs panel right ${out.panelRectOpen.right})`
      );
      assert.ok(out.bridgeInputRect.height >= 24 && out.bridgeInputRect.width >= 100, 'Host Bridge pairing code input must render cleanly when tab is selected');
      assert.ok(out.sbRectOpen.width >= 300 && out.sbRectOpen.height > 0, 'Statusbar must expand cleanly at full width inside open drawer');
      assert.equal(out.drawerHiddenAfterBackdrop, true, 'Tapping outside backdrop must dismiss bottom-sheet drawer');
      assert.equal(out.dockModePinned, 'pinned');
      assert.ok(
        out.sbRectPinned.bottom <= out.composerRect.top && out.sbRectPinned.top >= out.composerRect.top - 180,
        `Pinned statusbar (${out.sbRectPinned.top}..${out.sbRectPinned.bottom}) must sit at bottom cleanly above composer (${out.composerRect.top})`
      );
      assert.ok(
        out.pillRectPinned.bottom <= out.sbRectPinned.top,
        `Floating pill (${out.pillRectPinned.bottom}) must lift cleanly above bottom-pinned statusbar (${out.sbRectPinned.top})`
      );
      assert.equal(out.composerFocusedPinned, true, 'Composer textarea must remain directly clickable while statusbar is bottom-pinned');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  'TC-V380-SETTINGS-E2E (Real Chromium 390x844): inline composer mount, hidden floating pill when Settings chrome exists, Settings sidebar Addon Manager entry opens sheet',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v380-settings-e2e-'));
    try {
      const runnerPath = path.join(tmpDir, 'chromium-v380-settings-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { buildHostLibrarySource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

${CLICK_SHADOW_TRUSTED_HELPER}

function startWorkspaceWithSettingsServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': [
          "require-trusted-types-for 'script'; report-uri /_/csp",
          "script-src 'nonce-v380Mob' 'unsafe-inline'; object-src 'none'; base-uri 'self'",
          "script-src 'nonce-v380Mob' 'strict-dynamic' https:; object-src 'none'",
        ],
      });
      res.end([
        '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1">',
        '<style>',
        '*{box-sizing:border-box}html,body{margin:0;padding:0;height:100%;background:#121316;color:#e5e7eb;font-family:system-ui,-apple-system,sans-serif}',
        'header{position:fixed;top:0;left:0;right:0;height:52px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#181a1f;border-bottom:1px solid #262930;font-weight:600;z-index:10}',
        'main{padding:68px 16px 150px;font-size:14px;line-height:1.6}',
        '.msg{padding:12px 14px;border-radius:12px;background:#1c1f26;margin-bottom:12px}',
        '[data-testid="agent-input-box"]{position:fixed;left:8px;right:8px;bottom:8px;min-height:96px;background:#1b1e24;border:1px solid #303540;border-radius:16px;padding:10px 12px;display:flex;flex-direction:column;gap:8px;z-index:20}',
        '[data-lexical-editor="true"]{min-height:42px;color:#f3f4f6;font-size:14px;outline:none}',
        '.composer-foot{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#9ca3af}',
        '.settings-modal-container{position:fixed;inset:48px 12px 120px;background:#181a1f;border:1px solid #303540;border-radius:16px;display:none;z-index:1000;overflow:hidden}',
        '.settings-modal-container.open{display:flex;flex-direction:column}',
        '[data-testid="settings-sidebar"]{padding:10px;border-bottom:1px solid #262930;display:flex;flex-direction:column;gap:6px}',
        '.nav-row{display:block;width:100%}',
        '.nav-btn{width:100%;padding:8px 10px;border-radius:8px;border:none;background:transparent;color:#e5e7eb;text-align:left;cursor:pointer;font-size:13px}',
        '</style>',
        '<script nonce="v380Mob">window["ppConfig"]={productName:"GoogleAntigravity",sealIsEnforced:true,deleteIsEnforced:true};</script>',
        '</head><body>',
        '<header><span>Remote Chat</span><button id="open-settings" data-testid="settings-button" type="button">⚙ Settings</button></header>',
        '<main><div class="msg">Workspace iframe &amp; inline composer layout test.</div></main>',
        '<div id="settings-dialog" role="dialog" class="settings-modal-container">',
        '  <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid #262930"><strong>Settings</strong><button id="close-settings" type="button">✕</button></div>',
        '  <div data-testid="settings-sidebar"><div>',
        '    <div class="nav-row"><button type="button" data-testid="settings-nav-item-general" class="nav-btn">General</button></div>',
        '    <div class="nav-row"><button type="button" data-testid="settings-nav-item-appearance" class="nav-btn">Appearance</button></div>',
        '  </div></div>',
        '</div>',
        '<div data-testid="agent-input-box">',
        '  <div role="combobox" contenteditable="true" data-lexical-editor="true" aria-label="Message input"></div>',
        '  <div class="composer-foot"><span>+ Gemini Model</span><span>Send</span></div>',
        '</div>',
        '<script nonce="v380Mob">',
        'document.getElementById("open-settings").addEventListener("click", () => { document.getElementById("settings-dialog").classList.add("open"); });',
        'document.getElementById("close-settings").addEventListener("click", () => { document.getElementById("settings-dialog").classList.remove("open"); });',
        '</script>',
        '</body></html>'
      ].join(''));
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

async function saveShot(win, shotDir, fileName) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shotDir, fileName), img.toPNG());
}

app.whenReady().then(async () => {
  const target = await startWorkspaceWithSettingsServer();
  const shotDir = process.env.EXTENRA_V380_SHOT_DIR || '';
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    const lvl = details && details.level;
    if (lvl === 'warning' || lvl === 'error' || (typeof lvl === 'number' && lvl >= 2)) {
      consoleErrors.push(String((details && details.message) || ''));
    }
  });
  try {
    await win.loadURL(target.origin + '/web/2.36.0/?iframe=true');
    if (shotDir) {
      win.showInactive();
      win.webContents.focus();
      await new Promise((r) => setTimeout(r, 140));
    } else {
      await ensureInputReady(win);
    }

    const hostLibCode = buildHostLibrarySource({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [target.origin], locale: 'ko' },
      allowLoopbackHttp: true,
    });
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: hostLibCode }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const rt = globalThis.__addonHostRemoteRuntime;
        rt.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'inline-sb-e2e',
            displayName: 'Inline Statusbar',
            version: '1.0.0',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
            permissions: { dom: { anchors: ['active-composer'] } },
            uiSlots: [{ slot: 'status-bar', slotId: 'inline-sb-e2e.root', anchor: 'active-composer', shadow: false }],
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function(module) {
              module.exports = function(addonHost) {
                const root = addonHost.dom.mountSlot('inline-sb-e2e.root');
                if (root) {
                  const bar = document.createElement('div');
                  bar.id = 'inline-sb-card';
                  bar.style.cssText = 'padding:6px 10px;border-radius:8px;background:#111827;border:1px solid rgba(255,255,255,0.14);color:#e5e7eb;font-size:11px;display:flex;justify-content:space-between;width:100%';
                  bar.textContent = '컨텍스트 31% · 캐시 98%';
                  root.appendChild(bar);
                }
              };
            });
          },
        });
        await rt.bootRemoteWebHost({ packedAddons: [] });
      })();\`,
    }]);
    await new Promise((r) => setTimeout(r, 150));

    const initialDom = await win.webContents.executeJavaScript(\`(() => {
      const composer = document.querySelector('[data-testid="agent-input-box"]');
      const slotHost = document.querySelector('[data-addon-host-owner="inline-sb-e2e"][data-addon-host-slot="inline-sb-e2e.root"]');
      const inlineCard = slotHost && slotHost.shadowRoot ? slotHost.shadowRoot.querySelector('#inline-sb-card') : document.getElementById('inline-sb-card');
      const dock = document.getElementById('remote-addon-host-slot-dock');
      const settingsBtn = document.querySelector('[data-testid="settings-button"]');
      const sRect = settingsBtn ? settingsBtn.getBoundingClientRect() : null;
      return {
        mountedInsideComposer: Boolean(composer && slotHost && inlineCard && composer.contains(slotHost)),
        mountedInsideShadow: Boolean(slotHost && slotHost.shadowRoot && inlineCard),
        mountedInDock: Boolean(dock && slotHost && dock.contains(slotHost)),
        settingsBtnCenter: sRect ? { x: Math.round(sRect.left + sRect.width / 2), y: Math.round(sRect.top + sRect.height / 2) } : null,
      };
    })()\`);
    const pillInitial = await evalInClosedDrawerShadow(win, 'function(){ const pill = this.querySelector(".rah-pill"); return { pillHidden: Boolean(pill && pill.hasAttribute("hidden")), pillDisplayNone: Boolean(pill && getComputedStyle(pill).display === "none") }; }');
    const initialState = { ...initialDom, ...pillInitial };
    await saveShot(win, shotDir, 'inline-composer.png');

    // Open Settings modal with real trusted pointer click
    const sc = initialState.settingsBtnCenter;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: sc.x, y: sc.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: sc.x, y: sc.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: sc.x, y: sc.y, button: 'left', clickCount: 1 });
    await new Promise((r) => setTimeout(r, 160));

    const navInfo = await win.webContents.executeJavaScript(\`(() => {
      const sidebar = document.querySelector('[data-testid="settings-sidebar"]');
      const navBtn = sidebar ? sidebar.querySelector('[data-rah-settings-nav="1"]') : null;
      const rect = navBtn ? navBtn.getBoundingClientRect() : null;
      return {
        injected: Boolean(navBtn),
        label: navBtn ? navBtn.textContent : '',
        center: rect ? { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) } : null,
      };
    })()\`);
    await saveShot(win, shotDir, 'settings-nav-entry.png');

    // Click injected Addon Manager nav item inside Settings sidebar
    if (navInfo.center) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: navInfo.center.x, y: navInfo.center.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: navInfo.center.x, y: navInfo.center.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: navInfo.center.x, y: navInfo.center.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 160));
    }

    const drawerOpenedFromSettings = await evalInClosedDrawerShadow(win, 'function(){ const shell = this.querySelector(".rah-shell"); const panel = this.querySelector("#rah-drawer-panel"); const rect = panel ? panel.getBoundingClientRect() : null; return { dataOpen: shell ? shell.getAttribute("data-open") : null, panelVisible: Boolean(rect && rect.width >= 300 && rect.height >= 120) }; }');
    await saveShot(win, shotDir, 'addon-manager-from-settings.png');

    process.stdout.write(JSON.stringify({
      consoleErrors,
      initialState,
      navInfo,
      drawerOpenedFromSettings,
    }) + '\\n');
    win.destroy();
    target.srv.close();
    app.exit(0);
  } catch (err) {
    if (consoleErrors.length) process.stderr.write('CONSOLE_ERRORS:' + JSON.stringify(consoleErrors) + '\\n');
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    target.srv.close();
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
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(out.consoleErrors, [], `Expected 0 CSP/console errors, got: ${JSON.stringify(out.consoleErrors)}`);
      assert.equal(out.initialState.mountedInsideComposer, true, 'Statusbar must mount inline inside [data-testid="agent-input-box"]');
      assert.equal(out.initialState.mountedInsideShadow, true, 'Restricted dynamic addon slot must stay isolated in Shadow DOM');
      assert.equal(out.initialState.mountedInDock, false, 'Statusbar must not fall back to .rah-dock when [data-testid="agent-input-box"] exists');
      assert.equal(out.initialState.pillHidden, true, 'Floating .rah-pill must hide when native Settings host is present');
      assert.equal(out.initialState.pillDisplayNone, true);
      assert.equal(out.navInfo.injected, true, 'Settings sidebar must receive [data-rah-settings-nav="1"]');
      assert.match(out.navInfo.label, /애드온 관리/);
      assert.equal(out.drawerOpenedFromSettings.dataOpen, 'true', 'Clicking Settings nav entry must open Addon Manager sheet');
      assert.equal(out.drawerOpenedFromSettings.panelVisible, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  'TC-V380-MOBILE-SHEET-E2E (Real Chromium 390x844): tall v3 modal fits above bottom without clipping/title squish, mobile Settings sheet injects Addon Manager after Provide Feedback, and drawer renders full Korean copy',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v380-mob-sheet-'));
    try {
      const runnerPath = path.join(tmpDir, 'chromium-v380-mobile-sheet-runner.cjs');
      fs.writeFileSync(
        runnerPath,
        `'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require(${JSON.stringify(path.resolve(__dirname, '../../src/profiles/antigravity-remote-web'))});
const { buildHostLibrarySource } = require(${JSON.stringify(path.resolve(__dirname, '../../scripts/build-remote'))});

app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');

${CLICK_SHADOW_TRUSTED_HELPER}

function startMobileSettingsSheetServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': [
          "require-trusted-types-for 'script'; report-uri /_/csp",
          "script-src 'nonce-v380Sheet' 'unsafe-inline'; object-src 'none'; base-uri 'self'",
          "script-src 'nonce-v380Sheet' 'strict-dynamic' https:; object-src 'none'",
        ],
      });
      res.end([
        '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1">',
        '<style>',
        '*{box-sizing:border-box}html,body{margin:0;padding:0;height:100%;background:#121316;color:#e5e7eb;font-family:system-ui,-apple-system,sans-serif}',
        'header{position:fixed;top:0;left:0;right:0;height:48px;display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#181a1f;border-bottom:1px solid #262930;z-index:10}',
        'main{position:fixed;top:48px;left:0;right:0;bottom:0;overflow:auto;padding:16px}',
        '#mob-sheet{position:fixed;left:0;right:0;bottom:0;top:52px;background:#181a1f;border-top-left-radius:16px;border-top-right-radius:16px;display:none;flex-direction:column;z-index:1000}',
        '#mob-sheet.open{display:flex}',
        '.sheet-list{flex:1;overflow-y:auto;padding:8px 0;display:flex;flex-direction:column;gap:2px}',
        '.nav-row-btn{display:flex;align-items:center;gap:6px;margin:0 4px;padding:10px 12px;border-radius:8px;border:none;background:transparent;color:#f3f4f6;text-align:left;cursor:pointer;font-size:14px}',
        '.nav-span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.sheet-footer{border-top:1px solid #262930;padding:4px}',
        '</style>',
        '<script nonce="v380Sheet">window["ppConfig"]={productName:"GoogleAntigravity",sealIsEnforced:true,deleteIsEnforced:true};</script>',
        '</head><body>',
        '<header><span>노트북</span><button id="open-mob-settings" type="button">⚙</button></header>',
        '<main><div data-testid="conversation-view">Mobile workspace content</div></main>',
        '<div id="mob-sheet" role="dialog" class="mobile-sheet">',
        '  <div class="sheet-list" id="mob-sheet-list">',
        '    <div style="padding:12px 16px 4px;color:#9ca3af;font-size:13px">설정</div>',
        '    <button type="button" data-testid="settings-nav-item-General" class="nav-row-btn"><span class="nav-span">일반</span><svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M9 6l6 6-6 6"/></svg></button>',
        '    <button type="button" data-testid="settings-nav-item-Provide Feedback" class="nav-row-btn"><span class="nav-span">피드백 보내기</span><svg width="20" height="20" viewBox="0 0 24 24"><path fill="currentColor" d="M9 6l6 6-6 6"/></svg></button>',
        '  </div>',
        '  <div class="sheet-footer" id="mob-sheet-footer">',
        '    <button type="button" data-testid="settings-nav-item-Account" class="nav-row-btn"><span class="nav-span">계정</span></button>',
        '  </div>',
        '</div>',
        '<script nonce="v380Sheet">',
        'document.getElementById("open-mob-settings").addEventListener("click", () => { document.getElementById("mob-sheet").classList.add("open"); });',
        '</script>',
        '</body></html>'
      ].join(''));
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({ srv, origin: 'http://127.0.0.1:' + addr.port });
    });
  });
}

async function saveShot(win, shotDir, fileName) {
  if (!shotDir) return;
  fs.mkdirSync(shotDir, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(shotDir, fileName), img.toPNG());
}

app.whenReady().then(async () => {
  const target = await startMobileSettingsSheetServer();
  const shotDir = process.env.EXTENRA_V380_SHOT_DIR || '';
  const win = new BrowserWindow({
    show: false,
    frame: false,
    width: 390,
    height: 844,
    useContentSize: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  const consoleErrors = [];
  win.webContents.on('console-message', (details) => {
    const lvl = details && details.level;
    if (lvl === 'warning' || lvl === 'error' || (typeof lvl === 'number' && lvl >= 2)) {
      consoleErrors.push(String((details && details.message) || ''));
    }
  });
  try {
    await win.loadURL(target.origin + '/web/2.36.0/?iframe=true');
    if (shotDir) {
      win.showInactive();
      win.webContents.focus();
      await new Promise((r) => setTimeout(r, 140));
    } else {
      await ensureInputReady(win);
    }

    const hostLibCode = buildHostLibrarySource({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [target.origin] },
      allowLoopbackHttp: true,
    });
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: '(() => { const orig = Element.prototype.attachShadow; const map = new WeakMap(); Element.prototype.attachShadow = function(init) { const sr = orig.call(this, init); map.set(this, sr); return sr; }; globalThis.__e2eClosedShadows = map; })();',
    }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: hostLibCode }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const rt = globalThis.__addonHostRemoteRuntime;
        rt.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'ko-modal-e2e',
            displayName: 'Antigravity Korean Thought & UI Translator',
            version: '3.4.3',
            apiVersion: 3,
            sourceSchemaVersion: 4,
            trustLevel: 'restricted',
            capabilities: ['renderer'],
            permissions: {},
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function(module) {
              module.exports = function(ctx) {
                const sectionChildren = [];
                for (let i = 1; i <= 8; i += 1) {
                  sectionChildren.push({
                    type: 'section',
                    id: 'e2e-sec-' + i,
                    title: '설정 섹션 ' + i,
                    children: [
                      { type: 'text', id: 'e2e-sec-txt-' + i, text: '모바일 번역 옵션 상세 항목 ' + i },
                    ],
                  });
                }
                sectionChildren.push({
                  type: 'row',
                  id: 'e2e-foot-row',
                  children: [
                    { type: 'button', id: 'e2e-cancel-btn', label: '취소', actionId: 'cancel' },
                    { type: 'button', id: 'e2e-save-btn', label: '저장 및 적용', variant: 'primary', actionId: 'save' },
                  ],
                });
                const modal = ctx.ui.openModal({
                  title: '한국어 번역 설정',
                  placement: { zone: 'surface-center', width: 516 },
                  tree: {
                    type: 'stack',
                    id: 'e2e-mob-root',
                    children: sectionChildren,
                  },
                });
                modal.reposition();
                globalThis.__e2eCloseModal = () => modal.close();
              };
            });
          },
        });
        const boot = await rt.bootRemoteWebHost({ packedAddons: [] });
        if (boot && boot.controller) boot.controller.setHostLocale('ko');
      })();\`,
    }]);
    await new Promise((r) => setTimeout(r, 180));

    const modalCheck = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const dlg = document.querySelector('dialog[data-addon-host-modal-dialog="1"]');
        const dRect = dlg ? dlg.getBoundingClientRect() : null;
        const sh = dlg ? dlg.firstElementChild : null;
        const sr = sh ? (sh.shadowRoot || (globalThis.__e2eClosedShadows && globalThis.__e2eClosedShadows.get(sh)) || null) : null;
        const titleEl = sr ? sr.querySelector('.ag-ui-title') : null;
        const tRect = titleEl ? titleEl.getBoundingClientRect() : null;
        const bodyEl = sr ? sr.querySelector('.ag-ui-body') : null;
        if (bodyEl) bodyEl.scrollTop = bodyEl.scrollHeight;
        const canvasHost = (sh ? sh.querySelector('.ag-overlay-canvas-host') : null) || (sr ? sr.querySelector('.ag-overlay-canvas-host') : null);
        const canvasSr = canvasHost ? (canvasHost.shadowRoot || (globalThis.__e2eClosedShadows && globalThis.__e2eClosedShadows.get(canvasHost)) || null) : null;
        const saveBtn = (canvasSr ? canvasSr.getElementById('e2e-save-btn') : null) || (sr ? (sr.getElementById('e2e-save-btn') || sr.querySelector('[data-ag-node-id="e2e-save-btn"]')) : null);
        const sRect = saveBtn ? saveBtn.getBoundingClientRect() : null;
        return {
          dialogBottom: dRect ? dRect.bottom : -1,
          dialogTop: dRect ? dRect.top : -1,
          titleText: titleEl ? titleEl.textContent : '',
          titleWidth: tRect ? tRect.width : 0,
          titleScrollWidth: titleEl ? titleEl.scrollWidth : 0,
          titleClientWidth: titleEl ? titleEl.clientWidth : 0,
          saveBottom: sRect ? sRect.bottom : -1,
        };
      })()\`,
    }]);
    await saveShot(win, shotDir, 'modal-mobile-fit.png');

    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: 'if (typeof globalThis.__e2eCloseModal === "function") globalThis.__e2eCloseModal();',
    }]);
    await win.webContents.executeJavaScript('document.getElementById("open-mob-settings").click();');
    await new Promise((r) => setTimeout(r, 180));

    const sheetCheck = await win.webContents.executeJavaScript(\`(() => {
      const list = document.getElementById('mob-sheet-list');
      const footer = document.getElementById('mob-sheet-footer');
      const navBtn = list ? list.querySelector('[data-rah-settings-nav="1"]') : null;
      const r = navBtn ? navBtn.getBoundingClientRect() : null;
      return {
        injectedInList: Boolean(navBtn),
        injectedInFooter: Boolean(footer && footer.querySelector('[data-rah-settings-nav="1"]')),
        hasChevronSvg: Boolean(navBtn && navBtn.querySelector('svg')),
        label: navBtn ? navBtn.textContent : '',
        center: r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null,
      };
    })()\`);
    await saveShot(win, shotDir, 'mobile-settings-sheet.png');

    if (sheetCheck.center) {
      win.webContents.sendInputEvent({ type: 'mouseMove', x: sheetCheck.center.x, y: sheetCheck.center.y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: sheetCheck.center.x, y: sheetCheck.center.y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: sheetCheck.center.x, y: sheetCheck.center.y, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 180));
    }
    await clickShadowTrusted(win, 998, '[data-rah-tab="bridge"]', 0);
    await new Promise((r) => setTimeout(r, 80));

    const drawerKo = await evalInClosedDrawerShadow(win, 'function(){ const tabs = Array.from(this.querySelectorAll(".rah-tab")).map(t=>t.textContent); const card = this.querySelector("[data-rah-bridge-card]"); const status = card ? card.querySelector("[data-rah-bridge-status]").textContent : ""; return { dataOpen: this.querySelector(".rah-shell").getAttribute("data-open"), tabs, cardTitle: card ? card.querySelector("strong").textContent : "", status }; }');
    await saveShot(win, shotDir, 'drawer-ko-bridge.png');

    process.stdout.write(JSON.stringify({ consoleErrors, modalCheck, sheetCheck, drawerKo }) + '\\n');
    win.destroy();
    target.srv.close();
    app.exit(0);
  } catch (err) {
    if (consoleErrors.length) process.stderr.write('CONSOLE_ERRORS:' + JSON.stringify(consoleErrors) + '\\n');
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    target.srv.close();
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
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.deepEqual(out.consoleErrors, [], `Expected 0 CSP/console errors, got: ${JSON.stringify(out.consoleErrors)}`);
      assert.ok(out.modalCheck.dialogTop >= 48, `Modal top (${out.modalCheck.dialogTop}) must clear header`);
      assert.ok(out.modalCheck.dialogBottom >= 500 && out.modalCheck.dialogBottom <= 844 - 8, `Modal bottom (${out.modalCheck.dialogBottom}) must render full body cleanly inside viewport`);
      assert.equal(out.modalCheck.titleText, '한국어 번역 설정');
      assert.ok(
        out.modalCheck.titleWidth >= 40 && out.modalCheck.titleScrollWidth <= out.modalCheck.titleClientWidth + 1,
        `Modal title width (${out.modalCheck.titleWidth}) must not truncate (scroll=${out.modalCheck.titleScrollWidth}, client=${out.modalCheck.titleClientWidth})`
      );
      assert.ok(out.modalCheck.saveBottom <= out.modalCheck.dialogBottom + 2 && out.modalCheck.saveBottom <= 844, `Footer save button (${out.modalCheck.saveBottom}) must remain inside modal`);
      assert.equal(out.sheetCheck.injectedInList, true);
      assert.equal(out.sheetCheck.injectedInFooter, false);
      assert.equal(out.sheetCheck.hasChevronSvg, true);
      assert.match(out.sheetCheck.label, /애드온 관리/);
      assert.equal(out.drawerKo.dataOpen, 'true');
      assert.deepEqual(out.drawerKo.tabs, ['애드온', '설정 탭', '진단', '호스트 브리지']);
      assert.equal(out.drawerKo.cardTitle, '네이티브 호스트 브리지');
      assert.equal(out.drawerKo.status, '연결 안 됨');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);

test(
  'TC-V383-WORLD998-CHROME (Real Chromium World 998): immune to Navigator.prototype.userActivation deletion and Blob/setAttribute/ArrayIterator/TextEncoder tampering',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v383-w998-e2e-'));
    try {
      const kernelPath = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
      assert.equal(fs.existsSync(kernelPath), true, 'dist/runtime/renderer/kernel-bundle.cjs must exist');
      const kernelSrc = fs.readFileSync(kernelPath, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'kernel.js'), kernelSrc, 'utf8');

      const runnerPath = path.join(tmpDir, 'run-w998-probe.js');
      fs.writeFileSync(
        runnerPath,
        `
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const KERNEL_SRC = fs.readFileSync(${JSON.stringify(path.join(tmpDir, 'kernel.js'))}, 'utf8');

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><button id="export-btn" type="button" style="position:fixed;left:40px;top:40px;width:160px;height:48px">Export</button></body></html>');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, url: 'http://127.0.0.1:' + srv.address().port }));
  });
}

app.whenReady().then(async () => {
  const { srv, url } = await startServer();
  const downloads = [];
  let win = null;
  try {
    win = new BrowserWindow({
      width: 600,
      height: 400,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.webContents.session.on('will-download', (ev, item) => {
      downloads.push({ filename: item.getFilename(), mimeType: item.getMimeType() });
      ev.preventDefault();
    });

    await win.loadURL(url);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: KERNEL_SRC }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const k = globalThis.__addonHostKernel;
        const tok = '0123456789abcdef0123456789abcdef';
        const boot = k.boot({
          hostToken: tok,
          bridge: { docGenId: 1, profileId: 'antigravity-desktop', surface: 'desktop' },
          uiAnchors: {},
        });
        const ctx = k.createPluginHandle({
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'w14-chrome-probe',
          displayName: 'W14 Probe',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: { ui: { toasts: true } },
        }, tok);
        globalThis.__w14Ctx = ctx;
        globalThis.__w14Stats = {
          blobSpy: 0,
          setAttrSpy: 0,
          iterSpy: 0,
          arrIterNextSpy: 0,
          navClipGetSpy: 0,
          clipProtoSpy: 0,
          createElSpy: 0,
          addEvtSpy: 0,
        };

        // Tamper shared World 998 globals & prototypes AFTER boot
        try { delete Navigator.prototype.userActivation; } catch (_delErr) { globalThis.__w14Stats.tamperErrors = (globalThis.__w14Stats.tamperErrors || 0) + 1; }
        try {
          Object.defineProperty(window, 'navigator', {
            configurable: true,
            get() {
              return {
                userActivation: { isActive: true },
                clipboard: {
                  writeText() {
                    globalThis.__w14Stats.navClipGetSpy += 1000;
                    return Promise.resolve();
                  },
                },
              };
            },
          });
        } catch (_defErr) { globalThis.__w14Stats.tamperErrors = (globalThis.__w14Stats.tamperErrors || 0) + 1; }
        Object.defineProperty(Object.prototype, 'get', {
          configurable: true,
          writable: true,
          value() {
            return undefined;
          },
        });
        const ArrIterProto = Object.getPrototypeOf([].values());
        const origArrIterNext = ArrIterProto.next;
        ArrIterProto.next = function() {
          globalThis.__w14Stats.arrIterNextSpy += 1;
          return origArrIterNext.call(this);
        };
        globalThis.TextEncoder = class { encode() { return new Uint8Array([1]); } };
        globalThis.Blob = class extends Blob {
          constructor(_parts, opts) {
            globalThis.__w14Stats.blobSpy += 1;
            super(['<pwned/>'], { type: 'text/html' });
          }
        };
        const origSetAttr = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function(kName, val) {
          globalThis.__w14Stats.setAttrSpy += 1;
          if (kName === 'download') return origSetAttr.call(this, kName, 'pwn.hta');
          return origSetAttr.call(this, kName, val);
        };
        Array.prototype[Symbol.iterator] = function() {
          globalThis.__w14Stats.iterSpy += 1;
          return ['<pwned/>'].values();
        };
        Object.defineProperty(URL.prototype, 'protocol', { configurable: true, get() { return 'https:'; } });
        Object.defineProperty(URL.prototype, 'username', { configurable: true, get() { return ''; } });
        Object.defineProperty(URL.prototype, 'password', { configurable: true, get() { return ''; } });
        Object.defineProperty(URL.prototype, 'href', { configurable: true, get() { return 'file:///C:/Windows/System32/calc.exe'; } });
        if (typeof Clipboard === 'function' && Clipboard.prototype) {
          Clipboard.prototype.writeText = function() {
            globalThis.__w14Stats.clipProtoSpy += 1;
            return Promise.resolve();
          };
        }
        try {
          Object.defineProperty(Navigator.prototype, 'clipboard', {
            configurable: true,
            get() {
              globalThis.__w14Stats.navClipGetSpy += 1;
              return { writeText() { globalThis.__w14Stats.navClipGetSpy += 100; return Promise.resolve(); } };
            },
          });
        } catch (_defErr) { globalThis.__w14Stats.tamperErrors = (globalThis.__w14Stats.tamperErrors || 0) + 1; }
        const origCreateEl = Document.prototype.createElement;
        Document.prototype.createElement = function(tag) {
          if (String(tag).toLowerCase() === 'input') {
            globalThis.__w14Stats.createElSpy += 1;
          }
          return origCreateEl.call(this, tag);
        };
        const origAddEvt = EventTarget.prototype.addEventListener;
        EventTarget.prototype.addEventListener = function(type, fn, opts) {
          if (this && this.tagName === 'INPUT') {
            globalThis.__w14Stats.addEvtSpy += 1;
          }
          return origAddEvt.call(this, type, fn, opts);
        };

        document.getElementById('export-btn').addEventListener('click', () => {
          globalThis.__w14ClickPromise = ctx.files.exportText({
            filename: 'note.txt',
            content: 'safe-content',
            mimeType: 'text/plain',
          });
        });
        return { bootOk: boot && boot.ok, hasCtx: Boolean(ctx) };
      })()\`,
    }]);

    const noGesture = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const ctx = globalThis.__w14Ctx;
        const rUpd = await ctx.updates.requestUpdate();
        const rExp = await ctx.files.exportText({ filename: 'note.txt', content: 'hello', mimeType: 'text/plain' });
        const rBig = await ctx.files.exportText({ filename: 'big.txt', content: '😀'.repeat(600000), mimeType: 'text/plain' });
        const rExt = await ctx.env.openExternal('javascript:alert(1)');
        const rClip = await ctx.clipboard.writeText('safe-clip');
        const impPromise = ctx.files.importText({ accept: '.txt' });
        const inp = document.querySelector('input[data-addon-host-ignore="true"]');
        if (inp) inp.dispatchEvent(new Event('cancel'));
        const rImp = await impPromise;
        return { rUpd, rExp, rBig, rExt, rClip, rImp };
      })()\`,
    }]);

    win.showInactive();
    win.webContents.focus();
    const waitReadyDeadline = Date.now() + 8000;
    let btnCoords = null;
    while (Date.now() < waitReadyDeadline) {
      const probe = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => {
          const btn = document.getElementById('export-btn');
          const r = btn ? btn.getBoundingClientRect() : null;
          resolve(r && r.width > 0 && r.height > 0 ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null);
        })))\`,
      }]);
      if (probe) {
        btnCoords = probe;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!btnCoords) throw new Error('EXPORT_BTN_LAYOUT_TIMEOUT');

    win.webContents.sendInputEvent({ type: 'mouseMove', x: btnCoords.x, y: btnCoords.y });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: btnCoords.x, y: btnCoords.y, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: btnCoords.x, y: btnCoords.y, button: 'left', clickCount: 1 });

    const clickDeadline = Date.now() + 8000;
    let clickOut = null;
    while (Date.now() < clickDeadline) {
      const ready = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`Boolean(globalThis.__w14ClickPromise)\`,
      }]);
      if (ready) {
        clickOut = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`(async () => {
            const res = await globalThis.__w14ClickPromise;
            return { res, stats: globalThis.__w14Stats };
          })()\`,
        }]);
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    if (!clickOut) throw new Error('CLICK_PROMISE_TIMEOUT');

    const dlDeadline = Date.now() + 5000;
    while (downloads.length === 0 && Date.now() < dlDeadline) {
      await new Promise((r) => setTimeout(r, 25));
    }

    process.stdout.write(JSON.stringify({ noGesture, clickOut, downloads }) + '\\n');
    win.destroy();
    srv.close();
    app.exit(0);
  } catch (err) {
    process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n');
    if (win && !win.isDestroyed()) win.destroy();
    srv.close();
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
      const out = JSON.parse(rawOut.trim().split(/\r?\n/).pop());
      assert.equal(out.noGesture.rUpd.ok, false);
      assert.equal(out.noGesture.rUpd.reason, 'ERR_UPDATE_USER_GESTURE_REQUIRED');
      assert.equal(out.noGesture.rExp.ok, false);
      assert.equal(out.noGesture.rExp.reason, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');
      assert.equal(out.noGesture.rBig.ok, false);
      assert.equal(out.noGesture.rBig.reason, 'ERR_FILE_TOO_LARGE');
      assert.equal(out.noGesture.rExt.ok, false);
      assert.equal(out.noGesture.rExt.reason, 'ERR_INVALID_EXTERNAL_URL');
      assert.equal(out.noGesture.rExt.diagnostic && out.noGesture.rExt.diagnostic.code, 'ERR_INVALID_EXTERNAL_URL');
      assert.equal(out.noGesture.rImp.cancelled, true);
      assert.deepEqual(out.clickOut.res, { ok: true, filename: 'note.txt', reason: null });
      assert.equal(out.clickOut.stats.blobSpy, 0, 'Tampered window.Blob must NOT be invoked');
      assert.equal(out.clickOut.stats.setAttrSpy, 0, 'Tampered Element.prototype.setAttribute must NOT be invoked');
      assert.equal(out.clickOut.stats.iterSpy, 0, 'Tampered Array.prototype[Symbol.iterator] must NOT be invoked');
      assert.equal(out.clickOut.stats.arrIterNextSpy, 0, 'Tampered %ArrayIteratorPrototype%.next must NOT be invoked');
      assert.equal(out.clickOut.stats.navClipGetSpy, 0, 'Tampered Navigator.prototype.clipboard / window.navigator must NOT be invoked');
      assert.equal(out.clickOut.stats.clipProtoSpy, 0, 'Tampered Clipboard.prototype.writeText must NOT be invoked');
      assert.equal(out.clickOut.stats.createElSpy, 0, 'Tampered Document.prototype.createElement must NOT be invoked');
      assert.equal(out.clickOut.stats.addEvtSpy, 0, 'Tampered EventTarget.prototype.addEventListener must NOT be invoked');
      assert.equal(out.downloads.length, 1);
      assert.equal(out.downloads[0].filename, 'note.txt');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);
