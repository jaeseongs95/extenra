'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createPlacementEngine,
  createRendererKernel,
  createSectionActionRegistry,
  createRegionObserver,
  createStatusItemRegistry,
  createServiceBus,
  createStorageV3,
  createStyleManager,
  isNodeIgnored,
  isElementInsideIgnored,
  createEventBus,
  createSettingsTabCoordinator,
  createSlotManager,
  createToastAndDialogManager,
  createSettingsPageCoordinator,
  createThemeAndI18n,
  wrapHostBridgePort,
  isValidHostBridgePort,
  createTestHost,
  createRichMockDom,
} = require('./v334-coverage-90-renderer.helpers');
veridgerKind('UNIT');

test('TC-COV90-R02: placement-engine covers all 4 flip axes, alignments, drawer, corner, sheet, mobile switch, and resize tracking', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0124', () => {
  const { doc, win, body } = createRichMockDom();
  const anchorEl = doc.createElement('button');
  anchorEl.setAttribute('data-anchor', 'target');
  body.appendChild(anchorEl);

  const pe = createPlacementEngine(doc, win, {
    uiAnchors: { mainBtn: ['[data-anchor="target"]'] },
  });

  // Flip bottom -> top (anchor near bottom)
  anchorEl.setMockRect({ left: 400, top: 740, width: 100, height: 40, right: 500, bottom: 780 });
  const pTop = pe.computePlacement({ zone: 'anchor', anchorKey: 'mainBtn', prefer: 'bottom-end' }, { width: 240, height: 200 });
  assert.equal(pTop.resolvedSide, 'top');
  assert.equal(pTop.flipped, true);

  // Flip top -> bottom (anchor near top)
  anchorEl.setMockRect({ left: 400, top: 10, width: 100, height: 40, right: 500, bottom: 50 });
  const pBot = pe.computePlacement({ zone: 'anchor', anchorEl, prefer: 'top-center' }, { width: 240, height: 200 });
  assert.equal(pBot.resolvedSide, 'bottom');
  assert.equal(pBot.flipped, true);

  // Flip right -> left (anchor near right edge)
  anchorEl.setMockRect({ left: 1180, top: 300, width: 80, height: 40, right: 1260, bottom: 340 });
  const pLeft = pe.computePlacement({ zone: 'anchor', anchorEl, prefer: 'right-end' }, { width: 240, height: 200 });
  assert.equal(pLeft.resolvedSide, 'left');
  assert.equal(pLeft.flipped, true);

  // Flip left -> right (anchor near left edge)
  anchorEl.setMockRect({ left: 10, top: 300, width: 80, height: 40, right: 90, bottom: 340 });
  const pRight = pe.computePlacement({ zone: 'anchor', anchorEl, prefer: 'left-center' }, { width: 240, height: 200 });
  assert.equal(pRight.resolvedSide, 'right');
  assert.equal(pRight.flipped, true);

  // Left-start & right-start non-flip
  anchorEl.setMockRect({ left: 500, top: 300, width: 80, height: 40, right: 580, bottom: 340 });
  assert.equal(pe.computePlacement({ zone: 'anchor', anchorEl, prefer: 'left-start' }, { width: 200, height: 150 }).resolvedSide, 'left');
  assert.equal(pe.computePlacement({ zone: 'anchor', anchorEl, prefer: 'right-start' }, { width: 200, height: 150 }).resolvedSide, 'right');

  // Drawer left & right
  const dLeft = pe.computePlacement({ zone: 'drawer', side: 'left', width: 320 });
  assert.equal(dLeft.zone, 'drawer');
  assert.equal(dLeft.side, 'left');
  const dRight = pe.computePlacement({ zone: 'drawer', side: 'right', width: 320 });
  assert.equal(dRight.side, 'right');

  // Corner top-left & bottom-right
  assert.equal(pe.computePlacement({ zone: 'corner', corner: 'top-left' }).zone, 'corner');
  assert.equal(pe.computePlacement({ zone: 'corner', corner: 'bottom-right' }).zone, 'corner');

  // Explicit sheet & mobile auto-switch
  assert.equal(pe.computePlacement({ zone: 'sheet' }).zone, 'sheet');
  win.innerWidth = 480;
  const mobileSheet = pe.computePlacement({ zone: 'drawer' });
  assert.equal(mobileSheet.zone, 'sheet');
  assert.equal(mobileSheet.autoMobileSheet, true);
  win.innerWidth = 1280;

  // Surface-center fallback
  assert.equal(pe.computePlacement({ zone: 'surface-center' }).zone, 'surface-center');

  // Live tracking + cleanup
  const updates = [];
  const overlayEl = doc.createElement('div');
  overlayEl.setMockRect({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 });
  const tracker = pe.trackElementPlacement(
    overlayEl,
    { zone: 'corner', corner: 'bottom-right', margin: 8 },
    (pos) => updates.push(pos)
  );
  assert.equal(updates.length, 1);
  assert.equal(tracker.initial.zone, 'corner');
  assert.equal(tracker.initial.left, 1072);
  assert.equal(tracker.initial.top, 692);
  assert.equal(overlayEl.style.position, 'fixed');
  assert.equal(overlayEl.style.left, '1072px');
  assert.equal(overlayEl.style.top, '692px');
  assert.equal(overlayEl.getAttribute('data-addon-host-placement-zone'), 'corner');

  win.innerWidth = 1000;
  win.innerHeight = 600;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(updates.length, 2);
  assert.equal(updates[1].left, 792);
  assert.equal(updates[1].top, 492);
  assert.equal(overlayEl.style.left, '792px');
  assert.equal(overlayEl.style.top, '492px');

  tracker.dispose();
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.dispatchEvent({ type: 'resize' });
  assert.equal(updates.length, 2);
  assert.equal(tracker.reposition(), null);
}));

test('TC-COV90-R03: kernel config/listener/runSafe error guards, section-action-registry fallbacks, and context-v3 namespaces', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0125', async () => {
  // 1. kernel.js configBridge, addManagedListener, runSafe, disposeSelf, isElementInsideIgnored
  const { doc, win } = createRichMockDom();
  win.crypto = globalThis.crypto;
  const kernel = createRendererKernel(doc, win);
  const tokK = 'ht-k-unit-test-token-0123456789';
  const bootRes = kernel.boot({
    docGenId: 1,
    hostToken: tokK,
    surface: 'desktop',
    hostBridge: {
      docGenId: 1,
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      readConfigScope: () => Promise.resolve(null),
      writeConfigScope: () => Promise.resolve(null),
      reportError: () => {},
      ping: () => Promise.resolve({ ok: true }),
    },
  });
  assert.equal(bootRes.ok, true);
  const handle = kernel.createPluginHandle(
    {
      pluginId: 'p-k',
      apiVersion: 3,
      trustLevel: 'trusted',
      hasConfigBridge: true,
      hasSettingsBridge: false,
      permissions: { dom: { anchors: ['body'] } },
      configScopes: [
        { scopeId: 'rw', access: 'rw', maxBytes: 4096 },
        { scopeId: 'ro', access: 'ro', maxBytes: 4096 },
      ],
    },
    tokK
  );
  // configBridge read / write error branches
  assert.equal((await handle.configBridge.read('rw')).reason, 'ERR_CONFIG_READ_FAILED');
  await assert.rejects(() => handle.configBridge.write('', {}), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => handle.configBridge.write('unknown', {}), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  await assert.rejects(() => handle.configBridge.write('ro', {}), /ERR_CONFIG_SCOPE_READ_ONLY/);
  await assert.rejects(() => handle.configBridge.write('rw', 123), /ERR_CONFIG_MUST_BE_OBJECT/);
  await assert.rejects(() => handle.configBridge.write('rw', JSON.parse('{"__proto__":{"x":1}}')), /ERR_CONFIG_UNSAFE_PROTO_KEY/);
  await assert.rejects(() => handle.configBridge.write('rw', { a: 1 }, { expectedSha256: 123 }), /ERR_INVALID_EXPECTED_SHA256/);
  assert.equal((await handle.configBridge.write('rw', { a: 1 }, { expectedSha256: 'abc' })).reason, 'ERR_CONFIG_WRITE_FAILED');
  assert.equal((await handle.configBridge.write('rw', '{"a":1}')).reason, 'ERR_CONFIG_WRITE_FAILED');
  assert.equal(handle.settingsBridge, undefined);

  // addManagedListener & runSafe fault isolation
  assert.throws(() => handle.lifecycle.addManagedListener(null, 'click', () => {}), /ERR_INVALID_EVENT_TARGET/);
  const btn = doc.createElement('button');
  const detach = handle.lifecycle.addManagedListener(btn, 'click', () => { throw new Error('SYNC_LISTENER_ERR'); });
  btn.dispatchEvent({ type: 'click' });
  detach();
  handle.lifecycle.addManagedListener(btn, 'click', async () => { throw new Error('ASYNC_LISTENER_ERR'); });
  btn.dispatchEvent({ type: 'click' });
  assert.equal(handle.lifecycle.runSafe(123), undefined);
  assert.equal(handle.lifecycle.runSafe(() => { throw new Error('SYNC_RUNSAFE'); }), undefined);
  await handle.lifecycle.runSafe(async () => { throw new Error('ASYNC_RUNSAFE'); });
  assert.equal(handle.dom.isElementInsideIgnored(btn), false);
  handle.lifecycle.dispose();

  // 2. section-action-registry rootSelectors, containerSelectors, headingTexts, excludeAncestorSelectors
  const r2 = createRichMockDom();
  const panel = r2.doc.createElement('section');
  panel.setAttribute('data-panel', 'sidebar');
  const directBox = r2.doc.createElement('div');
  directBox.setAttribute('data-direct-actions', '1');
  panel.appendChild(directBox);
  r2.body.appendChild(panel);

  const reg = createSectionActionRegistry(r2.doc, r2.win, {
    uiSectionTargets: {
      direct: {
        rootSelectors: ['[data-panel="sidebar"]'],
        containerSelectors: ['[data-direct-actions="1"]'],
        insertPosition: 'before-first-child',
      },
      'missing-root': {
        rootSelectors: ['[data-nonexistent]'],
        fallbackToDocumentRoot: false,
        headingTexts: ['Nothing'],
      },
      'fallback-root': {
        rootSelectors: ['[data-nonexistent]'],
        fallbackToDocumentRoot: true,
        headingTexts: ['Workspaces'],
        excludeAncestorSelectors: ['[data-excluded]'],
      },
    },
  });
  const actDirect = reg.registerSectionAction('p1', {
    target: 'direct',
    id: 'btn1',
    label: 'Direct',
    icon: '+',
    onClick() {},
  });
  actDirect.update({ label: 'Direct 2', disabled: true });
  const actMiss = reg.registerSectionAction('p1', {
    target: 'missing-root',
    id: 'btn2',
    label: 'Miss',
    onClick() {},
  });
  const wsWrap = r2.doc.createElement('div');
  const wsHead = r2.doc.createElement('span');
  wsHead.textContent = 'Workspaces 3';
  wsWrap.appendChild(wsHead);
  r2.body.appendChild(wsWrap);
  const actFb = reg.registerSectionAction('p1', {
    target: 'fallback-root',
    id: 'btn3',
    label: 'FB',
    onClick() {},
  });
  reg.syncDomNow();
  assert.ok(reg.listSectionActions().length >= 3);
  assert.ok(reg.getConfiguredTargets().length >= 3);
  actDirect.dispose();
  actMiss.dispose();
  actFb.dispose();
  reg.dispose();

  // 3. context-v3 full namespace coverage via createTestHost
  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  const ctx = await host.mountPlugin({
    schemaVersion: 3,
    pluginId: 'v3-ns',
    displayName: 'V3 NS',
    version: '1.0.0',
    trustLevel: 'trusted',
    uiSlots: [{ slotId: 'v3-ns.slot', anchor: 'status-bar' }],
    permissions: {
      dom: { selectors: ['body'] },
      storage: { namespace: 'v3-ns', maxBytes: 4096 },
      services: { provide: [{ name: 'v3-ns.echo', allowedCallers: ['v3-ns'] }], call: ['v3-ns.echo'] },
    },
  });
  assert.equal(ctx.env.surface, 'desktop');
  assert.ok(typeof ctx.env.layoutMode === 'string');
  assert.equal(ctx.env.capabilities.hasLocalLoopback, false);
  assert.equal(ctx.env.capabilities.hasRemoteHostBridge, false);
  assert.equal(typeof ctx.env.capabilities.secretsPersistence, 'string');
  ctx.ui.registerCommand('ping', { label: 'Ping', run: (x) => `pong:${x}` });
  assert.ok(ctx.ui.listCommands().length >= 1);
  assert.equal(await ctx.ui.invokeCommand('v3-ns', 'ping', 'hi'), 'pong:hi');
  ctx.ui.injectStyle('s1', '.demo { color: red; }');
  ctx.ui.removeStyle('s1');
  assert.ok(ctx.ui.getSurfaceBounds());
  assert.ok(ctx.ui.getActiveSurface());
  assert.ok(Array.isArray(ctx.ui.listSurfaces()));
  const eventsSeen = [];
  ctx.events.on('t1', (p) => eventsSeen.push(p));
  ctx.events.once('t1', (p) => eventsSeen.push('once:' + p));
  ctx.events.emit('t1', 'hello');
  ctx.events.emit('t1', 'again');
  assert.deepEqual(eventsSeen, ['hello', 'once:hello', 'again']);
  ctx.services.provide('v3-ns.echo', { echo: (x) => `echo:${x}` }, { allowedCallers: ['v3-ns'] });
  assert.equal(ctx.services.has('v3-ns.echo'), true);
  assert.ok(ctx.services.list().some((s) => s && (s === 'v3-ns.echo' || s.name === 'v3-ns.echo')));
  assert.equal(await ctx.services.call('v3-ns.echo', 'echo', 'ok'), 'echo:ok');
  await ctx.storage.set('k1', { a: 1 });
  assert.deepEqual(await ctx.storage.get('k1'), { a: 1 });
  await ctx.storage.delete('k1');

  // Exercise context-v3 overlays (popover outside click, Escape LIFO, setTitle, reposition, createStyleElementSafe)
  const docCaptured = new Map();
  const origDocAdd = host.doc.addEventListener.bind(host.doc);
  const origDocRemove = host.doc.removeEventListener.bind(host.doc);
  host.doc.addEventListener = (type, fn, opts) => {
    if (!docCaptured.has(type)) docCaptured.set(type, new Set());
    docCaptured.get(type).add(fn);
    return origDocAdd(type, fn, opts);
  };
  host.doc.removeEventListener = (type, fn, opts) => {
    if (docCaptured.has(type)) docCaptured.get(type).delete(fn);
    return origDocRemove(type, fn, opts);
  };
  const dispatchDocEvent = (ev) => {
    const set = docCaptured.get(ev.type);
    assert.ok(set && set.size > 0, `expected registered doc listener for ${ev.type}`);
    for (const fn of Array.from(set)) fn(ev);
  };

  const popAnchor = host.doc.createElement('button');
  host.doc.body.appendChild(popAnchor);
  let popClosed = false;
  const pop = ctx.ui.openPopup({
    title: 'Pop',
    placement: { zone: 'anchor', anchorEl: popAnchor, prefer: 'bottom-start' },
    closeOnOutsideClick: true,
    onClose: () => { popClosed = true; },
  });
  pop.setTitle('Pop Updated');
  const popPlacement = pop.reposition();
  assert.equal(popPlacement.zone, 'anchor');
  assert.throws(() => pop.update({}, {}), /ERR_OVERLAY_NOT_SCHEMA_DRIVEN/);
  assert.equal(host.doc.body.contains(pop.element), true);
  // pointerdown inside anchor does not close; outside closes and unregisters listener
  dispatchDocEvent({ type: 'pointerdown', target: popAnchor, composedPath: () => [popAnchor] });
  assert.equal(popClosed, false);
  assert.equal(host.doc.body.contains(pop.element), true);
  const outsideEl = host.doc.createElement('div');
  dispatchDocEvent({ type: 'pointerdown', target: outsideEl, composedPath: () => [outsideEl], isTrusted: true });
  assert.equal(popClosed, true);
  assert.equal(host.doc.body.contains(pop.element), false);
  assert.equal(pop.close(), false);
  assert.equal(docCaptured.get('pointerdown').size, 0);

  // Escape LIFO order: topmost overlay closes first; composing & untrusted Escape events are ignored
  const closeOrder = [];
  const pop2 = ctx.ui.openPopup({
    title: 'Pop2',
    placement: { zone: 'corner', corner: 'bottom-right' },
    onClose: () => closeOrder.push('pop2'),
  });
  const modal3 = ctx.ui.openModal({
    title: 'Modal3',
    onClose: () => closeOrder.push('modal3'),
  });
  assert.equal(host.doc.body.contains(pop2.element), true);
  assert.equal(host.doc.body.contains(modal3.element), true);

  host.win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, isTrusted: true });
  host.win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, isTrusted: false });
  assert.deepEqual(closeOrder, []);

  let esc1Prevented = false;
  let esc1Stopped = false;
  host.win.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isComposing: false,
    isTrusted: true,
    preventDefault() { esc1Prevented = true; },
    stopImmediatePropagation() { esc1Stopped = true; },
  });
  assert.equal(esc1Prevented, true);
  assert.equal(esc1Stopped, true);
  assert.deepEqual(closeOrder, ['modal3']);
  assert.equal(host.doc.body.contains(modal3.element), false);
  assert.equal(host.doc.body.contains(pop2.element), true);

  let esc2Prevented = false;
  let esc2Stopped = false;
  host.win.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    isComposing: false,
    isTrusted: true,
    preventDefault() { esc2Prevented = true; },
    stopImmediatePropagation() { esc2Stopped = true; },
  });
  assert.equal(esc2Prevented, true);
  assert.equal(esc2Stopped, true);
  assert.deepEqual(closeOrder, ['modal3', 'pop2']);
  assert.equal(host.doc.body.contains(pop2.element), false);
  assert.equal(modal3.close(), false);
  assert.equal(pop2.close(), false);

  const safeStyle = ctx.ui.createStyleElementSafe('.box { color: #fff; }');
  assert.ok(safeStyle);
  assert.throws(() => ctx.ui.createStyleElementSafe('@import url("https://evil.example");'));
  host.disposePlugin('v3-ns');
}));

test('TC-COV90-R04: region-observer and status-item-registry (delegated & fallback lifecycle)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0126', async () => {
  // 1. region-observer full coverage
  const { doc, win, body } = createRichMockDom();
  const moInstances = [];
  win.MutationObserver = class FakeMO {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      moInstances.push(this);
    }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  const ro = createRegionObserver(doc, win);
  assert.throws(() => ro.observeRegion('p1', 'div', null), /ERR_OBSERVER_CALLBACK_REQUIRED/);

  const targetEl = doc.createElement('section');
  targetEl.setAttribute('data-region', 'main');
  body.appendChild(targetEl);
  const seen = [];
  const h1 = ro.observeRegion('p1', '[data-region="main"]', (el) => seen.push(el), { debounceMs: 5 });
  assert.equal(seen.length, 1);
  // Remove element, trigger mutation, re-add new element -> callback fires again
  body.removeChild(targetEl);
  moInstances[0].cb();
  await new Promise((r) => setTimeout(r, 15));
  const targetEl2 = doc.createElement('section');
  targetEl2.setAttribute('data-region', 'main');
  body.appendChild(targetEl2);
  moInstances[0].cb();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(seen.length, 2);
  // Callback error isolation
  ro.observeRegion('p1', '[data-region="main"]', () => { throw new Error('CB_BOOM'); }, { debounceMs: 5 });
  h1.disconnect();
  ro.disposePluginObservers('p1');
  ro.disposePluginObservers('unknown');
  assert.equal(moInstances[0].disconnected, true);

  // 2. status-item-registry delegated & fallback paths
  const d2 = createRichMockDom();
  const delLog = [];
  let delegatedActive = true;
  const fakeServiceBus = {
    getInternalService(name) {
      if (!delegatedActive || name !== 'host.statusbar') return null;
      return {
        impl: {
          registerItem(pid, spec) {
            delLog.push(['add', pid, spec.id]);
            return { dispose: () => delLog.push(['dispose', pid, spec.id]) };
          },
          updateItem(pid, id, patch) {
            delLog.push(['update', pid, id, patch.label]);
          },
          removeItem(pid, id) {
            delLog.push(['remove', pid, id]);
          },
        },
      };
    },
  };
  const sir = createStatusItemRegistry(d2.doc, d2.win, { serviceBus: fakeServiceBus, surface: 'remote-web' });
  assert.equal(sir.isDelegated(), true);
  let clicked = 0;
  const item1 = sir.registerStatusItem('p1', {
    id: 'st1',
    label: 'Ready',
    icon: '*',
    tooltip: 'Tip',
    badge: '1',
    priority: 10,
    onClick: () => { clicked += 1; },
  });
  item1.update({ label: 'Busy', icon: '!', tooltip: 'Tip 2', badge: null, priority: 20 });
  assert.equal(sir.listStatusItems().length, 1);
  assert.equal(sir.invokeStatusItem('p1', 'st1', {}).ok, true);
  assert.equal(clicked, 1);
  assert.equal(sir.invokeStatusItem('p1', 'missing').ok, false);

  // Switch to fallback mode and re-sync, then disposePlugin
  delegatedActive = false;
  sir.syncDelegation();
  const item2 = sir.registerStatusItem('p1', { id: 'st2', label: 'Fallback', onClick: () => {} });
  item2.update({ label: 'Fallback 2' });
  item1.dispose();
  sir.disposePlugin('p1');
  assert.equal(sir.listStatusItems().length, 0);
  assert.ok(delLog.some((x) => x[0] === 'update' && x[3] === 'Busy'));
}));

test('TC-COV90-R06: section-action-registry validation/MO/invoke, service-bus error guards, and storage-v3 quota/keys/clear/expiry', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0127', async () => {
  // 1. section-action-registry validation, existing style reuse, MO callback, invokeSectionAction, disposePlugin
  const { doc, win, body } = createRichMockDom();
  const existingStyle = doc.createElement('style');
  existingStyle.setAttribute('data-addon-host-section-action-style', '1');
  doc.head.appendChild(existingStyle);
  const moSeen = [];
  win.MutationObserver = class FakeSAMO {
    constructor(cb) { this.cb = cb; this.disconnected = false; moSeen.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  };
  let themeCb = null;
  const fakeTheme = {
    getSnapshot: () => ({ mode: 'light' }),
    createThemeHandle: () => ({
      onDidChange(cb) { themeCb = cb; return () => {}; },
    }),
  };
  const reg = createSectionActionRegistry(doc, win, {
    uiSectionTargets: {
      sec: { rootSelectors: ['body'], containerSelectors: ['[data-box="1"]'] },
    },
    themeAndI18n: fakeTheme,
  });
  const box = doc.createElement('div');
  box.setAttribute('data-box', '1');
  body.appendChild(box);
  assert.throws(() => reg.registerSectionAction('p1', null), /ERR_INVALID_SECTION_ACTION_SPEC/);
  assert.throws(() => reg.registerSectionAction('p1', { id: 'bad id!', target: 'sec', label: 'X' }), /ERR_INVALID_SECTION_ACTION_ID/);
  assert.throws(() => reg.registerSectionAction('p1', { id: 'ok1', target: 'BAD_TARGET', label: 'X' }), /ERR_INVALID_SECTION_ACTION_TARGET/);
  assert.throws(() => reg.registerSectionAction('p1', { id: 'ok1', target: 'sec', label: '  ' }), /ERR_INVALID_SECTION_ACTION_LABEL/);
  let clicked = 0;
  reg.registerSectionAction('p1', { id: 'a1', target: 'sec', label: 'Act', onClick: () => { clicked += 1; } });
  if (themeCb) themeCb();
  if (moSeen[0]) moSeen[0].cb();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(reg.invokeSectionAction('p1', 'a1', {}).ok, true);
  assert.equal(clicked, 1);
  assert.equal(reg.invokeSectionAction('p1', 'missing', {}).ok, false);
  reg.disposePlugin('p1');
  reg.dispose();

  // 2. service-bus error guards & disposePlugin
  const sb = createServiceBus({
    onServiceRegistryChange: () => { throw new Error('LISTENER_BOOM'); },
  });
  const pMetaA = {
    pluginId: 'pa',
    trustLevel: 'restricted',
    sourceSchemaVersion: 3,
    permissions: { services: { provide: [{ name: 'pa.svc', allowedCallers: ['pa'] }] } },
  };
  const pMetaB = {
    pluginId: 'pb',
    trustLevel: 'trusted',
    sourceSchemaVersion: 3,
    permissions: { services: { provide: [{ name: 'pa.svc', allowedCallers: ['*'] }] } },
  };
  assert.throws(() => sb.provide(pMetaA, 'host.statusbar', {}), /ERR_SERVICE_HOST_TRUST_FORBIDDEN/);
  assert.throws(() => sb.provide(pMetaA, 'pa.svc', null), /ERR_INVALID_SERVICE_IMPL/);
  sb.provide(pMetaA, 'pa.svc', { ping: () => 'pong' });
  assert.throws(() => sb.provide(pMetaB, 'pa.svc', { ping: () => 'x' }), /ERR_SERVICE_NAMESPACE_MISMATCH/);
  const pHostA = {
    pluginId: 'ph-a',
    trustLevel: 'trusted',
    sourceSchemaVersion: 3,
    permissions: { services: { provide: [{ name: 'host.statusbar', allowedCallers: ['*'] }] } },
  };
  const pHostB = {
    pluginId: 'ph-b',
    trustLevel: 'trusted',
    sourceSchemaVersion: 3,
    permissions: { services: { provide: [{ name: 'host.statusbar', allowedCallers: ['*'] }] } },
  };
  sb.provide(pHostA, 'host.statusbar', { registerItem: () => ({ dispose() {} }) });
  assert.throws(() => sb.provide(pHostB, 'host.statusbar', { registerItem: () => ({ dispose() {} }) }), /ERR_SERVICE_ALREADY_PROVIDED/);
  sb.disposePlugin('ph-a');
  assert.throws(() => sb.call('pa', 'unknown.svc', 'ping'));
  sb.disposePlugin('pa');
  assert.equal(sb.has('pa', 'pa.svc'), false);

  // 3. storage-v3 quota, expiry, keys(), clear(), delete(), onDidChange()
  const lsMap = new Map();
  const s3 = createStorageV3({
    localStorage: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => lsMap.set(k, String(v)),
      removeItem: (k) => lsMap.delete(k),
    },
  });
  const st = s3.createPluginStorage('p-st', { namespace: 'p-st', maxBytes: 120 });
  const events = [];
  const unsub = st.onDidChange((e) => events.push(e));
  assert.throws(() => st.onDidChange('not-fn'), /ERR_INVALID_STORAGE_LISTENER/);
  await st.set('k1', 'v1');
  await st.set('k-exp', 'old', { ttlMs: 1 });
  await new Promise((r) => setTimeout(r, 10));
  const ks = await st.keys();
  assert.deepEqual(ks, ['k1']);
  await assert.rejects(() => st.set('huge', 'x'.repeat(300)), /ERR_STORAGE_QUOTA_EXCEEDED/);
  await assert.rejects(() => st.delete('__proto__'), /ERR_INVALID_STORAGE_KEY/);
  assert.equal(await st.delete('k1'), true);
  assert.equal(await st.delete('missing'), false);
  await st.set('k2', 2);
  await st.clear();
  assert.deepEqual(await st.keys(), []);
  assert.ok(events.length >= 3);
  unsub();
  s3.disposePlugin('p-st');
}));

test('TC-COV90-R07: kernel host APIs, style-manager shadow/error paths, ignore-guard, event-bus, settings-tab, slot-manager, and toast-manager', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0128', async () => {
  // 1. kernel host APIs (selectSettingsTab, invokeHostAction, emitHostEvent, openSettingsPage, syncSectionActions, staged handle errors, pushPluginSettings errors)
  const { doc, win, body } = createRichMockDom();
  win.crypto = globalThis.crypto;
  const k = createRendererKernel(doc, win);
  // Pre-boot guards
  assert.throws(() => k.consumeStagedHandle('bad-nonce'), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
  const tokR07 = 'ht-r07-unit-test-token-01234567';
  const boot = k.boot({
    docGenId: 1,
    hostToken: tokR07,
    surface: 'desktop',
    hostBridge: {
      docGenId: 1,
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError: () => {},
      ping: async () => ({ ok: true }),
    },
  });
  assert.equal(boot.ok, true);
  assert.equal(k.clearStagedHandle(123, tokR07), false);
  const h = k.createPluginHandle(
    { pluginId: 'p-r07', apiVersion: 3, trustLevel: 'trusted', hasSettingsBridge: true },
    tokR07,
    { status: 'ok', data: { v: 1 } }
  );
  h.ui.registerCommand('act-throw', { label: 'Throw', run: () => { throw new Error('ACT_BOOM'); } });
  h.ui.registerCommand('act-async', { label: 'Async', run: async () => { throw new Error('ACT_ASYNC_BOOM'); } });
  h.ui.registerCommand('act-ok', { label: 'Ok', run: (x) => `ok:${x}` });
  h.settingsBridge.onSettingsChange(() => { throw new Error('SYNC_SET_ERR'); });
  h.settingsBridge.onSettingsChange(async () => { throw new Error('ASYNC_SET_ERR'); });

  assert.ok(k.listHostActions(tokR07).length >= 3);
  assert.equal(k.invokeHostAction('', '', [], tokR07).reason, 'ERR_ACTION_NOT_FOUND');
  assert.equal(k.invokeHostAction('p-r07', 'nope', [], tokR07).ok, false);
  assert.equal(k.invokeHostAction('p-r07', 'act-throw', [], tokR07).reason, 'ERR_ACTION_EXEC_FAILED');
  assert.equal(k.invokeHostAction('p-r07', 'act-async', [], tokR07).ok, true);
  assert.equal(k.invokeHostAction('p-r07', 'act-ok', ['hi'], tokR07).result, 'ok:hi');
  assert.equal(k.pushPluginSettings('p-r07', { status: 'ok', data: { v: 2 } }, tokR07).delivered, 2);
  assert.equal(typeof k.emitHostEvent('host:test', { a: 1 }, tokR07), 'number');
  assert.equal(k.syncSectionActions(tokR07), true);
  assert.equal(k.openSettingsPage('p-r07', 'nope', tokR07).ok, false);
  assert.equal(k.invokeStatusItem('p-r07', 'nope', {}, tokR07).ok, false);
  assert.equal(k.invokeSectionAction('p-r07', 'nope', {}, tokR07).ok, false);
  k.setHostLocale('ko', tokR07);
  assert.equal(k.getHostLocale(tokR07), 'ko');
  assert.ok(k.getSurfaceBounds(undefined, tokR07));
  assert.ok(k.getActiveSurface(tokR07));
  assert.ok(Array.isArray(k.listSurfaces(tokR07)));
  assert.ok(k.getErrors(tokR07).length >= 2);
  k.disposePlugin('p-r07', tokR07);

  // 2. style-manager shadow injection, update, remove, error paths
  const sm = createStyleManager(doc);
  const sr1 = doc.createElement('div');
  sm.registerShadowRoot('p-sm', 'slot1', sr1);
  assert.throws(() => sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'restricted' }, '', '.a{}'), /ERR_INVALID_STYLE_ID/);
  assert.throws(() => sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'restricted' }, 's1', '.a{}', { scope: 'bad' }), /ERR_INVALID_STYLE_SCOPE/);
  assert.throws(() => sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'restricted' }, 's1', '.a{}', { scope: 'global' }), /ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN/);
  assert.throws(() => sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'trusted' }, 's1', '@import "x";'));
  sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'trusted' }, 's-slot', '.a { color: red; }', { slotId: 'slot1' });
  sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'trusted' }, 's-owner', '.b { color: blue; }');
  sm.injectStyle({ pluginId: 'p-sm', trustLevel: 'trusted' }, 's-owner', '.b { color: green; }');
  assert.equal(sm.removeStyle('p-sm', 'missing'), false);
  assert.equal(sm.removeStyle('p-sm', 's-owner'), true);
  sm.disposePluginStyles('p-sm');
  sm.unregisterShadowRoot('p-sm', 'slot1', sr1);

  // 3. ignore-guard ShadowRoot .host, extraAttrs, ignoreElements, Event vs DOM node
  assert.equal(isElementInsideIgnored(null), false);
  const hostBox = doc.createElement('div');
  hostBox.setAttribute('data-custom-no-tr', '1');
  const shadowLike = { host: hostBox };
  const leaf = { parentNode: shadowLike };
  assert.equal(isNodeIgnored(leaf, ['data-custom-no-tr']), true);
  assert.equal(isNodeIgnored({ nodeType: 1 }, [], []), false);
  const ignoredBtn = doc.createElement('button');
  assert.equal(isElementInsideIgnored({ composedPath: () => [ignoredBtn] }, { ignoreElements: [ignoredBtn] }), true);
  assert.equal(isElementInsideIgnored({ target: leaf }, { extraNoTranslateAttributes: ['data-custom-no-tr'] }), true);
  assert.equal(isElementInsideIgnored({ target: null }), false);

  // 4. event-bus, settings-tab-coordinator, slot-manager, toast-manager edge branches
  const ebErrs = [];
  const eb = createEventBus({ reportPluginError: (p, m) => ebErrs.push(`${p}:${m}`) });
  assert.throws(() => eb.on('p1', '', () => {}), /ERR_INVALID_EVENT_TOPIC/);
  assert.throws(() => eb.on('p1', 't', null), /ERR_INVALID_EVENT_HANDLER/);
  assert.throws(() => eb.emit('p1', ''), /ERR_INVALID_EVENT_TOPIC/);
  eb.on('p1', 'boom', () => { throw new Error('EB_SYNC'); });
  eb.once('p1', 'boom', async () => { throw new Error('EB_ASYNC'); });
  assert.equal(eb.emit('p2', 'boom', { x: 1 }), 2);
  assert.equal(eb.emit('p2', 'empty'), 0);
  eb.disposePlugin('p1');

  const stc = createSettingsTabCoordinator();
  assert.throws(() => stc.registerSettingsTab('p1', ''), /ERR_INVALID_TAB_ID/);
  const tabReg = stc.registerSettingsTab('p1', 't-ro', { label: 'RO' });
  assert.equal(stc.selectTab('', 't-ro').reason, 'ERR_SETTINGS_TAB_NOT_FOUND');
  assert.equal(stc.selectTab('p1', 'nope').reason, 'ERR_SETTINGS_TAB_NOT_FOUND');
  assert.equal(stc.selectTab('p1', 't-ro').reason, 'ERR_SETTINGS_TAB_NOT_SELECTABLE');
  stc.registerSettingsTab('p1', 't-err', { onSelect: () => { throw new Error('STC_ERR'); } });
  assert.equal(stc.selectTab('p1', 't-err').reason, 'ERR_SETTINGS_TAB_SELECT_FAILED');
  tabReg.unregister();
  stc.disposePluginTabs('p1');

  const slotMgr = createSlotManager(doc, { uiAnchors: { miss: ['[data-not-here]'] }, extraNoTranslateAttributes: ['data-x'], styleManager: sm });
  const smMeta = { pluginId: 'p-sl', trustLevel: 'trusted', uiSlots: [{ slotId: 's1', slot: 'overlay', anchor: 'miss' }, { slotId: 's2', slot: 'overlay' }] };
  assert.throws(() => slotMgr.mountSlot(smMeta, 'undeclared'), /ERR_UNDECLARED_SLOT/);
  assert.equal(slotMgr.mountSlot(smMeta, 's1'), null);
  const mounted = slotMgr.mountSlot(smMeta, 's2', { container: body, shadow: false });
  assert.ok(mounted);
  assert.throws(() => slotMgr.unmountSlot('other-plugin', 's2'), /ERR_FORBIDDEN_CROSS_PLUGIN_UNMOUNT/);
  assert.equal(slotMgr.unmountSlot('p-sl', 'nope'), false);
  assert.equal(slotMgr.unmountSlot('p-sl', 's2'), true);

  const tm = createToastAndDialogManager(doc, win, { extraNoTranslateAttributes: ['data-nt'] });
  const t1 = tm.showToast({ pluginId: 'p-tm', displayName: 'TM' }, 'Simple toast');
  t1.dismiss();
  const t2 = tm.showToast({ pluginId: 'p-tm', displayName: 'TM' }, { message: 'Err', variant: 'error', durationMs: 10 });
  await new Promise((r) => setTimeout(r, 20));
  t2.dismiss();
  tm.disposePlugin('p-tm');
}));

test('TC-COV90-R08: settings-page-coordinator and theme-i18n edge & error isolation paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0129', async () => {
  const { doc, win } = createRichMockDom();
  const opened = [];
  const spc = createSettingsPageCoordinator({
    openTier2Modal: (meta, opts) => {
      opened.push(['tier2', meta.pluginId, opts.title]);
      return { close() { opts.onClose && opts.onClose(); } };
    },
    openTier3Modal: (meta, opts) => {
      opened.push(['tier3', meta.pluginId, opts.title]);
      return { close() { opts.onClose && opts.onClose(); } };
    },
  });
  const unsubInvalid = spc.setInlineHost(null);
  unsubInvalid();
  const unsubChg = spc.onChange(() => { throw new Error('CHG_BOOM'); });
  assert.throws(() => spc.registerSettingsPage({ pluginId: 'p1' }, {}), /ERR_INVALID_SETTINGS_PAGE_ID/);
  assert.throws(() => spc.registerSettingsPage({ pluginId: 'p1' }, { id: 'pg1' }), /ERR_SETTINGS_PAGE_REQUIRES_SCHEMA_OR_RENDER/);
  const pg2 = spc.registerSettingsPage(
    { pluginId: 'p1' },
    {
      id: 'pg-schema',
      title: 'Fallback Title',
      getTitle: () => { throw new Error('TITLE_BOOM'); },
      schema: { type: 'stack', children: [] },
      onClose: () => {},
    }
  );
  spc.openSettingsPage('p1', 'pg-schema');
  const pg3 = spc.registerSettingsPage(
    { pluginId: 'p1', trustLevel: 'trusted' },
    { id: 'pg-canvas', title: 'Canvas Page', render: () => {} }
  );
  spc.openSettingsPage('p1', 'pg-canvas');
  let inlineOpened = 0;
  const unsubInline = spc.setInlineHost({
    canMountInline: () => true,
    mountInlinePage: () => { inlineOpened += 1; return { close() {} }; },
  });
  spc.openSettingsPage('p1', 'pg-schema');
  assert.equal(inlineOpened, 1);
  unsubInline();
  pg2.dispose();
  pg3.dispose();
  unsubChg();
  spc.disposePlugin('p1');

  const ti = createThemeAndI18n(doc, win);
  const unsubLoc = ti.onLocaleDidChange(() => { throw new Error('LOC_BOOM'); });
  ti.setLocale('ko');
  assert.equal(ti.getLocale(), 'ko');
  ti.setLocale('en');
  assert.equal(ti.getLocale(), 'en');
  assert.equal(ti.t('Hello', { ko: '안녕', en: 'Hello' }), 'Hello');
  assert.equal(ti.t('Fallback'), 'Fallback');
  const th = ti.createThemeHandle();
  assert.ok(th && typeof th.onDidChange === 'function');
  unsubLoc();

  // host-bridge-port validation & all optional method wrappers (present & absent)
  assert.equal(isValidHostBridgePort(null), false);
  assert.equal(isValidHostBridgePort({}), false);
  assert.throws(() => wrapHostBridgePort(null), /ERR_INVALID_HOST_BRIDGE_PORT/);
  assert.throws(() => wrapHostBridgePort({ setPortalClaim() {} }), /ERR_HOST_BRIDGE_PORT_MISSING_METHOD/);
  const basePort = {
    docGenId: 2,
    profileId: 'test-prof',
    setPortalClaim: () => ({ ok: true }),
    saveSettings: async () => ({ ok: true }),
    reportError: () => {},
    ping: async () => ({ ok: true }),
  };
  assert.equal(isValidHostBridgePort(basePort), true);
  const wMin = wrapHostBridgePort(basePort);
  assert.equal(wMin.readConfigScope, undefined);
  const wFull = wrapHostBridgePort({
    ...basePort,
    readConfigScope: async (pid, sid) => ({ ok: true, op: 'readConfigScope', pid, sid }),
    writeConfigScope: async (pid, sid, raw) => ({ ok: true, op: 'writeConfigScope', pid, sid, raw }),
    getHostAdminState: async () => ({ ok: true, op: 'getHostAdminState', hostVersion: '3.3.4' }),
    setRemoteAddonPreference: async (pid, enabled) => ({ ok: true, op: 'setRemoteAddonPreference', pid, enabled }),
    configureRemoteBridge: async (patch) => ({ ok: true, op: 'configureRemoteBridge', patch }),
    rotateRemoteBridgeToken: async () => ({ ok: true, op: 'rotateRemoteBridgeToken', rotated: true }),
    rebuildRemoteBundle: async () => ({ ok: true, op: 'rebuildRemoteBundle', rebuilt: true }),
    getRemoteBridgeStatus: () => ({ connected: false }),
    netFetch: async (pid, url) => ({ ok: true, op: 'netFetch', pid, url }),
    secretsSet: async (pid, k, v) => ({ ok: true, op: 'secretsSet', pid, k, v }),
    secretsGet: async (pid, k) => ({ ok: true, op: 'secretsGet', pid, k, exists: true, value: 'v' }),
    secretsHas: async (pid, k) => ({ ok: true, op: 'secretsHas', pid, k, exists: true }),
    secretsDelete: async (pid, k) => ({ ok: true, op: 'secretsDelete', pid, k, deleted: true }),
    secretsList: async (pid) => ({ ok: true, op: 'secretsList', pid, keys: ['k'] }),
  });
  assert.equal(wFull.getRemoteBridgeStatus().connected, false);
  assert.deepEqual(await wFull.readConfigScope('p', 's'), { ok: true, op: 'readConfigScope', pid: 'p', sid: 's' });
  assert.deepEqual(await wFull.writeConfigScope('p', 's', '{}'), { ok: true, op: 'writeConfigScope', pid: 'p', sid: 's', raw: '{}' });
  assert.deepEqual(await wFull.getHostAdminState(), { ok: true, op: 'getHostAdminState', hostVersion: '3.3.4' });
  assert.deepEqual(await wFull.setRemoteAddonPreference('p', true), { ok: true, op: 'setRemoteAddonPreference', pid: 'p', enabled: true });
  assert.deepEqual(await wFull.configureRemoteBridge({ enabled: false }), { ok: true, op: 'configureRemoteBridge', patch: { enabled: false } });
  assert.deepEqual(await wFull.rotateRemoteBridgeToken(), { ok: true, op: 'rotateRemoteBridgeToken', rotated: true });
  assert.deepEqual(await wFull.rebuildRemoteBundle(), { ok: true, op: 'rebuildRemoteBundle', rebuilt: true });
  assert.deepEqual(await wFull.netFetch('p', 'https://a.com'), { ok: true, op: 'netFetch', pid: 'p', url: 'https://a.com' });
  assert.deepEqual(await wFull.secretsSet('p', 'k', 'v'), { ok: true, op: 'secretsSet', pid: 'p', k: 'k', v: 'v' });
  assert.deepEqual(await wFull.secretsGet('p', 'k'), { ok: true, op: 'secretsGet', pid: 'p', k: 'k', exists: true, value: 'v' });
  assert.deepEqual(await wFull.secretsHas('p', 'k'), { ok: true, op: 'secretsHas', pid: 'p', k: 'k', exists: true });
  assert.deepEqual(await wFull.secretsDelete('p', 'k'), { ok: true, op: 'secretsDelete', pid: 'p', k: 'k', deleted: true });
  assert.deepEqual(await wFull.secretsList('p'), { ok: true, op: 'secretsList', pid: 'p', keys: ['k'] });
}));
