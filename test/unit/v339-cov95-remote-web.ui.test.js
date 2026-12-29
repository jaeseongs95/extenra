'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  remoteBootstrapMod,
  createRendererKernel,
  makeFakeDom,
  makeValidProfile,
} = require('./v339-cov95-remote-web.helpers');
veridgerKind('UI');

test('BOOTSTRAP: drawer UI interactions (close, Escape, lang, net-consent approve/revoke, settings tab fail, bridge connect rejections, peer setOpen)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0055', async () => {
  const { doc, win } = makeFakeDom();
  const baseKernel = createRendererKernel(doc, win);

  // Wrap frozen kernel to test failure branch on selectSettingsTab and disabled tab entry
  let failTabSelect = false;
  let includeDisabledTab = false;
  const selectTabCalls = [];
  const kernel = {
    ...baseKernel,
    selectSettingsTab(pid, tabId, token) {
      selectTabCalls.push([pid, tabId]);
      if (failTabSelect) return { ok: false, reason: 'ERR_TAB_FAIL' };
      return baseKernel.selectSettingsTab(pid, tabId, token);
    },
    listSettingsTabs(token) {
      const base = baseKernel.listSettingsTabs(token);
      if (!includeDisabledTab) return base;
      return [
        ...base,
        { pluginId: 'ui-interactive-addon', tabId: 'tab-ok', label: 'Tab OK', selectable: true },
        { pluginId: 'ui-interactive-addon', tabId: 'tab-disabled', label: 'Disabled Tab', selectable: false },
      ];
    },
  };

  let rejectConnect = false;
  const transportCalls = { pair: [], manual: [], disconnect: 0 };
  const customTransport = {
    getStatus: () => ({ configured: true, connected: false, baseUrl: 'https://host.example.com', lastError: null }),
    isConnected: () => false,
    async connectWithPairingCode(code) {
      transportCalls.pair.push(code);
      if (rejectConnect) throw new Error('pair_reject_boom');
      return { ok: false, reason: '' };
    },
    async connect(cfg) {
      transportCalls.manual.push(cfg);
      if (rejectConnect) throw new Error('manual_reject_boom');
      return { ok: false, reason: '' };
    },
    disconnect() {
      transportCalls.disconnect += 1;
      return { ok: true };
    },
    async ping() {
      return { ok: false, reason: 'ERR_PING' };
    },
  };

  const boot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win,
    profile: makeValidProfile(),
    kernel,
    remoteTransport: customTransport,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 3,
          pluginId: 'ui-interactive-addon',
          displayName: 'UI Interactive',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: {
            net: { httpsHosts: [], userApprovedHttps: true },
          },
          uiSlots: [],
        },
        run(addonHost) {
          if (typeof addonHost.registerSettingsTab === 'function') {
            addonHost.registerSettingsTab({ id: 'tab-ok', label: 'Tab OK', render() {} });
          }
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  const ctrl = boot.controller;
  const sr = ctrl.drawerUi.shadowRoot;

  // Open drawer from an external opener to verify focus trap (Tab/Shift+Tab) and close focus restore
  const pillBtn = sr.querySelector('.rah-pill');
  const closeBtn = sr.querySelector('[aria-label="Close remote addon host panel"]');
  const externalOpener = doc.createElement('button');
  externalOpener.isConnected = true;
  doc.body.appendChild(externalOpener);
  externalOpener.focus();
  ctrl.drawerUi.setOpen(true);
  const drawerEl = sr.querySelector('#rah-drawer-panel');
  const focusables = drawerEl
    .querySelectorAll(
      'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])'
    )
    .filter((el) => {
      let cur = el;
      while (cur && cur !== drawerEl) {
        if (cur.getAttribute && (cur.getAttribute('hidden') !== null || cur.getAttribute('aria-hidden') === 'true')) {
          return false;
        }
        cur = cur.parentNode;
      }
      return true;
    });
  assert.ok(focusables.length >= 2);
  let tabPrevented = 0;
  sr.activeElement = focusables[0];
  win.dispatchWinEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: true,
    isTrusted: true,
    preventDefault() {
      tabPrevented += 1;
    },
  });
  assert.equal(tabPrevented, 1);
  assert.equal(doc.activeElement, focusables[focusables.length - 1]);

  sr.activeElement = focusables[focusables.length - 1];
  win.dispatchWinEvent({
    type: 'keydown',
    key: 'Tab',
    shiftKey: false,
    isTrusted: true,
    preventDefault() {
      tabPrevented += 1;
    },
  });
  assert.equal(tabPrevented, 2);
  assert.equal(doc.activeElement, focusables[0]);

  // Verify focused input value and caret selection survive live drawer re-render
  const draftNetInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
  if (draftNetInput) {
    draftNetInput.value = 'https://draft.example.com';
    draftNetInput.selectionStart = 2;
    draftNetInput.selectionEnd = 8;
    sr.activeElement = draftNetInput;
    ctrl.drawerUi.render();
    const restoredNetInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
    assert.equal(restoredNetInput.value, 'https://draft.example.com');
    assert.equal(restoredNetInput.selectionStart, 2);
    assert.equal(restoredNetInput.selectionEnd, 8);
  }
  sr.activeElement = null;

  // Escape closes drawer and restores focus to externalOpener
  win.dispatchWinEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(externalOpener.focusedCount >= 2);
  doc.activeElement = null;

  // Open drawer via pill click, test Escape keydown, open again and click closeBtn
  pillBtn.click({ isTrusted: false }); // ignored
  pillBtn.click({ isTrusted: true }); // opens
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'true');
  win.dispatchWinEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');

  pillBtn.click({ isTrusted: true });
  closeBtn.click({ isTrusted: false }); // ignored
  closeBtn.click({ isTrusted: true }); // closes & focuses pillBtn
  assert.equal(pillBtn.getAttribute('aria-expanded'), 'false');
  assert.ok(pillBtn.focusedCount >= 2);

  // Language buttons (untrusted & trusted)
  const koBtn = sr.querySelector('[data-rah-lang="ko"]');
  const enBtn = sr.querySelector('[data-rah-lang="en"]');
  koBtn.click({ isTrusted: false });
  koBtn.click({ isTrusted: true });
  assert.equal(ctrl.getHostLocale(), 'ko');
  enBtn.click({ isTrusted: true });
  assert.equal(ctrl.getHostLocale(), 'en');
  assert.equal(ctrl.setHostLocale('ko'), 'ko');

  // Net consent UI: invalid host error display, valid host approve, then chip revoke
  const netInput = sr.querySelector('[data-rah-net-input="ui-interactive-addon"]');
  const netAddBtn = sr.querySelector('[data-rah-net-add="ui-interactive-addon"]');
  netInput.value = 'http://evil.local';
  netAddBtn.click({ isTrusted: false });
  netAddBtn.click({ isTrusted: true });
  const errEl = sr.querySelector('.rah-net-err');
  assert.equal(errEl.hasAttribute('hidden'), false);

  netInput.value = 'https://sidecar.example.com';
  netAddBtn.click({ isTrusted: true });
  assert.deepEqual(ctrl.listUserAllowedHttpsHosts('ui-interactive-addon'), ['sidecar.example.com']);

  const delChipBtn = sr.querySelector('[data-rah-net-remove-host="sidecar.example.com"]');
  assert.ok(delChipBtn);
  delChipBtn.click({ isTrusted: false });
  delChipBtn.click({ isTrusted: true });
  assert.deepEqual(ctrl.listUserAllowedHttpsHosts('ui-interactive-addon'), []);

  // Also test controller add/remove helpers
  assert.equal(ctrl.addUserAllowedHttpsHost('ui-interactive-addon', 'api2.example.com').ok, true);
  assert.equal(ctrl.removeUserAllowedHttpsHost('ui-interactive-addon', 'api2.example.com').ok, true);

  // Settings tab card click (fail branch + disabled selectable:false branch)
  includeDisabledTab = true;
  ctrl.drawerUi.render();
  const disabledCard = sr.querySelector('[data-settings-tab-id="tab-disabled"]');
  assert.ok(disabledCard);
  assert.equal(disabledCard.disabled, true);

  failTabSelect = true;
  const okCard = sr.querySelector('[data-settings-tab-id="tab-ok"]');
  assert.ok(okCard);
  okCard.click({ isTrusted: false });
  assert.equal(selectTabCalls.length, 0);
  okCard.click({ isTrusted: true });
  assert.equal(selectTabCalls.length, 1);
  assert.deepEqual(selectTabCalls[0], ['ui-interactive-addon', 'tab-ok']);
  failTabSelect = false;

  // Bridge pane: empty pairing input, pairing connect reject, manual connect reject, disconnect
  const pairInput = sr.querySelector('[data-rah-bridge-pairing-input="1"]');
  const pairBtn = sr.querySelector('[data-rah-bridge-connect="1"]');
  const manualUrl = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const manualTok = sr.querySelector('[data-rah-bridge-token-input="1"]');
  const manualBtn = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  const bridgeErrEl = sr.querySelector('[data-rah-bridge-error="1"]');
  assert.ok(bridgeErrEl);

  pairInput.value = '';
  pairBtn.click({ isTrusted: true }); // localized ERR_INVALID_PAIRING_CODE (ko)
  assert.equal(transportCalls.pair.length, 0);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, '올바른 페어링 코드를 입력하세요.');

  rejectConnect = true;
  pairInput.value = 'ag-bridge-v1:abc';
  pairBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(transportCalls.pair, ['ag-bridge-v1:abc']);
  assert.equal(pairBtn.disabled, false);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, 'pair_reject_boom');

  manualUrl.value = 'https://host.example.com';
  manualTok.value = 't'.repeat(40);
  manualBtn.click({ isTrusted: false });
  assert.equal(transportCalls.manual.length, 0);
  manualBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.manual.length, 1);
  assert.equal(transportCalls.manual[0].baseUrl, 'https://host.example.com');
  assert.equal(manualBtn.disabled, false);
  assert.equal(bridgeErrEl.hasAttribute('hidden'), false);
  assert.equal(bridgeErrEl.textContent, 'manual_reject_boom');

  rejectConnect = false;
  pairInput.value = 'ag-bridge-v1:abc';
  pairBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.pair.length, 2);
  assert.equal(pairBtn.disabled, false);

  const manualBtn2 = sr.querySelector('[data-rah-bridge-manual-connect="1"]');
  const manualUrl2 = sr.querySelector('[data-rah-bridge-url-input="1"]');
  const manualTok2 = sr.querySelector('[data-rah-bridge-token-input="1"]');
  manualUrl2.value = 'https://host.example.com';
  manualTok2.value = 't'.repeat(40);
  manualBtn2.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.manual.length, 2);
  assert.equal(manualBtn2.disabled, false);

  const discBtn2 = sr.querySelector('[data-rah-bridge-disconnect="1"]');
  assert.ok(discBtn2);
  discBtn2.click({ isTrusted: false });
  assert.equal(transportCalls.disconnect, 0);
  discBtn2.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(transportCalls.disconnect, 1);

  // Peer coexist host on same doc -> exercise attachPeerDrawerContributor.setOpen(true/false) & dispose
  const peerWin = {
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    addEventListener() {},
    removeEventListener() {},
  };
  const peerKernel = createRendererKernel(doc, peerWin);
  const peerBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win: peerWin,
    profile: makeValidProfile(),
    kernel: peerKernel,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 3,
          apiVersion: 3,
          pluginId: 'peer-addon-1',
          displayName: 'Peer Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [],
        },
        run() {},
      },
    ],
  });
  assert.equal(peerBoot.ok, true);
  assert.equal(peerBoot.peerCoexist, true);
  assert.ok(peerBoot.controller && peerBoot.controller.drawerUi);
  ctrl.drawerUi.setOpen(true);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);
  peerBoot.controller.drawerUi.setOpen(false);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  peerBoot.controller.dispose();
  ctrl.dispose();
}));
