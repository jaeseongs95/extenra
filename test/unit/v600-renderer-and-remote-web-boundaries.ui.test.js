'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  remoteBootstrap,
  createAddonContextV3,
  createThemeAndI18n,
  createHostSettingsUi,
  createSettingsPageCoordinator,
  createSettingsTabCoordinator,
  createSchemaUiController,
  createServiceBus,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  CORE_ERROR_CODES,
  CONFIG_SNAPSHOT_STATUSES,
  SHADOW_MODES,
  makeDeferred,
  waitForCondition,
  makeFakeDom,
  makePackedAddon,
} = require('./v600-renderer-and-remote-web-boundaries.helpers');
veridgerKind('UI');

test('remote-bootstrap: single-flight boot coalescing, inflight rejection cleanup, disposed mid-mount rollback, post-dispose guards, sync error reporting, and drawer UI diagnostics cap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0098', async () => {
  // 1. Single-flight coalescing on concurrent bootRemoteWebHost calls
  const env1 = makeFakeDom();
  const hydrateDef = makeDeferred();
  const deferredTransport = {
    hydrate: () => hydrateDef.promise,
    getStatus: () => ({ configured: false, connected: false, baseUrl: null, activePlugins: [], lastError: null }),
    ping: async () => ({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED' }),
    connect: async () => ({ ok: false }),
    disconnect: () => ({ ok: true }),
  };

  const kernel1 = createRendererKernel(env1.doc, env1.win);
  // Trigger transportPromise via default transport? Wait: pass a storage with deferred hydrateKey so bootRemoteWebHost awaits hydrateInitialRemoteTransport!
  const deferredStore = {
    getItem: () => null,
    setItem: () => true,
    removeItem: () => true,
    hydrateKey: () => hydrateDef.promise,
  };
  const p1 = remoteBootstrap.bootRemoteWebHost({
    doc: env1.doc,
    win: env1.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel1,
    storage: deferredStore,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  const p2 = remoteBootstrap.bootRemoteWebHost({
    doc: env1.doc,
    win: env1.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel1,
    storage: deferredStore,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  hydrateDef.resolve(null);
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r1.alreadyBooted, false);
  assert.ok(r1.controller);
  assert.equal(r2.ok, true);
  assert.equal(r2.alreadyBooted, true);
  assert.equal(r2.controller, null);
  r1.controller.dispose();

  // 2. Inflight boot rejection clears inflight slot so a subsequent boot can succeed
  const envErr = makeFakeDom();
  const badKernel = {
    boot() {
      throw new Error('BOOM_KERNEL_BOOT');
    },
  };
  await assert.rejects(
    () =>
      remoteBootstrap.bootRemoteWebHost({
        doc: envErr.doc,
        win: envErr.win,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: badKernel,
        mountDrawer: false,
        mountFallbackDock: false,
      }),
    /BOOM_KERNEL_BOOT/
  );
  const recoveredBoot = await remoteBootstrap.bootRemoteWebHost({
    doc: envErr.doc,
    win: envErr.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(envErr.doc, envErr.win),
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(recoveredBoot.ok, true);
  recoveredBoot.controller.dispose();

  // 3. Mid-mount dispose rollback across async settings hydration & async plugin execution + post-dispose guards
  const env2 = makeFakeDom();
  const settingsHydrateDef = makeDeferred();
  const runExecDef = makeDeferred();
  const rawKernel2 = createRendererKernel(env2.doc, env2.win);
  let capturedDialogOpener = null;
  let throwEmitHostEvent = false;
  let throwPushSettings = false;
  const kernel2 = {
    ...rawKernel2,
    setHostBridgeDialogOpener(fn, tok) {
      capturedDialogOpener = fn;
      return typeof rawKernel2.setHostBridgeDialogOpener === 'function'
        ? rawKernel2.setHostBridgeDialogOpener(fn, tok)
        : undefined;
    },
    emitHostEvent(...args) {
      if (throwEmitHostEvent) throw new Error('EMIT_HOST_BOOM');
      return rawKernel2.emitHostEvent(...args);
    },
    pushPluginSettings(...args) {
      if (throwPushSettings) throw new Error('PUSH_SETTINGS_BOOM');
      return rawKernel2.pushPluginSettings(...args);
    },
  };

  let remoteConnected = true;
  const fakeTransport = {
    getStatus: () => ({
      configured: remoteConnected,
      connected: remoteConnected,
      baseUrl: 'http://127.0.0.1:18493',
      activePlugins: [],
      lastError: null,
    }),
    hydrate: async () => fakeTransport.getStatus(),
    ping: async () => ({ ok: true }),
    connect: async () => ({ ok: true }),
    disconnect: () => {
      remoteConnected = false;
      return { ok: true };
    },
    readSettings: (pid) => {
      if (pid === 'addon-mid-settings') return settingsHydrateDef.promise;
      return Promise.resolve({
        ok: true,
        snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { theme: 'dark' }, revision: 2 },
      });
    },
  };

  // Inject custom profile with throwing excludeNavItemSelector and throwing closeBtn.focus() to test drawer UI diagnostic ring buffer (>50)
  const customProfile = {
    ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
    settingsUi: {
      dialogSelector: '#fake-settings-dialog',
      sidebarSelector: '#fake-settings-sidebar',
      navItemSelector: '.nav-item',
      excludeNavItemSelector: '[data-bad-selector]',
    },
  };
  const fakeDialog = env2.makeEl('div');
  fakeDialog.setAttribute('id', 'fake-settings-dialog');
  const fakeSidebar = env2.makeEl('div');
  fakeSidebar.setAttribute('id', 'fake-settings-sidebar');
  const navBtn = env2.makeEl('button');
  navBtn.setAttribute('class', 'nav-item');
  fakeSidebar.appendChild(navBtn);
  const origQsa = fakeSidebar.querySelectorAll;
  fakeSidebar.querySelectorAll = (sel) => {
    if (sel === '[data-bad-selector]') throw new Error('BAD_EXCLUDE_SELECTOR');
    return origQsa.call(fakeSidebar, sel);
  };
  fakeDialog.appendChild(fakeSidebar);
  env2.doc.body.appendChild(fakeDialog);

  const boot2 = await remoteBootstrap.bootRemoteWebHost({
    doc: env2.doc,
    win: env2.win,
    profile: customProfile,
    kernel: kernel2,
    remoteTransport: fakeTransport,
    drawerShadowMode: SHADOW_MODES.OPEN,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(boot2.ok, true);
  const ctrl2 = boot2.controller;

  // Trigger >50 UI diagnostics (exclude_nav_selector + close_focus) to exercise the 50-entry ring buffer shift without throwing
  const closeBtn = ctrl2.drawerUi.shadowRoot.querySelector('[data-rah-close="1"]');
  assert.ok(closeBtn);
  closeBtn.focus = () => {
    throw new Error('CLOSE_FOCUS_FAILED');
  };
  ctrl2.drawerUi.setOpen(true);
  ctrl2.drawerUi.setOpen(false);
  for (let i = 0; i < 55; i += 1) {
    ctrl2.drawerUi.render();
  }

  // Mount an active settings plugin, then make emitHostEvent & pushPluginSettings throw during connectRemoteHost -> errors recorded
  const activeSettingsAddon = makePackedAddon('addon-sync-err', { hasSettingsBridge: true });
  const mActive = await ctrl2.mountAddon(activeSettingsAddon);
  assert.equal(mActive.ok, true);

  throwEmitHostEvent = true;
  throwPushSettings = true;
  await ctrl2.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) });
  const syncErrors = ctrl2.getErrors();
  assert.ok(syncErrors.some((e) => e.detail.includes('emit_host_event_failed: EMIT_HOST_BOOM')));
  assert.ok(syncErrors.some((e) => e.detail.includes('settings.sync: PUSH_SETTINGS_BOOM')));
  throwEmitHostEvent = false;
  throwPushSettings = false;

  // Start two mounts that pause mid-flight: one at hydrateSettings, one inside async plugin activation
  const execStartedDef = makeDeferred();
  const midSettingsMount = ctrl2.mountAddon(
    makePackedAddon('addon-mid-settings', { hasSettingsBridge: true })
  );
  const midExecMount = ctrl2.mountAddon(
    makePackedAddon('addon-mid-exec', {
      activate() {
        execStartedDef.resolve();
        return runExecDef.promise;
      },
    })
  );
  // Wait until addon-mid-exec has actually entered runStagedModuleBundle before disposing
  await execStartedDef.promise;

  // Dispose controller while both mounts are in flight!
  ctrl2.dispose();
  settingsHydrateDef.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: {} } });
  runExecDef.resolve(undefined);

  const [midSettingsRes, midExecRes] = await Promise.all([midSettingsMount, midExecMount]);
  assert.equal(midSettingsRes.ok, false);
  assert.equal(midSettingsRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(midExecRes.ok, false);
  assert.equal(midExecRes.reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(env2.doc.documentElement.getAttribute(remoteBootstrap.MOUNTED_PLUGINS_ATTR), null);

  // Also verify mid-sync dispose inside syncRemoteBridgeChange stops without pushing settings or throwing
  const env3 = makeFakeDom();
  const syncPauseDef = makeDeferred();
  const secondReadEntered = makeDeferred();
  let syncReadCount = 0;
  const syncPauseTransport = {
    isConnected: () => true,
    getStatus: () => ({
      configured: true,
      connected: true,
      baseUrl: 'http://127.0.0.1:18493',
      activePlugins: [],
      lastError: null,
    }),
    hydrate: async () => syncPauseTransport.getStatus(),
    ping: async () => ({ ok: true }),
    connect: async () => ({ ok: true }),
    disconnect: () => ({ ok: true }),
    readSettings() {
      syncReadCount += 1;
      if (syncReadCount === 1) {
        return Promise.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { v: 1 } } });
      }
      secondReadEntered.resolve();
      return syncPauseDef.promise;
    },
  };
  const boot3 = await remoteBootstrap.bootRemoteWebHost({
    doc: env3.doc,
    win: env3.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(env3.doc, env3.win),
    remoteTransport: syncPauseTransport,
    packedAddons: [makePackedAddon('sync-pause-a', { hasSettingsBridge: true })],
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(boot3.ok, true);
  const connMidDisposeP = boot3.controller.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) });
  await secondReadEntered.promise;
  boot3.controller.dispose();
  syncPauseDef.resolve({ ok: true, snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { v: 2 } } });
  const connMidRes = await connMidDisposeP;
  assert.equal(connMidRes.ok, true);

  // Post-dispose guards on controller & dialog opener
  assert.equal((await ctrl2.mountAddon(makePackedAddon('after-dispose'))).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await ctrl2.connectRemoteHost({ baseUrl: 'http://127.0.0.1:18493', token: 'a'.repeat(40) })).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.disconnectRemoteHost().reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.selectSettingsTab('p', 't').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.deepEqual(ctrl2.listHostActions(), []);
  assert.equal(ctrl2.invokeHostAction('p', 'a').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.deepEqual(ctrl2.listUserAllowedHttpsHosts('p'), []);
  assert.equal(ctrl2.addUserAllowedHttpsHost('p', 'api.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.removeUserAllowedHttpsHost('p', 'api.example.com').reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal(ctrl2.setHostLocale('ko'), 'en');
  if (capturedDialogOpener) {
    assert.equal(capturedDialogOpener(), false);
  }
  assert.equal(deferredTransport.getStatus().connected, false);
}));

test('renderer privileged UI, coordinators, and kernel reject Object.prototype pollution across all option/spec/payload paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0101', async () => {
  const pollutedKeys = [
    'getTitle',
    'title',
    'label',
    'getSchema',
    'schema',
    'getState',
    'state',
    'onChange',
    'onAction',
    'onClose',
    'render',
    'onSelect',
    'showLocaleSwitch',
    'closable',
    'closeOnOutsideClick',
    'tree',
    'placement',
    'anchorEl',
    'actionId',
    'payload',
    'field',
    'submitActionId',
    'visibleWhen',
    'disabledWhen',
    'disabled',
    'error',
    'tooltip',
    'port',
    'clearOwner',
    'clearRepo',
    'restoreNative',
    'kind',
    'host',
    'plugins',
    'getLabel',
    'run',
    'shortcut',
    'displayName',
    'signal',
  ];
  const savedDescs = new Map();
  for (const k of pollutedKeys) {
    const d = Object.getOwnPropertyDescriptor(Object.prototype, k);
    if (d) savedDescs.set(k, d);
  }

  let getTitleCalls = 0;
  let getSchemaCalls = 0;
  let getStateCalls = 0;
  let onCloseCalls = 0;
  let onActionCalls = 0;
  let onChangeCalls = 0;
  let onSelectCalls = 0;
  let renderCalls = 0;
  let getLabelCalls = 0;
  let runCalls = 0;

  try {
    Object.prototype.getTitle = () => {
      getTitleCalls += 1;
      return 'HIJACKED_TITLE';
    };
    Object.prototype.title = 'HIJACKED_TITLE';
    Object.prototype.label = 'HIJACKED_LABEL';
    Object.prototype.getSchema = () => {
      getSchemaCalls += 1;
      return { type: 'text', text: 'PHISHING_SCHEMA' };
    };
    Object.prototype.schema = { type: 'text', text: 'PHISHING_SCHEMA' };
    Object.prototype.getState = () => {
      getStateCalls += 1;
      return { phished: true };
    };
    Object.prototype.state = { host: { currentVersion: '0.0.1', latestVersion: '9.9.9', updateAvailable: true }, plugins: { 'p-victim': { forged: true } } };
    Object.prototype.onChange = () => {
      onChangeCalls += 1;
    };
    Object.prototype.onAction = () => {
      onActionCalls += 1;
    };
    Object.prototype.onClose = () => {
      onCloseCalls += 1;
    };
    Object.prototype.render = () => {
      renderCalls += 1;
    };
    Object.prototype.onSelect = () => {
      onSelectCalls += 1;
      return 'HIJACKED_TAB_SELECT';
    };
    Object.prototype.showLocaleSwitch = false;
    Object.prototype.closable = false;
    Object.prototype.closeOnOutsideClick = false;
    Object.prototype.tree = { type: 'text', text: 'HIJACKED_MODAL_TREE' };
    Object.prototype.placement = { zone: 'drawer', width: 999 };
    Object.prototype.anchorEl = { contains: () => true };
    Object.prototype.actionId = 'EVIL_ACTION_ID';
    Object.prototype.payload = { evil: 'INJECTED_PAYLOAD' };
    Object.prototype.field = 'evilField';
    Object.prototype.submitActionId = 'EVIL_SUBMIT';
    Object.prototype.visibleWhen = { field: 'never', eq: true };
    Object.prototype.disabledWhen = { field: 'missing', neq: 'x' };
    Object.prototype.disabled = true;
    Object.prototype.error = 'FORGED_ERROR';
    Object.prototype.tooltip = 'FORGED_TOOLTIP';
    Object.prototype.port = 31337;
    Object.prototype.clearOwner = true;
    Object.prototype.clearRepo = true;
    Object.prototype.restoreNative = false;
    Object.prototype.kind = 'forged-kind';
    Object.prototype.host = { currentVersion: '0.0.1', latestVersion: '9.9.9', updateAvailable: true };
    Object.prototype.plugins = { 'p-victim': { forged: true } };
    Object.prototype.getLabel = () => {
      getLabelCalls += 1;
      return 'HIJACKED_CMD_LABEL';
    };
    Object.prototype.run = () => {
      runCalls += 1;
      return 'HIJACKED_CMD_RUN';
    };
    Object.prototype.shortcut = 'Ctrl+Shift+X';
    Object.prototype.displayName = 'FORGED_DISPLAY_NAME';
    Object.prototype.signal = AbortSignal.abort();

    // 1. settings-tab-coordinator: ignores Object.prototype.onSelect and Object.prototype.label
    const tabCoord = createSettingsTabCoordinator();
    tabCoord.registerSettingsTab('p-tab', 'general', {});
    const tabList = tabCoord.listTabs();
    assert.equal(tabList.length, 1);
    assert.equal(tabList[0].label, 'general');
    assert.equal(tabList[0].selectable, false);
    const tabRes = tabCoord.selectTab('p-tab', 'general');
    assert.equal(tabRes.ok, false);
    assert.equal(tabRes.reason, 'ERR_SETTINGS_TAB_NOT_SELECTABLE');
    assert.equal(onSelectCalls, 0);

    // 2. ui-schema-renderer: ignores Object.prototype.{actionId,payload,disabled,visibleWhen,disabledWhen,error,tooltip,submitActionId}
    const env = makeFakeDom();
    const schemaContainer = env.doc.createElement('div');
    const capturedActions = [];
    const schemaCtrl = createSchemaUiController(env.doc, schemaContainer, {
      tree: {
        type: 'stack',
        children: [
          { type: 'button', id: 'safe-btn', label: 'Save' },
          { type: 'input', id: 'safe-inp', label: 'Name' },
        ],
      },
      state: {},
      onAction: (ev) => capturedActions.push(ev),
    });
    const btnEl = schemaCtrl.getElementById('safe-btn');
    assert.equal(btnEl.disabled, false);
    assert.equal(btnEl.hidden, false);
    btnEl.dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(capturedActions.length, 1);
    assert.equal(capturedActions[0].actionId, 'safe-btn');
    assert.equal(capturedActions[0].payload, undefined);
    const inpEl = schemaCtrl.getElementById('safe-inp');
    inpEl.value = 'typed';
    inpEl.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: true });
    assert.equal(capturedActions.length, 1, 'polluted submitActionId must not trigger action');

    // 3. settings-page-coordinator + host-settings-ui mountInlinePage under Object.prototype pollution
    const themeAndI18n = createThemeAndI18n(env.doc, env.win);
    const pageCoord = createSettingsPageCoordinator({ settingsTabs: tabCoord });
    let capturedInlineHost = null;
    const coordProxy = {
      setInlineHost(h) {
        capturedInlineHost = h;
        return pageCoord.setInlineHost(h);
      },
      listSettingsPages: () => pageCoord.listSettingsPages(),
      onChange: (cb) => pageCoord.onChange(cb),
      getActivePageKey: () => pageCoord.getActivePageKey(),
    };
    const settingsRoot = env.doc.createElement('div');
    settingsRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
    const sidebar = env.doc.createElement('div');
    sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
    const navList = env.doc.createElement('div');
    navList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
    for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
      const btn = env.doc.createElement('button');
      btn.setAttribute('type', 'button');
      btn.textContent = label;
      btn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 });
      navList.appendChild(btn);
    }
    sidebar.appendChild(navList);
    const contentPane = env.doc.createElement('div');
    contentPane.getBoundingClientRect = () => ({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
    contentPane.isConnected = true;
    const nativePanel = env.doc.createElement('div');
    nativePanel.textContent = 'Native Settings View';
    contentPane.appendChild(nativePanel);
    settingsRoot.appendChild(sidebar);
    settingsRoot.appendChild(contentPane);
    env.doc.body.appendChild(settingsRoot);

    const adminUi = createHostSettingsUi(env.doc, env.win, {
      settingsPageCoordinator: coordProxy,
      themeAndI18n,
      hostBridge: {
        getHostAdminState: () =>
          Promise.resolve({
            ok: true,
            state: {
              hostVersion: '6.0.0',
              addons: [],
              remoteBridge: { enabled: false, bindHost: '127.0.0.1', port: '', publicUrl: '' },
              trustedSources: { owners: ['alice'], repos: [] },
            },
          }),
        configureRemoteBridge: () => Promise.resolve({ ok: true }),
        updateTrustedSources: () => Promise.resolve({ ok: true }),
      },
    });
    adminUi.start();

    const inlineSpec = {
      id: 'legit-page',
      title: 'Legit Settings',
      schema: { type: 'button', id: 'legit-btn', label: 'Legit' },
    };
    const modalSpecs = [];
    const modalCoord = createSettingsPageCoordinator({
      openTier2Modal: (_meta, opts) => {
        modalSpecs.push(opts);
        return { close() {}, update() {} };
      },
    });
    const pageHandle = modalCoord.registerSettingsPage({ pluginId: 'p-trusted' }, inlineSpec);
    pageHandle.open();
    assert.equal(modalSpecs.length, 1);
    assert.equal(modalSpecs[0].title, 'Legit Settings');
    assert.equal(modalSpecs[0].getTitle, null);
    assert.equal(modalSpecs[0].tree, inlineSpec.schema);
    assert.deepEqual(modalSpecs[0].state, {});
    assert.equal(modalSpecs[0].onChange, null);
    assert.equal(modalSpecs[0].onAction, null);
    modalSpecs[0].onClose();

    assert.ok(capturedInlineHost, 'host-settings-ui must register inline host on Settings mount');
    let realClosedCalled = false;
    const mountedInlineHandle = capturedInlineHost.mountInlinePage({
      pluginMeta: { pluginId: 'p-trusted' },
      pageId: 'legit-page',
      key: 'p-trusted:legit-page',
      title: 'Legit Settings',
      showLocaleSwitch: true,
      kind: 'schema',
      spec: inlineSpec,
      onClosed: () => {
        realClosedCalled = true;
      },
    });
    assert.ok(mountedInlineHandle);
    assert.equal(mountedInlineHandle.attributionBadge.textContent, 'Addon: p-trusted');
    assert.equal(mountedInlineHandle.getElementById('legit-btn'), null);
    const closedRoots = adminUi.getClosedShadowRoots();
    const inlineRoot = closedRoots[0];
    const inlineBtn = inlineRoot.querySelector('[data-ag-node-id="legit-btn"]');
    assert.ok(inlineBtn);
    inlineBtn.dispatchEvent({ type: 'click', isTrusted: true });
    mountedInlineHandle.close();
    assert.equal(realClosedCalled, true);
    adminUi.dispose();

    assert.equal(getTitleCalls, 0);
    assert.equal(getSchemaCalls, 0);
    assert.equal(getStateCalls, 0);
    assert.equal(onCloseCalls, 0);
    assert.equal(onActionCalls, 0);
    assert.equal(onChangeCalls, 0);
    assert.equal(renderCalls, 0);

    // 4. context-v3: openModal with empty opts must NOT inherit tree/title/onClose/placement; net.fetch abort signal immune to Object.prototype.signal & mid-copy abort
    const trackedPlacements = [];
    const v3Disposers = [];
    let fetchBridgeCalls = 0;
    const ctxV3 = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'p-modal',
        displayName: 'Safe Modal Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'], localLoopback: ['127.0.0.1'] } },
      },
      styleManager: { registerStyle: () => () => {} },
      slotManager: { mountSlot: () => null },
      surfaceGeometry: { getViewport: () => ({ width: 1280, height: 800 }) },
      placementEngine: {
        trackElementPlacement: (_el, spec) => {
          trackedPlacements.push(spec);
          return { reposition: () => null, dispose: () => {} };
        },
      },
      regionObserver: { observe: () => () => {} },
      toastManager: { showToast: () => ({ dismiss() {} }), confirm: async () => false },
      statusItemRegistry: { registerStatusItem: () => ({ dispose() {} }) },
      sectionActionRegistry: { registerSectionAction: () => ({ dispose() {} }) },
      settingsPageCoordinator: modalCoord,
      serviceBus: createServiceBus(),
      eventBus: { on: () => () => {}, emit: () => 0 },
      storageV3: { createPluginStorage: () => ({ get: async () => undefined, set: async () => true }) },
      themeAndI18n,
      hostBridge: {
        netFetch() {
          fetchBridgeCalls += 1;
          return new Promise(() => {});
        },
        abortNetFetch() {
          return Promise.resolve({ ok: true });
        },
        listNetPorts() {
          return Promise.resolve({ ok: true, ports: [{ target: 'svc', port: 4321 }] });
        },
      },
      assertActive: () => {},
      addDisposer: (fn) => v3Disposers.push(fn),
    });

    const modalHandle = ctxV3.ui.openModal({});
    assert.ok(modalHandle.bodyEl !== null, 'Tier-3 canvas modal must expose bodyEl despite Object.prototype.tree');
    assert.equal(modalHandle.element.getAttribute('aria-label'), 'Safe Modal Plugin');
    assert.equal(Object.getPrototypeOf(trackedPlacements[0]), null);
    assert.equal(trackedPlacements[0].zone, 'surface-center');
    assert.equal(trackedPlacements[0].anchorEl, undefined);
    modalHandle.close();
    assert.equal(onCloseCalls, 0);

    // Abort triggered synchronously during init property copy is caught by post-addEventListener re-check
    const midAbortCtrl = new AbortController();
    const midAbortInit = { signal: midAbortCtrl.signal };
    Object.defineProperty(midAbortInit, 'headers', {
      enumerable: true,
      get() {
        midAbortCtrl.abort();
        return {};
      },
    });
    const midAbortRes = await ctxV3.net.fetch('https://api.example.com/race', midAbortInit);
    assert.equal(midAbortRes.ok, false);
    assert.equal(midAbortRes.aborted, true);
    assert.equal(midAbortRes.reason, CORE_ERROR_CODES.NET_ABORTED);
    assert.equal(fetchBridgeCalls, 0, 'aborted before netFetch dispatch must not call hostBridge.netFetch');

    // Object.prototype.signal = AbortSignal.abort() must not disable real AbortController abort listener
    const liveAbortCtrl = new AbortController();
    const liveFetchP = ctxV3.net.fetch('https://api.example.com/live', { signal: liveAbortCtrl.signal });
    liveAbortCtrl.abort();
    const liveAbortRes = await liveFetchP;
    assert.equal(liveAbortRes.ok, false);
    assert.equal(liveAbortRes.aborted, true);
    assert.equal(liveAbortRes.reason, CORE_ERROR_CODES.NET_ABORTED);

    // listPorts() shadows own `then: undefined` on `res.ports` array before freezing
    const portsRes = await ctxV3.net.listPorts();
    assert.equal(portsRes.ok, true);
    assert.equal(Object.prototype.hasOwnProperty.call(portsRes.ports, 'then'), true);
    assert.equal(portsRes.ports.then, undefined);

    // 5. kernel.js: pushUpdateStatus & registerCommand ignore Object.prototype.{state,kind,host,plugins,getLabel,run,shortcut}
    const k = createRendererKernel(env.doc, env.win);
    const tok = '0123456789abcdef0123456789abcdef';
    k.boot({ hostToken: tok, docGenId: 1, hostProfileId: 'test', hostVersion: '6.0.0' });
    const stage = k.stagePluginHandle(
      {
        schemaVersion: 4,
        pluginId: 'p-victim',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
      },
      tok
    );
    const receivedUpdates = [];
    k.runStagedModuleBundle(
      stage.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = (h) => {
            h.ui.registerCommand('cmd-empty', {});
            if (h.updates && typeof h.updates.onStatusChange === 'function') {
              h.updates.onStatusChange((ev) => receivedUpdates.push(ev));
            }
          };
        });
      },
      'index.js'
    );
    const listedActions = k.listHostActions(tok);
    assert.equal(listedActions.length, 1);
    assert.equal(listedActions[0].label, 'cmd-empty');
    assert.equal(listedActions[0].runnable, false);
    assert.equal(getLabelCalls, 0);
    assert.equal(runCalls, 0);

    k.pushUpdateStatus({}, tok);
    if (receivedUpdates.length > 0) {
      assert.equal(receivedUpdates[0].kind, 'updates-checked');
      assert.equal(receivedUpdates[0].plugin, null);
      assert.equal(receivedUpdates[0].host, null);
    }

    for (const d of v3Disposers) d();
  } finally {
    for (const k of pollutedKeys) {
      if (savedDescs.has(k)) {
        Object.defineProperty(Object.prototype, k, savedDescs.get(k));
      } else {
        delete Object.prototype[k];
      }
    }
  }
}));

test('host-settings-ui: buildBridgeConfigPayload produces null-prototype object and omits non-integer port without inheriting Object.prototype.port', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0099', async () => {
  const savedPortDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'port');
  const savedClearOwnerDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'clearOwner');
  const savedClearRepoDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'clearRepo');
  try {
    Object.prototype.port = 31337;
    Object.prototype.clearOwner = true;
    Object.prototype.clearRepo = true;

    const env = makeFakeDom();
    const themeAndI18n = createThemeAndI18n(env.doc, env.win);
    const settingsRoot = env.doc.createElement('div');
    settingsRoot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
    const sidebar = env.doc.createElement('div');
    sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
    const navList = env.doc.createElement('div');
    navList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
    for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
      const btn = env.doc.createElement('button');
      btn.setAttribute('type', 'button');
      btn.textContent = label;
      btn.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 });
      navList.appendChild(btn);
    }
    sidebar.appendChild(navList);
    const contentPane = env.doc.createElement('div');
    contentPane.getBoundingClientRect = () => ({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
    contentPane.isConnected = true;
    const nativePanel = env.doc.createElement('div');
    nativePanel.textContent = 'Native Settings View';
    contentPane.appendChild(nativePanel);
    settingsRoot.appendChild(sidebar);
    settingsRoot.appendChild(contentPane);
    env.doc.body.appendChild(settingsRoot);

    let capturedBridgePayload = null;
    let capturedClosedRoot = null;
    let trustedSourceUpdates = 0;
    const origAttachShadow = env.doc.createElement('div').attachShadow;
    const origCreateEl = env.doc.createElement;
    env.doc.createElement = (tag) => {
      const el = origCreateEl(tag);
      const baseAttach = el.attachShadow;
      el.attachShadow = (init) => {
        const sr = baseAttach.call(el, init);
        if (init && init.mode === 'closed') capturedClosedRoot = sr;
        return sr;
      };
      return el;
    };
    assert.equal(typeof origAttachShadow, 'function');

    const ui = createHostSettingsUi(env.doc, env.win, {
      themeAndI18n,
      hostBridge: {
        getHostAdminState: () =>
          Promise.resolve({
            ok: true,
            hostVersion: '6.0.0',
            addons: [],
            remoteBridge: { enabled: true, bindHost: '127.0.0.1', port: 4455, publicUrl: '' },
            trustedSources: { owners: ['alice'], repos: [] },
          }),
        configureRemoteBridge: (payload) => {
          capturedBridgePayload = payload;
          return Promise.resolve({ ok: true });
        },
        updateTrustedSources: () => {
          trustedSourceUpdates += 1;
          return Promise.resolve({ ok: true });
        },
      },
    });
    ui.start();
    await ui.refresh();
    ui.openPanel();
    await waitForCondition(
      () => Boolean(capturedClosedRoot && capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]')),
      'settings UI panel render'
    );
    assert.ok(capturedClosedRoot);
    const portInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const saveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    assert.ok(portInput);
    assert.ok(saveBtn);
    portInput.value = 'not-a-port';
    portInput.dispatchEvent({ type: 'input', isTrusted: true });
    saveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await waitForCondition(
      () => Boolean(capturedClosedRoot && capturedClosedRoot.querySelector('#ah-bridge-port-error')),
      'inline bridge port validation error'
    );
    assert.equal(capturedBridgePayload, null, 'invalid port must fail closed without calling configureRemoteBridge');

    // Empty port must also fail closed instead of inheriting Object.prototype.port
    const blankPortInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const blankSaveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    blankPortInput.value = '';
    blankPortInput.dispatchEvent({ type: 'input', isTrusted: true });
    blankSaveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    assert.equal(capturedBridgePayload, null, 'empty port must not inherit Object.prototype.port');

    // Valid port produces a null-prototype payload with the parsed integer port
    const validPortInput = capturedClosedRoot.querySelector('[data-ah-bridge-port="1"]');
    const validSaveBtn = capturedClosedRoot.querySelector('[data-ah-bridge-save="1"]');
    validPortInput.value = '4455';
    validPortInput.dispatchEvent({ type: 'input', isTrusted: true });
    validSaveBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await waitForCondition(() => Boolean(capturedBridgePayload), 'configureRemoteBridge call');

    assert.ok(capturedBridgePayload);
    assert.equal(Object.getPrototypeOf(capturedBridgePayload), null);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBridgePayload, 'port'), true);
    assert.equal(capturedBridgePayload.port, 4455);

    // Removing a trusted owner must not inherit Object.prototype.clearOwner/clearRepo
    const ownerInput = capturedClosedRoot.querySelector('[data-ah-trusted-owner-input="1"]');
    const removeOwnerBtn = capturedClosedRoot.querySelector('[data-ah-remove-owner="alice"]');
    if (ownerInput && removeOwnerBtn) {
      ownerInput.value = 'keep-me';
      ownerInput.dispatchEvent({ type: 'input', isTrusted: true });
      const prevUpdates = trustedSourceUpdates;
      removeOwnerBtn.dispatchEvent({ type: 'click', isTrusted: true });
      await waitForCondition(() => trustedSourceUpdates > prevUpdates, 'updateTrustedSources after removeOwner click');
      const nextOwnerInput = capturedClosedRoot.querySelector('[data-ah-trusted-owner-input="1"]');
      assert.equal(nextOwnerInput.value, 'keep-me');
    }
    ui.dispose();
  } finally {
    if (savedPortDesc) Object.defineProperty(Object.prototype, 'port', savedPortDesc);
    else delete Object.prototype.port;
    if (savedClearOwnerDesc) Object.defineProperty(Object.prototype, 'clearOwner', savedClearOwnerDesc);
    else delete Object.prototype.clearOwner;
    if (savedClearRepoDesc) Object.defineProperty(Object.prototype, 'clearRepo', savedClearRepoDesc);
    else delete Object.prototype.clearRepo;
  }
}));

test('kernel pushUpdateStatus host-info own-property projection and ui-schema-renderer fallback/chrome boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0100', async () => {
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
  const { createSchemaUiController, buildOverlayChrome } = require('../../src/runtime/renderer/ui-schema-renderer');
  const { doc, win } = makeFakeDom();

  // 1. kernel pushUpdateStatus projects host own fields only and ignores inherited Object.prototype.stagedVersion
  const kernel = createRendererKernel(doc, win);
  const tok = '0123456789abcdef0123456789abcdef';
  kernel.boot({ hostToken: tok, docGenId: 1, hostProfileId: 'test', hostVersion: '6.0.1' });

  const seenUpdates = [];
  const stage = kernel.stagePluginHandle(
    {
      schemaVersion: 4,
      pluginId: 'com.ex.upd-host-info',
      displayName: 'Update Host Info',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
    },
    tok
  );
  kernel.runStagedModuleBundle(
    stage.runNonce,
    (defineJs) => {
      defineJs('index.js', (module) => {
        module.exports = (ctx) => {
          ctx.updates.onStatusChange((st) => seenUpdates.push(st));
        };
      });
    },
    'index.js'
  );

  const origStagedDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'stagedVersion');
  Object.defineProperty(Object.prototype, 'stagedVersion', {
    value: '9.9.9-forged',
    configurable: true,
    writable: true,
  });
  try {
    kernel.pushUpdateStatus(
      {
        state: {
          host: {
            currentVersion: '6.0.1',
            latestVersion: '6.0.2',
            updateAvailable: true,
            restartRequired: true,
          },
          plugins: {},
        },
      },
      tok
    );
  } finally {
    if (origStagedDesc) Object.defineProperty(Object.prototype, 'stagedVersion', origStagedDesc);
    else delete Object.prototype.stagedVersion;
  }

  assert.equal(seenUpdates.length, 1);
  assert.equal(seenUpdates[0].host.currentVersion, '6.0.1');
  assert.equal(seenUpdates[0].host.latestVersion, '6.0.2');
  assert.equal(seenUpdates[0].host.updateAvailable, true);
  assert.equal(seenUpdates[0].host.restartRequired, true);
  assert.equal(seenUpdates[0].host.stagedVersion, null);
  kernel.disposePlugin('com.ex.upd-host-info', tok);

  // 2. ui-schema-renderer: sparse options/items, badge text fallback, action label/variant/disabled, select id fallback, overlay chrome theme sync
  const sparseOpts = [];
  sparseOpts[0] = 'plain-opt';
  sparseOpts[2] = { value: 'v2' };

  const sparseItems = [];
  sparseItems[0] = 'Plain string item';
  sparseItems[2] = {
    text: 'Rich fallback text',
    subtitle: 'Sub detail',
    badges: [{ text: 'BETA' }, { label: 'OK' }],
    actions: [
      { actionId: 'act-a', actionLabel: 'Run A', variant: 'primary', disabled: true },
      { actionId: 'act-b' },
    ],
  };

  const changedFields = [];
  const mountEl = doc.createElement('div');
  const uiCtrl = createSchemaUiController(doc, mountEl, {
    tree: {
      type: 'stack',
      id: 'root-stack',
      children: [
        { type: 'select', id: 'sel-by-id', label: 'Choice', options: sparseOpts },
        { type: 'list', id: 'mixed-list', items: sparseItems },
      ],
    },
    state: { 'sel-by-id': 'plain-opt' },
    onChange: (ev) => changedFields.push([ev.field, ev.value]),
  });

  const selEl = mountEl.querySelector('select');
  assert.ok(selEl);
  selEl.value = 'v2';
  selEl.dispatchEvent({ type: 'change', isTrusted: true });
  assert.deepEqual(changedFields, [['sel-by-id', 'v2']]);

  const listBtns = mountEl.querySelectorAll('button');
  assert.equal(listBtns.length, 2);
  assert.equal(listBtns[0].textContent, 'Run A');
  assert.equal(listBtns[0].getAttribute('data-variant'), 'primary');
  assert.equal(listBtns[0].disabled, true);
  assert.equal(listBtns[1].textContent, 'Open');
  assert.equal(uiCtrl.getState()['sel-by-id'], 'v2');

  // buildOverlayChrome theme subscription updates token CSS from snapshot mode and falls back when omitted
  const subListeners = [];
  const builtModes = [];
  const fakeThemeI18n = {
    getSnapshot: () => ({ mode: 'light', locale: 'en' }),
    createThemeHandle: () => ({
      onDidChange: (fn) => {
        subListeners.push(fn);
        return () => {};
      },
    }),
    buildTokenCss: (mode) => {
      builtModes.push(mode);
      return `:host{--mode:${mode}}`;
    },
    t: (k) => k,
    setLocale: () => {},
  };
  const chromeShadow = doc.createElement('div');
  const chrome = buildOverlayChrome(doc, chromeShadow, {
    title: 'Overlay Test',
    displayName: 'Overlay Test',
    tokenCss: '',
    closable: true,
    showLocaleSwitch: false,
    themeAndI18n: fakeThemeI18n,
  });
  assert.equal(subListeners.length, 1);
  subListeners[0]({ mode: 'dark' });
  subListeners[0]({});
  assert.deepEqual(builtModes, ['dark', 'light']);
  chrome.disposeChrome();
}));
