'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createSchemaUiController,
  buildOverlayChrome,
  createHeaderLocaleSwitch,
  createSurfaceGeometry,
  createHostSettingsUi,
  createRichMockDom,
} = require('./v334-coverage-90-renderer.helpers');
veridgerKind('UI');

test('TC-COV90-R01: ui-schema-renderer builds, interacts with, and patches all 16 declarative primitives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0052', () => {
  const { doc, body } = createRichMockDom();
  const actions = [];
  const changes = [];
  const container = doc.createElement('div');
  body.appendChild(container);

  const initialSchema = {
    type: 'stack',
    id: 'root',
    children: [
      {
        type: 'section',
        id: 'sec1',
        title: 'General',
        children: [
          { type: 'heading', id: 'hd1', level: 2, text: 'Header 1' },
          { type: 'text', id: 'tx1', tone: 'muted', text: 'Description 1' },
          { type: 'badge', id: 'bd1', variant: 'info', text: 'v1' },
          { type: 'divider', id: 'dv1' },
          { type: 'alert', id: 'al1', variant: 'warn', text: 'Watch out' },
          {
            type: 'row',
            id: 'rw1',
            children: [
              { type: 'button', id: 'bt1', variant: 'primary', label: 'Go', actionId: 'run', payload: { x: 1 } },
              { type: 'toggle', id: 'tg1', label: 'Enable', field: 'enabled' },
            ],
          },
          { type: 'input', id: 'in1', label: 'Port', inputType: 'number', placeholder: '8080', field: 'port', submitActionId: 'submit-port' },
          { type: 'textarea', id: 'ta1', label: 'Notes', rows: 4, placeholder: 'Write...', field: 'notes' },
          {
            type: 'select',
            id: 'sl1',
            label: 'Mode',
            field: 'mode',
            options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }],
          },
          {
            type: 'segmented',
            id: 'sg1',
            label: 'Theme',
            field: 'theme',
            options: [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
          },
          { type: 'slider', id: 'sd1', label: 'Volume', field: 'vol', min: 0, max: 100, step: 5 },
          { type: 'progress', id: 'pr1', label: 'Sync', value: 25, max: 100 },
          {
            type: 'list',
            id: 'ls1',
            items: [
              { id: 'i1', label: 'Item 1', actionId: 'open-item', actionLabel: 'View', payload: 42 },
              'Plain Item',
            ],
          },
        ],
      },
    ],
  };

  const mounted = createSchemaUiController(doc, container, {
    tree: initialSchema,
    state: { enabled: true, port: 3000, notes: 'hi', mode: 'a', theme: 'dark', vol: 50 },
    onAction: ({ actionId, payload }) => actions.push({ id: actionId, payload }),
    onChange: ({ field, value }) => changes.push({ field, value }),
  });
  assert.ok(mounted);
  assert.ok(mounted.getElementById('bt1'));

  // Fire interactions across button, toggle, input (input + Enter + IME), textarea, select, segmented, slider, list action
  const goBtn = mounted.getElementById('bt1');
  goBtn.dispatchEvent({ type: 'click', isTrusted: false });
  goBtn.dispatchEvent({ type: 'click', isTrusted: true });

  const tgInput = mounted.getElementById('tg1');
  tgInput.checked = false;
  tgInput.dispatchEvent({ type: 'change', isTrusted: true });

  const numInput = mounted.getElementById('in1');
  numInput.value = '4040';
  numInput.dispatchEvent({ type: 'input', isTrusted: true });
  numInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, isTrusted: true });
  numInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, isTrusted: true });

  const taEl = mounted.getElementById('ta1');
  taEl.value = 'updated note';
  taEl.dispatchEvent({ type: 'input', isTrusted: true });

  const selEl = mounted.getElementById('sl1');
  selEl.value = 'b';
  selEl.dispatchEvent({ type: 'change', isTrusted: true });

  const segWrap = mounted.getElementById('sg1');
  if (segWrap && segWrap.childNodes && segWrap.childNodes[1]) {
    segWrap.childNodes[1].dispatchEvent({ type: 'click', isTrusted: true });
  }

  const sliderEl = mounted.getElementById('sd1');
  sliderEl.value = '75';
  sliderEl.dispatchEvent({ type: 'input', isTrusted: true });

  const listWrap = mounted.getElementById('ls1');
  const listBtn = listWrap.querySelector('button');
  listBtn.dispatchEvent({ type: 'click', isTrusted: false });
  listBtn.dispatchEvent({ type: 'click', isTrusted: true });

  assert.ok(actions.some((a) => a.id === 'run'));
  assert.ok(actions.some((a) => a.id === 'submit-port'));
  assert.ok(actions.some((a) => a.id === 'open-item' && a.payload === 42));
  assert.ok(changes.some((c) => c.field === 'port' && c.value === 4040));
  assert.ok(changes.some((c) => c.field === 'notes' && c.value === 'updated note'));
  assert.ok(changes.some((c) => c.field === 'mode' && c.value === 'b'));
  assert.ok(changes.some((c) => c.field === 'vol' && c.value === 75));

  // Patch/update every primitive in-place (covers updateNodeInPlace cases!)
  const updatedSchema = {
    type: 'stack',
    id: 'root',
    children: [
      {
        type: 'section',
        id: 'sec1',
        title: 'General Updated',
        children: [
          { type: 'heading', id: 'hd1', level: 2, text: 'Header 2' },
          { type: 'text', id: 'tx1', tone: 'danger', text: 'Description 2' },
          { type: 'badge', id: 'bd1', variant: 'success', text: 'v2' },
          { type: 'divider', id: 'dv1' },
          { type: 'alert', id: 'al1', variant: 'error', text: 'Critical' },
          {
            type: 'row',
            id: 'rw1',
            children: [
              { type: 'button', id: 'bt1', variant: 'secondary', label: 'Run Again', actionId: 'run2' },
              { type: 'toggle', id: 'tg1', label: 'Enable 2', field: 'enabled' },
            ],
          },
          { type: 'input', id: 'in1', label: 'Port 2', inputType: 'number', field: 'port' },
          { type: 'textarea', id: 'ta1', label: 'Notes 2', field: 'notes' },
          {
            type: 'select',
            id: 'sl1',
            label: 'Mode 2',
            field: 'mode',
            options: [{ value: 'a', label: 'Alpha' }, { value: 'c', label: 'Gamma' }],
          },
          {
            type: 'segmented',
            id: 'sg1',
            label: 'Theme 2',
            field: 'theme',
            options: [{ value: 'dark', label: 'D' }, { value: 'light', label: 'L' }, { value: 'auto', label: 'A' }],
          },
          { type: 'slider', id: 'sd1', label: 'Volume 2', field: 'vol', min: 0, max: 200, step: 10 },
          { type: 'progress', id: 'pr1', label: 'Sync 2', value: 80, max: 200 },
          {
            type: 'list',
            id: 'ls1',
            items: [{ id: 'i2', label: 'New Item', actionId: 'new-act' }],
          },
        ],
      },
    ],
  };
  mounted.update(updatedSchema, { enabled: false, port: 9090, notes: 'new', mode: 'c', theme: 'auto', vol: 120 });
  assert.equal(mounted.getState().port, 9090);
  const newListBtn = mounted.getElementById('ls1').querySelector('button');
  newListBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.ok(actions.some((a) => a.id === 'new-act'));
  mounted.update(null, { enabled: true });

  // Also cover buildOverlayChrome & createHeaderLocaleSwitch
  let currentLocale = 'ko';
  const localeCbs = [];
  const fakeThemeI18n = {
    getLocale: () => currentLocale,
    setLocale: (l) => {
      currentLocale = l;
      for (const cb of localeCbs) cb(l);
    },
    onLocaleChange: (cb) => {
      localeCbs.push(cb);
      return () => {};
    },
  };
  let closed = false;
  const shadowRoot = doc.createElement('div');
  const chrome = buildOverlayChrome(doc, shadowRoot, {
    title: '',
    badgeText: 'beta',
    closable: true,
    showLocaleSwitch: true,
    themeAndI18n: fakeThemeI18n,
    onClose: () => { closed = true; },
  });
  chrome.setTitle('Dynamic Title');
  chrome.setTitle('Updated Title');
  const enBtn = shadowRoot.querySelector('.ag-ui-lang-switch').childNodes[1];
  enBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(currentLocale, 'en');
  const closeBtn = shadowRoot.querySelector('.ag-ui-close');
  closeBtn.dispatchEvent({ type: 'click', isTrusted: false });
  assert.equal(closed, false);
  closeBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(closed, true);
  chrome.disposeChrome();
  const sw = createHeaderLocaleSwitch(doc, fakeThemeI18n);
  sw.dispose();
}));

test('TC-COV90-R05: surface-geometry anchor fallback and host-settings-ui observer/loading/clipboard/extraPages', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0053', async () => {
  // 1. surface-geometry anchor fallback + excludeSelectors + safeInsets
  const { doc, win, body } = createRichMockDom();
  const anchorPanel = doc.createElement('div');
  anchorPanel.setAttribute('data-sg-anchor', '1');
  anchorPanel.setMockRect({ left: 100, top: 60, width: 600, height: 400, right: 700, bottom: 460 });
  body.appendChild(anchorPanel);
  const sg = createSurfaceGeometry(doc, win, {
    uiSurfaces: {
      main: { selectors: ['[data-sg-missing]'], safeInsets: { top: 20, right: 20, bottom: 20, left: 20 } },
    },
    uiAnchors: {
      anchorOnly: ['[data-sg-anchor="1"]'],
      emptyAnchor: ['[data-sg-nowhere]'],
    },
  });
  const aBounds = sg.getSurfaceBounds('anchorOnly');
  assert.equal(aBounds.matched, true);
  assert.equal(aBounds.source, 'selector');
  assert.equal(sg.getSurfaceBounds('emptyAnchor').matched, false);
  assert.equal(sg.getSurfaceBounds('main').matched, false);
  assert.ok(Array.isArray(sg.listSurfaces()));
  assert.ok(sg.getActiveSurface());

  // 2. host-settings-ui loading/DOMContentLoaded/MutationObserver/dispose + execCommand fallback (true / false / throw) + extraPages
  const hDom = createRichMockDom();
  hDom.doc.readyState = 'loading';
  hDom.win.navigator = {};
  const docEvs = new Map();
  hDom.doc.addEventListener = (t, fn) => {
    if (!docEvs.has(t)) docEvs.set(t, new Set());
    docEvs.get(t).add(fn);
  };
  hDom.doc.removeEventListener = (t, fn) => {
    if (docEvs.has(t)) docEvs.get(t).delete(fn);
  };

  // Mount realistic Settings sidebar + content pane so ensureMount() and openPanel() render the real Shadow DOM UI
  const settingsWrap = hDom.makeEl('div');
  const sidebarCol = hDom.makeEl('div');
  sidebarCol.setMockRect({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  const navGeneral = hDom.makeEl('div');
  navGeneral.appendChild(hDom.doc.createTextNode('General'));
  const navAccount = hDom.makeEl('div');
  navAccount.appendChild(hDom.doc.createTextNode('Account'));
  sidebarCol.appendChild(navGeneral);
  sidebarCol.appendChild(navAccount);
  const contentPane = hDom.makeEl('div');
  contentPane.setAttribute('data-content-pane', '1');
  contentPane.setMockRect({ left: 230, top: 0, width: 650, height: 600, right: 880, bottom: 600 });
  contentPane.appendChild(hDom.makeEl('div'));
  settingsWrap.appendChild(sidebarCol);
  settingsWrap.appendChild(contentPane);
  hDom.body.appendChild(settingsWrap);

  let clipMode = 'ok';
  const copiedPayloads = [];
  let execCommandCalls = 0;
  hDom.win.navigator = {
    clipboard: {
      async writeText(txt) {
        copiedPayloads.push(txt);
        if (clipMode === 'throw') throw new Error('CLIPBOARD_WRITE_BOOM');
      },
    },
  };
  hDom.doc.execCommand = () => {
    execCommandCalls += 1;
    return true;
  };
  const moList = [];
  hDom.win.MutationObserver = class FakeHMO {
    constructor(cb) { this.cb = cb; this.disconnected = false; moList.push(this); }
    observe() { this.observed = true; }
    disconnect() { this.disconnected = true; }
  };
  let openedExtra = null;
  const fakePageCoord = {
    listSettingsPages: () => [{ pluginId: 'ext-p', id: 'pg1', title: 'Extra Page', order: 10 }],
    openSettingsPage: (pid, id) => { openedExtra = `${pid}:${id}`; },
    setInlineHost: () => () => undefined,
    onChange: () => () => undefined,
  };
  let copyPairMode = 'ok';
  let copyPairCalls = 0;
  const ui = createHostSettingsUi(hDom.doc, hDom.win, {
    settingsUi: {
      anchorGroups: [['General'], ['Account']],
    },
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        hostVersion: '3.3.4',
        addons: [],
        remoteBridge: {
          enabled: true,
          running: true,
          bindHost: '127.0.0.1',
          port: 19384,
          listeningPort: 19384,
          hasPairingCode: true,
        },
        remoteBundle: {
          built: true,
          needsRebuild: false,
          buildCommand: 'addon-host --build-remote',
        },
      }),
      copyRemotePairingCode: async () => {
        copyPairCalls += 1;
        if (copyPairMode === 'throw') throw new Error('CLIP_THROW');
        if (copyPairMode === 'false') return { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' };
        return { ok: true, reason: null };
      },
    },
    settingsPageCoordinator: fakePageCoord,
  });
  assert.equal(ui.start(), true);
  assert.ok(moList[0] && moList[0].observed === true);
  // Trigger MutationObserver -> scheduleEnsureMount()
  moList[0].cb();
  await new Promise((r) => setTimeout(r, 45));
  // Trigger DOMContentLoaded
  for (const fn of Array.from(docEvs.get('DOMContentLoaded') || [])) fn();
  assert.equal(ui.isMounted(), true);

  ui.openPanel();
  const refreshRes = await ui.refresh();
  assert.equal(refreshRes.ok, true);
  assert.equal(ui.isOpen(), true);

  const srUi = ui.getClosedShadowRoots()[0];
  assert.ok(srUi);
  const copyPairBtn = srUi.querySelector('[data-ah-bridge-copy-pairing="1"]');
  assert.ok(copyPairBtn, 'Copy Pairing Code button must be rendered');

  // SECURITY: Synthetic untrusted click MUST be ignored
  copyPairBtn.dispatchEvent({ type: 'click', isTrusted: false });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copyPairCalls, 0);

  // Main-IPC pairing code copy: ok / false / throw
  copyPairMode = 'ok';
  copyPairBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copyPairCalls, 1);
  assert.equal(copyPairBtn.textContent, 'Copied');

  copyPairMode = 'false';
  copyPairBtn.textContent = 'Copy Pairing Code';
  copyPairBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copyPairCalls, 2);
  assert.equal(copyPairBtn.textContent, 'Copy failed');

  copyPairMode = 'throw';
  copyPairBtn.textContent = 'Copy Pairing Code';
  copyPairBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copyPairCalls, 3);
  assert.equal(copyPairBtn.textContent, 'Copy failed');

  // Non-secret CLI command copy uses navigator.clipboard.writeText and never falls back to deprecated execCommand('copy')
  const copyCmdBtn = srUi.querySelector('[data-ah-action="copy-command"]');
  assert.ok(copyCmdBtn);
  clipMode = 'ok';
  copyCmdBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(copiedPayloads, ['addon-host --build-remote']);
  assert.equal(copyCmdBtn.textContent, 'Copied');

  clipMode = 'throw';
  copyCmdBtn.textContent = 'Copy Command';
  copyCmdBtn.dispatchEvent({ type: 'click', isTrusted: true });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(copiedPayloads.length, 2);
  assert.equal(copyCmdBtn.textContent, 'Copy failed');
  assert.equal(execCommandCalls, 0, 'Deprecated document.execCommand must never be invoked');

  // Clicking extra settings page button invokes settingsPageCoordinator.openSettingsPage
  const extraPageBtn = srUi.querySelector('[data-ah-settings-page="ext-p:pg1"]');
  assert.ok(extraPageBtn);
  extraPageBtn.dispatchEvent({ type: 'click', isTrusted: true });
  assert.equal(openedExtra, 'ext-p:pg1');

  ui.dispose();
  assert.equal(moList[0].disconnected, true);
  assert.equal(ui.isMounted(), false);
}));
