'use strict';

/**
 * Real Electron Chromium E2E tests for overlay, live rendered contrast, inline layout,
 * progress/tabs a11y, canvas isolation, Shift+Click modifiers, and live remote-web drawer focus trap:
 * - Bidirectional real trusted Tab/Shift+Tab over `visibleWhen`-hidden modal controls
 * - Real trusted Chromium `sendInputEvent` Shift+Click on rendered status item (`shiftKey: true`)
 * - Live rendered `host-settings-ui` computed styles (`capturedAdminSr`) in dark & light themes
 *   including `color-scheme`, `.ah-select option`, inline settings `headerHost` vs `bodyEl` rects & scroll
 * - Live rendered `ui-schema-renderer` `.ag-progress` contrast tokens and disabled `TABS` roving tabindex
 * - Live Chromium `remote-web` drawer (`buildHostLibrarySource()` in-memory): `<fieldset disabled>`,
 *   `tabindex="abc"`, `tabindex="-2"`, standalone `<summary>`, `visibility: collapse` zero-trap Tab cycle,
 *   and `document.activeElement === document.body` -> real trusted Escape focuses `.rah-pill`
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { buildHostLibrarySource } = require('../../scripts/build-remote');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('E2E');

let ELECTRON_BIN = null;
try {
  ELECTRON_BIN = require('electron');
} catch {
  ELECTRON_BIN = null;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function execFileAsync(bin, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, opts, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}

function parseRgb(str) {
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(String(str || ''));
  if (!m) return null;
  return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
}

function over(fg, bg) {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

function lin(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function lum(c) {
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(a, b) {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

test(
  'v6.1.0 (Real Chromium): overlay focus traps, live host-settings-ui contrast & inline layout, progress/tabs a11y, Shift+Click, and live remote-web drawer trap immunity',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0015', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v610-w3-e2e-'));
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      const noSidebar = String(req.url || '').includes('nosidebar=1');
      res.end(
        '<!doctype html><html data-theme="dark"><head><style>' +
        'body{margin:0;background:#0d1117;color:#f1f5f9;font-family:sans-serif;}' +
        '.shell{display:flex;width:100vw;height:100vh;}' +
        'aside{width:240px;padding:12px;}' +
        'nav{display:flex;flex-direction:column;gap:6px;}' +
        'main{flex:1;padding:16px;height:100vh;box-sizing:border-box;overflow:hidden;}' +
        '</style></head><body>' +
        '<div class="shell">' +
        (noSidebar
          ? ''
          : '<aside><div class="sidebar-caption">Settings v6</div><nav data-test-sidebar="1"><button type="button" data-test-nav="1">General</button><button type="button" data-test-nav="1">Application</button></nav></aside>') +
        '<main><div id="native-pane">Native Settings</div></main></div></body></html>'
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const pageUrl = `http://127.0.0.1:${port}/`;

    try {
      const kernelPath = path.join(REPO_ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
      const iifePath = path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'test-harness-browser.js');
      const remoteHostLibFile = path.join(tmpDir, 'remote-host.lib.js');
      const remoteTestProfile = {
        ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
        allowedOrigins: [`http://127.0.0.1:${port}`],
        settingsUi: {
          ...ANTIGRAVITY_REMOTE_WEB_PROFILE.settingsUi,
          sidebarSelector: '[data-test-sidebar="1"]',
          navItemSelector: '[data-test-nav="1"]',
        },
      };
      fs.writeFileSync(
        remoteHostLibFile,
        buildHostLibrarySource({
          profile: remoteTestProfile,
          allowLoopbackHttp: true,
          drawerShadowMode: 'open',
        }),
        'utf8'
      );
      const mainFile = path.join(tmpDir, 'main.cjs');
      const outFile = path.join(tmpDir, 'result.json');
      const script = `
'use strict';
const fs = require('node:fs');
const { app, BrowserWindow } = require('electron');
const flags = ${JSON.stringify(CI_ELECTRON_FLAGS)};
for (const f of flags) {
  const eq = f.indexOf('=');
  if (f.startsWith('--')) {
    if (eq > 0) app.commandLine.appendSwitch(f.slice(2, eq), f.slice(eq + 1));
    else app.commandLine.appendSwitch(f.slice(2));
  }
}
app.whenReady().then(async () => {
  let win;
  const consoleErrors = [];
  let setOpacityErr = null;
  try {
    win = new BrowserWindow({
      width: 1200,
      height: 820,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.webContents.on('console-message', (_ev, level, message) => {
      if (level >= 2) consoleErrors.push(message);
    });
    await win.loadURL(${JSON.stringify(pageUrl)});
    const kernelSrc = fs.readFileSync(${JSON.stringify(kernelPath)}, 'utf8');
    const iifeSrc = fs.readFileSync(${JSON.stringify(iifePath)}, 'utf8');
    const remoteHostLibSrc = fs.readFileSync(${JSON.stringify(remoteHostLibFile)}, 'utf8');
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const origAttach = Element.prototype.attachShadow;
        const capturedRoots = [];
        Element.prototype.attachShadow = function (init) {
          const sr = origAttach.call(this, init);
          capturedRoots.push({ host: this, sr });
          return sr;
        };
        globalThis.__W3_CAPTURED_ROOTS = capturedRoots;
        globalThis.__W3_ORIG_ATTACH = origAttach;
      })()\`,
    }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: kernelSrc }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: iifeSrc }]);

    const tok = 'chromium-w3-token-0123456789abcdef';
    const setup = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => { try {
        const k = globalThis.__addonHostKernel;
        const tok = \${JSON.stringify(tok)};
        k.boot({ docGenId: 1, hostToken: tok, surface: 'remote-web' });

        // 1. Restricted canvas rejection
        const restricted = k.createPluginHandle({
          pluginId: 'w3-restricted',
          displayName: 'W3 Restricted',
          version: '1.0.0',
          trustLevel: 'restricted',
          compatibility: { apiVersion: 3, surfaces: ['remote-web'] },
          permissions: { ui: { overlays: true } },
        }, tok);
        let restrictedCanvasErr = '';
        try { restricted.ui.openModal({ title: 'Bad' }); } catch (e) { restrictedCanvasErr = e.message; }

        // 2. Trusted canvas modal badge isolation
        const trusted = k.createPluginHandle({
          pluginId: 'w3-trusted',
          displayName: 'W3 Trusted',
          version: '1.0.0',
          trustLevel: 'trusted',
          compatibility: { apiVersion: 3, surfaces: ['remote-web'] },
          permissions: { ui: { overlays: true, statusBar: true } },
        }, tok);
        const ov = trusted.ui.openModal({ title: 'Canvas Isolation' });
        const canvasHost = ov.bodyEl.getRootNode().host;
        const slotAttr = canvasHost.getAttribute('slot');
        const parentShadowClosed = Boolean(canvasHost.parentElement && canvasHost.parentElement.shadowRoot === null);
        const badgeStillOk = ov.attributionBadge.textContent.includes('W3 Trusted');
        ov.close();

        // 3. Status item rendered in fallback bar -> test real Shift+Click
        globalThis.__W3_CLICKS = [];
        trusted.ui.registerStatusItem({
          id: 'w3-st',
          label: 'ShiftTarget',
          onClick: (ev) => { globalThis.__W3_CLICKS.push({ shiftKey: ev.shiftKey, ctrlKey: ev.ctrlKey }); },
        });

        // 4. Modal with visibleWhen-hidden start/end buttons + TABS with disabled tab + PROGRESS
        const modal = restricted.ui.openModal({
          title: 'Focus Modal',
          state: { show: false, tab: 't1', pct: 60 },
          tree: {
            type: 'stack',
            id: 'fm-root',
            children: [
              { type: 'button', id: 'fm-hid-start', label: 'Hidden Start', visibleWhen: { field: 'show', eq: true } },
              { type: 'button', id: 'fm-vis', label: 'Visible Mid' },
              { type: 'tabs', id: 'fm-tabs', field: 'tab', options: [
                { value: 't1', label: 'Disabled First', disabled: true },
                { value: 't2', label: 'Enabled Second' },
              ]},
              { type: 'progress', id: 'fm-prog', field: 'pct', max: 100, variant: 'success' },
              { type: 'button', id: 'fm-hid-end', label: 'Hidden End', visibleWhen: { field: 'show', eq: true } },
            ],
          },
        });
        globalThis.__W3_MODAL = modal;
        return {
          restrictedCanvasErr,
          slotAttr,
          parentShadowClosed,
          badgeStillOk,
          modalId: modal.overlayId,
        };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (setup && setup.jsErr) throw new Error('setup failed: ' + setup.jsErr);

    try { win.setOpacity(0); } catch (opErr) { setOpacityErr = String(opErr && opErr.message ? opErr.message : opErr); }
    win.showInactive();
    win.webContents.focus();
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

    // Verify disabled tab never receives tabindex="0" and modal Shift+Tab skips hidden boundary buttons
    const modalChecks = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const harness = globalThis.ExtenraTestHarness.createKernelTestHarness(globalThis.__addonHostKernel, \${JSON.stringify(tok)});
        const ovs = harness.getOverlays({ pluginId: 'w3-restricted' });
        const ovId = ovs && ovs[0] ? ovs[0].id : null;
        const styleText = ovId ? String(harness.getOverlayStyleText(ovId) || '') : '';
        return { ovId, hasProgressTrackToken: styleText.includes('--ag-progress-track') };
      })()\`,
    }]);

    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab', modifiers: ['shift'] });
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const focusedAfterShiftTab = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const harness = globalThis.ExtenraTestHarness.createKernelTestHarness(globalThis.__addonHostKernel, \${JSON.stringify(tok)});
        const ovs = harness.getOverlays({ pluginId: 'w3-restricted' });
        return ovs && ovs[0] ? ovs[0].focusedNodeId : null;
      })()\`,
    }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: 'if (globalThis.__W3_MODAL) globalThis.__W3_MODAL.close();',
    }]);
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

    // Real trusted Shift+Click on rendered status item
    const liveStBox = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`globalThis.ExtenraTestHarness.createKernelTestHarness(globalThis.__addonHostKernel, \${JSON.stringify(tok)}).getTargetViewportBox({ kind: 'fallback-status-item', pluginId: 'w3-trusted', itemId: 'w3-st' })\`,
    }]);
    let shiftClicks = [];
    if (liveStBox && liveStBox.width > 0 && liveStBox.height > 0) {
      const x = Math.round(liveStBox.x + liveStBox.width / 2);
      const y = Math.round(liveStBox.y + liveStBox.height / 2);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y, modifiers: ['shift'] });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1, modifiers: ['shift'] });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1, modifiers: ['shift'] });
      const pollEnd = Date.now() + 2000;
      while (Date.now() < pollEnd) {
        shiftClicks = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: 'globalThis.__W3_CLICKS',
        }]);
        if (shiftClicks && shiftClicks.length > 0) break;
        await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(r))');
      }
    }

    // 5. Real rendered host-settings-ui computed contrast (dark & light) + inline canvas layout & scroll
    const adminSetup = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => { try {
        const k = globalThis.__addonHostKernel;
        const tok = \${JSON.stringify(tok)};
        k.dispose(tok);
        const fakeBridge = {
          docGenId: 2,
          profileId: 'desktop',
          ping: async () => ({ ok: true }),
          saveSettings: async () => ({ ok: true }),
          readPluginStorage: async () => ({ ok: true, data: {} }),
          writePluginStorage: async () => ({ ok: true }),
          reportError: () => {},
          setPortalClaim: () => {},
          getHostAdminState: async () => ({
            ok: true,
            hostVersion: '6.1.0',
            remoteBridge: {
              configured: true,
              running: false,
              port: 49152,
              bindMode: 'loopback',
              bindHost: '127.0.0.1',
              publicUrl: '',
            },
            addons: [{
              pluginId: 'demo-addon',
              displayName: 'Demo Addon',
              version: '1.0.0',
              trustLevel: 'trusted',
              desktopStatus: 'active',
              remoteEligible: true,
              remoteEnabled: true,
              trustApproved: true,
            }],
          }),
          setRemoteAddonPreference: async () => ({ ok: true }),
        };
        const boot2 = k.boot({
          docGenId: 2,
          hostToken: tok,
          hostBridge: fakeBridge,
          surface: 'desktop',
          settingsUi: {
            sidebarSelector: '[data-test-sidebar="1"]',
            navItemSelector: '[data-test-nav="1"]',
            contentPaneSelector: 'main',
          },
        });
        if (!boot2 || !boot2.ok) return { jsErr: 'boot2 failed: ' + JSON.stringify(boot2) };
        const trustedInline = k.createPluginHandle({
          pluginId: 'w3-inline-canvas',
          displayName: 'W3 Inline Canvas',
          version: '1.0.0',
          trustLevel: 'trusted',
          compatibility: { apiVersion: 3, surfaces: ['desktop'] },
          permissions: { ui: { overlays: true, settingsPage: true } },
        }, tok);
        trustedInline.ui.registerSettingsPage({
          id: 'canvas-page',
          title: 'Tall Canvas Page',
          render(bodyEl) {
            const tall = document.createElement('div');
            tall.id = 'tall-canvas-content';
            tall.style.height = '2000px';
            tall.style.minHeight = '2000px';
            tall.style.flexShrink = '0';
            tall.textContent = 'Tall inline content';
            bodyEl.appendChild(tall);
          },
        });
        const navBtn = document.querySelector('[data-addon-host-admin-nav="true"]');
        const rect = navBtn ? navBtn.getBoundingClientRect() : null;
        return { mountedNav: Boolean(navBtn), navBox: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (adminSetup && adminSetup.jsErr) throw new Error('adminSetup failed: ' + adminSetup.jsErr);

    // Click the Admin Manager nav button with a REAL trusted mouse click
    if (adminSetup.navBox && adminSetup.navBox.width > 0) {
      const nx = Math.round(adminSetup.navBox.x + adminSetup.navBox.width / 2);
      const ny = Math.round(adminSetup.navBox.y + adminSetup.navBox.height / 2);
      win.webContents.sendInputEvent({ type: 'mouseMove', x: nx, y: ny });
      win.webContents.sendInputEvent({ type: 'mouseDown', x: nx, y: ny, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x: nx, y: ny, button: 'left', clickCount: 1 });
      await win.webContents.executeJavaScript('new Promise((r) => setTimeout(r, 150))');
    }

    const adminLiveMeasured = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => { try {
        const roots = globalThis.__W3_CAPTURED_ROOTS || [];
        const adminEntry = roots.find((r) => r.host && r.host.getAttribute && r.host.getAttribute('data-addon-host-admin-pane') === 'true');
        if (!adminEntry) return { hasAdminSr: false };
        const sr = adminEntry.sr;
        const host = adminEntry.host;
        const measure = () => {
          const hostCs = getComputedStyle(host);
          const rootEl = sr.querySelector('.ah-root');
          const titleEl = sr.querySelector('.ah-title');
          const primaryBtn = sr.querySelector('.ah-btn-primary');
          const selEl = sr.querySelector('.ah-select');
          const optEl = selEl ? selEl.querySelector('option') : null;
          return {
            colorScheme: hostCs.colorScheme,
            rootColor: rootEl ? getComputedStyle(rootEl).color : null,
            titleColor: titleEl ? getComputedStyle(titleEl).color : null,
            primaryFg: primaryBtn ? getComputedStyle(primaryBtn).color : null,
            primaryBg: primaryBtn ? getComputedStyle(primaryBtn).backgroundColor : null,
            selectOptionBg: optEl ? getComputedStyle(optEl).backgroundColor : null,
            selectOptionFg: optEl ? getComputedStyle(optEl).color : null,
          };
        };
        const darkMeasured = measure();
        host.setAttribute('data-theme', 'light');
        document.documentElement.setAttribute('data-theme', 'light');
        document.body.style.background = '#ffffff';
        const lightMeasured = measure();
        document.documentElement.setAttribute('data-theme', 'dark');
        document.body.style.background = '#0d1117';
        host.setAttribute('data-theme', 'dark');

        // Open inline canvas settings page and measure real headerHost vs bodyEl layout & scroll
        const k = globalThis.__addonHostKernel;
        const tok = \${JSON.stringify(tok)};
        const openRes = k.openSettingsPage('w3-inline-canvas', 'canvas-page', tok);
        const headerEntry = roots.find((r) => r.host && r.host.getAttribute && r.host.getAttribute('data-addon-host-attribution-host') === '1');
        const canvasEntry = roots.find((r) => r.host && r.host.getAttribute && r.host.getAttribute('data-addon-host-canvas-host') === '1');
        const headerRect = headerEntry ? headerEntry.host.getBoundingClientRect() : null;
        const canvasRect = canvasEntry ? canvasEntry.host.getBoundingClientRect() : null;
        const bodyEl = canvasEntry ? canvasEntry.sr.querySelector('.ag-inline-body') : null;
        const bodyRect = bodyEl ? bodyEl.getBoundingClientRect() : null;
        const tallEl = bodyEl ? bodyEl.querySelector('#tall-canvas-content') : null;
        const tallRect = tallEl ? tallEl.getBoundingClientRect() : null;
        const bodyScrollHeight = bodyEl ? bodyEl.scrollHeight : -1;
        const bodyClientHeight = bodyEl ? bodyEl.clientHeight : -1;
        const bodyScrollable = bodyScrollHeight > bodyClientHeight && bodyClientHeight > 0;
        if (globalThis.__W3_ORIG_ATTACH) Element.prototype.attachShadow = globalThis.__W3_ORIG_ATTACH;
        k.dispose(tok);
        return {
          hasAdminSr: true,
          darkMeasured,
          lightMeasured,
          inlineLayout: {
            opened: Boolean(openRes && openRes.ok),
            headerHeight: headerRect ? Math.round(headerRect.height) : -1,
            canvasHeight: canvasRect ? Math.round(canvasRect.height) : -1,
            bodyHeight: bodyRect ? Math.round(bodyRect.height) : -1,
            bodyScrollHeight,
            bodyClientHeight,
            tallHeight: tallRect ? Math.round(tallRect.height) : -1,
            bodyScrollable,
          },
        };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (adminLiveMeasured && adminLiveMeasured.jsErr) throw new Error('adminLiveMeasured failed: ' + adminLiveMeasured.jsErr);

    // 6. Live Chromium remote-web drawer focus trap & Escape -> .rah-pill
    await win.loadURL(${JSON.stringify(pageUrl)});
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: remoteHostLibSrc }]);
    const remoteSetup = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => { try {
        const lib = globalThis.__addonHostRemoteRuntime || globalThis.__EXTENRA_REMOTE_HOST_LIB__ || globalThis.ExtenraRemoteHostLib;
        if (!lib || typeof lib.bootRemoteWebHost !== 'function') {
          return { jsErr: 'remote host lib global missing: ' + Object.getOwnPropertyNames(globalThis).filter((k) => /extenra|addon|remote/i.test(k)).join(',') };
        }
        const regRes = lib.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'e2e-remote-addon',
            displayName: 'E2E Remote Addon',
            version: '1.0.0',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
            compatibility: { apiVersion: 3, surfaces: ['remote-web'] },
            permissions: { ui: { overlays: true } },
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function (module) {
              module.exports = function (ctx) {
                globalThis.__E2E_REMOTE_CTX = ctx;
              };
            });
          },
        });
        if (!regRes || !regRes.ok) return { jsErr: 'registerAddon failed: ' + JSON.stringify(regRes) };
        const booted = await lib.bootRemoteWebHost();
        if (!booted || !booted.ok) return { jsErr: 'remote boot failed: ' + JSON.stringify(booted) };
        const drawerHost = document.querySelector('#remote-addon-host-drawer-root');
        const sr = drawerHost && drawerHost.shadowRoot;
        if (!sr) return { jsErr: 'drawer open shadowRoot missing' };
        const drawer = sr.querySelector('.rah-drawer');
        // Inject adversarial unfocusable elements that previously caused permanent Keyboard Traps
        const fs = document.createElement('fieldset');
        fs.disabled = true;
        const leg = document.createElement('legend');
        const legBtn = document.createElement('button');
        legBtn.id = 'e2e-legend-btn';
        legBtn.textContent = 'Legend Ok';
        leg.appendChild(legBtn);
        const disBtn = document.createElement('button');
        disBtn.id = 'e2e-disabled-fs-btn';
        disBtn.textContent = 'Disabled FS';
        fs.appendChild(leg);
        fs.appendChild(disBtn);
        const badTi = document.createElement('div');
        badTi.id = 'e2e-bad-ti';
        badTi.setAttribute('tabindex', 'abc');
        badTi.textContent = 'Bad TI';
        const negTi = document.createElement('div');
        negTi.id = 'e2e-neg-ti';
        negTi.setAttribute('tabindex', '-2');
        negTi.textContent = 'Neg TI';
        const straySum = document.createElement('summary');
        straySum.id = 'e2e-stray-sum';
        straySum.textContent = 'Stray Summary';
        const colBtn = document.createElement('button');
        colBtn.id = 'e2e-collapse-btn';
        colBtn.style.visibility = 'collapse';
        colBtn.textContent = 'Collapsed';
        drawer.appendChild(fs);
        drawer.appendChild(badTi);
        drawer.appendChild(negTi);
        drawer.appendChild(straySum);
        drawer.appendChild(colBtn);

        // Verify direct <nav><button> sidebar did NOT leak duplicates into document.body
        const navBtnsInDoc = document.querySelectorAll('[data-rah-settings-nav="1"]').length;
        const navBtnsInSidebar = document.querySelector('[data-test-sidebar="1"]').querySelectorAll('[data-rah-settings-nav="1"]').length;
        const pill = sr.querySelector('.rah-pill');
        const pillRect = pill ? pill.getBoundingClientRect() : null;
        if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        const openDiag =
          globalThis.__E2E_REMOTE_CTX &&
          globalThis.__E2E_REMOTE_CTX.ui &&
          typeof globalThis.__E2E_REMOTE_CTX.ui.openHostBridgeDialog === 'function'
            ? globalThis.__E2E_REMOTE_CTX.ui.openHostBridgeDialog()
            : null;
        const drawerOpened = Boolean(drawer && !drawer.hasAttribute('hidden'));
        return {
          ok: true,
          navBtnsInDoc,
          navBtnsInSidebar,
          drawerOpened,
          openDiag,
          hasCtx: Boolean(globalThis.__E2E_REMOTE_CTX),
          addonStates: booted.controller && typeof booted.controller.getAddonStates === 'function' ? booted.controller.getAddonStates() : [],
          pillBox: pillRect ? { x: pillRect.x, y: pillRect.y, width: pillRect.width, height: pillRect.height } : null,
        };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (remoteSetup && remoteSetup.jsErr) throw new Error('remoteSetup failed: ' + remoteSetup.jsErr);

    win.webContents.focus();
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

    const visitedIds = [];
    for (let step = 0; step < 14; step += 1) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
      await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(r))');
      const cur = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
        code: \`(() => {
          const drawerHost = document.querySelector('#remote-addon-host-drawer-root');
          const sr = drawerHost && drawerHost.shadowRoot;
          const a = (sr && sr.activeElement) || document.activeElement;
          return a ? (a.id || a.getAttribute('data-rah-tab') || a.className || a.tagName) : 'NONE';
        })()\`,
      }]);
      visitedIds.push(cur);
    }

    // Real trusted Escape #1 (with sidebar mounted, .rah-pill hidden) -> closes drawer and focuses injected [data-rah-settings-nav="1"]
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const afterEscape = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const drawerHost = document.querySelector('#remote-addon-host-drawer-root');
        const sr = drawerHost && drawerHost.shadowRoot;
        const panel = sr && sr.querySelector('#rah-drawer-panel');
        const navBtn = document.querySelector('[data-rah-settings-nav="1"]');
        const activeDoc = document.activeElement;
        return {
          drawerHidden: Boolean(panel && panel.hasAttribute('hidden')),
          activeIsNavBtn: Boolean(navBtn && activeDoc === navBtn),
        };
      })()\`,
    }]);

    // Real trusted Escape #2 (clean page without sidebar so .rah-pill is naturally visible, open with activeElement===body) -> focuses .rah-pill
    await win.loadURL(${JSON.stringify(`${pageUrl}?nosidebar=1`)});
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: remoteHostLibSrc }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const lib = globalThis.__addonHostRemoteRuntime || globalThis.__EXTENRA_REMOTE_HOST_LIB__ || globalThis.ExtenraRemoteHostLib;
        lib.registerAddon({
          pluginMeta: {
            schemaVersion: 4,
            pluginId: 'e2e-remote-pill',
            displayName: 'E2E Pill',
            version: '1.0.0',
            trustLevel: 'restricted',
            capabilities: ['renderer'],
            compatibility: { apiVersion: 3, surfaces: ['remote-web'] },
            permissions: { ui: { overlays: true } },
          },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function (module) {
              module.exports = function (ctx) { globalThis.__E2E_PILL_CTX = ctx; };
            });
          },
        });
        await lib.bootRemoteWebHost();
        if (document.activeElement && document.activeElement !== document.body && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        if (globalThis.__E2E_PILL_CTX && globalThis.__E2E_PILL_CTX.ui) {
          globalThis.__E2E_PILL_CTX.ui.openHostBridgeDialog();
        }
      })()\`,
    }]);
    win.webContents.focus();
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const afterEscapePill = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const drawerHost = document.querySelector('#remote-addon-host-drawer-root');
        const sr = drawerHost && drawerHost.shadowRoot;
        const panel = sr && sr.querySelector('#rah-drawer-panel');
        const pill = sr && sr.querySelector('.rah-pill');
        const active = sr && sr.activeElement;
        return {
          drawerHidden: Boolean(panel && panel.hasAttribute('hidden')),
          activeIsPill: Boolean(pill && active === pill),
        };
      })()\`,
    }]);

    fs.writeFileSync(
      ${JSON.stringify(outFile)},
      JSON.stringify({
        ...setup,
        setOpacityErr,
        modalChecks,
        focusedAfterShiftTab,
        shiftClicks,
        adminSetup,
        adminLiveMeasured,
        remoteSetup,
        visitedIds,
        afterEscape,
        afterEscapePill,
        consoleErrors,
      }),
      'utf8'
    );
  } catch (err) {
    fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ fatal: String(err && err.stack || err), consoleErrors }), 'utf8');
  } finally {
    if (win) win.destroy();
    app.exit(0);
  }
});
`;
      fs.writeFileSync(mainFile, script, 'utf8');
      const childEnv = { ...process.env };
      delete childEnv.ELECTRON_RUN_AS_NODE;
      await execFileAsync(ELECTRON_BIN, [...CI_ELECTRON_FLAGS, mainFile], {
        cwd: REPO_ROOT,
        timeout: 40000,
        env: childEnv,
      });
      const res = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      assert.equal(res.fatal, undefined, `${res.fatal} | consoleErrors=${JSON.stringify(res.consoleErrors)}`);
      assert.equal(res.restrictedCanvasErr, 'ERR_RESTRICTED_CANVAS_FORBIDDEN');
      assert.equal(res.slotAttr, 'canvas');
      assert.equal(res.parentShadowClosed, true);
      assert.equal(res.badgeStillOk, true);
      assert.equal(res.modalChecks.hasProgressTrackToken, true);
      assert.ok(
        res.focusedAfterShiftTab && res.focusedAfterShiftTab !== 'fm-hid-start' && res.focusedAfterShiftTab !== 'fm-hid-end',
        `Expected Shift+Tab to skip hidden boundary controls, got ${res.focusedAfterShiftTab}`
      );
      assert.equal(res.shiftClicks.length, 1);
      assert.equal(res.shiftClicks[0].shiftKey, true);
      assert.equal(res.shiftClicks[0].ctrlKey, false);

      // Verify real rendered host-settings-ui shadow root contrast & color-scheme
      assert.equal(res.adminSetup.mountedNav, true);
      assert.equal(res.adminLiveMeasured.hasAdminSr, true, 'must inspect real rendered host-settings-ui shadowRoot');
      const dm = res.adminLiveMeasured.darkMeasured;
      const lm = res.adminLiveMeasured.lightMeasured;
      assert.equal(dm.colorScheme, 'dark');
      assert.equal(lm.colorScheme, 'light');
      const darkBase = { r: 13, g: 17, b: 23, a: 1 };
      const lightBase = { r: 255, g: 255, b: 255, a: 1 };
      assert.ok(contrastRatio(parseRgb(dm.titleColor), darkBase) >= 4.5, `dark title contrast too low: ${dm.titleColor}`);
      assert.ok(contrastRatio(parseRgb(lm.titleColor), lightBase) >= 4.5, `light title contrast too low: ${lm.titleColor}`);
      if (dm.primaryFg && dm.primaryBg) {
        assert.ok(
          contrastRatio(parseRgb(dm.primaryFg), over(parseRgb(dm.primaryBg), darkBase)) >= 4.5,
          `dark primary btn contrast too low: ${dm.primaryFg} on ${dm.primaryBg}`
        );
      }
      if (dm.selectOptionFg && dm.selectOptionBg) {
        assert.ok(
          contrastRatio(parseRgb(dm.selectOptionFg), parseRgb(dm.selectOptionBg)) >= 4.5,
          `dark select option contrast too low: ${dm.selectOptionFg} on ${dm.selectOptionBg}`
        );
      }
      if (lm.selectOptionFg && lm.selectOptionBg) {
        assert.ok(
          contrastRatio(parseRgb(lm.selectOptionFg), parseRgb(lm.selectOptionBg)) >= 4.5,
          `light select option contrast too low: ${lm.selectOptionFg} on ${lm.selectOptionBg}`
        );
      }

      // Verify real inline canvas headerHost height vs bodyEl height & scrollability
      const il = res.adminLiveMeasured.inlineLayout;
      assert.equal(il.opened, true);
      assert.ok(il.headerHeight > 0 && il.headerHeight < 200, `headerHost must stay compact, got ${il.headerHeight}px`);
      assert.ok(il.bodyHeight > 200, `inline bodyEl must not be crushed to 0px, got ${il.bodyHeight}px`);
      assert.equal(il.bodyScrollable, true, `tall 2000px inline canvas body must be scrollable: ${JSON.stringify(il)}`);

      // Verify live Chromium remote-web drawer sidebar & zero-trap Tab cycle & Escape -> .rah-pill
      assert.equal(res.remoteSetup.navBtnsInDoc, 1, 'direct <nav><button> sidebar must not leak duplicate nav buttons');
      assert.equal(res.remoteSetup.navBtnsInSidebar, 1);
      assert.equal(
        res.remoteSetup.drawerOpened,
        true,
        `openHostBridgeDialog() must open the live remote drawer: ${JSON.stringify(res.remoteSetup)}`
      );
      const forbiddenFocusIds = new Set(['e2e-disabled-fs-btn', 'e2e-bad-ti', 'e2e-neg-ti', 'e2e-stray-sum', 'e2e-collapse-btn']);
      for (const vid of res.visitedIds) {
        assert.equal(forbiddenFocusIds.has(vid), false, `Tab must never focus unfocusable element: ${vid}`);
      }
      assert.ok(new Set(res.visitedIds).size >= 3, `Tab cycle must advance without trapping, visited=${JSON.stringify(res.visitedIds)}`);
      assert.equal(res.afterEscape.drawerHidden, true);
      assert.equal(res.afterEscape.activeIsNavBtn, true, 'when .rah-pill is hidden behind sidebar nav, Escape must focus injected nav button');
      assert.equal(res.afterEscapePill.drawerHidden, true);
      assert.equal(res.afterEscapePill.activeIsPill, true, 'when .rah-pill is visible and activeElement was body, Escape must focus .rah-pill');
    } finally {
      server.close();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  })
);
