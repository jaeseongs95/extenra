'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createTestHost, TEST_HARNESS_VERSION } = require('../../packages/sdk/src/test-host');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeMiniDom() {
  const mkEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      parentNode: null,
      childNodes: children,
      get children() {
        return children;
      },
      get firstChild() {
        return children[0] || null;
      },
      get parentElement() {
        return el.parentNode;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(ch) {
        ch.parentNode = el;
        children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        ch.parentNode = el;
        const idx = children.indexOf(ref);
        if (idx === -1) children.push(ch);
        else children.splice(idx, 0, ch);
        return ch;
      },
      removeChild(ch) {
        const idx = children.indexOf(ch);
        if (idx !== -1) children.splice(idx, 1);
        ch.parentNode = null;
        return ch;
      },
      attachShadow({ mode }) {
        const sr = mkEl('#shadow-root');
        sr.mode = mode;
        sr.host = el;
        if (mode !== 'closed') el.shadowRoot = sr;
        else el.shadowRoot = null;
        return sr;
      },
      getRootNode() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      dispatchEvent(ev) {
        const set = listeners.get(ev && ev.type);
        if (set) for (const fn of Array.from(set)) fn(ev);
        return true;
      },
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
      getBoundingClientRect() {
        return { left: 10, top: 20, width: 100, height: 32, right: 110, bottom: 52 };
      },
      focus() {},
      contains() {
        return false;
      },
    };
    return el;
  };
  const doc = {
    activeElement: null,
    createElement: mkEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t), parentNode: null }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = mkEl('html');
  doc.head = mkEl('head');
  doc.body = mkEl('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win, mkEl };
}

test('INV-1: kernel boot and all 10 getters plus harness methods fail closed without valid >=16-char hostToken', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0746', () => {
  const { doc, win } = makeMiniDom();
  const k = createRendererKernel(doc, win);
  assert.equal(k.testHarnessVersion, 1);

  assert.equal(k.boot({}).reason, 'ERR_INVALID_HOST_TOKEN');
  assert.equal(k.boot({ hostToken: 'too-short' }).reason, 'ERR_INVALID_HOST_TOKEN');
  assert.throws(() => k.getToasts(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => k.getErrors(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => k.getBridgeStatus(), /ERR_FORBIDDEN_HOST_TOKEN/);
  assert.throws(() => k.listStatusItems(), /ERR_FORBIDDEN_HOST_TOKEN/);

  const goodTok = 'valid-kernel-token-0123456789abcdef';
  assert.equal(k.boot({ hostToken: goodTok, docGenId: 1 }).ok, true);
  assert.equal(k.boot({ hostToken: 'wrong-token-0123456789abcdef' }).reason, 'ERR_KERNEL_ALREADY_BOOTED');

  for (const fn of [
    () => k.getErrors('wrong'),
    () => k.getBridgeStatus('wrong'),
    () => k.listSettingsTabs('wrong'),
    () => k.listSettingsPages('wrong'),
    () => k.listStatusItems('wrong'),
    () => k.listSectionActions('wrong'),
    () => k.getHostLocale('wrong'),
    () => k.getSurfaceBounds(undefined, 'wrong'),
    () => k.getActiveSurface('wrong'),
    () => k.listSurfaces('wrong'),
    () => k.getToasts({}, 'wrong'),
    () => k.getDialogs({}, 'wrong'),
    () => k.getOverlays({}, 'wrong'),
    () => k.getSettingsUiState('wrong'),
    () => k.getMountedArtifactSummary('p', 'wrong'),
  ]) {
    assert.throws(fn, /ERR_FORBIDDEN_HOST_TOKEN/);
  }
  assert.equal(k.getHostLocale(goodTok), 'en');
  assert.deepEqual(k.getToasts({}, goodTok), []);
  assert.deepEqual(k.getDialogs({}, goodTok), []);
  assert.deepEqual(k.getOverlays({}, goodTok), []);
}));

test('Phase 0 hardening: section-action rejects missing isTrusted, toast prevents re-entrancy, dialog resolves on throwing removeChild', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0747', async () => {
  // 1. section-action-registry rejects plain object missing isTrusted
  const { doc, win, mkEl } = makeMiniDom();
  const h2 = mkEl('h2');
  h2.textContent = 'MCP Servers';
  const row = mkEl('div');
  row.appendChild(h2);
  const sectionHost = mkEl('div');
  sectionHost.appendChild(row);
  doc.body.appendChild(sectionHost);
  doc.body.querySelectorAll = (sel) => (String(sel).includes('h2') ? [h2] : []);
  let clicks = 0;
  const reg = createSectionActionRegistry(doc, win, {
    uiSectionTargets: { 'sec.hdr': { labelSelectors: ['h2'], headingTexts: ['MCP Servers'] } },
  });
  reg.registerSectionAction('p1', { id: 'a1', target: 'sec.hdr', label: 'Run', onClick: () => { clicks += 1; } });
  const grp = row.childNodes.find((n) => n.getAttribute && n.getAttribute('data-addon-host-section-actions') === 'sec.hdr');
  assert.ok(grp, 'section action group wrapper must be mounted');
  const btn = grp.childNodes.find((n) => n.getAttribute && n.getAttribute('data-addon-host-owner') === 'p1');
  assert.ok(btn, 'section action button must be mounted');
  btn.dispatchEvent({ type: 'click', target: btn, currentTarget: btn });
  assert.equal(clicks, 0, 'synthetic click missing isTrusted must be ignored');
  btn.dispatchEvent({ type: 'click', isTrusted: true, target: btn, currentTarget: btn });
  assert.equal(clicks, 1);
  reg.dispose();

  // 2. toast-manager dismisses before action callback & resolves dialog Promise even when removeChild throws
  const d2 = makeMiniDom();
  const closedRoots = new WeakMap();
  const origCreate = d2.doc.createElement;
  d2.doc.createElement = (tag) => {
    const el = origCreate(tag);
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      closedRoots.set(el, sr);
      return sr;
    };
    return el;
  };
  const tm = createToastAndDialogManager(d2.doc, d2.win, {});
  let toastCountDuringAction = -1;
  tm.showToast({ pluginId: 'p1', displayName: 'P1' }, {
    message: 'Act',
    action: {
      label: 'Go',
      onClick() {
        toastCountDuringAction = tm.listToastSnapshots().length;
      },
    },
  });
  const snap = tm.listToastSnapshots()[0];
  assert.ok(snap);
  const toastHost = d2.doc.body.childNodes.find((c) => c.getAttribute('data-addon-host-toast-root') === '1');
  const tSr = closedRoots.get(toastHost);
  const toastList = tSr.childNodes.find((n) => n.className === 'ag-toast-host');
  const actBtn = toastList.childNodes[0].childNodes.find((n) => n.className === 'ag-toast-actions').childNodes[0];
  actBtn.dispatchEvent({ type: 'click', isTrusted: true, target: actBtn, currentTarget: actBtn });
  assert.equal(toastCountDuringAction, 0, 'toast must dismiss before invoking action.onClick');

  // Dialog removeChild throws -> Promise still settles
  const dlgPromise = tm.confirm({ pluginId: 'p1', displayName: 'P1' }, { title: 'Confirm', message: 'Proceed?' });
  const dlgEl = d2.doc.body.childNodes.find((c) => c.getAttribute('data-addon-host-modal-dialog') === '1');
  d2.doc.body.removeChild = () => {
    throw new Error('REMOVE_FAILED');
  };
  dlgEl.dispatchEvent({ type: 'cancel', preventDefault() {} });
  assert.equal(tm.listDialogSnapshots().length, 1, 'untrusted cancel must be ignored');
  dlgEl.dispatchEvent({ type: 'cancel', isTrusted: true, preventDefault() {} });
  assert.equal(await dlgPromise, false, 'dialog Promise must still resolve even if removeChild throws');
  assert.deepEqual(tm.listDialogSnapshots(), []);
  tm.dispose();
}));

test('Phase 0 hardening: non-canvas inline settings page exposes bodyEl: null', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0748', () => {
  const { createTestHost } = require('../../packages/sdk/src/test-host');
  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  const sidebar = host.doc.createElement('div');
  sidebar.setMockRect({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  const navA = host.doc.createElement('div');
  navA.appendChild(host.doc.createTextNode('General'));
  const navB = host.doc.createElement('div');
  navB.appendChild(host.doc.createTextNode('Account'));
  sidebar.appendChild(navA);
  sidebar.appendChild(navB);
  const content = host.doc.createElement('div');
  content.setMockRect({ left: 230, top: 0, width: 650, height: 600, right: 880, bottom: 600 });
  content.appendChild(host.doc.createElement('div'));
  const modal = host.doc.createElement('div');
  modal.appendChild(sidebar);
  modal.appendChild(content);
  host.doc.body.appendChild(modal);

  const spc = createSettingsPageCoordinator();
  spc.registerSettingsPage(
    { pluginId: 'p-inline', displayName: 'Inline' },
    { id: 'pg-s', title: 'Schema', schema: { type: 'text', id: 'lbl', text: 'Hello' }, state: {} }
  );
  const ui = createHostSettingsUi(host.doc, host.win, {
    settingsPageCoordinator: spc,
    settingsUi: { anchorGroups: [['General'], ['Account']] },
    hostBridge: { getHostAdminState: async () => ({ ok: true, addons: [] }) },
  });
  ui.start();
  try {
    ui.ensureMount();
    const opened = spc.openSettingsPage('p-inline', 'pg-s');
    assert.equal(opened.ok, true);
    assert.equal(opened.reason, null);
    assert.ok(opened.handle, 'inline handle must exist once mounted');
    assert.equal(opened.handle.bodyEl === null, true, 'non-canvas inline page must not leak closed shadowRoot child node');
    const st = ui.getSettingsUiState();
    assert.equal(st.activePluginPageKey, 'p-inline:pg-s');
    assert.equal(st.nativePanelVisible, false);
    assert.equal(st.activeNativeTabLabel, null);
    // Simulate clicking a native sidebar tab -> closes plugin pane and records activeNativeTabLabel
    sidebar.dispatchEvent({ type: 'click', isTrusted: true, target: navA, currentTarget: sidebar });
    const afterNative = ui.getSettingsUiState();
    assert.equal(afterNative.activePluginPageKey, null);
    assert.equal(afterNative.nativePanelVisible, true);
    assert.equal(afterNative.activeNativeTabLabel, 'General');
    opened.handle.close();
    assert.equal(ui.getSettingsUiState().activePluginPageKey, null);
  } finally {
    ui.dispose();
  }
}));

test('INV-2 & INV-3: TestHarnessV1 DTO parity, password masking, trusted/untrusted event gates, focus tracking, and cleanup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0749', async () => {
  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  assert.equal(host.testHarnessVersion, TEST_HARNESS_VERSION);
  assert.equal(TEST_HARNESS_VERSION, 1);

  const manifest = {
    schemaVersion: 4,
    pluginId: 'harness-demo',
    displayName: 'Harness Demo',
    version: '1.0.0',
    trustLevel: 'trusted',
    compatibility: { apiVersion: 3, surfaces: ['desktop'] },
    permissions: { ui: { overlays: true, toasts: true, dialogs: true }, dom: { documentTransform: true } },
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
  };
  let toastActionCalls = 0;
  let btnClicks = 0;
  const ctx = await host.mountPlugin(manifest, (c) => {
    c.ui.showToast({
      variant: 'info',
      title: 'Saved',
      message: 'Ready',
      action: { label: 'Undo', onClick: () => { toastActionCalls += 1; } },
    });
  });

  const toasts = host.getToasts({ pluginId: 'harness-demo' });
  assert.equal(toasts.length, 1);
  assert.equal(JSON.parse(JSON.stringify(toasts))[0].title, 'Saved');
  // Untrusted toast action must be rejected by isTrustedUiEvent
  host.triggerToastAction(toasts[0].id, { trusted: false });
  assert.equal(toastActionCalls, 0);
  assert.equal(host.getToasts().length, 1);
  // Trusted toast action fires and dismisses toast
  host.triggerToastAction(toasts[0].id, { trusted: true });
  assert.equal(toastActionCalls, 1);
  assert.equal(host.getToasts().length, 0);

  // Password prompt masks defaultValue and value
  const pwPromise = ctx.ui.prompt({ title: 'API Key', inputType: 'password', defaultValue: 'super-secret' });
  const dialogs = host.getDialogs({ pluginId: 'harness-demo', mode: 'prompt' });
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].inputType, 'password');
  assert.equal(dialogs[0].defaultValue, null);
  assert.equal(dialogs[0].value, null);
  assert.equal(JSON.stringify(dialogs).includes('super-secret'), false);
  // Untrusted cancel event (isTrusted: false) must be ignored
  host.respondDialog(dialogs[0].id, { action: 'escape', trusted: false });
  assert.equal(host.getDialogs().length, 1);
  // Untrusted confirm click ignored
  host.respondDialog(dialogs[0].id, { action: 'confirm', value: 'typed-secret', trusted: false });
  assert.equal(host.getDialogs().length, 1);
  assert.equal(host.getDialogs()[0].value, null);
  host.respondDialog(dialogs[0].id, { action: 'confirm', value: 'typed-secret', trusted: true });
  assert.equal(await pwPromise, 'typed-secret');
  assert.equal(host.getDialogs().length, 0);

  // Active observer, timer, and closed Shadow DOM artifact counts are live and zero out on dispose
  const activeToast = ctx.ui.showToast({ variant: 'info', title: 'Live', message: 'Check closed shadow count', durationMs: 0 });
  const activeTimer = ctx.lifecycle.setTimeout(() => {}, 5000);
  const activeObs = ctx.dom.observeRegion('body', () => {});
  try {
    const liveSummary = host.getMountedArtifactSummary('harness-demo');
    assert.ok(liveSummary.ownerNodeCount >= 1, `expected closed shadow toast node counted, got ${liveSummary.ownerNodeCount}`);
    assert.equal(liveSummary.toastCount, 1);
    assert.equal(liveSummary.activeObserverCount, 1);
    assert.equal(liveSummary.activeTimerCount, 1);
  } finally {
    activeToast.dismiss();
    ctx.lifecycle.clearTimeout(activeTimer);
    activeObs.disconnect();
  }
  const afterClearSummary = host.getMountedArtifactSummary('harness-demo');
  assert.equal(afterClearSummary.toastCount, 0);
  assert.equal(afterClearSummary.activeObserverCount, 0);
  assert.equal(afterClearSummary.activeTimerCount, 0);

  // Prototype pollution on filter does not leak into TestHarnessV1 queries
  const otherManifest = {
    schemaVersion: 4,
    pluginId: 'other-demo',
    displayName: 'Other Demo',
    version: '1.0.0',
    trustLevel: 'restricted',
    compatibility: { apiVersion: 3, surfaces: ['desktop'] },
    permissions: { ui: { overlays: true, statusItems: true } },
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
  };
  await host.mountPlugin(otherManifest, (c) => {
    c.ui.registerStatusItem({ id: 'other-st', text: 'Other' });
  });
  const errToast = ctx.ui.showToast({
    variant: 'error',
    title: 'Err Trigger',
    message: 'Trigger harness-demo error',
    durationMs: 0,
    action: {
      label: 'Fail',
      onClick: () => {
        throw new Error('harness-demo-recorded-error');
      },
    },
  });
  host.triggerToastAction(errToast.id, { trusted: true });
  const preFilteredErrors = host.getErrors({ pluginId: 'harness-demo' });
  assert.ok(preFilteredErrors.length >= 1, 'expected at least one harness-demo error recorded before prototype pollution');

  const ownStatus = ctx.ui.registerStatusItem({ id: 'own-st', text: 'Own' });
  const preFilteredStatuses = host.getStatusItems({ pluginId: 'harness-demo' });
  assert.equal(preFilteredStatuses.length, 1);
  Object.prototype.pluginId = 'other-demo';
  try {
    const unfilteredStatuses = host.getStatusItems({});
    assert.equal(unfilteredStatuses.length, 2, 'polluted Object.prototype.pluginId must not narrow getStatusItems({})');
    const unfilteredErrors = host.getErrors({});
    assert.ok(unfilteredErrors.some((e) => e.pluginId === 'harness-demo'), 'polluted Object.prototype.pluginId must not narrow getErrors({})');
  } finally {
    delete Object.prototype.pluginId;
    if (ownStatus && typeof ownStatus.dispose === 'function') ownStatus.dispose();
  }

  // Schema overlay DTO, node snapshot, event gate, shadowRoot.activeElement focus parity, cleanup
  const ov = ctx.ui.openModal({
    title: 'Settings Modal',
    showLocaleSwitch: true,
    tree: {
      type: 'stack',
      id: 'root',
      children: [
        { type: 'input', id: 'name-in', field: 'name', placeholder: 'Your name' },
        { type: 'button', id: 'save-btn', label: 'Save', actionId: 'save' },
      ],
    },
    state: { name: 'Alice' },
    onAction(ev) {
      if (ev && ev.actionId === 'save') btnClicks += 1;
    },
  });
  assert.ok(ov.overlayId);
  const ovList = host.getOverlays({ pluginId: 'harness-demo', kind: 'modal' });
  assert.equal(ovList.length, 1);
  assert.equal(ovList[0].hasCanvasBody, false);
  assert.equal(ovList[0].localeSwitch.visible, true);
  assert.equal(host.getOverlayCanvas(ov.overlayId), null);
  assert.deepEqual(JSON.parse(JSON.stringify(host.getOverlayState(ov.overlayId))), { name: 'Alice' });

  const focusRes = host.triggerOverlayNode(ov.overlayId, 'name-in', { type: 'focus' });
  assert.equal(focusRes.ok, true);
  const nodeSnap = host.getOverlayNode(ov.overlayId, 'name-in');
  assert.equal(nodeSnap.exists, true);
  assert.equal(nodeSnap.focused, true);
  assert.equal(nodeSnap.placeholder, 'Your name');
  assert.equal(host.getOverlays({ pluginId: 'harness-demo', kind: 'modal' })[0].focusedNodeId, 'name-in');

  // Unrelated document.activeElement outside overlay shadowRoot must not falsely report focus inside overlay
  const outsideEl = host.doc.createElement('input');
  outsideEl.setAttribute('data-ag-node-id', 'name-in');
  host.doc.body.appendChild(outsideEl);
  outsideEl.focus();
  assert.equal(host.getOverlays({ pluginId: 'harness-demo', kind: 'modal' })[0].focusedNodeId, null);
  assert.equal(host.getOverlayNode(ov.overlayId, 'name-in').focused, false);

  host.triggerOverlayNode(ov.overlayId, 'save-btn', { type: 'click', trusted: false });
  assert.equal(btnClicks, 0);
  host.triggerOverlayNode(ov.overlayId, 'save-btn', { type: 'click', trusted: true });
  assert.equal(btnClicks, 1);

  assert.equal(host.closeOverlay(ov.overlayId, { trusted: true }), true);
  assert.equal(host.getOverlays().length, 0);

  // Browser IIFE bundle sanity check (zero Node deps)
  const iifePath = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'dist', 'test-harness-browser.js');
  const iifeSrc = fs.readFileSync(iifePath, 'utf8');
  assert.equal(/require\(/.test(iifeSrc), false, 'test-harness-browser.js must have zero require() calls');
  assert.equal(iifeSrc.includes('globalObj.ExtenraTestHarness'), true);

  const summary = host.getMountedArtifactSummary('harness-demo');
  assert.equal(summary.pluginId, 'harness-demo');
  assert.equal(summary.overlayCount, 0);
  assert.equal(summary.toastCount, 0);
  assert.equal(summary.dialogCount, 0);
  assert.equal(host.disposePlugin('harness-demo'), true);
}));

test('mock DOM nodes keep cyclic graph links non-enumerable so AssertionError strictEqual fails fast without OOM', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0758', () => {
  const host = createTestHost({ surface: 'desktop' });
  const nodes = Array.from({ length: 25 }, (_, i) => {
    const n = host.doc.createElement('div');
    n.setAttribute('data-idx', String(i));
    return n;
  });
  for (let i = 1; i < nodes.length; i += 1) {
    nodes[i - 1].appendChild(nodes[i]);
  }
  host.doc.body.appendChild(nodes[0]);
  const midNode = nodes[12];
  const sr = midNode.attachShadow({ mode: 'open' });
  sr.appendChild(host.doc.createElement('span'));
  const t0 = Date.now();
  let caught = null;
  try {
    assert.strictEqual(midNode, null, 'boom');
  } catch (err) {
    caught = err;
  }
  const elapsedMs = Date.now() - t0;
  assert.ok(caught, 'Expected AssertionError');
  assert.match(caught.message, /boom/);
  assert.equal(elapsedMs < 500, true, `Expected fast AssertionError (<500ms), got ${elapsedMs}ms`);
  assert.equal(caught.message.length < 4096, true, `Expected compact diff (<4096 chars), got ${caught.message.length}`);
}));
