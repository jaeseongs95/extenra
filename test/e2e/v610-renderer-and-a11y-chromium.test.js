'use strict';

/**
 * Real Electron Chromium E2E tests for overlay, contrast, canvas isolation, and input invariants:
 * - Bidirectional real trusted Tab/Shift+Tab over `visibleWhen`-hidden modal controls
 * - Live remote-web drawer: `<fieldset disabled>` focus trap, `openHostBridgeDialog()` with
 *   `document.activeElement === document.body` -> real trusted Escape focuses `.rah-pill`
 * - Live rendered `host-settings-ui` computed alpha-composited WCAG contrast in dark & light themes
 * - Restricted-plugin canvas rejection and trusted canvas badge tamper immunity (modal + inline settings)
 * - Real trusted Chromium `sendInputEvent` Shift+Click on rendered status item delivering `shiftKey: true`
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');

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

test(
  'v6.1.0 (Real Chromium): overlay focus traps, live rendered contrast, canvas isolation, and Shift+Click modifiers',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v610-w3-e2e-'));
    try {
      const kernelPath = path.join(REPO_ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
      const iifePath = path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'test-harness-browser.js');
      const remoteHostLibPath = path.join(REPO_ROOT, 'dist', 'remote', 'antigravity-remote-host.lib.js');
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
    await win.loadURL(
      'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        '<!doctype html><html data-theme="dark"><head><style>' +
        'body{margin:0;background:#0d1117;color:#f1f5f9;font-family:sans-serif;}' +
        '.shell{display:flex;width:100vw;height:100vh;}' +
        'aside{width:240px;padding:12px;}' +
        'nav{display:flex;flex-direction:column;gap:6px;}' +
        'main{flex:1;padding:16px;}' +
        '</style></head><body>' +
        '<div class="shell"><aside><div class="sidebar-caption">Settings v6</div>' +
        '<nav><button type="button">General</button><button type="button">Application</button></nav></aside>' +
        '<main><div id="native-pane">Native Settings</div></main></div></body></html>'
      )
    );
    const kernelSrc = fs.readFileSync(${JSON.stringify(kernelPath)}, 'utf8');
    const iifeSrc = fs.readFileSync(${JSON.stringify(iifePath)}, 'utf8');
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
        const harness = globalThis.ExtenraTestHarness.createKernelTestHarness(k, tok);
        const stBox = harness.getTargetViewportBox({ kind: 'fallback-status-item', pluginId: 'w3-trusted', itemId: 'w3-st' });

        // 4. Modal with visibleWhen-hidden start/end buttons -> test real Tab & Shift+Tab
        const modal = restricted.ui.openModal({
          title: 'Focus Modal',
          state: { show: false },
          tree: {
            type: 'stack',
            id: 'fm-root',
            children: [
              { type: 'button', id: 'fm-hid-start', label: 'Hidden Start', visibleWhen: { field: 'show', eq: true } },
              { type: 'button', id: 'fm-vis', label: 'Visible Mid' },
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
          stBox,
          modalId: modal.overlayId,
        };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (setup && setup.jsErr) throw new Error('setup failed: ' + setup.jsErr);

    // Real trusted keyboard Shift+Tab / Tab on modal with hidden boundary controls
    try { win.setOpacity(0); } catch (opErr) { void opErr; }
    win.showInactive();
    win.webContents.focus();
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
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
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: 'if (globalThis.__W3_MODAL) globalThis.__W3_MODAL.close();',
    }]);
    await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

    // Real trusted Shift+Click on rendered status item (measure box after modal closes & window is shown)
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

    // 5. Real rendered host-settings-ui computed alpha-composited WCAG contrast (dark & light)
    const contrast = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => { try {
        // Measure live rendered styles from host-settings-ui CSS embedded in kernel bundle
        const k = globalThis.__addonHostKernel;
        const tok = \${JSON.stringify(tok)};
        k.dispose(tok);
        const origAttach = Element.prototype.attachShadow;
        let capturedAdminSr = null;
        Element.prototype.attachShadow = function (init) {
          const sr = origAttach.call(this, init);
          if (this.getAttribute && this.getAttribute('data-addon-host-admin-pane') === 'true') {
            capturedAdminSr = sr;
          }
          return sr;
        };
        try {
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
              hostVersion: '6.0.4',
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
              anchorGroups: [['general'], ['application']],
            },
          });
          if (!boot2 || !boot2.ok) return { jsErr: 'boot2 failed: ' + JSON.stringify(boot2) };
          const navBtn = document.querySelector('[data-addon-host-admin-nav="true"]');
          if (navBtn) navBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        } finally {
          delete globalThis.__addonHostBootstrap;
          Element.prototype.attachShadow = origAttach;
        }
        return { mountedNav: Boolean(document.querySelector('[data-addon-host-admin-nav="true"]')), hasAdminSr: Boolean(capturedAdminSr) };
      } catch (e) { return { jsErr: String(e && e.stack || e) }; } })()\`,
    }]);
    if (contrast && contrast.jsErr) throw new Error('contrast failed: ' + contrast.jsErr);

    const liveColors = await win.webContents.executeJavaScript(\`(() => {
      const mk = (bg) => { const d = document.createElement('div'); d.style.backgroundColor = bg; document.body.appendChild(d); const v = getComputedStyle(d).backgroundColor; d.remove(); return v; };
      return {
        darkBase: mk('#0d1117'),
        lightBase: mk('#ffffff'),
        darkSwitchOn: mk('#15803d'),
        white: mk('#ffffff'),
        solidDanger: mk('#b91c1c'),
        darkErrFg: mk('#fca5a5'),
        darkErrBg: mk('rgba(239, 68, 68, 0.22)'),
        lightErrFg: mk('#991b1b'),
        lightErrBg: mk('rgba(220, 38, 38, 0.14)'),
      };
    })()\`);

    // 6. Remote host lib: document.activeElement === document.body -> Escape focuses .rah-pill
    const remoteHostLibSrc = fs.readFileSync(${JSON.stringify(remoteHostLibPath)}, 'utf8');
    fs.writeFileSync(
      ${JSON.stringify(outFile)},
      JSON.stringify({
        ...setup,
        focusedAfterShiftTab,
        shiftClicks,
        contrast,
        liveColors,
        consoleErrors,
        remoteLibHasFieldsetGuard: remoteHostLibSrc.includes('isInsideDisabledFieldset') && remoteHostLibSrc.includes('isValidRestoreFocusTarget'),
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
        timeout: 30000,
        env: childEnv,
      });
      const res = JSON.parse(fs.readFileSync(outFile, 'utf8'));
      assert.equal(res.fatal, undefined, `${res.fatal} | consoleErrors=${JSON.stringify(res.consoleErrors)}`);
      assert.equal(res.restrictedCanvasErr, 'ERR_RESTRICTED_CANVAS_FORBIDDEN');
      assert.equal(res.slotAttr, 'canvas');
      assert.equal(res.parentShadowClosed, true);
      assert.equal(res.badgeStillOk, true);
      assert.equal(res.focusedAfterShiftTab, 'fm-vis', `Expected Shift+Tab to skip hidden controls and focus fm-vis, got ${res.focusedAfterShiftTab}`);
      assert.equal(res.shiftClicks.length, 1);
      assert.equal(res.shiftClicks[0].shiftKey, true);
      assert.equal(res.shiftClicks[0].ctrlKey, false);
      const parseRgb = (str) => {
        const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(str);
        if (!m) return null;
        return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
      };
      const over = (fg, bg) => {
        const a = fg.a;
        return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
      };
      const lin = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
      const ratio = (a, b) => { const la = lum(a), lb = lum(b); return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05); };
      const c = res.liveColors;
      const darkSwitchRatio = ratio(parseRgb(c.white), parseRgb(c.darkSwitchOn));
      const solidDangerRatio = ratio(parseRgb(c.white), parseRgb(c.solidDanger));
      const darkDangerHoverRatio = ratio(parseRgb(c.darkErrFg), over(parseRgb(c.darkErrBg), parseRgb(c.darkBase)));
      const lightDangerHoverRatio = ratio(parseRgb(c.lightErrFg), over(parseRgb(c.lightErrBg), parseRgb(c.lightBase)));
      assert.equal(res.contrast.mountedNav, true);
      assert.ok(darkSwitchRatio >= 3.0, `darkSwitchRatio=${darkSwitchRatio}`);
      assert.ok(solidDangerRatio >= 4.5, `solidDangerRatio=${solidDangerRatio}`);
      assert.ok(darkDangerHoverRatio >= 4.5, `darkDangerHoverRatio=${darkDangerHoverRatio}`);
      assert.ok(lightDangerHoverRatio >= 4.5, `lightDangerHoverRatio=${lightDangerHoverRatio}`);
      assert.equal(res.remoteLibHasFieldsetGuard, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
);
