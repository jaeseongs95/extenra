'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createToastAndDialogManager,
  createThemeAndI18n,
  createHostSettingsUi,
  createSimpleDom,
} = require('./v332-runtime-branch-coverage.helpers');
veridgerKind('UI');

test('TC-BR-03: host-settings-ui exercises all action buttons and toast-manager covers toasts/confirm/prompt/dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0050', async () => {
  // 1. host-settings-ui click handlers (refresh, bridge toggle/save/copy/rotate, bundle copy buttons)
  const { doc, body } = createSimpleDom();
  const modal = doc.createElement('div');
  const sidebarCol = doc.createElement('aside');
  const sidebarTitle = doc.createElement('div');
  sidebarTitle.textContent = '설정';
  const navList = doc.createElement('nav');
  const nativeBtn1 = doc.createElement('button');
  nativeBtn1.textContent = '일반';
  const nativeBtn2 = doc.createElement('button');
  nativeBtn2.textContent = '브라우저';
  navList.appendChild(nativeBtn1);
  navList.appendChild(nativeBtn2);
  sidebarCol.appendChild(sidebarTitle);
  sidebarCol.appendChild(navList);
  const contentPane = doc.createElement('main');
  const nativeBody = doc.createElement('div');
  nativeBody.textContent = '일반 설정 내용';
  contentPane.appendChild(nativeBody);
  modal.appendChild(sidebarCol);
  modal.appendChild(contentPane);
  body.appendChild(modal);

  const copied = [];
  const win = {
    document: doc,
    navigator: {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };

  let calls = { refresh: 0, config: 0, rotate: 0, rebuild: 0 };
  const sampleState = {
    ok: true,
    host: { version: '3.3.2', buildSha8: 'e54d5486' },
    summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    addons: [],
    remoteBridge: {
      enabled: true,
      running: true,
      port: 19384,
      listeningPort: 19384,
      bindHost: '127.0.0.1',
      publicUrl: '',
      pairingCode: 'ag-bridge-v1:demo',
      connectUrl: 'http://127.0.0.1:19384',
      tokenHint: 'abcd...1234',
    },
    remoteBundle: {
      built: true,
      needsRebuild: false,
      buildSha8: 'c08ff007',
      addonCount: 0,
      buildCommand: 'extenra --build-remote',
      hasUserscript: true,
      userscriptPath: '/tmp/extenra.user.js',
      serveCommand: 'extenra --serve-remote',
      hasExtension: true,
      extensionDir: '/tmp/ext',
    },
  };
  const hostBridge = {
    getHostAdminState: async () => {
      calls.refresh += 1;
      return sampleState;
    },
    configureRemoteBridge: async () => {
      calls.config += 1;
      return { ok: true, state: sampleState };
    },
    rotateRemoteBridgeToken: async () => {
      calls.rotate += 1;
      return { ok: true, state: sampleState };
    },
    rebuildRemoteBundle: async () => {
      calls.rebuild += 1;
      return { ok: true, buildSha8: 'c08ff007', state: sampleState };
    },
    setRemoteAddonPreference: async () => ({ ok: true, state: sampleState }),
  };

  const ui = createHostSettingsUi(doc, win, {
    hostBridge,
  });
  ui.ensureMount();
  ui.openPanel();
  await new Promise((r) => setTimeout(r, 30));

  const paneShadow = ui.getClosedShadowRoots()[0];
  assert.ok(paneShadow);
  const clickSel = (sel) => {
    const el = paneShadow.querySelector(sel);
    if (el) el.dispatch('click', { isTrusted: true });
  };
  // Click refresh, bridge controls, rebuild, and all 5 copy buttons
  const refreshBtns = paneShadow.querySelectorAll('button');
  for (const b of refreshBtns) {
    if (b.textContent === 'Refresh' || b.textContent === '새로고침') b.dispatch('click', { isTrusted: true });
  }
  await new Promise((r) => setTimeout(r, 20));
  clickSel('[data-ah-bridge-toggle="1"]');
  await new Promise((r) => setTimeout(r, 20));
  clickSel('[data-ah-bridge-save="1"]');
  await new Promise((r) => setTimeout(r, 20));
  clickSel('[data-ah-bridge-copy-pairing="1"]');
  await new Promise((r) => setTimeout(r, 20));
  clickSel('[data-ah-bridge-rotate-token="1"]');
  await new Promise((r) => setTimeout(r, 20));
  clickSel('[data-ah-action="rebuild-bundle"]');
  await new Promise((r) => setTimeout(r, 20));
  for (const act of ['copy-command', 'copy-userscript-path', 'copy-serve-command', 'copy-extension-path']) {
    clickSel(`[data-ah-action="${act}"]`);
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(calls.config >= 2);
  assert.equal(calls.rotate, 1);
  assert.equal(calls.rebuild, 1);
  assert.ok(copied.length >= 4);
  ui.dispose();

  // 2. toast-manager: toast, confirm, prompt, cancel, dispose
  const tDom = createSimpleDom();
  const tWin = { document: tDom.doc, addEventListener() {}, removeEventListener() {} };
  const theme = createThemeAndI18n(tDom.doc, tWin);
  const tm = createToastAndDialogManager(tDom.doc, tWin, { themeAndI18n: theme });

  const toastHandle = tm.showToast(
    { pluginId: 'p1', displayName: 'P1' },
    {
      title: 'Saved',
      message: 'Done',
      variant: 'success',
      durationMs: 0,
      actions: [{ label: 'Undo', onClick() {} }],
    }
  );
  assert.ok(toastHandle && typeof toastHandle.dismiss === 'function');
  toastHandle.dismiss();

  const confirmP = tm.confirm(
    { pluginId: 'p1', displayName: 'P1' },
    {
      title: 'Delete?',
      message: 'Are you sure?',
      danger: true,
    }
  );
  const confirmDlg = tDom.doc.querySelector('dialog');
  assert.ok(confirmDlg && confirmDlg.firstChild);
  assert.equal(confirmDlg.firstChild.shadowRoot, null, 'Confirm dialog shadowRoot must be closed');
  const confirmSr = tDom.doc._getShadowRoot(confirmDlg.firstChild);
  const confirmBtns = confirmSr.querySelectorAll('button');
  const confirmBtn = confirmBtns.find((b) => b.className && b.className.includes('primary')) || confirmBtns[confirmBtns.length - 1];
  assert.ok(confirmBtn);
  confirmBtn.dispatch('click', { isTrusted: true });
  assert.equal(await confirmP, true);

  const promptP = tm.prompt(
    { pluginId: 'p1', displayName: 'P1' },
    {
      title: 'Enter name',
      defaultValue: 'hello',
      placeholder: 'name',
    }
  );
  const promptDlg = tDom.doc.querySelector('dialog');
  assert.ok(promptDlg && promptDlg.firstChild);
  assert.equal(promptDlg.firstChild.shadowRoot, null, 'Prompt dialog shadowRoot must be closed');
  const promptSr = tDom.doc._getShadowRoot(promptDlg.firstChild);
  const promptInput = promptSr.querySelector('input');
  assert.ok(promptInput);
  promptInput.value = 'world';
  const promptBtns = promptSr.querySelectorAll('button');
  const promptOkBtn = promptBtns.find((b) => b.className && b.className.includes('primary')) || promptBtns[promptBtns.length - 1];
  promptOkBtn.dispatch('click', { isTrusted: true });
  assert.equal(await promptP, 'world');

  // Pending dialog resolves cleanly on disposePlugin
  const pendingP = tm.confirm({ pluginId: 'p1', displayName: 'P1' }, { title: 'Pending' });
  tm.disposePlugin('p1');
  assert.equal(await pendingP, false);
  theme.dispose();
}));
