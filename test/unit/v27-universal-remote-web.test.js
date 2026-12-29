'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createRendererKernel,
  registerAddon,
  getRegisteredAddons,
  bootRemoteWebHost,
  createRemoteHostBridge,
  makeModuleBundleAddon,
  makeMockDom,
} = require('./v27-universal-remote-web.helpers');
veridgerKind('UNIT');

test('TC-U1: modular registerAddon() supports pre-boot queueing, post-boot dynamic mounting, duplicate rejection, and error isolation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0057', async () => {
  const { doc, win } = makeMockDom('https://antigravity.google.com/workspace');
  const kernel = createRendererKernel(doc, win);
  const ranOrder = [];

  // Invalid descriptors fail closed
  assert.equal(registerAddon(null, { win }).reason, 'ERR_INVALID_ADDON_DESCRIPTOR');
  assert.equal(registerAddon({ registerModules() {}, entryKey: 'index.js' }, { win }).reason, 'ERR_INVALID_ADDON_META');
  assert.equal(registerAddon({ pluginMeta: { pluginId: 'no-schema' } }, { win }).reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');
  assert.equal(registerAddon({ pluginMeta: { schemaVersion: 4, pluginId: 'no-fn' } }, { win }).reason, 'ERR_PACKED_ADDON_BUNDLE_INVALID');
  assert.equal(registerAddon({ pluginMeta: { schemaVersion: 4, pluginId: 'legacy-run' }, run() {} }, { win }).reason, 'ERR_PACKED_ADDON_BUNDLE_INVALID');

  // Pre-boot registration queues addon
  const preRes = registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'mod-pre-addon',
        displayName: 'Modular Pre Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [{ slot: 'status-bar', slotId: 'mod-pre-addon.bar', anchor: 'status-bar', shadow: true }],
      },
      (addonHost) => {
        ranOrder.push('pre:' + addonHost.env.surface);
      }
    ),
    { win }
  );
  assert.equal(preRes.ok, true);
  assert.equal(preRes.queued, true);
  assert.equal(preRes.mounted, false);
  assert.equal(getRegisteredAddons(win).length, 1);

  // Duplicate ID is rejected
  const dupRes = registerAddon(
    makeModuleBundleAddon({ pluginId: 'mod-pre-addon' }, () => {}),
    { win }
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.reason, 'ERR_DUPLICATE_ADDON_ID');

  // Boot runs queued addons
  const boot = await bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel,
    packedAddons: [],
  });
  assert.equal(boot.ok, true);
  assert.deepEqual(ranOrder, ['pre:remote-web']);
  assert.equal(boot.controller.getAddonStates().length, 1);
  assert.equal(boot.controller.getAddonStates()[0].status, 'active');

  // Post-boot dynamic registration mounts immediately
  const postRes = registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'mod-post-addon',
        displayName: 'Modular Post Addon',
        version: '1.2.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      () => {
        ranOrder.push('post');
      }
    ),
    { win }
  );
  assert.equal(postRes.ok, true);
  assert.equal(postRes.mounted, true);
  const mountedOutcome = await postRes.promise;
  assert.equal(mountedOutcome.ok, true);
  assert.equal(mountedOutcome.status, 'active');

  // Throwing dynamic addon is isolated and does not crash host
  const badRes = registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'mod-crash-addon',
        displayName: 'Crash Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      () => {
        throw new Error('BOOM_ISOLATED');
      }
    ),
    { win }
  );
  const badOutcome = await badRes.promise;
  assert.equal(badOutcome.ok, false);
  assert.equal(badOutcome.status, 'failed');
  assert.equal(boot.controller.getAddonStates().length, 3);
  assert.equal(boot.controller.getAddonStates()[2].status, 'failed');
  assert.ok(boot.controller.getErrors().some((e) => e.pluginId === 'mod-crash-addon' && e.detail.includes('BOOM_ISOLATED')));

  boot.controller.dispose();
}));

test('TC-U3: interactive Shadow-DOM Settings Tab & Quick Action clicks work, host token enforced, consumer handle stays restricted', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0058', async () => {
  const { doc, win } = makeMockDom('https://antigravity.google.com/workspace');
  const kernel = createRendererKernel(doc, win);
  let settingsSelected = 0;
  let actionInvoked = 0;
  let capturedHandle = null;

  const boot = await bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel,
    packedAddons: [
      makeModuleBundleAddon(
        {
          pluginId: 'interactive-addon',
          displayName: 'Interactive Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [],
        },
        (addonHost) => {
          capturedHandle = addonHost;
          addonHost.ui.registerSettingsPage({
            id: 'prefs',
            title: 'Open Preferences',
            getSchema() {
              settingsSelected += 1;
              return { type: 'text', text: 'Preferences' };
            },
          });
          addonHost.ui.registerCommand('toggle-mode', {
            label: 'Toggle Mode',
            run() {
              actionInvoked += 1;
              return { toggled: true };
            },
          });
        }
      ),
    ],
  });
  assert.equal(boot.ok, true);

  // Consumer handle MUST NOT expose privileged host methods
  assert.equal('selectSettingsTab' in capturedHandle, false);
  assert.equal('listHostActions' in capturedHandle, false);
  assert.equal('invokeHostAction' in capturedHandle, false);

  // Wrong host token rejected fail-closed
  assert.throws(() => kernel.selectSettingsTab('interactive-addon', 'prefs', 'wrong-token'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => kernel.listHostActions('wrong-token'), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => kernel.invokeHostAction('interactive-addon', 'toggle-mode', [], 'wrong-token'), /ERR_FORBIDDEN_HOST_TOKEN/);

  // Open drawer and click Quick Action inside Addons tab
  const sr = boot.controller.drawerUi.shadowRoot;
  const pill = sr.querySelector('.rah-pill');
  const panel = sr.querySelector('#rah-drawer-panel');
  pill.dispatchEvent({ type: 'click', isTrusted: true, target: pill, currentTarget: pill });
  assert.equal(panel.hasAttribute('hidden'), false);

  const actionBtn = sr.querySelector('[data-host-action-plugin="interactive-addon"][data-host-action-id="toggle-mode"]');
  assert.ok(actionBtn, 'Quick Action button should render inside addon card');
  actionBtn.dispatchEvent({ type: 'click', isTrusted: true, target: actionBtn, currentTarget: actionBtn });
  assert.equal(actionInvoked, 1);

  // Switch to Settings Tabs view and click Settings Tab button -> invokes onSelect & auto-closes drawer
  const navTabs = sr.querySelectorAll('.rah-tab');
  navTabs[1].dispatchEvent({ type: 'click', isTrusted: true, target: navTabs[1], currentTarget: navTabs[1] });
  const settingsBtn = sr.querySelector('[data-settings-tab-action="select"]');
  assert.ok(settingsBtn, 'Clickable Settings Tab button should render');
  settingsBtn.dispatchEvent({ type: 'click', isTrusted: true, target: settingsBtn, currentTarget: settingsBtn });
  assert.equal(settingsSelected, 1);
  assert.equal(panel.hasAttribute('hidden'), true, 'Drawer should auto-close after opening plugin settings tab');

  boot.controller.dispose();
}));

test('TC-U4: GM storage adapter priority (gm-sync, gm-async + hydrateSettings, localStorage, memory-ephemeral)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0059', async () => {
  // 1. GM sync storage (GM_getValue / GM_setValue / GM_deleteValue)
  const syncStore = new Map();
  const syncWin = {
    GM_getValue(k, def) {
      return syncStore.has(k) ? syncStore.get(k) : def;
    },
    GM_setValue(k, v) {
      syncStore.set(k, v);
    },
    GM_deleteValue(k) {
      syncStore.delete(k);
    },
  };
  const bSync = createRemoteHostBridge({ win: syncWin, profileId: 'p-sync', storageNamespace: 'ns-sync' });
  assert.equal(bSync.getStatus().storageKind, 'gm-sync');
  bSync.bindSettingsPlugin('plug-a', { fileName: 'a.json', maxBytes: 4096 });
  const saveSync = await bSync.port.saveSettings('plug-a', JSON.stringify({ lang: 'ko' }));
  assert.equal(saveSync.ok, true);
  const syncSnap = bSync.loadPersistedSettings('plug-a');
  assert.equal(syncSnap.status, 'ok');
  assert.equal(syncSnap.persistence, 'gm-sync');
  assert.deepEqual(syncSnap.data, { lang: 'ko' });
  bSync.dispose();

  // 2. GM async storage (GM.getValue / GM.setValue) with hydrateSettings()
  const asyncStore = new Map();
  const asyncWin = {
    GM: {
      async getValue(k, def) {
        return asyncStore.has(k) ? asyncStore.get(k) : def;
      },
      async setValue(k, v) {
        asyncStore.set(k, v);
      },
      async deleteValue(k) {
        asyncStore.delete(k);
      },
    },
  };
  const bAsyncWriter = createRemoteHostBridge({ win: asyncWin, profileId: 'p-async', storageNamespace: 'ns-async' });
  assert.equal(bAsyncWriter.getStatus().storageKind, 'gm-async');
  bAsyncWriter.bindSettingsPlugin('plug-b', { fileName: 'b.json', maxBytes: 4096 });
  const initialAsyncSave = await bAsyncWriter.port.saveSettings('plug-b', JSON.stringify({ mode: 'async-restored' }));
  assert.equal(initialAsyncSave.ok, true);
  bAsyncWriter.dispose();

  // Fresh bridge instance simulates page reload: cache empty before hydrateSettings, restored after hydrateSettings
  const bAsync = createRemoteHostBridge({ win: asyncWin, profileId: 'p-async', storageNamespace: 'ns-async' });
  assert.equal(bAsync.getStatus().storageKind, 'gm-async');
  bAsync.bindSettingsPlugin('plug-b', { fileName: 'b.json', maxBytes: 4096 });
  assert.equal(bAsync.loadPersistedSettings('plug-b'), null);
  await bAsync.hydrateSettings('plug-b');
  const asyncSnap = bAsync.loadPersistedSettings('plug-b');
  assert.equal(asyncSnap.status, 'ok');
  assert.equal(asyncSnap.persistence, 'gm-async');
  assert.deepEqual(asyncSnap.data, { mode: 'async-restored' });
  const saveAsync = await bAsync.port.saveSettings('plug-b', JSON.stringify({ mode: 'updated' }));
  assert.equal(saveAsync.ok, true);
  assert.equal(JSON.parse(asyncStore.get('ns-async:settings:plug-b')).data.mode, 'updated');
  bAsync.dispose();

  // 3. localStorage fallback when no GM APIs exist
  const lsMap = new Map();
  const lsWin = {
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k),
    },
  };
  const bLs = createRemoteHostBridge({ win: lsWin, profileId: 'p-ls' });
  assert.equal(bLs.getStatus().storageKind, 'localStorage');
  bLs.dispose();

  // 4. Ephemeral memory fallback when neither GM nor localStorage exists
  const bMem = createRemoteHostBridge({ win: {}, profileId: 'p-mem' });
  assert.equal(bMem.getStatus().storageKind, 'memory-ephemeral');
  bMem.dispose();
}));
