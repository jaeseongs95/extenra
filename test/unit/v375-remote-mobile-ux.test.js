'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createRegionObserver, isNodeInsideEditable } = require('../../src/runtime/renderer/region-observer');
const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../../src/profiles/antigravity-remote-web');
const {
  DRAWER_HOST_ID,
  SLOT_DOCK_ID,
  detectBottomComposerClearance,
  applyFallbackDockMode,
  hasMountedFallbackSlots,
  hasDelegatedWorkspaceIframe,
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
          child.isConnected = false;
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
          let rest = String(p || '').trim();
          if (!rest) return false;
          const tagM = rest.match(/^([a-zA-Z0-9_-]+)(.*)$/);
          if (tagM) {
            if (node.tagName.toLowerCase() !== tagM[1].toLowerCase()) return false;
            rest = tagM[2];
          }
          while (rest.length > 0) {
            if (rest.startsWith('[')) {
              const closeIdx = rest.indexOf(']');
              if (closeIdx === -1) return false;
              const expr = rest.slice(1, closeIdx);
              rest = rest.slice(closeIdx + 1);
              const opM = expr.match(/^([^\^=\]]+)(?:(\^?=)"([^"]*)")?$/);
              if (!opM) return false;
              const val = node.getAttribute(opM[1]);
              if (val === null) return false;
              if (opM[2] === '=' && val !== opM[3]) return false;
              if (opM[2] === '^=' && !val.startsWith(opM[3])) return false;
            } else if (rest.startsWith('.')) {
              const clsM = rest.slice(1).match(/^([^\.\[#]+)/);
              if (!clsM) return false;
              const cls = clsM[1];
              rest = rest.slice(1 + cls.length);
              if (!String(node.className || '').split(/\s+/).includes(cls)) return false;
            } else if (rest.startsWith('#')) {
              const idM = rest.slice(1).match(/^([^\.\[#]+)/);
              if (!idM) return false;
              const id = idM[1];
              rest = rest.slice(1 + id.length);
              if (node.getAttribute('id') !== id) return false;
            } else {
              return false;
            }
          }
          return true;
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

  const docListeners = new Map();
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
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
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

test('TC-V375-RUX-02: pin-to-bottom toggle moves dock between drawer and bottom above composer, lifts pill cleanly, persists preference, and defaults safely without drawer', async () => {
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
          schemaVersion: 2,
          pluginId: 'slot-widget',
          displayName: 'Slot Widget',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [{ slot: 'status-bar', slotId: 'slot-widget.root', anchor: 'status-bar' }],
        },
        run(addonHost) {
          const el = addonHost.mountSlot('slot-widget.root');
          if (el) el.textContent = 'Pinned Status';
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
          schemaVersion: 2,
          pluginId: 'slot-widget',
          displayName: 'Slot Widget',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [{ slot: 'status-bar', slotId: 'slot-widget.root', anchor: 'status-bar' }],
        },
        run(addonHost) {
          const el = addonHost.mountSlot('slot-widget.root');
          if (el) el.textContent = 'Pinned Status';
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
    assert.equal(sr.querySelector('[data-rah-dock-pin-toggle="1"]').textContent, '하단 고정');
    assert.equal(sr.querySelector('[aria-label="Close remote addon host panel"]').textContent, '닫기');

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

test('TC-V375-IME-01: observeMutations filters editable subtrees and defers callbacks cleanly across Korean IME composition', async () => {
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
});

test('TC-V380-IFRAME-01: hasDelegatedWorkspaceIframe suppresses outer duplicate shell at boot and dynamically via MutationObserver', async () => {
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
});

test('TC-V380-SETTINGS-01: native Settings host hides floating pill, injects Settings sidebar Addon Manager nav item, restores focus, and toggles visibility pref', async () => {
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
          schemaVersion: 2,
          pluginId: 'demo-addon',
          displayName: 'Demo Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
        },
        run() {},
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

  // User enables floating pill manually, re-render reuses existingBtn, Escape focuses pillBtn now
  pillToggleBtn.click({ isTrusted: true });
  assert.equal(pillBtn.hasAttribute('hidden'), false);
  assert.equal(pillToggleBtn.textContent, '플로팅 버튼 숨김');
  boot.controller.drawerUi.setOpen(true);
  win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true });
  assert.equal(pillBtn.focusedCount >= 1, true);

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
});
