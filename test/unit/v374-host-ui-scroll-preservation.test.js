'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const pkgVersion = require('../../package.json').version;
const { checkHostUpdate, applyHostUpdate } = require('../../src/runtime/main/host-self-updater');
const { createTestHost } = require('../../packages/sdk/src');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');

function findByAttr(rootEl, attr, val) {
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.getAttribute === 'function' && n.getAttribute(attr) === val) return n;
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return null;
}

function findByClass(rootEl, className) {
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.className === 'string' && n.className.split(/\s+/).includes(className)) return n;
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return null;
}

function createLayoutHarness({
  hostBridge,
  settingsPageCoordinator = null,
  lang = 'ko',
  enableDynamicLayout = false,
  omitAnchorBottom = false,
  outerContainerRectTop = 40,
} = {}) {
  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.3' });
  const { doc, win } = th;
  if (doc.documentElement) doc.documentElement.lang = lang;

  const capturedShadows = [];
  const origCreateElement = doc.createElement.bind(doc);

  let layoutRootEl = null;
  const resolveLayoutRect = (el, scrollContainer) => {
    if (!enableDynamicLayout || !layoutRootEl) return null;
    if (el === scrollContainer) {
      return { left: 200, top: outerContainerRectTop, width: 700, height: 600, right: 900, bottom: outerContainerRectTop + 600 };
    }
    const scrollTop = Number.isFinite(scrollContainer.scrollTop) ? scrollContainer.scrollTop : 0;
    const hasBanner = Boolean(findByClass(layoutRootEl, 'ah-banner'));
    const bannerOffset = hasBanner ? 60 : 0;
    const section = typeof el.getAttribute === 'function' ? el.getAttribute('data-ah-section') : null;
    if (section === 'host-updates') {
      const top = outerContainerRectTop + 120 + bannerOffset - scrollTop;
      return omitAnchorBottom
        ? { left: 220, top, width: 660, height: 140, right: 880 }
        : { left: 220, top, width: 660, height: 140, right: 880, bottom: top + 140 };
    }
    if (section === 'github-install') {
      const top = outerContainerRectTop + 280 + bannerOffset - scrollTop;
      return omitAnchorBottom
        ? { left: 220, top, width: 660, height: 140, right: 880 }
        : { left: 220, top, width: 660, height: 140, right: 880, bottom: top + 140 };
    }
    const pluginId = typeof el.getAttribute === 'function' ? el.getAttribute('data-plugin-id') : null;
    if (pluginId) {
      const listIndexMap = { 'plugin-a': 0, 'plugin-b': 1, 'plugin-c': 2 };
      const idx = Object.prototype.hasOwnProperty.call(listIndexMap, pluginId) ? listIndexMap[pluginId] : 0;
      const top = outerContainerRectTop + 440 + idx * 140 + bannerOffset - scrollTop;
      return omitAnchorBottom
        ? { left: 220, top, width: 660, height: 120, right: 880 }
        : { left: 220, top, width: 660, height: 120, right: 880, bottom: top + 120 };
    }
    return null;
  };

  let activeScrollContainer = null;
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    el.scrollTop = 0;
    el.scrollLeft = 0;
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      capturedShadows.push({ el, sr });
      return sr;
    };
    const origGetRect = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => {
      const dyn = activeScrollContainer ? resolveLayoutRect(el, activeScrollContainer) : null;
      return dyn || origGetRect();
    };
    return el;
  };

  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const sAccountBtn = doc.createElement('button');
  sAccountBtn.textContent = lang === 'ko' ? '계정' : 'Account';
  const sGeneralBtn = doc.createElement('button');
  sGeneralBtn.textContent = lang === 'ko' ? '일반' : 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: outerContainerRectTop, width: 700, height: 600, right: 900, bottom: outerContainerRectTop + 600 });
  doc.body.appendChild(sModal);

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge,
    settingsPageCoordinator,
  });
  assert.equal(hs.start(), true);

  async function open() {
    const addonNavBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(addonNavBtn, 'Addon Manager nav button must be mounted');
    addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const shadow = capturedShadows.length > 0 ? capturedShadows[capturedShadows.length - 1].sr : null;
    assert.ok(shadow, 'Shadow root must be attached');
    layoutRootEl = findByClass(shadow, 'ah-root');
    if (!activeScrollContainer) activeScrollContainer = layoutRootEl;
    return shadow;
  }

  return {
    hs,
    doc,
    win,
    sModal,
    sAside,
    sNav,
    sMain,
    capturedShadows,
    open,
    setScrollContainer: (el) => {
      activeScrollContainer = el;
    },
    setLayoutRoot: (el) => {
      layoutRootEl = el;
    },
  };
}

function makeThreeAddonState({ approvedB = false, extraFail = false } = {}) {
  return {
    ok: true,
    host: { version: '3.7.3', buildSha8: 'b3730001' },
    summary: { totalCount: 3, desktopActiveCount: approvedB ? 3 : 2, remoteEligibleCount: 3, remoteEnabledCount: 0 },
    remoteBundle: { built: true, needsRebuild: false, buildSha8: 'rb373', buildCommand: 'addon-host --build-remote' },
    addons: [
      {
        pluginId: 'plugin-a',
        displayName: 'Plugin A',
        version: '1.0.0',
        trustLevel: 'trusted',
        trustApproved: true,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        remoteEligible: true,
        remoteEnabled: false,
        remoteToggleable: true,
      },
      {
        pluginId: 'plugin-b',
        displayName: 'Plugin B',
        version: '1.2.0',
        trustLevel: 'trusted',
        trustApproved: approvedB,
        liveRendererSha256: 'b'.repeat(64),
        capabilities: ['renderer'],
        desktopStatus: approvedB ? 'active' : 'rejected',
        remoteEligible: true,
        remoteEnabled: false,
        remoteToggleable: true,
      },
      {
        pluginId: 'plugin-c',
        displayName: 'Plugin C',
        version: '2.0.0',
        trustLevel: 'trusted',
        trustApproved: !extraFail,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        remoteEligible: true,
        remoteEnabled: false,
        remoteToggleable: true,
      },
    ],
  };
}

function createFakePageCoordinator() {
  const listeners = new Set();
  return {
    setInlineHost: () => () => {},
    listSettingsPages: () => [],
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emitChange() {
      for (const fn of Array.from(listeners)) fn();
    },
  };
}

test('TC-V374-SCROLL-01: trust approve and revoke preserve .ah-root DOM identity and scroll position across every render phase', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0081', async () => {
  let approvedB = false;
  let resolveApprove = null;
  let resolveRevoke = null;
  const pageCoord = createFakePageCoordinator();

  const harness = createLayoutHarness({
    lang: 'ko',
    settingsPageCoordinator: pageCoord,
    hostBridge: {
      getHostAdminState: async () => makeThreeAddonState({ approvedB }),
      approveAddonTrust: () =>
        new Promise((resolve) => {
          resolveApprove = resolve;
        }),
      revokeAddonTrust: () =>
        new Promise((resolve) => {
          resolveRevoke = resolve;
        }),
    },
  });

  try {
    const shadow = await harness.open();
    const initialStyle = shadow.children[0];
    const initialRoot = findByClass(shadow, 'ah-root');
    assert.ok(initialStyle && initialRoot);

    initialRoot.scrollTop = 480;
    initialRoot.scrollLeft = 14;

    // 1) Click "신뢰 승인" -> shows review strip without recreating .ah-root or losing scroll
    findByAttr(shadow, 'data-ah-approve-trust', 'plugin-b').click();
    assert.equal(findByClass(shadow, 'ah-root'), initialRoot, '.ah-root node must be reused');
    assert.equal(shadow.children[0], initialStyle, '<style> node must be reused');
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    // 2) Click "승인 확정 및 실행" -> pending render preserves scroll
    findByAttr(shadow, 'data-ah-approve-confirm', 'plugin-b').click();
    assert.equal(findByClass(shadow, 'ah-root'), initialRoot);
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    // 3) Mid-flight plugin activation fires settingsPageCoordinator.onChange -> still preserves scroll
    pageCoord.emitChange();
    assert.equal(findByClass(shadow, 'ah-root'), initialRoot);
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    // 4) IPC resolves with flash banner -> scroll preserved
    approvedB = true;
    resolveApprove({ ok: true, state: makeThreeAddonState({ approvedB: true }) });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(findByClass(shadow, 'ah-root'), initialRoot);
    assert.equal(findByAttr(shadow, 'role', 'status') !== null, true, 'Success flash banner should be shown');
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    // 5) Poll until 2.6s flash timer clears banner -> scroll STILL preserved
    const flashDeadline1 = Date.now() + 4000;
    while (findByAttr(shadow, 'role', 'status') !== null && Date.now() < flashDeadline1) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(findByAttr(shadow, 'role', 'status') === null, true);
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    // 6) Revoke flow: click "승인 해제" -> "해제 확정" -> resolves -> preserves scroll
    findByAttr(shadow, 'data-ah-revoke-trust', 'plugin-b').click();
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);

    findByAttr(shadow, 'data-ah-revoke-confirm', 'plugin-b').click();
    assert.equal(initialRoot.scrollTop, 480);

    approvedB = false;
    resolveRevoke({ ok: true, state: makeThreeAddonState({ approvedB: false }) });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(findByClass(shadow, 'ah-root'), initialRoot);
    assert.equal(findByAttr(shadow, 'role', 'status') !== null, true);
    assert.equal(initialRoot.scrollTop, 480);
    assert.equal(initialRoot.scrollLeft, 14);
  } finally {
    harness.hs.dispose();
  }
}));

test('TC-V374-SCROLL-02: compensates scrollTop for banner layout shift when scrolled, and keeps scrollTop=0 at top', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0082', async () => {
  let approvedB = false;
  let stateMode = 'normal';

  const harness = createLayoutHarness({
    lang: 'ko',
    enableDynamicLayout: true,
    hostBridge: {
      getHostAdminState: async () => (stateMode === 'null' ? null : makeThreeAddonState({ approvedB })),
      checkHostUpdates: async () => ({ ok: true, state: makeThreeAddonState({ approvedB }) }),
      installAddonFromGitHub: async () => ({ ok: true, state: makeThreeAddonState({ approvedB }) }),
      approveAddonTrust: async () => {
        approvedB = true;
        return { ok: true, state: makeThreeAddonState({ approvedB: true }) };
      },
      revokeAddonTrust: async () => ({ ok: false, reason: 'ERR_TRUST_POLICY_READ_FAILED', state: makeThreeAddonState({ approvedB }) }),
    },
  });

  try {
    const shadow = await harness.open();
    const root = findByClass(shadow, 'ah-root');
    harness.setScrollContainer(root);
    harness.setLayoutRoot(root);

    // Scroll so host-updates (top=160..300) is above viewport (containerTop=40) and plugin-b becomes visible anchor
    root.scrollTop = 480;
    const containerTop = root.getBoundingClientRect().top;
    const pluginBCardBefore = findByAttr(shadow, 'data-plugin-id', 'plugin-b');
    const relTopBefore = pluginBCardBefore.getBoundingClientRect().top - containerTop;

    findByAttr(shadow, 'data-ah-approve-trust', 'plugin-b').click();
    // Adding confirm strip doesn't add top banner -> scroll remains 480
    assert.equal(root.scrollTop, 480);

    findByAttr(shadow, 'data-ah-approve-confirm', 'plugin-b').click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    // Top flash banner adds +60px shift above the addon list -> compensated scrollTop becomes 540
    assert.equal(findByAttr(shadow, 'role', 'status') !== null, true);
    assert.equal(root.scrollTop, 540);
    const relTopDuringBanner = findByAttr(shadow, 'data-plugin-id', 'plugin-b').getBoundingClientRect().top - containerTop;
    assert.equal(relTopDuringBanner, relTopBefore, 'Visible card visual position must remain stationary');

    // Poll until flash timer expires (-60px shift) -> compensated scrollTop returns to 480
    const flashDeadline2 = Date.now() + 4000;
    while (findByAttr(shadow, 'role', 'status') !== null && Date.now() < flashDeadline2) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(findByAttr(shadow, 'role', 'status') === null, true);
    assert.equal(root.scrollTop, 480);

    // Trigger error banner while at top (scrollTop = 0) -> no anchor shift applied, stays 0
    root.scrollTop = 0;
    findByAttr(shadow, 'data-ah-revoke-trust', 'plugin-b').click();
    findByAttr(shadow, 'data-ah-revoke-confirm', 'plugin-b').click();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(findByAttr(shadow, 'role', 'alert') !== null, true);
    assert.equal(root.scrollTop, 0);

    // Scroll past all cards so captureVisibleAnchor iterates all anchor nodes and returns null cleanly
    root.scrollTop = 5000;
    await harness.hs.refresh();
    assert.equal(root.scrollTop, 5000);

    // Refresh returning null keeps lastState and adds error banner (+60px shift above scrolled viewport) -> compensates scrollTop to 270
    root.scrollTop = 210;
    stateMode = 'null';
    await harness.hs.refresh();
    assert.equal(findByAttr(shadow, 'role', 'alert') !== null, true);
    assert.equal(root.scrollTop, 270);
  } finally {
    harness.hs.dispose();
  }
}));

test('TC-V374-SCROLL-03: preserves ancestor scroll container offsets and compensates anchor shift on mountedContentPane', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0083', async () => {
  let approvedB = false;
  const harness = createLayoutHarness({
    lang: 'ko',
    enableDynamicLayout: true,
    omitAnchorBottom: true, // exercises bottom fallback (rect.top + 1)
    hostBridge: {
      getHostAdminState: async () => makeThreeAddonState({ approvedB }),
      approveAddonTrust: async () => {
        approvedB = true;
        return { ok: true, state: makeThreeAddonState({ approvedB: true }) };
      },
    },
  });

  try {
    const shadow = await harness.open();
    const root = findByClass(shadow, 'ah-root');
    harness.setScrollContainer(harness.sMain);
    harness.setLayoutRoot(root);

    // .ah-root itself is unscrolled; ancestor containers hold the scroll position
    root.scrollTop = 0;
    harness.sMain.scrollTop = 360;
    harness.sMain.scrollLeft = 18;
    harness.sModal.scrollTop = 120;

    findByAttr(shadow, 'data-ah-approve-trust', 'plugin-b').click();
    assert.equal(harness.sMain.scrollTop, 360);
    assert.equal(harness.sMain.scrollLeft, 18);
    assert.equal(harness.sModal.scrollTop, 120);

    findByAttr(shadow, 'data-ah-approve-confirm', 'plugin-b').click();
    await new Promise((r) => setTimeout(r, 20));

    // +60px banner shift above cards adjusts sMain.scrollTop -> 420; sModal & sMain.scrollLeft preserved
    assert.equal(harness.sMain.scrollTop, 420);
    assert.equal(harness.sMain.scrollLeft, 18);
    assert.equal(harness.sModal.scrollTop, 120);
  } finally {
    harness.hs.dispose();
  }
}));

test('TC-V374-SCROLL-04: native DOM primordial scrollTop/getBoundingClientRect, error resilience, and remount/dispose reset', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0084', async () => {
  class FakeEvent {
    constructor(type) {
      this._type = type;
      this._isTrusted = true;
      this._currentTarget = null;
    }
    get type() {
      return this._type;
    }
    get isTrusted() {
      return this._isTrusted;
    }
    get currentTarget() {
      return this._currentTarget;
    }
  }
  class FakeEventTarget {
    constructor() {
      this._listeners = new Map();
    }
    addEventListener(type, fn, capture = false) {
      const k = `${type}:${capture ? 'c' : 'b'}`;
      if (!this._listeners.has(k)) this._listeners.set(k, []);
      this._listeners.get(k).push(fn);
    }
    removeEventListener(type, fn, capture = false) {
      const k = `${type}:${capture ? 'c' : 'b'}`;
      const arr = this._listeners.get(k);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
  }
  class FakeNode extends FakeEventTarget {
    constructor(nodeType = 1) {
      super();
      this.nodeType = nodeType;
      Object.defineProperties(this, {
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get children() {
      return this.childNodes.filter((c) => c.nodeType === 1);
    }
    appendChild(ch) {
      if (ch.parentNode) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      this.childNodes.push(ch);
      return ch;
    }
    insertBefore(ch, ref) {
      if (!ref) return this.appendChild(ch);
      if (ch.parentNode) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      const idx = this.childNodes.indexOf(ref);
      if (idx >= 0) this.childNodes.splice(idx, 0, ch);
      else this.childNodes.push(ch);
      return ch;
    }
    removeChild(ch) {
      const idx = this.childNodes.indexOf(ch);
      if (idx >= 0) {
        this.childNodes.splice(idx, 1);
        ch.parentNode = null;
      }
      return ch;
    }
    contains(target) {
      if (target === this) return true;
      return this.childNodes.some((c) => (typeof c.contains === 'function' ? c.contains(target) : c === target));
    }
  }

  let primordialSetCalls = 0;
  let throwRectMode = false;
  let invalidRectMode = false;
  let throwScrollMode = false;

  class FakeElement extends FakeNode {
    constructor(tagName, ownerDoc) {
      super(1);
      this.tagName = String(tagName || 'div').toUpperCase();
      this.ownerDocument = ownerDoc;
      this._attrs = new Map();
      this._scrollTop = 0;
      this._scrollLeft = 0;
      this._rect = { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 };
      this.style = {};
      this.className = '';
      this._text = '';
      this.shadowRoot = null;
      this.disabled = false;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get scrollTop() {
      if (throwScrollMode) throw new Error('SCROLL_GET_FAIL');
      return this._scrollTop;
    }
    set scrollTop(v) {
      if (throwScrollMode) throw new Error('SCROLL_SET_FAIL');
      primordialSetCalls += 1;
      this._scrollTop = v;
    }
    get scrollLeft() {
      if (throwScrollMode) throw new Error('SCROLL_LEFT_GET_FAIL');
      return this._scrollLeft;
    }
    set scrollLeft(v) {
      if (throwScrollMode) throw new Error('SCROLL_LEFT_SET_FAIL');
      this._scrollLeft = v;
    }
    getBoundingClientRect() {
      if (throwRectMode) throw new Error('RECT_FAIL');
      if (invalidRectMode) return { left: 0, top: Number.NaN, right: 100, bottom: 100 };
      if (this.className === 'ah-root') return { left: 0, top: 10, right: 600, bottom: 510, width: 600, height: 500 };
      const pid = this._attrs.get('data-plugin-id');
      if (pid === 'plugin-b') {
        const hasBanner = Boolean(findByClass(this.parentNode?.parentNode, 'ah-banner'));
        const top = 120 + (hasBanner ? 60 : 0) - (this.parentNode?.parentNode?._scrollTop || 0);
        return { left: 0, top, right: 600, bottom: top + 100, width: 600, height: 100 };
      }
      return this._rect;
    }
    setAttribute(k, v) {
      this._attrs.set(String(k), String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this._attrs.has(String(k)) ? this._attrs.get(String(k)) : null;
    }
    removeAttribute(k) {
      this._attrs.delete(String(k));
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this.childNodes = [];
      this._text = String(v ?? '');
    }
    cloneNode(deep) {
      const c = new FakeElement(this.tagName, this.ownerDocument);
      c.className = this.className;
      for (const [k, v] of this._attrs.entries()) c._attrs.set(k, v);
      if (deep) {
        for (const ch of this.childNodes) c.appendChild(ch.cloneNode(true));
      }
      c._text = this._text;
      return c;
    }
    attachShadow({ mode }) {
      const sr = new FakeElement('#shadow-root', this.ownerDocument);
      sr.nodeType = 11;
      sr.mode = mode;
      sr.host = this;
      // Inject a placeholder node so ensurePanelContainers also exercises shadowRoot cleanup loop
      sr.appendChild(new FakeElement('span', this.ownerDocument));
      this.shadowRoot = sr;
      capturedShadows.push(sr);
      return sr;
    }
    querySelectorAll() {
      return [];
    }
    clickTrusted() {
      const ev = new FakeEvent('click');
      ev._currentTarget = this;
      ev.preventDefault = () => {};
      ev.stopPropagation = () => {};
      for (const fn of this._listeners.get('click:b') || []) fn(ev);
    }
  }
  class FakeDocument extends FakeNode {
    constructor() {
      super(9);
      this.documentElement = new FakeElement('html', this);
      this.body = new FakeElement('body', this);
      this.documentElement.appendChild(this.body);
      this.readyState = 'complete';
    }
    createElement(tag) {
      return new FakeElement(tag, this);
    }
    createTextNode(text) {
      const n = new FakeNode(3);
      n.nodeValue = String(text ?? '');
      n.textContent = n.nodeValue;
      return n;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch.nodeType === 1) {
            if (!sel || sel.split(',').some((p) => p.trim().toUpperCase() === ch.tagName)) out.push(ch);
            walk(ch);
          }
        }
      };
      walk(this.body);
      return out;
    }
  }

  const capturedShadows = [];
  const fakeWin = {
    Event: FakeEvent,
    EventTarget: FakeEventTarget,
    Element: FakeElement,
    Node: FakeNode,
    Document: FakeDocument,
  };

  // Pass fakeWin to the coverage-tracked createHostSettingsUi (MODULE_DOM_PRIMORDIALS.hasNativeDom is false in Node, so captureDomPrimordials(fakeWin) runs!)
  const hsInit = createHostSettingsUi(new FakeDocument(), fakeWin, {});
  hsInit.dispose();

  // Tamper prototype accessors AFTER createHostSettingsUi captured primordials from fakeWin
  const doc = new FakeDocument();
  const modal = doc.createElement('div');
  const aside = doc.createElement('aside');
  const nav = doc.createElement('div');
  const b1 = doc.createElement('button');
  b1.textContent = 'General';
  const b2 = doc.createElement('button');
  b2.textContent = 'Account';
  nav.appendChild(b1);
  nav.appendChild(b2);
  aside.appendChild(nav);
  const main = doc.createElement('main');
  modal._rect = { left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 };
  aside._rect = { left: 0, top: 0, right: 180, bottom: 700, width: 180, height: 700 };
  nav._rect = { left: 0, top: 0, right: 180, bottom: 700, width: 180, height: 700 };
  main._rect = { left: 200, top: 0, right: 900, bottom: 700, width: 700, height: 700 };
  modal.appendChild(aside);
  modal.appendChild(main);
  doc.body.appendChild(modal);

  let approvedB = false;
  let dropB = false;
  const hs = createHostSettingsUi(doc, fakeWin, {
    hostBridge: {
      getHostAdminState: async () => {
        const st = makeThreeAddonState({ approvedB });
        if (dropB) st.addons = st.addons.filter((a) => a.pluginId !== 'plugin-b');
        return st;
      },
      approveAddonTrust: async () => {
        approvedB = true;
        return { ok: true, state: makeThreeAddonState({ approvedB: true }) };
      },
    },
  });

  // Tamper FakeElement.prototype AFTER hs captured primordials -> captured getters/setters still read/write own backing slots
  Object.defineProperty(FakeElement.prototype, 'scrollTop', {
    get() {
      throw new Error('TAMPERED_GET');
    },
    set() {
      throw new Error('TAMPERED_SET');
    },
    configurable: true,
  });

  hs.start();

  try {
    const navBtn = nav.children.find((c) => c.getAttribute('data-addon-host-admin-nav') === 'true');
    assert.ok(navBtn);
    navBtn.clickTrusted();
    await new Promise((r) => setTimeout(r, 25));

    const sr = capturedShadows[capturedShadows.length - 1];
    const root = findByClass(sr, 'ah-root');
    root._scrollTop = 250;
    root._scrollLeft = 9;
    const beforeCalls = primordialSetCalls;

    findByAttr(sr, 'data-ah-approve-trust', 'plugin-b').clickTrusted();
    assert.ok(primordialSetCalls > beforeCalls, 'Captured scrollTop setter primordial must be used');
    assert.equal(root._scrollTop, 250);
    assert.equal(root._scrollLeft, 9);

    // Exercise missing anchor card on subsequent render (anchor removed while scrolled)
    dropB = true;
    await hs.refresh();
    dropB = false;
    await hs.refresh();

    // Exercise throwing & invalid getBoundingClientRect + throwing scrollTop/scrollLeft getters/setters
    throwRectMode = true;
    findByAttr(sr, 'data-ah-approve-confirm', 'plugin-b').clickTrusted();
    await new Promise((r) => setTimeout(r, 20));
    throwRectMode = false;

    invalidRectMode = true;
    await hs.refresh();
    invalidRectMode = false;

    throwScrollMode = true;
    await hs.refresh();
    throwScrollMode = false;

    // Unmount modal & remount -> cached panelRootEl/panelStyleEl must reset cleanly
    doc.body.removeChild(modal);
    assert.equal(hs.ensureMount(), false);
    doc.body.appendChild(modal);
    assert.equal(hs.ensureMount(), true);
  } finally {
    hs.dispose();
  }
}));

test('TC-V374-VERSION-FALLBACK-01: host-self-updater and host-settings-ui fall back to package version when version fields are omitted', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0085', async () => {
  const userAgents = [];
  const httpsModule = {
    request(options, cb) {
      userAgents.push(options && options.headers ? options.headers['User-Agent'] || '' : '');
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        queueMicrotask(() => {
          const res = new EventEmitter();
          res.statusCode = 404;
          res.headers = {};
          res.resume = () => {};
          cb(res);
          queueMicrotask(() => res.emit('end'));
        });
      };
      return req;
    },
  };
  const trustedSourcesPolicy = {
    schemaVersion: 1,
    trustedOwners: ['jaeseongs95'],
    trustedRepos: [],
    hostSource: { owner: 'jaeseongs95', repo: 'extenra' },
    allowPrerelease: false,
  };

  const lookupFn = async () => [{ address: '93.184.216.34', family: 4 }];
  const checkRes = await checkHostUpdate({ trustedSourcesPolicy, httpsModule, lookupFn });
  assert.equal(checkRes.ok, false);
  assert.ok(userAgents.length >= 1 && userAgents[0].includes(pkgVersion));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v374-ver-'));
  try {
    const loaderScriptPath = path.join(tmpDir, 'addon-host-loader.js');
    const runtimeBaseDir = path.join(tmpDir, 'runtime');
    fs.mkdirSync(runtimeBaseDir, { recursive: true });
    fs.writeFileSync(loaderScriptPath, '// loader\n', 'utf8');

    const applyRes = await applyHostUpdate({
      runtimeBaseDir,
      loaderScriptPath,
      trustedSourcesPolicy,
      httpsModule,
      lookupFn,
    });
    assert.equal(applyRes.ok, false);
    assert.ok(userAgents.length >= 2 && userAgents[1].includes(pkgVersion));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Host UI version display fallbacks: updates.host.currentVersion -> default package version
  let currentHostState = {
    ok: true,
    host: {},
    summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    remoteBundle: { built: false, needsRebuild: true, buildCommand: 'addon-host --build-remote' },
    updates: { host: { currentVersion: '3.7.1' } },
    addons: [],
  };
  const harness = createLayoutHarness({
    lang: 'en',
    hostBridge: {
      getHostAdminState: async () => currentHostState,
      checkHostUpdates: async () => ({ ok: true, state: currentHostState }),
    },
  });
  try {
    const shadow = await harness.open();
    const cardA = findByAttr(shadow, 'data-ah-section', 'host-updates');
    assert.ok(cardA && cardA.textContent.includes('v3.7.1'));

    currentHostState = {
      ...currentHostState,
      updates: { host: {} },
    };
    await harness.hs.refresh();
    const cardB = findByAttr(shadow, 'data-ah-section', 'host-updates');
    assert.ok(cardB && cardB.textContent.includes(`v${pkgVersion}`));
  } finally {
    harness.hs.dispose();
  }
}));
