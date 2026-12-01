'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const {
  DRAWER_HOST_ID,
  SLOT_DOCK_ID,
  detectBottomComposerClearance,
  applyFallbackDockMode,
  hasMountedFallbackSlots,
  bootRemoteWebHost,
} = require('../../src/adapters/remote-web/remote-bootstrap');

function makeRemoteUiHarness({
  href = 'https://remote.example.test/app',
  innerWidth = 390,
  innerHeight = 844,
  throwStorage = false,
  throwPointerCapture = false,
} = {}) {
  const storageMap = new Map();
  const winListeners = new Map();

  function makeEl(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    const style = {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
    };
    let textContentValue = '';
    let shadowRoot = null;
    let mockRect = null;

    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      nodeName: String(tagName || 'div').toUpperCase(),
      nodeType: 1,
      parentNode: null,
      childNodes,
      style,
      className: '',
      value: '',
      disabled: false,
      focusedCount: 0,
      isConnected: true,
      get parentElement() {
        return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null;
      },
      get children() {
        return childNodes.filter((c) => c && c.nodeType === 1);
      },
      get firstChild() {
        return childNodes[0] || null;
      },
      get shadowRoot() {
        return shadowRoot;
      },
      get textContent() {
        if (childNodes.length === 0) return textContentValue;
        return textContentValue + childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        textContentValue = String(v == null ? '' : v);
        childNodes.length = 0;
      },
      setMockRect(r) {
        mockRect = r;
      },
      getBoundingClientRect() {
        if (typeof mockRect === 'function') return mockRect();
        return mockRect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        childNodes.push(child);
        return child;
      },
      insertBefore(child, refNode) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = refNode ? childNodes.indexOf(refNode) : -1;
        child.parentNode = el;
        if (idx === -1) childNodes.push(child);
        else childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = childNodes.indexOf(child);
        if (idx !== -1) {
          childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      contains(target) {
        if (target === el) return true;
        return childNodes.some((c) => c === target || (typeof c.contains === 'function' && c.contains(target)));
      },
      attachShadow({ mode } = {}) {
        const sr = makeEl('#shadow-root');
        sr.nodeType = 11;
        sr.mode = mode || 'open';
        sr.host = el;
        shadowRoot = sr;
        return sr;
      },
      setPointerCapture() {
        if (throwPointerCapture) throw new Error('CAPTURE_ERR');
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
        if (set) {
          for (const fn of Array.from(set)) fn(ev);
        }
        return true;
      },
      click(opts = {}) {
        return el.dispatchEvent({
          type: 'click',
          isTrusted: opts.isTrusted !== undefined ? opts.isTrusted : true,
          preventDefault() {},
          stopPropagation() {},
        });
      },
      focus() {
        el.focusedCount += 1;
        doc.activeElement = el;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        if (String(sel || '').includes('[invalid')) {
          throw new SyntaxError('Invalid selector');
        }
        const out = [];
        const parts = String(sel || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const matchOne = (node, p) => {
          if (!node || node.nodeType !== 1) return false;
          const attrM = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const val = node.getAttribute(attrM[1]);
            return val !== null && (attrM[2] === undefined || val === attrM[2]);
          }
          if (p.startsWith('.')) return String(node.className || '').split(/\s+/).includes(p.slice(1));
          if (p.startsWith('#')) return node.getAttribute('id') === p.slice(1);
          return node.tagName.toLowerCase() === p.toLowerCase();
        };
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            if (!c || c.nodeType !== 1) continue;
            if (parts.some((p) => matchOne(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  }

  const documentElement = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    head,
    body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), nodeValue: String(t ?? ''), parentNode: null }),
    getElementById: (id) => documentElement.querySelector(`#${id}`),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const cryptoStub = {
    getRandomValues(arr) {
      for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 17 + 11) & 0xff;
      return arr;
    },
  };

  const localStorage = throwStorage
    ? {
        getItem() {
          throw new Error('LS_READ_ERR');
        },
        setItem() {
          throw new Error('LS_WRITE_ERR');
        },
      }
    : {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => {
          storageMap.set(String(k), String(v));
        },
        removeItem: (k) => storageMap.delete(String(k)),
      };

  const win = {
    document: doc,
    innerWidth,
    innerHeight,
    location: { href, origin: new URL(href).origin },
    crypto: cryptoStub,
    localStorage,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = winListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
  };

  return { doc, win, storageMap, winListeners };
}

function makeTestProfile(extra = {}) {
  return {
    id: 'test-remote-ux',
    displayName: 'Test Remote UX',
    allowedOrigins: ['https://remote.example.test'],
    excludedUrlProtocols: ['javascript:', 'data:', 'blob:'],
    trustedTypesPolicyName: 'test-remote-ux-policy',
    storageNamespace: 'test-remote-ux:v1',
    uiAnchors: {
      'status-bar': ['[data-remote-addon-host-slot-host="status-bar"]'],
      'active-composer': ['[data-testid="composer-box"]'],
      'modal-root': ['body'],
    },
    ...extra,
  };
}

test('TC-V375-RUX-01: fallback slot dock projects into closed drawer by default and hides empty dock tray until widget mounts', async () => {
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
});

test('TC-V375-RUX-02: pin-to-top toggle moves dock between drawer and top-safe bar, persists preference, and defaults safely without drawer', async () => {
  const harness = makeRemoteUiHarness();
  const { doc, win, storageMap } = harness;
  const kernel1 = createRendererKernel();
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
          pluginId: 'slot-widget',
          displayName: 'Slot Widget',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [{ slot: 'status-bar', slotId: 'slot-widget.root' }],
        },
        run(addonHost) {
          const el = addonHost.ui.mountSlot('status-bar');
          if (el) el.textContent = 'Pinned Status';
        },
      },
    ],
  });
  assert.equal(res1.ok, true);
  const ctrl1 = res1.controller;

  const sr1 = ctrl1.drawerUi.shadowRoot;
  ctrl1.drawerUi.setOpen(true);
  sr1.querySelector('[data-rah-lang="en"]').click();
  const pinBtn = sr1.querySelector('[data-rah-dock-pin-toggle="1"]');
  assert.ok(pinBtn);
  assert.equal(pinBtn.textContent, 'Pin to Top');

  // Untrusted click ignored
  pinBtn.click({ isTrusted: false });
  assert.equal(doc.getElementById(SLOT_DOCK_ID).getAttribute('data-rah-dock-mode'), 'drawer');

  // Trusted click pins dock to safe top bar on document.body
  pinBtn.click();
  const dockEl = doc.getElementById(SLOT_DOCK_ID);
  assert.equal(dockEl.parentNode, doc.body);
  assert.equal(dockEl.getAttribute('data-rah-dock-mode'), 'pinned');
  assert.equal(dockEl.hasAttribute('slot'), false);
  assert.equal(dockEl.style.position, 'fixed');
  assert.equal(dockEl.style.bottom, 'auto');
  assert.ok(String(dockEl.style.top).startsWith('max(56px'));
  assert.equal(pinBtn.textContent, 'Dock in Drawer');
  assert.equal(storageMap.get('test-remote-ux:v1:dock-mode'), 'pinned');

  // Re-boot restores persisted pinned mode automatically
  ctrl1.dispose();
  const kernel2 = createRendererKernel();
  const res2 = await bootRemoteWebHost({
    doc,
    win,
    kernel: kernel2,
    profile,
    drawerShadowMode: 'open',
    packedAddons: [],
  });
  assert.equal(res2.ok, true);
  const ctrl2 = res2.controller;
  try {
    const dock2 = doc.getElementById(SLOT_DOCK_ID);
    assert.equal(dock2.getAttribute('data-rah-dock-mode'), 'pinned');
    assert.equal(dock2.parentNode, doc.body);

    // Toggle back to drawer mode
    ctrl2.drawerUi.setOpen(true);
    ctrl2.drawerUi.shadowRoot.querySelector('[data-rah-dock-pin-toggle="1"]').click();
    assert.equal(dock2.getAttribute('data-rah-dock-mode'), 'drawer');
    assert.equal(dock2.parentNode, doc.getElementById(DRAWER_HOST_ID));
  } finally {
    ctrl2.dispose();
  }

  // mountDrawer: false defaults dock to top-safe pinned mode rather than bottom-left
  const kernel3 = createRendererKernel();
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
    assert.equal(dock3.style.bottom, 'auto');
  } finally {
    res3.controller.dispose();
  }

  // Defensive helper edge checks
  assert.equal(applyFallbackDockMode(null, 'drawer'), 'drawer');
  assert.equal(hasMountedFallbackSlots(null), false);
});

test('TC-V375-RUX-03: detectBottomComposerClearance lifts pill above composer on mobile and wide right-edge desktop while respecting clear desktop corners', () => {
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
});

test('TC-V375-RUX-04: pointer drag repositions pill vertically, backdrop dismisses drawer, locale toggles KO labels, and resize updates clearance', async () => {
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
    assert.equal(sr.querySelector('[data-rah-dock-pin-toggle="1"]').textContent, '상단 고정');
    assert.equal(sr.querySelector('[aria-label="Close remote addon host panel"]').textContent, '닫기');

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
    win.dispatchEvent({ type: 'pointercancel' });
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
});
