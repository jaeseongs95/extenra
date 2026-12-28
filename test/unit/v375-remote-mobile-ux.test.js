'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createRendererKernel,
  createRegionObserver,
  isNodeInsideEditable,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  DRAWER_HOST_ID,
  SLOT_DOCK_ID,
  detectBottomComposerClearance,
  applyFallbackDockMode,
  hasMountedFallbackSlots,
  hasDelegatedWorkspaceIframe,
  bootRemoteWebHost,
  makeRemoteUiHarness,
  makeTestProfile,
} = require('./v375-remote-mobile-ux.helpers');
veridgerKind('UNIT');

test('TC-V375-RUX-01: fallback slot dock projects into closed drawer by default and hides empty dock tray until widget mounts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0187', async () => {
  const { doc, win } = makeRemoteUiHarness();
  const kernel = createRendererKernel();

  const res = await bootRemoteWebHost({
    doc,
    win,
    kernel,
    profile: makeTestProfile(),
    drawerShadowMode: 'closed',
    packedAddons: [],
  });
  assert.equal(res.ok, true);
  const ctrl = res.controller;

  try {
    const drawerHost = doc.getElementById(DRAWER_HOST_ID);
    const dockEl = doc.getElementById(SLOT_DOCK_ID);
    assert.ok(drawerHost && dockEl);
    assert.equal(dockEl.parentNode, drawerHost);
    assert.equal(dockEl.getAttribute('slot'), 'rah-slot-dock');
    assert.equal(dockEl.getAttribute('data-rah-dock-mode'), 'drawer');
    assert.equal(dockEl.style.position, 'static');
    assert.equal(hasMountedFallbackSlots(dockEl), false);

    // Drawer starts closed; dock tray is hidden while empty
    const sr = ctrl.drawerUi.shadowRoot;
    const dockTray = sr.querySelector('[data-rah-dock-tray="1"]');
    assert.ok(dockTray);
    assert.equal(dockTray.hasAttribute('hidden'), true);

    // Mount widget into status-bar fallback host via secondary peer script or directly
    const statusSlot = doc.querySelector('[data-remote-addon-host-slot-host="status-bar"]');
    assert.ok(statusSlot);
    const badge = doc.createElement('div');
    badge.textContent = 'Statusbar Offline';
    statusSlot.appendChild(badge);
    assert.equal(hasMountedFallbackSlots(dockEl), true);

    // Opening drawer reveals the dock tray cleanly
    ctrl.drawerUi.setOpen(true);
    assert.equal(dockTray.hasAttribute('hidden'), false);
    assert.equal(sr.querySelector('.rah-shell').getAttribute('data-open'), 'true');
    assert.equal(sr.querySelector('[data-rah-backdrop="1"]').hasAttribute('hidden'), false);

    // Peer signal sync also refreshes dock tray visibility
    statusSlot.removeChild(badge);
    drawerHost.dispatchEvent({ type: 'extenra:peer-drawer-sync' });
    assert.equal(dockTray.hasAttribute('hidden'), true);
  } finally {
    ctrl.dispose();
  }
}));

test('TC-V375-RUX-02: pin-to-bottom toggle moves dock between drawer and bottom above composer, lifts pill cleanly, persists preference, and defaults safely without drawer', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0188', async () => {
  const harness = makeRemoteUiHarness();
  const { doc, win, storageMap } = harness;
  const kernel1 = createRendererKernel(doc, win);
  const profile = makeTestProfile();

  const res1 = await bootRemoteWebHost({
    doc,
    win,
    kernel: kernel1,
    profile,
    drawerShadowMode: 'open',
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'slot-widget',
          displayName: 'Slot Widget',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: { dom: { anchors: ['status-bar'] } },
          uiSlots: [{ slot: 'status-bar', slotId: 'slot-widget.root', anchor: 'status-bar' }],
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (ctx) => {
              const el = ctx.dom.mountSlot('slot-widget.root');
              if (el) el.textContent = 'Pinned Status';
            };
          });
        },
      },
    ],
  });
  assert.equal(res1.ok, true);
  const ctrl1 = res1.controller;
  assert.equal(ctrl1.getAddonStates()[0].status, 'active');

  const sr1 = ctrl1.drawerUi.shadowRoot;
  const shell1 = sr1.querySelector('.rah-shell');
  ctrl1.drawerUi.setOpen(true);
  sr1.querySelector('[data-rah-lang="en"]').click();
  const pinBtn = sr1.querySelector('[data-rah-dock-pin-toggle="1"]');
  assert.ok(pinBtn);
  assert.equal(pinBtn.textContent, 'Pin to Bottom');

  // Untrusted click ignored
  pinBtn.click({ isTrusted: false });
  assert.equal(doc.getElementById(SLOT_DOCK_ID).getAttribute('data-rah-dock-mode'), 'drawer');

  // Trusted click pins dock to bottom above composer on document.body and lifts pill above dock
  const dockEl = doc.getElementById(SLOT_DOCK_ID);
  dockEl.setMockRect({ left: 12, top: 650, right: 378, bottom: 714, height: 64 });
  pinBtn.click();
  assert.equal(dockEl.parentNode, doc.body);
  assert.equal(dockEl.getAttribute('data-rah-dock-mode'), 'pinned');
  assert.equal(dockEl.hasAttribute('slot'), false);
  assert.equal(dockEl.style.position, 'fixed');
  assert.equal(dockEl.style.top, 'auto');
  assert.equal(dockEl.style.bottom, '128px');
  assert.equal(pinBtn.textContent, 'Dock in Drawer');
  assert.equal(storageMap.get('test-remote-ux:v1:dock-mode'), 'pinned');

  ctrl1.drawerUi.setOpen(false);
  assert.equal(shell1.style['--rah-pill-bottom'], '200px');

  // Resize while pinned with taller composer updates pinned dock bottom & lifted pill dynamically
  const compEl = doc.createElement('div');
  compEl.setAttribute('data-testid', 'composer-box');
  compEl.setMockRect({ left: 8, top: 690, right: 382, bottom: 844, height: 154 });
  doc.body.appendChild(compEl);
  win.dispatchEvent({ type: 'resize' });
  assert.equal(dockEl.style.bottom, '168px');
  assert.equal(shell1.style['--rah-pill-bottom'], '240px');
  doc.body.removeChild(compEl);

  // Re-boot restores persisted pinned mode automatically
  ctrl1.dispose();
  const kernel2 = createRendererKernel(doc, win);
  const res2 = await bootRemoteWebHost({
    doc,
    win,
    kernel: kernel2,
    profile,
    drawerShadowMode: 'open',
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'slot-widget',
          displayName: 'Slot Widget',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          permissions: { dom: { anchors: ['status-bar'] } },
          uiSlots: [{ slot: 'status-bar', slotId: 'slot-widget.root', anchor: 'status-bar' }],
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (ctx) => {
              const el = ctx.dom.mountSlot('slot-widget.root');
              if (el) el.textContent = 'Pinned Status';
            };
          });
        },
      },
    ],
  });
  assert.equal(res2.ok, true);
  const ctrl2 = res2.controller;
  try {
    const dock2 = doc.getElementById(SLOT_DOCK_ID);
    const sr2 = ctrl2.drawerUi.shadowRoot;
    const shell2 = sr2.querySelector('.rah-shell');
    assert.equal(dock2.getAttribute('data-rah-dock-mode'), 'pinned');
    assert.equal(dock2.parentNode, doc.body);
    assert.equal(dock2.style.top, 'auto');
    assert.equal(dock2.style.bottom, '128px');

    // Toggle back to drawer mode lowers pill bottom back to base clearance (128px)
    ctrl2.drawerUi.setOpen(true);
    sr2.querySelector('[data-rah-dock-pin-toggle="1"]').click();
    assert.equal(dock2.getAttribute('data-rah-dock-mode'), 'drawer');
    assert.equal(dock2.parentNode, doc.getElementById(DRAWER_HOST_ID));
    ctrl2.drawerUi.setOpen(false);
    assert.equal(shell2.style['--rah-pill-bottom'], '128px');
  } finally {
    ctrl2.dispose();
  }

  // mountDrawer: false defaults dock to bottom-safe pinned mode above composer
  const kernel3 = createRendererKernel(doc, win);
  const res3 = await bootRemoteWebHost({
    doc,
    win,
    kernel: kernel3,
    profile,
    mountDrawer: false,
    packedAddons: [],
  });
  assert.equal(res3.ok, true);
  try {
    const dock3 = doc.getElementById(SLOT_DOCK_ID);
    assert.equal(dock3.getAttribute('data-rah-dock-mode'), 'pinned');
    assert.equal(dock3.style.top, 'auto');
    assert.ok(String(dock3.style.bottom).startsWith('max(124px'));
  } finally {
    res3.controller.dispose();
  }

  // Defensive helper edge checks
  assert.equal(applyFallbackDockMode(null, 'drawer'), 'drawer');
  assert.equal(hasMountedFallbackSlots(null), false);
}));

test('TC-V375-RUX-03: detectBottomComposerClearance lifts pill above composer on mobile and wide right-edge desktop while respecting clear desktop corners', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0189', () => {
  // 1. Mobile 390x844 with no composer found -> 128px safe default
  const m1 = makeRemoteUiHarness({ innerWidth: 390, innerHeight: 844 });
  assert.equal(detectBottomComposerClearance(m1.doc, m1.win, ['[invalid', '[data-testid="composer-box"]']), 128);

  // 2. Mobile 390x844 with bottom composer wrapper inside taller viewport container (parent height > 220 stops walk)
  const outerPane = m1.doc.createElement('div');
  outerPane.setMockRect({ left: 0, top: 0, right: 390, bottom: 844, height: 844 });
  const wrapper = m1.doc.createElement('div');
  wrapper.setMockRect({ left: 8, top: 740, right: 382, bottom: 844, height: 104 });
  const textarea = m1.doc.createElement('textarea');
  textarea.setMockRect({ left: 20, top: 752, right: 320, bottom: 830, height: 78 });
  wrapper.appendChild(textarea);
  outerPane.appendChild(wrapper);
  m1.doc.body.appendChild(outerPane);
  assert.equal(detectBottomComposerClearance(m1.doc, m1.win, []), 118);

  // 3. Throwing or non-finite getBoundingClientRect degrades cleanly
  const nanEl = m1.doc.createElement('div');
  nanEl.setAttribute('contenteditable', 'true');
  nanEl.setMockRect({ left: 0, top: Number.NaN, bottom: 844, height: 80 });
  m1.doc.body.appendChild(nanEl);
  const badEl = m1.doc.createElement('div');
  badEl.setAttribute('role', 'textbox');
  badEl.setMockRect(() => {
    throw new Error('RECT_FAIL');
  });
  m1.doc.body.appendChild(badEl);
  assert.equal(detectBottomComposerClearance(m1.doc, m1.win, []), 118);

  // 4. Desktop 1440x900 with centered composer ending well left of bottom-right pill -> 20px
  const d1 = makeRemoteUiHarness({ innerWidth: 1440, innerHeight: 900 });
  const dWrap = d1.doc.createElement('div');
  dWrap.setAttribute('data-testid', 'composer-box');
  dWrap.setMockRect({ left: 360, top: 800, right: 1080, bottom: 890, height: 90 });
  d1.doc.body.appendChild(dWrap);
  assert.equal(detectBottomComposerClearance(d1.doc, d1.win, ['[data-testid="composer-box"]']), 20);

  // 5. Desktop 1440x900 with full-width composer reaching right edge -> lifts above composer
  dWrap.setMockRect({ left: 260, top: 800, right: 1420, bottom: 890, height: 90 });
  assert.equal(detectBottomComposerClearance(d1.doc, d1.win, ['[data-testid="composer-box"]']), 114);

  // 6. Null/missing document returns viewport default
  assert.equal(detectBottomComposerClearance(null, d1.win), 20);

  // 7. contenteditable="" and contenteditable="plaintext-only" variants detected
  const m2 = makeRemoteUiHarness({ innerWidth: 390, innerHeight: 844 });
  const ceEmpty = m2.doc.createElement('div');
  ceEmpty.setAttribute('contenteditable', '');
  ceEmpty.setMockRect({ left: 8, top: 730, right: 382, bottom: 836, height: 106 });
  m2.doc.body.appendChild(ceEmpty);
  assert.equal(detectBottomComposerClearance(m2.doc, m2.win, []), 128);

  const m3 = makeRemoteUiHarness({ innerWidth: 390, innerHeight: 844 });
  const cePlain = m3.doc.createElement('div');
  cePlain.setAttribute('contenteditable', 'plaintext-only');
  cePlain.setMockRect({ left: 8, top: 710, right: 382, bottom: 836, height: 126 });
  m3.doc.body.appendChild(cePlain);
  assert.equal(detectBottomComposerClearance(m3.doc, m3.win, []), 148);
}));

test('TC-V375-RUX-04: pointer drag repositions pill vertically, backdrop dismisses drawer, locale toggles KO labels, and resize updates clearance', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0190', async () => {
  const { doc, win, storageMap } = makeRemoteUiHarness({
    innerWidth: 390,
    innerHeight: 844,
    throwPointerCapture: true,
  });

  // Add a mobile composer so initial clearance is computed from DOM
  const composerWrap = doc.createElement('div');
  composerWrap.setAttribute('data-testid', 'composer-box');
  composerWrap.setMockRect({ left: 8, top: 740, right: 382, bottom: 844, height: 104 });
  doc.body.appendChild(composerWrap);

  const kernel = createRendererKernel();
  const res = await bootRemoteWebHost({
    doc,
    win,
    kernel,
    profile: makeTestProfile(),
    drawerShadowMode: 'open',
    packedAddons: [],
  });
  assert.equal(res.ok, true);
  const ctrl = res.controller;

  try {
    const sr = ctrl.drawerUi.shadowRoot;
    const shell = sr.querySelector('.rah-shell');
    const pill = sr.querySelector('.rah-pill');
    const backdrop = sr.querySelector('[data-rah-backdrop="1"]');
    assert.equal(shell.style['--rah-pill-bottom'], '118px');

    // Resize updates automatic clearance while no custom drag offset exists
    composerWrap.setMockRect({ left: 8, top: 700, right: 382, bottom: 844, height: 144 });
    win.dispatchEvent({ type: 'resize' });
    assert.equal(shell.style['--rah-pill-bottom'], '158px');

    // Short pointer tap (<= 8px) opens drawer on click
    pill.dispatchEvent({ type: 'pointerdown', isTrusted: true, clientY: 650, pointerId: 1 });
    win.dispatchEvent({ type: 'pointermove', isTrusted: true, clientY: 646 });
    win.dispatchEvent({ type: 'pointerup', isTrusted: true, clientY: 646 });
    pill.click();
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);
    assert.equal(backdrop.hasAttribute('hidden'), false);

    // Locale switch toggles Close + Dock Tray copy to Korean while keeping Host Bridge tab recognizable
    const koBtn = sr.querySelector('[data-rah-lang="ko"]');
    assert.ok(koBtn);
    koBtn.click();
    assert.equal(sr.querySelector('[data-rah-dock-pin-toggle="1"]').textContent, '하단 고정');
    const closeBtnKo = sr.querySelector('[data-rah-close="1"]');
    assert.ok(closeBtnKo);
    assert.equal(closeBtnKo.textContent, '닫기');
    assert.equal(closeBtnKo.getAttribute('aria-label'), '원격 애드온 호스트 패널 닫기');

    // Escape during IME composition must NOT close drawer
    win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, isTrusted: true });
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);
    win.dispatchEvent({ type: 'keydown', key: 'Escape', keyCode: 229, isTrusted: true });
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);

    // Tapping backdrop closes drawer and restores focus to pill
    backdrop.click({ isTrusted: false }); // untrusted ignored
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), false);
    backdrop.click();
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);
    assert.equal(backdrop.hasAttribute('hidden'), true);
    assert.equal(pill.focusedCount >= 1, true);

    // Dragging > 8px updates --rah-pill-bottom, persists, and suppresses trailing click
    pill.dispatchEvent({ type: 'pointerdown', isTrusted: true, clientY: 650, pointerId: 2 });
    win.dispatchEvent({ type: 'pointermove', isTrusted: true, clientY: 550 }); // +100px higher
    win.dispatchEvent({ type: 'pointerup', isTrusted: true, clientY: 550 });
    pill.click(); // suppressed after drag
    assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);
    assert.equal(shell.style['--rah-pill-bottom'], '258px');
    assert.equal(storageMap.get('test-remote-ux:v1:pill-bottom'), '258');

    // pointercancel reverts active drag
    pill.dispatchEvent({ type: 'pointerdown', isTrusted: true, clientY: 500, pointerId: 3 });
    win.dispatchEvent({ type: 'pointermove', isTrusted: true, clientY: 420 });
    win.dispatchEvent({ type: 'pointercancel', isTrusted: true });
    assert.equal(shell.style['--rah-pill-bottom'], '258px');

    // Clamps extreme upward drag to vh - 120
    pill.dispatchEvent({ type: 'pointerdown', isTrusted: false, clientY: 500, pointerId: 9 }); // untrusted ignored
    pill.dispatchEvent({ type: 'pointerdown', isTrusted: true, clientY: 700, pointerId: 4 });
    win.dispatchEvent({ type: 'pointermove', isTrusted: false, clientY: 100 }); // untrusted ignored
    win.dispatchEvent({ type: 'pointermove', isTrusted: true, clientY: -200 });
    win.dispatchEvent({ type: 'pointerup', isTrusted: false, clientY: -200 }); // untrusted ignored
    win.dispatchEvent({ type: 'pointerup', isTrusted: true, clientY: -200 });
    assert.equal(shell.style['--rah-pill-bottom'], '724px');

    // Throwing localStorage degrades gracefully on boot
    const ctrl2Harness = makeRemoteUiHarness({ throwStorage: true });
    const resThrow = await bootRemoteWebHost({
      doc: ctrl2Harness.doc,
      win: ctrl2Harness.win,
      kernel: createRendererKernel(),
      profile: makeTestProfile(),
      packedAddons: [],
    });
    assert.equal(resThrow.ok, true);
    resThrow.controller.dispose();
  } finally {
    ctrl.dispose();
  }

  // Reboot on original harness restores persisted custom pill bottom and preserves it across close/resize
  const resRestored = await bootRemoteWebHost({
    doc,
    win,
    kernel: createRendererKernel(),
    profile: makeTestProfile(),
    drawerShadowMode: 'open',
    packedAddons: [],
  });
  assert.equal(resRestored.ok, true);
  try {
    const shellRestored = resRestored.controller.drawerUi.shadowRoot.querySelector('.rah-shell');
    assert.equal(shellRestored.style['--rah-pill-bottom'], '724px');
    resRestored.controller.drawerUi.setOpen(true);
    resRestored.controller.drawerUi.setOpen(false);
    win.dispatchEvent({ type: 'resize' });
    assert.equal(shellRestored.style['--rah-pill-bottom'], '724px');
  } finally {
    resRestored.controller.dispose();
  }
}));

test('TC-V375-IME-01: observeMutations filters editable subtrees and defers callbacks cleanly across Korean IME composition', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0191', async () => {
  const { doc, win } = makeRemoteUiHarness();

  const ta = doc.createElement('textarea');
  const taText = doc.createTextNode('한글');
  taText.parentNode = ta;

  const input = doc.createElement('input');
  const ceTrue = doc.createElement('div');
  ceTrue.setAttribute('contenteditable', 'true');
  const ceChild = doc.createElement('p');
  const ceText = doc.createTextNode('가');
  ceChild.appendChild(ceText);
  ceText.parentNode = ceChild;
  ceTrue.appendChild(ceChild);

  const ceEmpty = doc.createElement('div');
  ceEmpty.setAttribute('contenteditable', '');
  const cePlain = doc.createElement('div');
  cePlain.setAttribute('contenteditable', 'plaintext-only');
  const ceIsProp = { nodeType: 1, tagName: 'DIV', isContentEditable: true, parentNode: null };
  const ceFalse = doc.createElement('div');
  ceFalse.setAttribute('contenteditable', 'false');
  const plainDiv = doc.createElement('div');

  doc.body.appendChild(ta);
  doc.body.appendChild(input);
  doc.body.appendChild(ceTrue);
  doc.body.appendChild(ceEmpty);
  doc.body.appendChild(cePlain);
  doc.body.appendChild(ceFalse);
  doc.body.appendChild(plainDiv);

  assert.equal(isNodeInsideEditable(ta), true);
  assert.equal(isNodeInsideEditable(taText), true);
  assert.equal(isNodeInsideEditable(input), true);
  assert.equal(isNodeInsideEditable(ceTrue), true);
  assert.equal(isNodeInsideEditable(ceText), true);
  assert.equal(isNodeInsideEditable(ceEmpty), true);
  assert.equal(isNodeInsideEditable(cePlain), true);
  assert.equal(isNodeInsideEditable(ceIsProp), true);
  assert.equal(isNodeInsideEditable(ceFalse), false);
  assert.equal(isNodeInsideEditable(plainDiv), false);
  assert.equal(isNodeInsideEditable(null), false);

  const observers = [];
  win.MutationObserver = class MockImeObserver {
    constructor(cb) {
      this._cb = cb;
      observers.push(this);
    }
    observe() {}
    takeRecords() {
      return [];
    }
    disconnect() {
      this.disconnected = true;
    }
    emit(records) {
      this._cb(records);
    }
  };

  const ro = createRegionObserver(doc, win);
  const batches = [];
  const handle = ro.observeMutations('ime-plugin', doc.body, (recs) => batches.push(recs), {
    debounceMs: 0,
  });
  const mo = observers[0];
  assert.ok(mo);

  // Editable targets filtered out; non-editable target delivered immediately
  mo.emit([
    { target: taText },
    { target: input },
    { target: ceText },
    { target: ceEmpty },
    { target: cePlain },
    { target: ceIsProp },
    { target: ceFalse },
    { target: plainDiv },
  ]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 2);

  // Composition buffers non-editable mutations until compositionend
  doc.dispatchEvent({ type: 'compositionstart' });
  mo.emit([{ target: plainDiv }]);
  assert.equal(batches.length, 1);
  doc.dispatchEvent({ type: 'compositionend' });
  assert.equal(batches.length, 2);

  // Blur clears composition state and flushes buffered mutations safely
  doc.dispatchEvent({ type: 'compositionstart' });
  mo.emit([{ target: ceFalse }]);
  assert.equal(batches.length, 2);
  doc.dispatchEvent({ type: 'blur' });
  assert.equal(batches.length, 3);

  // Extra compositionend when not composing is a no-op
  doc.dispatchEvent({ type: 'compositionend' });
  assert.equal(batches.length, 3);

  // Disconnect detaches document listeners so late compositionend never fires callback
  doc.dispatchEvent({ type: 'compositionstart' });
  mo.emit([{ target: plainDiv }]);
  handle.disconnect();
  doc.dispatchEvent({ type: 'compositionend' });
  assert.equal(batches.length, 3);

  // Explicit opt-out: ignoreEditable: false + deferDuringComposition: false
  const rawBatches = [];
  const rawHandle = ro.observeMutations('raw-plugin', doc.body, (recs) => rawBatches.push(recs), {
    debounceMs: 0,
    ignoreHostOwned: false,
    ignoreEditable: false,
    deferDuringComposition: false,
  });
  const moRaw = observers[1];
  doc.dispatchEvent({ type: 'compositionstart' });
  moRaw.emit([{ target: taText }]);
  assert.equal(rawBatches.length, 1);
  assert.equal(rawBatches[0].length, 1);
  doc.dispatchEvent({ type: 'compositionend' });
  rawHandle.disconnect();
}));

test('TC-V380-IFRAME-01: hasDelegatedWorkspaceIframe suppresses outer duplicate shell at boot and dynamically via MutationObserver', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0192', async () => {
  const { doc, win } = makeRemoteUiHarness({ href: 'https://antigravity.google.com/r/session-1' });
  const profile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);

  assert.equal(hasDelegatedWorkspaceIframe(null, profile.delegatedIframeSelectors), false);
  assert.equal(hasDelegatedWorkspaceIframe(doc, []), false);
  assert.equal(hasDelegatedWorkspaceIframe(doc, ['   ', '[invalid']), false);

  // 1. Delegated iframe present at boot -> early no-op delegation return
  const preIframe = doc.createElement('iframe');
  preIframe.setAttribute('src', 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true');
  doc.body.appendChild(preIframe);
  assert.equal(hasDelegatedWorkspaceIframe(doc, profile.delegatedIframeSelectors), true);

  const preBoot = await bootRemoteWebHost({
    win,
    doc,
    kernel: createRendererKernel(),
    profile,
    packedAddons: [],
  });
  assert.equal(preBoot.ok, true);
  assert.equal(preBoot.delegatedToIframe, true);
  assert.equal(preBoot.controller, null);
  assert.equal(doc.getElementById(DRAWER_HOST_ID), null);

  // 2. Dynamic iframe mount after boot -> hides outer drawer + dock and closes open drawer
  doc.body.removeChild(preIframe);
  let mutCb = null;
  let disconnectedCount = 0;
  win.MutationObserver = class MockChromeObserver {
    constructor(cb) {
      mutCb = cb;
    }
    observe() {}
    disconnect() {
      disconnectedCount += 1;
    }
  };

  const outerBoot = await bootRemoteWebHost({
    win,
    doc,
    kernel: createRendererKernel(),
    profile,
    packedAddons: [],
  });
  assert.equal(outerBoot.ok, true);
  assert.ok(mutCb, 'MutationObserver registered for chrome/delegation sync');
  const hostEl = doc.getElementById(DRAWER_HOST_ID);
  const dockEl = doc.getElementById(SLOT_DOCK_ID);
  assert.ok(hostEl && dockEl);

  // Open drawer, trigger own-chrome mutation (ignored) vs body mutation with newly mounted iframe
  outerBoot.controller.drawerUi.setOpen(true);
  mutCb([{ target: hostEl }]);
  doc.body.appendChild(preIframe);
  mutCb([{ target: doc.body }]);

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(hostEl.hidden, true);
  assert.equal(hostEl.style.display, 'none');
  assert.equal(dockEl.hidden, true);
  const outerShell = outerBoot.controller.drawerUi.shadowRoot.querySelector('.rah-shell');
  assert.equal(outerShell.getAttribute('data-open'), 'false');

  // Trigger another mutation right before dispose() so pending domSyncTimer clearTimeout is covered
  mutCb([{ target: doc.body }]);
  outerBoot.controller.dispose();
  assert.equal(disconnectedCount, 1);
}));

test('TC-V380-SETTINGS-01: native Settings host hides floating pill, injects Settings sidebar Addon Manager nav item, restores focus, and toggles visibility pref', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0193', async () => {
  const { doc, win } = makeRemoteUiHarness({ href: 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true' });
  const baseProfile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);

  // Native settings button signals Settings chrome exists -> floating pill defaults hidden
  const nativeSettingsBtn = doc.createElement('button');
  nativeSettingsBtn.setAttribute('data-testid', 'settings-button');
  doc.body.appendChild(nativeSettingsBtn);

  let mutCb = null;
  win.MutationObserver = class MockSettingsObserver {
    constructor(cb) {
      mutCb = cb;
    }
    observe() {}
    disconnect() {}
  };

  const boot = await bootRemoteWebHost({
    win,
    doc,
    kernel: createRendererKernel(),
    profile: { ...baseProfile, locale: 'ko' },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'demo-addon',
          displayName: 'Demo Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = () => {};
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  boot.controller.setHostLocale('ko');

  const shadowRoot = boot.controller.drawerUi.shadowRoot;
  const pillBtn = shadowRoot.querySelector('.rah-pill');
  const pillToggleBtn = shadowRoot.querySelector('[data-rah-pill-vis-toggle="1"]');
  assert.ok(pillBtn && pillToggleBtn);
  assert.equal(pillBtn.hasAttribute('hidden'), true, 'Floating pill hides when Settings host is detected');
  assert.equal(pillToggleBtn.textContent, '플로팅 버튼 표시');

  // Inject Settings modal & sidebar after boot
  const dialog = doc.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.className = 'settings-modal-container';
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'settings-sidebar');
  const navList = doc.createElement('div');
  const wrap1 = doc.createElement('div');
  wrap1.className = 'relative mx-2';
  const nav1 = doc.createElement('button');
  nav1.setAttribute('data-testid', 'settings-nav-item-general');
  nav1.className = 'w-full rounded-lg px-2';
  wrap1.appendChild(nav1);
  const wrap2 = doc.createElement('div');
  wrap2.className = 'relative mx-2';
  const nav2 = doc.createElement('button');
  nav2.setAttribute('data-testid', 'settings-nav-item-appearance');
  nav2.className = 'w-full rounded-lg px-2 text-muted';
  wrap2.appendChild(nav2);
  navList.appendChild(wrap1);
  navList.appendChild(wrap2);
  sidebar.appendChild(navList);
  dialog.appendChild(sidebar);
  doc.body.appendChild(dialog);

  mutCb([{ target: doc.body }]);
  await new Promise((r) => setTimeout(r, 120));

  const injectedBtn = sidebar.querySelector('[data-rah-settings-nav="1"]');
  const injectedLabel = sidebar.querySelector('[data-rah-settings-nav-label="1"]');
  const injectedBadge = sidebar.querySelector('[data-rah-settings-nav-badge="1"]');
  assert.ok(injectedBtn, 'Settings sidebar Addon Manager nav button must be injected');
  assert.equal(injectedBtn.className, 'w-full rounded-lg px-2 text-muted');
  assert.equal(injectedLabel.textContent, '애드온 관리');
  assert.equal(injectedBadge.textContent, '1/1');

  const shell = shadowRoot.querySelector('.rah-shell');
  // Untrusted click is ignored; trusted click opens drawer; Escape returns focus to injectedBtn
  injectedBtn.click({ isTrusted: false });
  assert.equal(shell.getAttribute('data-open'), 'false');
  injectedBtn.click({ isTrusted: true });
  assert.equal(shell.getAttribute('data-open'), 'true');
  win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(shell.getAttribute('data-open'), 'false');
  assert.equal(injectedBtn.focusedCount, 1);

  // User enables floating pill manually; Escape still restores focus to prior opener (injectedBtn),
  // and falls back to visible pillBtn when opened without a prior activeElement
  pillToggleBtn.click({ isTrusted: true });
  assert.equal(pillBtn.hasAttribute('hidden'), false);
  assert.equal(pillToggleBtn.textContent, '플로팅 버튼 숨김');
  boot.controller.drawerUi.setOpen(true);
  win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(injectedBtn.focusedCount, 2);
  doc.activeElement = doc.body;
  const prevPillFocusCount = pillBtn.focusedCount;
  boot.controller.drawerUi.setOpen(true);
  win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.focusedCount, prevPillFocusCount + 1, 'Escape must fall back to visible pillBtn when prior activeElement is document.body');

  // Hidden/disabled prior trigger must also fall back to visible pillBtn
  const tempHiddenTrigger = doc.createElement('button');
  doc.body.appendChild(tempHiddenTrigger);
  doc.activeElement = tempHiddenTrigger;
  boot.controller.drawerUi.setOpen(true);
  tempHiddenTrigger.setAttribute('hidden', 'true');
  tempHiddenTrigger.hidden = true;
  win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.focusedCount, prevPillFocusCount + 2, 'Escape must skip hidden prior opener and fall back to visible pillBtn');
  assert.equal(tempHiddenTrigger.focusedCount || 0, 0);
  doc.body.removeChild(tempHiddenTrigger);

  // Switch back to hidden
  pillToggleBtn.click({ isTrusted: true });
  assert.equal(pillBtn.hasAttribute('hidden'), true);

  boot.controller.dispose();
  assert.equal(sidebar.querySelector('[data-rah-settings-nav="1"]'), null, 'dispose() must remove injected Settings nav entry');

  // Second harness: Settings sidebar without template buttons uses inline fallback styling + existing node reuse + English copy
  const h2 = makeRemoteUiHarness({ href: 'https://antigravity.google.com/remote' });
  const sidebarOnly = h2.doc.createElement('div');
  sidebarOnly.setAttribute('data-testid', 'settings-sidebar');
  h2.doc.body.appendChild(sidebarOnly);
  const b2 = await bootRemoteWebHost({
    win: h2.win,
    doc: h2.doc,
    kernel: createRendererKernel(),
    profile: { ...baseProfile, locale: 'en' },
    packedAddons: [],
  });
  try {
    const btnFallback = sidebarOnly.querySelector('[data-rah-settings-nav="1"]');
    assert.ok(btnFallback);
    assert.equal(btnFallback.style.cursor, 'pointer');
    b2.controller.setHostLocale('en');
    assert.equal(sidebarOnly.querySelector('[data-rah-settings-nav-label="1"]').textContent, 'Addon Manager');
    b2.controller.drawerUi.render();
    assert.equal(sidebarOnly.querySelectorAll('[data-rah-settings-nav="1"]').length, 1);
  } finally {
    b2.controller.dispose();
  }
}));

test('TC-V380-MOBILE-POLISH-02: mobile Settings nav fallback branches (append tail, children svg scan, pre-existing nav reuse, selector guard)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0194', async () => {
  const { doc, win } = makeRemoteUiHarness({ href: 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true' });
  const profile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);

  const tailSheet = doc.createElement('div');
  const onlyBtn = doc.createElement('button');
  onlyBtn.setAttribute('data-testid', 'settings-nav-item-General');
  const svgIcon = doc.createElement('svg');
  svgIcon.setAttribute('data-fallback-svg', '1');
  svgIcon.setAttribute('viewBox', '0 0 16 16');
  onlyBtn.appendChild(svgIcon);
  onlyBtn.querySelector = null;
  tailSheet.appendChild(onlyBtn);
  doc.body.appendChild(tailSheet);

  const b1 = await bootRemoteWebHost({
    win,
    doc,
    kernel: createRendererKernel(),
    profile,
    packedAddons: [],
  });
  try {
    const inserted = tailSheet.querySelector('[data-rah-settings-nav="1"]');
    assert.ok(inserted, 'Direct sibling template at tail (no nextSibling) appends via appendChild');
    assert.equal(tailSheet.children[1], inserted);
    assert.equal(inserted.querySelector('[data-fallback-svg="1"]'), null, 'cloneSafeSvgIcon must strip non-allowlisted attributes');
    const clonedSvg = inserted.querySelector('[viewBox="0 0 16 16"]');
    assert.ok(clonedSvg, 'Falls back to children scan and preserves allowlisted SVG attributes');
    assert.equal(clonedSvg.getAttribute('aria-hidden'), 'true');
  } finally {
    b1.controller.dispose();
  }

  // Case B: pre-existing nav button reuse path & selector catch path
  const h2 = makeRemoteUiHarness({ href: 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true' });
  const preList = h2.doc.createElement('div');
  const preBtn = h2.doc.createElement('button');
  preBtn.setAttribute('data-testid', 'settings-nav-item-General');
  preList.appendChild(preBtn);
  const existing = h2.doc.createElement('button');
  existing.setAttribute('data-rah-settings-nav', '1');
  const existingLabel = h2.doc.createElement('span');
  existingLabel.setAttribute('data-rah-settings-nav-label', '1');
  const existingBadge = h2.doc.createElement('span');
  existingBadge.setAttribute('data-rah-settings-nav-badge', '1');
  existing.appendChild(existingLabel);
  existing.appendChild(existingBadge);
  preList.appendChild(existing);
  h2.doc.body.appendChild(preList);

  const b2 = await bootRemoteWebHost({
    win: h2.win,
    doc: h2.doc,
    kernel: createRendererKernel(),
    profile: {
      ...profile,
      locale: 'ko',
      settingsUi: {
        ...profile.settingsUi,
        excludeNavItemSelector: '',
      },
    },
    packedAddons: [],
  });
  try {
    b2.controller.setHostLocale('ko');
    assert.equal(existingLabel.textContent, '애드온 관리');
    assert.equal(existingBadge.textContent, '0/0');
  } finally {
    b2.controller.dispose();
  }

  // Case C: querySelectorAll throws on navItemSelector in queryFilteredNavItems
  const h3 = makeRemoteUiHarness({ href: 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true' });
  const throwSidebar = h3.doc.createElement('div');
  throwSidebar.setAttribute('data-testid', 'settings-sidebar');
  const origThrowQsa = throwSidebar.querySelectorAll.bind(throwSidebar);
  throwSidebar.querySelectorAll = (sel) => {
    if (sel === profile.settingsUi.navItemSelector) throw new Error('QSA_THROW');
    return origThrowQsa(sel);
  };
  h3.doc.body.appendChild(throwSidebar);
  const b3 = await bootRemoteWebHost({
    win: h3.win,
    doc: h3.doc,
    kernel: createRendererKernel(),
    profile,
    packedAddons: [],
  });
  try {
    assert.ok(
      throwSidebar.querySelector('[data-rah-settings-nav="1"]'),
      'Falls back to plain nav button when queryFilteredNavItems catches selector error'
    );
  } finally {
    b3.controller.dispose();
  }
}));
