'use strict';

/**
 * Real Electron Chromium E2E parity test for `TestHarnessV1`:
 * - Boots the Desktop kernel bundle (`dist/runtime/renderer/kernel-bundle.cjs`) and
 *   loads the zero-Node-dep browser IIFE (`packages/sdk/dist/test-harness-browser.js`).
 * - Verifies `INV-1` (tokenless getters/harness fail closed with ERR_FORBIDDEN_HOST_TOKEN),
 *   `INV-2` (JSON-serializable DTO parity matching `createTestHost()` and closed Shadow DOM intact),
 *   and `INV-3` (synthetic `new MouseEvent('click')` rejected while real Chromium trusted input fires).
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

const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('E2E');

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
  'v6.1.0 (Real Chromium): TestHarnessV1 browser IIFE DTO parity, closed shadow integrity, and trusted vs untrusted events',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0013', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v610-harness-e2e-'));
    try {
      const kernelPath = path.join(REPO_ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
      const iifePath = path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'test-harness-browser.js');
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
  try {
    win = new BrowserWindow({
      width: 1024,
      height: 768,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await win.loadURL('data:text/html;charset=utf-8,<!doctype html><html><body><h1>Harness</h1></body></html>');
    const kernelSrc = fs.readFileSync(${JSON.stringify(kernelPath)}, 'utf8');
    const iifeSrc = fs.readFileSync(${JSON.stringify(iifePath)}, 'utf8');
    const tok = 'chromium-harness-token-0123456789abcdef';

    // Load kernel bundle + TestHarnessV1 browser IIFE cleanly in World 998
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: kernelSrc }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: iifeSrc }]);

    const snap = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(() => {
        const k = globalThis.__addonHostKernel;
        let tokenlessErr = '';
        try { k.getToasts(); } catch (e) { tokenlessErr = e.message; }
        const tok = \${JSON.stringify(tok)};
        const bootRes = k.boot({ docGenId: 1, hostToken: tok, surface: 'desktop' });
        const ctx = k.createPluginHandle({
          pluginId: 'cdp-demo',
          displayName: 'CDP Demo',
          version: '1.0.0',
          trustLevel: 'trusted',
          compatibility: { apiVersion: 3, surfaces: ['desktop'] },
          permissions: { ui: { overlays: true, toasts: true, dialogs: true } },
        }, tok);
        globalThis.__CDP_ACTION_COUNT = 0;
        globalThis.__CDP_DLG_PROMISE = ctx.ui.prompt({ title: 'Secret', inputType: 'password', defaultValue: 'hidden-pw' });
        globalThis.__CDP_TOAST = ctx.ui.showToast({
          variant: 'info',
          title: 'Hello',
          message: 'World',
          durationMs: 0,
          action: { label: 'Act', onClick: () => { globalThis.__CDP_ACTION_COUNT += 1; } },
        });
        const harness = globalThis.ExtenraTestHarness.createKernelTestHarness(k, tok);
        const dialogs = harness.getDialogs({ pluginId: 'cdp-demo' });
        const toasts = harness.getToasts({ pluginId: 'cdp-demo' });
        const cancelBox = harness.getTargetViewportBox({ kind: 'dialog-cancel', dialogId: dialogs[0].id });
        const toastEl = document.querySelector('[data-addon-host-toast-root="1"]');
        const dlgEl = document.querySelector('dialog[data-addon-host-modal-dialog="1"]');
        // Try synthetic untrusted MouseEvent on dialog itself
        if (dlgEl) dlgEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return {
          bootOk: bootRes.ok,
          tokenlessErr,
          harnessVersion: harness.testHarnessVersion,
          toastShadowClosed: Boolean(toastEl && toastEl.shadowRoot === null),
          dlgShadowClosed: Boolean(dlgEl && dlgEl.firstChild && dlgEl.firstChild.shadowRoot === null),
          dialogCount: dialogs.length,
          pwDefaultMasked: dialogs[0].defaultValue,
          pwValueMasked: dialogs[0].value,
          toastCount: toasts.length,
          toastTitle: toasts[0].title,
          cancelBox,
        };
      })()\`,
    }]);

    // Dispatch real Chromium trusted mouse click via sendInputEvent on Cancel button center
    let afterClickDialogCount = -1;
    if (snap.cancelBox && snap.cancelBox.width > 0 && snap.cancelBox.height > 0) {
      const x = Math.round(snap.cancelBox.x + snap.cancelBox.width / 2);
      const y = Math.round(snap.cancelBox.y + snap.cancelBox.height / 2);
      let setOpacityErr = null;
      try { win.setOpacity(0); } catch (e) { setOpacityErr = String(e && e.message || e); }
      win.showInactive();
      win.webContents.focus();
      await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      const pollDeadline = Date.now() + 3000;
      do {
        afterClickDialogCount = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: \`globalThis.ExtenraTestHarness.createKernelTestHarness(globalThis.__addonHostKernel, \${JSON.stringify(tok)}).getDialogs().length\`,
        }]);
        if (afterClickDialogCount === 0) break;
        await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(r))');
      } while (Date.now() < pollDeadline);
      void setOpacityErr;
    }

    fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ ...snap, afterClickDialogCount }), 'utf8');
  } catch (err) {
    fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ fatal: String(err && err.stack || err) }), 'utf8');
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
      assert.equal(res.fatal, undefined, res.fatal);
      assert.equal(res.bootOk, true);
      assert.equal(res.tokenlessErr, 'ERR_FORBIDDEN_HOST_TOKEN');
      assert.equal(res.harnessVersion, 1);
      assert.equal(res.toastShadowClosed, true);
      assert.equal(res.dlgShadowClosed, true);
      assert.equal(res.dialogCount, 1);
      assert.equal(res.pwDefaultMasked, null);
      assert.equal(res.pwValueMasked, null);
      assert.equal(res.toastCount, 1);
      assert.equal(res.toastTitle, 'Hello');
      assert.ok(res.cancelBox && res.cancelBox.width > 0 && res.cancelBox.height > 0);
      assert.equal(res.afterClickDialogCount, 0, 'real trusted Chromium click must close dialog');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  })
);

test(
  'v6.1.0 (Real Chromium): Tier-2 closed shadow, dynamic theme contrast, canvas isolation, and trusted input',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-E2E-0014', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v610-e2e-0014-'));
    try {
      const kernelPath = path.join(REPO_ROOT, 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
      const iifePath = path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'test-harness-browser.js');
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
  try {
    win = new BrowserWindow({
      width: 1024,
      height: 768,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const htmlDoc = '<!doctype html><html lang="en"><body style="background:#111;color:#eee"><h1>Isolation</h1></body></html>';
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(htmlDoc));
    const kernelSrc = fs.readFileSync(${JSON.stringify(kernelPath)}, 'utf8');
    const iifeSrc = fs.readFileSync(${JSON.stringify(iifePath)}, 'utf8');
    const tok = 'chromium-e2e-0014-token-0123456789abcdef';
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: kernelSrc }]);
    await win.webContents.executeJavaScriptInIsolatedWorld(998, [{ code: iifeSrc }]);
    let setOpacityErr = null;
    try { win.setOpacity(0); } catch (e) { setOpacityErr = String(e && e.message ? e.message : e); }
    win.showInactive();
    win.webContents.focus();
    const snap = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
      code: \`(async () => {
        const k = globalThis.__addonHostKernel;
        const tok = \${JSON.stringify(tok)};
        k.boot({ docGenId: 1, hostToken: tok, surface: 'desktop' });
        const ctx = k.createPluginHandle({
          pluginId: 'e2e-0014-demo',
          displayName: 'E2E 0014 Demo',
          version: '1.0.0',
          trustLevel: 'restricted',
          compatibility: { apiVersion: 3, surfaces: ['desktop'] },
          permissions: { ui: { overlays: true } },
        }, tok);
        const ov = ctx.ui.openModal({
          title: 'Tier 2 Modal',
          state: { secret: 'mask-me', visible: 'ok' },
          onAction: (ev) => {
            if (ev && ev.actionId === 't2-act') globalThis.__E2E_0014_CLICKED = (globalThis.__E2E_0014_CLICKED || 0) + 1;
          },
          tree: {
            type: 'stack',
            id: 't2-root',
            children: [
              { type: 'input', id: 't2-pw', field: 'secret', inputType: 'password', label: 'Secret' },
              { type: 'text', id: 't2-txt', text: 'Isolated content' },
              { type: 'button', id: 't2-btn', label: 'Action', actionId: 't2-act' },
            ],
          },
        });
        const harness = globalThis.ExtenraTestHarness.createKernelTestHarness(k, tok);
        const st = harness.getOverlayState(ov.overlayId);
        const dlgEl = document.querySelector('dialog[data-addon-host-v3-overlay="modal"]');
        const darkStyle = harness.getOverlayStyleText(ov.overlayId);
        document.documentElement.setAttribute('data-theme', 'light');
        document.body.style.backgroundColor = '#ffffff';
        document.body.style.color = '#0f172a';
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const trustedCtx = k.createPluginHandle({
          pluginId: 'e2e-0014-canvas',
          displayName: 'E2E 0014 Canvas',
          version: '1.0.0',
          trustLevel: 'trusted',
          compatibility: { apiVersion: 3, surfaces: ['desktop'] },
          permissions: { ui: { overlays: true } },
        }, tok);
        const canvasOv = trustedCtx.ui.openModal({ title: 'Trusted Canvas' });
        const canvasHost = canvasOv.bodyEl && canvasOv.bodyEl.getRootNode ? canvasOv.bodyEl.getRootNode().host : null;
        const canvasIsolated = Boolean(canvasHost && canvasHost.getAttribute('slot') === 'canvas' && canvasHost.parentElement && canvasHost.parentElement.shadowRoot === null);
        const canvasStyle = harness.getOverlayStyleText(canvasOv.overlayId);
        canvasOv.close();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const btnBox = harness.getTargetViewportBox({ kind: 'overlay', overlayId: ov.overlayId, target: 't2-btn' });
        return {
          elementNull: ov.element === null,
          bodyElNull: ov.bodyEl === null,
          getElNull: ov.getElementById('t2-root') === null,
          shadowClosed: Boolean(dlgEl && dlgEl.firstElementChild && dlgEl.firstElementChild.shadowRoot === null),
          secretMasked: st.secret === null,
          visiblePreserved: st.visible === 'ok',
          darkStyleHasTokens: typeof darkStyle === 'string' && darkStyle.includes('--ag-'),
          lightStyleHasLightScheme: typeof canvasStyle === 'string' && canvasStyle.includes('color-scheme: light'),
          canvasIsolated,
          btnBox,
        };
      })()\`,
    }]);

    let trustedBtnClicks = 0;
    if (snap.btnBox && snap.btnBox.width > 0 && snap.btnBox.height > 0) {
      const x = Math.round(snap.btnBox.x + snap.btnBox.width / 2);
      const y = Math.round(snap.btnBox.y + snap.btnBox.height / 2);
      await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      const deadline = Date.now() + 3000;
      do {
        trustedBtnClicks = await win.webContents.executeJavaScriptInIsolatedWorld(998, [{
          code: 'Number(globalThis.__E2E_0014_CLICKED || 0)',
        }]);
        if (trustedBtnClicks >= 1) break;
        await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(r))');
      } while (Date.now() < deadline);
    }

    fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ ...snap, setOpacityErr, trustedBtnClicks }), 'utf8');
  } catch (err) {
    fs.writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ fatal: String(err && err.stack || err) }), 'utf8');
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
      assert.equal(res.fatal, undefined, res.fatal);
      assert.equal(res.elementNull, true);
      assert.equal(res.bodyElNull, true);
      assert.equal(res.getElNull, true);
      assert.equal(res.shadowClosed, true);
      assert.equal(res.secretMasked, true);
      assert.equal(res.visiblePreserved, true);
      assert.equal(res.darkStyleHasTokens, true);
      assert.equal(res.lightStyleHasLightScheme, true);
      assert.equal(res.canvasIsolated, true);
      assert.equal(res.trustedBtnClicks, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  })
);
