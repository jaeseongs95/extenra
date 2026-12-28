'use strict';

/**
 * Real Chromium / Electron 45 E2E Verification for v3.0.0 API-First Framework:
 * - Real Top Layer <dialog> & popover="manual"
 * - Real getBoundingClientRect() PlacementEngine anchor flip/shift + mobile <=640px bottom-sheet switch
 * - Non-removable `Addon: <displayName>` attribution badge
 * - Tier-2 ID-based in-place `handle.update(nextTree)` preserving focus on active <input>
 * - Real trusted user click (`sendInputEvent`) vs blocked synthetic `.click()`
 * - ISP verification (`env.hostProfileId === undefined`, undeclared `net`/`configBridge` undefined)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CI_ELECTRON_FLAGS } = require('./electron-flags.cjs');

const { buildRendererKernelBundleSource } = require('../../scripts/build-runtime');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');

let ELECTRON_BIN = null;
try {
  ELECTRON_BIN = require('electron');
} catch (_e) {
  ELECTRON_BIN = null;
}

test(
  'TC-V30-E2E (Real Chromium): AddonContextV3 Tier 1/2 UI, anchor flip/shift, mobile sheet, in-place focus patch & trusted clicks',
  { skip: ELECTRON_BIN ? false : 'electron devDependency not installed' },
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0004', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v30-e2e-'));
    try {
      const kernelPath = path.join(dir, 'kernel-bundle.cjs');
      fs.writeFileSync(kernelPath, buildRendererKernelBundleSource({ includeHostSettingsUi: false }), 'utf8');

      const mainScript = path.join(dir, 'e2e-v30-main.cjs');
      fs.writeFileSync(
        mainScript,
        `'use strict';
        const fs = require('node:fs');
        const { app, BrowserWindow } = require('electron');
        app.commandLine.appendSwitch('no-sandbox');
        app.commandLine.appendSwitch('disable-gpu');
        app.commandLine.appendSwitch('disable-dev-shm-usage');

        const kernelSrc = fs.readFileSync(${JSON.stringify(kernelPath)}, 'utf8');
        const WORLD_ID = 998;

        function runWorld(win, code) {
          return win.webContents.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }]);
        }

        async function sendTrustedClick(win, x, y) {
          win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
          await new Promise((r) => setTimeout(r, 150));
        }

        app.whenReady().then(async () => {
          const win = new BrowserWindow({
            width: 960,
            height: 620,
            show: false,
            webPreferences: { contextIsolation: true, sandbox: true },
          });
          await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
            '<!doctype html><html><body style="margin:0;height:100vh;width:100vw;">' +
            '<button id="anchor-btn" style="position:fixed;right:12px;bottom:12px;width:80px;height:36px;">Anchor</button>' +
            '</body></html>'
          ));

          // Boot kernel & create V3 context strictly inside Isolated World 998
          const bootAndToast = await runWorld(win, \`(() => {
            const closedShadows = new WeakMap();
            const origAttachShadow = Element.prototype.attachShadow;
            Element.prototype.attachShadow = function (init) {
              const sr = origAttachShadow.call(this, init);
              closedShadows.set(this, sr);
              return sr;
            };
            globalThis.__getTestShadowRoot = (el) => (el ? (el.shadowRoot || closedShadows.get(el) || null) : null);
            \${kernelSrc}
            const k = globalThis.__addonHostKernel;
            const tok = 'e2e-v30-host-token-0123456789abcdef';
            globalThis.__v3Errors = [];
            k.boot({
              docGenId: 1,
              hostToken: tok,
              hostProfileId: 'e2e-desktop',
              surface: 'desktop',
              hostBridge: {
                docGenId: 1,
                profileId: 'e2e-desktop',
                setPortalClaim: () => ({ ok: true }),
                saveSettings: () => Promise.resolve({ ok: true }),
                reportError: (pid, detail) => { globalThis.__v3Errors.push({ pid, detail }); },
                ping: () => Promise.resolve({ ok: true }),
              },
            });
            const ctx = k.createPluginHandle({
              pluginId: 'e2e-v3-plugin',
              displayName: 'E2E V3 Plugin',
              version: '3.0.0',
              apiVersion: 3,
              sourceSchemaVersion: 4,
              trustLevel: 'restricted',
            }, tok, null);
            globalThis.__v3Ctx = ctx;

            // Tier 1a: showToast
            const toastHandle = ctx.ui.showToast({
              title: 'E2E Notice',
              message: 'Toast from World 998',
              variant: 'success',
              durationMs: 0,
            });
            const toastHost = document.querySelector('[data-addon-host-toast-root="1"]');
            const toastClosed = toastHost ? toastHost.shadowRoot === null : false;
            const toastSr = globalThis.__getTestShadowRoot(toastHost);
            const toastCard = toastSr && toastSr.querySelector('.ag-toast[data-addon-host-owner="e2e-v3-plugin"]');
            const toastInfo = {
              closed: toastClosed,
              rendered: Boolean(toastCard),
              variant: toastCard ? toastCard.getAttribute('data-variant') : null,
              title: toastCard ? toastCard.querySelector('.ag-toast-title').textContent : null,
              message: toastCard ? toastCard.querySelector('.ag-toast-msg').textContent : null,
              badge: toastCard ? toastCard.querySelector('[data-addon-host-attribution="1"]').textContent : null,
            };
            toastHandle.dismiss();
            toastInfo.removedAfterDismiss = !toastSr.querySelector('.ag-toast[data-addon-host-owner="e2e-v3-plugin"]');

            return {
              hasHostProfileId: Object.prototype.hasOwnProperty.call(ctx.env, 'hostProfileId'),
              hasNet: ctx.net !== undefined,
              hasConfigBridge: ctx.configBridge !== undefined,
              toastInfo,
            };
          })()\`);

          // Verify Page World 0 cannot observe World 998 kernel
          const world0KernelType = await win.webContents.executeJavaScript('typeof globalThis.__addonHostKernel');

          // Tier 1b: confirm() — verify dialog, attribution badge, synthetic click blocked, trusted click resolves true
          const confirmPrep = await runWorld(win, \`(async () => {
            globalThis.__v3ConfirmState = { settled: false, value: null };
            const p = globalThis.__v3Ctx.ui.confirm({
              title: 'Confirm E2E',
              message: 'Proceed with action?',
              confirmLabel: 'Confirm',
              cancelLabel: 'Cancel',
            });
            p.then((val) => {
              globalThis.__v3ConfirmState = { settled: true, value: val };
            });
            const dlg = document.querySelector('dialog[data-addon-host-modal-dialog="1"]');
            const sr = globalThis.__getTestShadowRoot(dlg && dlg.firstElementChild);
            const confirmBtn = sr && sr.querySelector('[data-ag-dialog-confirm="1"]');
            const badge = sr && sr.querySelector('[data-addon-host-attribution="1"]');
            confirmBtn.click();
            await Promise.resolve();
            const rect = confirmBtn.getBoundingClientRect();
            return {
              open: Boolean(dlg && dlg.open),
              badge: badge ? badge.textContent : null,
              settledAfterSynthetic: globalThis.__v3ConfirmState.settled,
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
            };
          })()\`);

          await sendTrustedClick(win, confirmPrep.x, confirmPrep.y);
          const confirmDone = await runWorld(win, \`({
            state: globalThis.__v3ConfirmState,
            dialogRemoved: !document.querySelector('dialog[data-addon-host-modal-dialog="1"]'),
          })\`);

          // Tier 1c: prompt() — set input value, verify synthetic click blocked, trusted click resolves entered string
          const promptPrep = await runWorld(win, \`(async () => {
            globalThis.__v3PromptState = { settled: false, value: null };
            const p = globalThis.__v3Ctx.ui.prompt({
              title: 'Prompt E2E',
              message: 'Enter label',
              defaultValue: 'initial',
              confirmLabel: 'Submit',
            });
            p.then((val) => {
              globalThis.__v3PromptState = { settled: true, value: val };
            });
            const dlg = document.querySelector('dialog[data-addon-host-modal-dialog="1"]');
            const sr = globalThis.__getTestShadowRoot(dlg && dlg.firstElementChild);
            const inp = sr && sr.querySelector('input.ag-input');
            const confirmBtn = sr && sr.querySelector('[data-ag-dialog-confirm="1"]');
            const badge = sr && sr.querySelector('[data-addon-host-attribution="1"]');
            const initialVal = inp ? inp.value : null;
            if (inp) inp.value = 'world-998-entered';
            confirmBtn.click();
            await Promise.resolve();
            const rect = confirmBtn.getBoundingClientRect();
            return {
              open: Boolean(dlg && dlg.open),
              badge: badge ? badge.textContent : null,
              initialVal,
              settledAfterSynthetic: globalThis.__v3PromptState.settled,
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.top + rect.height / 2),
            };
          })()\`);

          await sendTrustedClick(win, promptPrep.x, promptPrep.y);
          const promptDone = await runWorld(win, \`({
            state: globalThis.__v3PromptState,
            dialogRemoved: !document.querySelector('dialog[data-addon-host-modal-dialog="1"]'),
          })\`);

          // Tier 2: openPopup — focus-preserving update, synthetic click guard, trusted click, anchor flip & mobile sheet
          const initRes = await runWorld(win, \`(() => {
            const ctx = globalThis.__v3Ctx;
            globalThis.__v3ActionCount = 0;
            const anchorEl = document.getElementById('anchor-btn');
            const makeTree = (label) => ({
              type: 'stack',
              id: 'root',
              children: [
                { type: 'text', id: 'lbl', text: label },
                { type: 'input', id: 'name-input', field: 'name', label: 'Name' },
                { type: 'button', id: 'act-btn', label: 'Run', variant: 'primary', actionId: 'run' },
              ],
            });
            const popup = ctx.ui.openPopup({
              title: 'V3 Popup',
              placement: { zone: 'anchor', anchorEl, prefer: 'bottom-start', width: 280, height: 220 },
              tree: makeTree('Initial'),
              state: { name: 'Alice' },
              onAction: ({ actionId }) => {
                if (actionId === 'run') globalThis.__v3ActionCount += 1;
              },
            });
            globalThis.__v3Popup = popup;

            const getElNull = popup.getElementById('name-input') === null;
            const elemNull = popup.element === null;
            const popupEl = document.querySelector('[data-addon-host-v3-overlay="popup"]');
            const popupSr = globalThis.__getTestShadowRoot(popupEl);
            const popupClosed = Boolean(popupEl && popupEl.shadowRoot === null);
            const inpWrap = popupSr.querySelector('[data-ag-node-id="name-input"]');
            const inp = inpWrap && inpWrap.querySelector('input');
            inp.focus();
            const activeBefore = popupSr.activeElement === inp;
            popup.update(makeTree('Patched'), { name: 'Alice' });
            const activeAfter = popupSr.activeElement === inp;
            const afterWrap = popupSr.querySelector('[data-ag-node-id="name-input"]');
            const sameNode = Boolean(afterWrap && afterWrap.querySelector('input') === inp);

            // Synthetic .click() MUST be blocked by ev.isTrusted check
            const btnWrap = popupSr.querySelector('[data-ag-node-id="act-btn"]');
            const btn = btnWrap && btnWrap.tagName === 'BUTTON' ? btnWrap : btnWrap && btnWrap.querySelector('button');
            btn.click();
            const afterSynthetic = globalThis.__v3ActionCount;
            const btnRect = btn.getBoundingClientRect();
            const placementDesktop = popup.getPlacement();

            return {
              badgeText: popup.attributionBadge.textContent,
              getElNull,
              elemNull,
              popupClosed,
              activeBefore,
              activeAfter,
              sameNode,
              afterSynthetic,
              placementDesktop,
              btnX: Math.round(btnRect.left + btnRect.width / 2),
              btnY: Math.round(btnRect.top + btnRect.height / 2),
            };
          })()\`);

          // Perform REAL trusted Chromium click via sendInputEvent
          await sendTrustedClick(win, initRes.btnX, initRes.btnY);
          const afterTrusted = await runWorld(win, 'globalThis.__v3ActionCount');

          // Resize window to mobile width <= 640px and verify automatic bottom-sheet switch
          win.setContentSize(420, 740);
          await new Promise((r) => setTimeout(r, 150));
          const placementMobile = await runWorld(win, 'globalThis.__v3Popup.getPlacement()');

          process.stdout.write(
            JSON.stringify({
              world0KernelType,
              bootAndToast,
              confirmPrep,
              confirmDone,
              promptPrep,
              promptDone,
              initRes,
              afterTrusted,
              placementMobile,
            }) + '\\n'
          );
          app.exit(0);
        });
        `,
        'utf8'
      );

      const env = { ...process.env, ELECTRON_ENABLE_LOGGING: '0' };
      delete env.ELECTRON_RUN_AS_NODE;

      const res = spawnSync(ELECTRON_BIN, [...CI_ELECTRON_FLAGS, mainScript], {
        encoding: 'utf8',
        timeout: 30000,
        env,
      });
      assert.equal(res.status, 0, `Electron E2E exited with ${res.status}: ${res.stderr}`);
      const line = (res.stdout || '').trim().split(/\r?\n/).pop();
      const parsed = JSON.parse(line);

      // Isolated World 998 verification
      assert.equal(parsed.world0KernelType, 'undefined', 'Kernel must stay isolated in World 998, invisible in World 0');

      // ISP checks
      assert.equal(parsed.bootAndToast.hasHostProfileId, false);
      assert.equal(parsed.bootAndToast.hasNet, false);
      assert.equal(parsed.bootAndToast.hasConfigBridge, false);

      // Tier 1a: showToast
      assert.equal(parsed.bootAndToast.toastInfo.closed, true, 'Toast host ShadowRoot must remain closed');
      assert.equal(parsed.bootAndToast.toastInfo.rendered, true);
      assert.equal(parsed.bootAndToast.toastInfo.variant, 'success');
      assert.equal(parsed.bootAndToast.toastInfo.title, 'E2E Notice');
      assert.equal(parsed.bootAndToast.toastInfo.message, 'Toast from World 998');
      assert.equal(parsed.bootAndToast.toastInfo.badge, 'Addon: E2E V3 Plugin');
      assert.equal(parsed.bootAndToast.toastInfo.removedAfterDismiss, true);

      // Tier 1b: confirm()
      assert.equal(parsed.confirmPrep.open, true);
      assert.equal(parsed.confirmPrep.badge, 'Addon: E2E V3 Plugin');
      assert.equal(parsed.confirmPrep.settledAfterSynthetic, false, 'Synthetic confirm click must be blocked by ev.isTrusted');
      assert.equal(parsed.confirmDone.state.settled, true);
      assert.equal(parsed.confirmDone.state.value, true);
      assert.equal(parsed.confirmDone.dialogRemoved, true);

      // Tier 1c: prompt()
      assert.equal(parsed.promptPrep.open, true);
      assert.equal(parsed.promptPrep.badge, 'Addon: E2E V3 Plugin');
      assert.equal(parsed.promptPrep.initialVal, 'initial');
      assert.equal(parsed.promptPrep.settledAfterSynthetic, false, 'Synthetic prompt click must be blocked by ev.isTrusted');
      assert.equal(parsed.promptDone.state.settled, true);
      assert.equal(parsed.promptDone.state.value, 'world-998-entered');
      assert.equal(parsed.promptDone.dialogRemoved, true);

      // Tier 2: openPopup
      assert.equal(parsed.initRes.badgeText, 'Addon: E2E V3 Plugin');
      assert.equal(parsed.initRes.getElNull, true);
      assert.equal(parsed.initRes.elemNull, true);
      assert.equal(parsed.initRes.popupClosed, true);
      assert.equal(parsed.initRes.sameNode, true);
      assert.equal(parsed.initRes.activeBefore, true);
      assert.equal(parsed.initRes.activeAfter, true);
      assert.equal(parsed.initRes.afterSynthetic, 0, 'Synthetic click must be blocked by ev.isTrusted');
      assert.equal(parsed.afterTrusted, 1, 'Trusted sendInputEvent click must fire onAction');
      assert.equal(parsed.initRes.placementDesktop.flipped, true);
      assert.equal(parsed.initRes.placementDesktop.resolvedSide, 'top');
      assert.equal(parsed.placementMobile.zone, 'sheet');
      assert.equal(parsed.placementMobile.autoMobileSheet, true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })
);
