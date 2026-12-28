'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  ALLOWED_UI_NODE_TYPES,
  validateUiTree,
  createSchemaUiController,
  createThemeAndI18n,
  HOST_LOCALE_STORAGE_KEY,
  createHostSettingsUi,
  createRendererKernel,
  createSectionActionRegistry,
  bootRemoteWebHost,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  createTestHost,
} = require('./v330-ui-i18n-section-actions.helpers');
veridgerKind('UI');

test('TC-V330-UI-01: segmented primitive validation, build, click, patch, disabled, and untrusted rejection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0044', () => {
  assert.equal(ALLOWED_UI_NODE_TYPES.includes('segmented'), true);

  const badTree = { type: 'segmented', id: 'lang' };
  const badRes = validateUiTree(badTree);
  assert.equal(badRes.ok, false);

  const host = createTestHost({ locale: 'ko' });
  const container = host.doc.createElement('div');
  const changes = [];
  const tree = {
    type: 'stack',
    id: 'root',
    children: [
      {
        type: 'segmented',
        id: 'mode',
        field: 'mode',
        label: 'Mode',
        options: [
          { value: 'ko', label: '한국어' },
          { value: 'en', label: 'EN' },
        ],
      },
      {
        type: 'button',
        id: 'save-btn',
        label: 'Save',
        variant: 'primary',
        actionId: 'save',
      },
    ],
  };

  const ctrl = createSchemaUiController(host.doc, container, {
    tree,
    state: { mode: 'ko' },
    onChange: (ev) => changes.push(ev),
  });

  const segEl = ctrl.getElementById('mode');
  assert.ok(segEl);
  assert.equal(segEl.getAttribute('role'), 'group');
  assert.equal(segEl.getAttribute('data-ag-segmented'), '1');
  assert.equal(segEl.childNodes.length, 2);
  assert.equal(segEl.childNodes[0].getAttribute('aria-pressed'), 'true');
  assert.equal(segEl.childNodes[1].getAttribute('aria-pressed'), 'false');

  // Untrusted click must be ignored
  segEl.childNodes[1].click({ isTrusted: false });
  assert.equal(changes.length, 0);

  // Trusted click updates state and aria-pressed
  segEl.childNodes[1].click({ isTrusted: true });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].field, 'mode');
  assert.equal(changes[0].value, 'en');
  assert.equal(segEl.childNodes[0].getAttribute('aria-pressed'), 'false');
  assert.equal(segEl.childNodes[1].getAttribute('aria-pressed'), 'true');

  // Patching disabled + removing button variant
  const btnEl = ctrl.getElementById('save-btn');
  assert.equal(btnEl.getAttribute('data-variant'), 'primary');

  ctrl.update(
    {
      type: 'stack',
      id: 'root',
      children: [
        {
          type: 'segmented',
          id: 'mode',
          field: 'mode',
          label: 'Mode',
          disabled: true,
          options: [
            { value: 'ko', label: '한국어' },
            { value: 'en', label: 'EN' },
          ],
        },
        {
          type: 'button',
          id: 'save-btn',
          label: 'Save',
          actionId: 'save',
        },
      ],
    },
    { mode: 'ko' }
  );

  assert.equal(ctrl.getElementById('mode'), segEl);
  assert.equal(ctrl.getElementById('save-btn'), btnEl);
  assert.equal(segEl.childNodes[0].disabled, true);
  assert.equal(segEl.childNodes[1].disabled, true);
  assert.equal(segEl.childNodes[0].getAttribute('aria-pressed'), 'true');
  // Clicking disabled segment must be ignored
  segEl.childNodes[1].click({ isTrusted: true });
  assert.equal(changes.length, 1);

  // Button data-variant MUST be cleared when node.variant is removed
  assert.equal(btnEl.getAttribute('data-variant'), null);
}));

test('TC-V330-I18N-02: central host locale, ctx.i18n.onDidChange, Addon Manager sync, and auto-dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0045', async () => {
  const host = createTestHost({ locale: 'en' });
  const received = [];
  const ctx = await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'i18n-observer-plugin',
      displayName: 'i18n Observer',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
    },
    (c) => {
      c.i18n.onDidChange((loc) => received.push(loc));
    }
  );

  assert.equal(ctx.i18n.getLocale(), 'en');
  host.setLocale('ko');
  assert.equal(ctx.i18n.getLocale(), 'ko');
  assert.equal(host.win.localStorage.getItem(HOST_LOCALE_STORAGE_KEY), 'ko');
  assert.deepEqual(received, ['ko']);

  // Calling setLocale with same value should not double-fire
  host.setLocale('ko-KR');
  assert.deepEqual(received, ['ko']);

  // Cross-tab storage event updates locale and notifies subscribers
  host.win.dispatchEvent({ type: 'storage', key: HOST_LOCALE_STORAGE_KEY, newValue: 'en' });
  assert.equal(ctx.i18n.getLocale(), 'en');
  assert.deepEqual(received, ['ko', 'en']);

  // Disposing plugin auto-unsubscribes its i18n listener
  host.disposePlugin('i18n-observer-plugin');
  host.setLocale('ko');
  assert.deepEqual(received, ['ko', 'en']);

  // HostSettingsUi syncs directly with central themeAndI18n
  const themeAndI18n = createThemeAndI18n(host.doc, host.win);
  const settingsUiChanges = [];
  themeAndI18n.onLocaleDidChange((loc) => settingsUiChanges.push(loc));
  const settingsUi = createHostSettingsUi(host.doc, host.win, {
    themeAndI18n,
    hostBridge: { getHostAdminState: async () => ({ ok: true, addons: [] }) },
  });
  settingsUi.setLanguage('en');
  assert.equal(themeAndI18n.getLocale(), 'en');
  assert.deepEqual(settingsUiChanges, ['en']);
  settingsUi.dispose();
  themeAndI18n.dispose();
}));

test('TC-V330-I18N-03: Remote Web drawer language switcher drives ctx.i18n.onDidChange', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0046', async () => {
  const host = createTestHost({ surface: 'remote-web', locale: 'en' });
  host.win.location = { href: 'https://antigravity.google.com/chat', origin: 'https://antigravity.google.com' };
  const observedLocales = [];

  const profile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);
  assert.ok(profile.uiSectionTargets && profile.uiSectionTargets['customizations.mcp-servers.header']);

  const kernel = createRendererKernel(host.doc, host.win);
  const boot = await bootRemoteWebHost({
    doc: host.doc,
    win: host.win,
    profile,
    kernel,
    packedAddons: [
      {
        pluginMeta: {
          pluginId: 'remote-i18n-addon',
          displayName: 'Remote i18n Addon',
          version: '1.0.0',
          schemaVersion: 4,
          apiVersion: 3,
          sourceSchemaVersion: 4,
          trustLevel: 'restricted',
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (ctx) => {
              ctx.i18n.onDidChange((loc) => observedLocales.push(loc));
            };
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  assert.equal(boot.controller.getHostLocale(), 'en');

  // Click [한국어] button inside drawer shadow root
  const koBtn = boot.controller.drawerUi.shadowRoot.querySelector('[data-rah-lang="ko"]');
  assert.ok(koBtn, 'Remote Web drawer must render [한국어] language switch button');
  koBtn.click({ isTrusted: true });

  assert.equal(boot.controller.getHostLocale(), 'ko');
  assert.deepEqual(observedLocales, ['ko']);
  assert.equal(koBtn.getAttribute('aria-pressed'), 'true');

  boot.controller.dispose();
}));

test('TC-V332-HEADER-LOCALE-06: Settings Page header renders host [한국어|EN] switcher in Desktop inline & modal/Remote Web, syncs global locale + Addon Manager + getTitle, and honors showLocaleSwitch:false', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0047', async () => {
  const baseHost = createTestHost({ locale: 'en' });
  const { doc, win } = baseHost;
  const closedShadowRoots = new WeakMap();
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    if (el && typeof el.attachShadow === 'function') {
      const origAttachShadow = el.attachShadow.bind(el);
      el.attachShadow = (init) => {
        const sr = origAttachShadow(init);
        closedShadowRoots.set(el, sr);
        return sr;
      };
    }
    return el;
  };
  const storage = new Map();
  win.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(String(k), String(v)),
    removeItem: (k) => storage.delete(String(k)),
  };

  // Build mock Desktop Settings container with real geometry so host-settings-ui mounts inline
  const shell = doc.createElement('div');
  shell.setMockRect({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
  const sidebarCol = doc.createElement('div');
  sidebarCol.setMockRect({ left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 });
  const sidebar = doc.createElement('div');
  sidebar.setMockRect({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
  for (const label of ['General', 'Application', 'Appearance', 'Shortcuts']) {
    const btn = doc.createElement('button');
    btn.setAttribute('type', 'button');
    const sp = doc.createElement('span');
    sp.appendChild(doc.createTextNode(label));
    btn.appendChild(sp);
    sidebar.appendChild(btn);
  }
  sidebarCol.appendChild(sidebar);
  const contentPane = doc.createElement('div');
  contentPane.setMockRect({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
  const nativePanel = doc.createElement('div');
  nativePanel.textContent = 'Native General View';
  contentPane.appendChild(nativePanel);
  shell.appendChild(sidebarCol);
  shell.appendChild(contentPane);
  doc.body.appendChild(shell);
  win.getComputedStyle = () => ({ display: 'flex', visibility: 'visible', opacity: '1', backgroundColor: 'transparent', color: '#cbd5e1' });

  const kernel = createRendererKernel(doc, win);
  const token = 'test-token-v332-header-locale';
  kernel.boot({
    docGenId: 1,
    hostToken: token,
    hostProfileId: 'antigravity-desktop',
    surface: 'desktop',
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      docGenId: 1,
      profileId: 'antigravity-desktop',
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError: () => {},
      ping: async () => ({ ok: true }),
      getHostAdminState: async () => ({ ok: true, state: { host: { version: '3.3.2', buildSha8: 'testsha8' }, addons: [] } }),
      setRemoteAddonPreference: async () => ({ ok: true }),
    },
  });

  const seenLocales = [];
  const ctx = kernel.createPluginHandle(
    {
      pluginId: 'statusbar-test',
      displayName: 'Statusbar',
      version: '3.5.0',
      apiVersion: 3,
      sourceSchemaVersion: 3,
      trustLevel: 'trusted',
      permissions: { ui: { settingsPages: true } },
    },
    token
  );
  ctx.i18n.onDidChange((loc) => seenLocales.push(loc));

  const pageHandle = ctx.ui.registerSettingsPage({
    id: 'main',
    title: 'Statusbar Settings',
    getTitle: () => (ctx.i18n.getLocale().startsWith('ko') ? '상태바 설정' : 'Statusbar Settings'),
    getSchema: () => ({ type: 'text', id: 'body-txt', text: 'ok' }),
  });

  // 1. Desktop inline Settings Page mounts header-right [한국어|EN] switch by default
  const inlineOpen = pageHandle.open();
  assert.ok(inlineOpen);
  assert.equal(inlineOpen.kind, 'inline-settings');
  assert.equal(inlineOpen.element, null, 'Inline settings page must keep handle.element null');
  const inlineHostEl = doc.querySelector('[data-addon-host-settings-page="statusbar-test:main"]');
  assert.ok(inlineHostEl, 'Inline settings host element must exist in document');
  assert.equal(inlineHostEl.shadowRoot, null, 'Inline settings page header shadowRoot must be closed');
  const sr = closedShadowRoots.get(inlineHostEl);
  assert.ok(sr);
  // v3.3.4 regression guard: .ag-inline-header must reserve 36px on the right (matching .ah-header)
  // so the right-aligned [한국어|EN] switcher never overlaps Antigravity's native Settings close (×) button.
  const inlineStyleEl = sr.querySelector('style');
  assert.ok(inlineStyleEl, 'Inline Settings ShadowRoot must inject stylesheet');
  const inlineHeaderRuleMatch = /\.ag-inline-header\s*\{[^}]*\}/.exec(inlineStyleEl.textContent || '');
  assert.ok(
    inlineHeaderRuleMatch && /padding-right\s*:\s*36px\b/.test(inlineHeaderRuleMatch[0]),
    'Inline Settings .ag-inline-header must include padding-right: 36px clearance for native close button'
  );
  const headerHost = sr.querySelector('[data-addon-host-attribution-host="1"]');
  assert.ok(headerHost, 'Inline Settings must mount closed header host');
  assert.equal(headerHost.shadowRoot, null, 'Inline Settings header shadowRoot must be closed');
  const headerSr = closedShadowRoots.get(headerHost);
  assert.ok(headerSr, 'Captured inline header shadowRoot must exist');
  const langGroup = headerSr.querySelector('[data-addon-host-control="locale-switch"]');
  assert.ok(langGroup, 'Inline Settings header must render host locale switch by default');
  const koBtn = headerSr.querySelector('[data-addon-host-lang="ko"]');
  const enBtn = headerSr.querySelector('[data-addon-host-lang="en"]');
  assert.ok(koBtn && enBtn);
  assert.equal(enBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(headerSr.querySelector('h2').textContent, 'Statusbar Settings');

  // Clicking [한국어] updates global host locale storage, fires ctx.i18n.onDidChange, and updates dynamic getTitle()
  koBtn.click({ isTrusted: true });
  assert.equal(storage.get(HOST_LOCALE_STORAGE_KEY), 'ko');
  assert.equal(ctx.i18n.getLocale(), 'ko');
  assert.deepEqual(seenLocales, ['ko']);
  assert.equal(koBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(enBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(headerSr.querySelector('h2').textContent, '상태바 설정');

  // Untrusted synthetic click is ignored
  enBtn.click({ isTrusted: false });
  assert.equal(ctx.i18n.getLocale(), 'ko');

  // Closing inline page disposes header locale listeners cleanly
  inlineOpen.close();

  // 2. Opt-out: showLocaleSwitch: false omits switcher in inline header
  const quietPage = ctx.ui.registerSettingsPage({
    id: 'quiet',
    title: 'Quiet Page',
    showLocaleSwitch: false,
    schema: { type: 'text', id: 'q-txt', text: 'quiet' },
  });
  const quietOpen = quietPage.open();
  assert.equal(quietOpen.element, null);
  const quietHostEl = doc.querySelector('[data-addon-host-settings-page="statusbar-test:quiet"]');
  assert.ok(quietHostEl && quietHostEl.shadowRoot === null);
  const quietSr = closedShadowRoots.get(quietHostEl);
  const quietHeaderHost = quietSr.querySelector('[data-addon-host-attribution-host="1"]');
  assert.ok(quietHeaderHost && quietHeaderHost.shadowRoot === null);
  assert.equal(closedShadowRoots.get(quietHeaderHost).querySelector('[data-addon-host-control="locale-switch"]'), null);
  quietOpen.close();

  // 3. Modal / Remote Web Settings Page (.ag-ui-header) also mounts [한국어|EN] switch and syncs global locale
  const remoteHost = createTestHost({ surface: 'remote-web', locale: 'en' });
  const remoteLocales = [];
  let remotePage = null;
  await remoteHost.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'statusbar-remote',
      displayName: 'Statusbar',
      version: '3.5.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      permissions: { ui: { settingsPages: true } },
    },
    (rCtx) => {
      rCtx.i18n.onDidChange((loc) => remoteLocales.push(loc));
      remotePage = rCtx.ui.registerSettingsPage({
        id: 'main',
        title: 'Statusbar Settings',
        getTitle: () => (rCtx.i18n.getLocale().startsWith('ko') ? '상태바 설정' : 'Statusbar Settings'),
        schema: { type: 'text', id: 'r-txt', text: 'remote' },
      });
    }
  );
  const modalHandle = remotePage.open();
  assert.ok(modalHandle);
  assert.equal(modalHandle.element, null, 'Schema-driven settings modal must keep DOM host-owned');
  assert.equal(modalHandle.bodyEl, null, 'Schema-driven settings modal must not expose bodyEl');
  const overlays = remoteHost.getOverlays({ pluginId: 'statusbar-remote' });
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].localeSwitch.visible, true, 'Modal/Remote Web Settings Page header must render host locale switch by default');
  assert.equal(overlays[0].title, 'Statusbar Settings');
  remoteHost.setLocale('ko');
  assert.deepEqual(remoteLocales, ['ko']);
  const overlaysKo = remoteHost.getOverlays({ pluginId: 'statusbar-remote' });
  assert.equal(overlaysKo[0].title, '상태바 설정');
  assert.equal(overlaysKo[0].localeSwitch.locale, 'ko');
  modalHandle.close();

  remoteHost.disposePlugin('statusbar-remote');
  kernel.disposePlugin('statusbar-test', token);
}));

test('TC-V335-PERF-08: renderer hot-path optimizations skip redundant full-DOM scans, filter streaming mutations, keep style-manager linear, and cache theme-i18n CSS/snapshots', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0048', async () => {
  const { validateSafeCssText, scopeCssToOwner } = require('../../src/runtime/renderer/style-manager');

  // 1. section-action-registry: O(1) mounted fast-path + excluded-ancestor MO skip
  const host1 = createTestHost({
    surface: 'desktop',
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  const conv = host1.doc.createElement('div');
  conv.setAttribute('data-testid', 'conversation-view');
  const chatMsg = host1.doc.createElement('div');
  const chatSpan = host1.doc.createElement('span');
  chatSpan.textContent = 'Streaming token';
  chatMsg.appendChild(chatSpan);
  conv.appendChild(chatMsg);
  host1.doc.body.appendChild(conv);

  let saMoCb = null;
  host1.win.MutationObserver = class PerfMO {
    constructor(cb) {
      saMoCb = cb;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };

  const reg = createSectionActionRegistry(host1.doc, host1.win, {
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  reg.registerSectionAction('antigravity-mcp-manager', {
    id: 'manage-mcp',
    target: 'customizations.mcp-servers.header',
    label: 'MCP',
  });

  let saQsaCount = 0;
  const origBodyQsa = host1.doc.body.querySelectorAll.bind(host1.doc.body);
  host1.doc.body.querySelectorAll = (...args) => {
    saQsaCount += 1;
    return origBodyQsa(...args);
  };

  // Streaming mutation inside excluded conversation-view must schedule 0 scans
  saMoCb([{ type: 'childList', target: conv, addedNodes: [chatMsg], removedNodes: [] }]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(saQsaCount, 0);

  // Mount target header, then repeated syncDomNow() calls must use O(1) live-group fast-path (0 qsa)
  const page = host1.doc.createElement('div');
  const row = host1.doc.createElement('div');
  const h2 = host1.doc.createElement('h2');
  h2.textContent = 'MCP 서버';
  const rightActions = host1.doc.createElement('div');
  const nativeBtn = host1.doc.createElement('button');
  nativeBtn.textContent = '설정';
  rightActions.appendChild(nativeBtn);
  row.appendChild(h2);
  row.appendChild(rightActions);
  page.appendChild(row);
  host1.doc.body.appendChild(page);
  reg.syncDomNow();
  assert.equal(reg.listSectionActions()[0].mounted, true);

  const qsaAfterMount = saQsaCount;
  for (let i = 0; i < 10; i += 1) reg.syncDomNow();
  assert.equal(saQsaCount, qsaAfterMount);
  // External mutation while mounted & live must also skip scheduling
  saMoCb([{ type: 'childList', target: host1.doc.body, addedNodes: [], removedNodes: [] }]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(saQsaCount, qsaAfterMount);

  // Detaching page invalidates live group so syncDomNow cleanly unmounts
  host1.doc.body.removeChild(page);
  reg.syncDomNow();
  assert.equal(reg.listSectionActions()[0].mounted, false);
  reg.dispose();

  // 2. host-settings-ui: incremental MO filter skips unrelated streaming nodes & triggers on settings sidebar addition
  const host2 = createTestHost({ locale: 'en' });
  let hsMoCb = null;
  host2.win.MutationObserver = class PerfHSMO {
    constructor(cb) {
      hsMoCb = cb;
    }
    observe() {}
    disconnect() {}
  };
  const ui = createHostSettingsUi(host2.doc, host2.win, {
    hostBridge: { getHostAdminState: async () => ({ ok: true, addons: [] }) },
  });
  ui.start();

  let hsQsaCount = 0;
  const origDocQsa = host2.doc.querySelectorAll.bind(host2.doc);
  host2.doc.querySelectorAll = (...args) => {
    hsQsaCount += 1;
    return origDocQsa(...args);
  };

  // Unrelated chat node + ignored node must trigger 0 doc.querySelectorAll scans
  const unrelatedDiv = host2.doc.createElement('div');
  const copyBtn = host2.doc.createElement('button');
  copyBtn.textContent = 'Copy';
  unrelatedDiv.appendChild(copyBtn);
  const ignoredDiv = host2.doc.createElement('div');
  ignoredDiv.setAttribute('data-addon-host-ignore', 'true');
  hsMoCb([
    { type: 'childList', target: host2.doc.body, addedNodes: [unrelatedDiv, ignoredDiv], removedNodes: [] },
  ]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(hsQsaCount, 0);

  // Adding a settings sidebar node matching anchor labels triggers ensureMount cleanly
  const modal = host2.doc.createElement('div');
  modal.setMockRect({ left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 });
  const sidebar = host2.doc.createElement('div');
  sidebar.setMockRect({ left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 });
  for (const label of ['General', 'Appearance']) {
    const b = host2.doc.createElement('button');
    b.textContent = label;
    sidebar.appendChild(b);
  }
  const content = host2.doc.createElement('main');
  content.setMockRect({ left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 });
  content.textContent = 'Settings content pane body text';
  modal.appendChild(sidebar);
  modal.appendChild(content);
  host2.doc.body.appendChild(modal);
  hsMoCb([{ type: 'childList', target: host2.doc.body, addedNodes: [modal], removedNodes: [] }]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(ui.isMounted(), true);

  // While mounted and same language, MO records do not trigger redundant ensureMount scans
  const qsaWhenMounted = hsQsaCount;
  hsMoCb([{ type: 'childList', target: host2.doc.body, addedNodes: [unrelatedDiv], removedNodes: [] }]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(hsQsaCount, qsaWhenMounted);

  // When mounted navElement disconnects, MO triggers cleanup
  const mountedNav = Array.from(sidebar.childNodes).find(
    (n) => n.getAttribute && n.getAttribute('data-addon-host-ignore') === 'true'
  );
  assert.ok(mountedNav);
  mountedNav.isConnected = false;
  hsMoCb([{ type: 'childList', target: host2.doc.body, addedNodes: [], removedNodes: [modal] }]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(ui.isMounted(), false);
  ui.dispose();

  // 3. style-manager: linear-time validation & scoping on large escaped CSS + top-level semicolon preservation
  const rules = ['@layer base;'];
  for (let i = 0; i < 400; i += 1) {
    rules.push(`.card-\\3${i % 9} .btn-${i} { color: #e2e8f0; }`);
  }
  const bigCss = rules.join('\n');
  const valid = validateSafeCssText(bigCss, { scope: 'owner' });
  const scoped = scopeCssToOwner(bigCss, 'perf-plugin');
  assert.equal(valid.ok, true);
  assert.equal(scoped.includes('@layer base;'), true);
  assert.equal(scoped.includes('[data-addon-host-owner="perf-plugin"] .card-\\30 .btn-0'), true);

  // 4. theme-i18n: cached static CSS & frozen snapshots
  const thHost = createTestHost();
  thHost.doc.documentElement.setAttribute('data-theme', 'dark');
  const th = createThemeAndI18n(thHost.doc, thHost.win);
  assert.equal(th.buildTokenCss('dark'), th.buildTokenCss('dark'));
  assert.equal(th.buildTokenCss('light'), th.buildTokenCss('light'));
  assert.equal(th.getSnapshot(), th.getSnapshot());
  thHost.doc.documentElement.setAttribute('data-theme', 'light');
  assert.equal(th.getSnapshot().mode, 'light');
  th.dispose();
}));
