'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { shadowThenableDeep } = require('../../src/runtime/renderer/promise-safe');
const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const {
  createSchemaUiController,
  buildOverlayNodeSnapshot,
} = require('../../src/runtime/renderer/ui-schema-renderer');
const { validateSafeCssText, scopeCssToOwner } = require('../../src/runtime/renderer/style-manager');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createElementSafe } = require('../../src/adapters/remote-web/dom-guard');
const { normalizeMv3Version } = require('../../src/adapters/remote-web/extension-manifest');
const {
  createGmAsyncStorageAdapter,
  detectChromeLocalStorage,
  createRemoteHostTransport,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createScopedTrustedTypesGuard } = require('../../src/adapters/remote-web/trusted-types-guard');
const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { STYLE_SCOPES, TRUST_LEVELS, SHADOW_MODES } = require('../../src/core/domain-enums');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');

const _origRegexExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _origStrReplace = Function.prototype.call.bind(String.prototype.replace);
const _origStrSplit = Function.prototype.call.bind(String.prototype.split);
const _origArrayIndexOf = Function.prototype.call.bind(Array.prototype.indexOf);

function toNullProtoDesc(desc) {
  const out = Object.create(null);
  if (Object.hasOwn(desc, 'configurable')) out.configurable = desc.configurable;
  if (Object.hasOwn(desc, 'enumerable')) out.enumerable = desc.enumerable;
  if (Object.hasOwn(desc, 'get') || Object.hasOwn(desc, 'set')) {
    if (Object.hasOwn(desc, 'get')) out.get = desc.get;
    if (Object.hasOwn(desc, 'set')) out.set = desc.set;
  } else {
    if (Object.hasOwn(desc, 'value')) out.value = desc.value;
    if (Object.hasOwn(desc, 'writable')) out.writable = desc.writable;
  }
  return out;
}

function withPollutedDescriptor(target, props, fn) {
  const saved = new Map();
  for (const [key, desc] of Object.entries(props)) {
    saved.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, toNullProtoDesc(desc));
  }
  try {
    return fn();
  } finally {
    for (const [key, prev] of saved.entries()) {
      if (prev) Object.defineProperty(target, key, toNullProtoDesc(prev));
      else delete target[key];
    }
  }
}

async function withPollutedDescriptorAsync(target, props, fn) {
  const saved = new Map();
  for (const [key, desc] of Object.entries(props)) {
    saved.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, toNullProtoDesc(desc));
  }
  try {
    return await fn();
  } finally {
    for (const [key, prev] of saved.entries()) {
      if (prev) Object.defineProperty(target, key, toNullProtoDesc(prev));
      else delete target[key];
    }
  }
}

function withPollutedSymbol(target, sym, value, fn) {
  const prev = Object.getOwnPropertyDescriptor(target, sym);
  Object.defineProperty(target, sym, {
    value,
    configurable: true,
    writable: true,
    enumerable: false,
  });
  try {
    return fn();
  } finally {
    if (prev) Object.defineProperty(target, sym, prev);
    else delete target[sym];
  }
}

function makeFakeDom({
  href = 'https://remote.example.test/app',
  theme = 'dark',
  lang = 'en',
  throwAttachShadow = false,
  computedStyleFn = null,
} = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  const storageMap = new Map();
  let nextObserverCb = null;
  const observers = [];

  function matchesSimple(el, sel) {
    const s = String(sel || '').trim();
    if (!s) return false;
    if (s.includes(',')) {
      return _origStrSplit(s, ',').some((part) => matchesSimple(el, part));
    }
    if (s === ':disabled') {
      return el.disabled === true || el.hasAttribute('disabled');
    }
    let rest = s;
    const tagMatch = _origRegexExec(/^[a-zA-Z0-9_-]+/, rest);
    if (tagMatch) {
      if (String(el.tagName || '').toLowerCase() !== tagMatch[0].toLowerCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      if (rest.startsWith(':not(')) {
        const end = rest.indexOf(')');
        if (end < 0) return false;
        const inner = rest.slice(5, end);
        if (matchesSimple(el, inner)) return false;
        rest = rest.slice(end + 1);
      } else if (rest.startsWith('.')) {
        const m = _origRegexExec(/^\.([a-zA-Z0-9_-]+)/, rest);
        if (!m) return false;
        const cls = _origStrSplit(String(el.className || ''), /\s+/);
        if (!cls.includes(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('#')) {
        const m = _origRegexExec(/^#([a-zA-Z0-9_-]+)/, rest);
        if (!m) return false;
        if (el.getAttribute('id') !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('[')) {
        const end = rest.indexOf(']');
        if (end < 0) return false;
        const body = rest.slice(1, end);
        const eq = body.indexOf('=');
        if (eq < 0) {
          if (!el.hasAttribute(body.trim())) return false;
        } else {
          const attr = body.slice(0, eq).trim();
          let val = body.slice(eq + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (el.getAttribute(attr) !== val) return false;
        }
        rest = rest.slice(end + 1);
      } else {
        return false;
      }
    }
    return true;
  }

  function makeEl(tagName, isShadow = false) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    let textVal = '';
    let sr = null;
    let srMode = null;
    const styleObj = {
      setProperty(k, v) {
        this[k] = v;
        if (k === 'background-color') this.backgroundColor = v;
        else if (k === 'z-index') this.zIndex = v;
      },
      removeProperty(k) {
        delete this[k];
      },
      getPropertyPriority() {
        return '';
      },
    };
    const el = {
      nodeType: isShadow ? 11 : 1,
      tagName: isShadow ? '#SHADOW-ROOT' : String(tagName || 'div').toUpperCase(),
      nodeName: isShadow ? '#document-fragment' : String(tagName || 'div').toUpperCase(),
      parentNode: null,
      childNodes,
      style: styleObj,
      className: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      inert: false,
      open: false,
      type: '',
      tabIndex: 0,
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
      get previousSibling() {
        if (!el.parentNode || !el.parentNode.childNodes) return null;
        const idx = _origArrayIndexOf(el.parentNode.childNodes, el);
        return idx > 0 ? el.parentNode.childNodes[idx - 1] : null;
      },
      get nextSibling() {
        if (!el.parentNode || !el.parentNode.childNodes) return null;
        const idx = _origArrayIndexOf(el.parentNode.childNodes, el);
        return idx >= 0 && idx + 1 < el.parentNode.childNodes.length ? el.parentNode.childNodes[idx + 1] : null;
      },
      get shadowRoot() {
        return srMode === SHADOW_MODES.OPEN ? sr : null;
      },
      get textContent() {
        if (childNodes.length === 0) return textVal;
        return childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        textVal = String(v ?? '');
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      setAttribute(k, v) {
        const s = String(v);
        attrs.set(k, s);
        if (k === 'class') el.className = s;
        if (k === 'hidden') el.hidden = true;
        if (k === 'disabled') el.disabled = true;
        if (k === 'open') el.open = true;
        if (k === 'inert') el.inert = true;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'hidden') el.hidden = false;
        if (k === 'disabled') el.disabled = false;
        if (k === 'open') el.open = false;
        if (k === 'inert') el.inert = false;
      },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        childNodes.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!ref) return el.appendChild(child);
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = _origArrayIndexOf(childNodes, ref);
        if (idx < 0) return el.appendChild(child);
        child.parentNode = el;
        childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = _origArrayIndexOf(childNodes, child);
        if (idx >= 0) {
          childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      getRootNode() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur;
      },
      attachShadow(init) {
        if (throwAttachShadow) {
          const err = new Error('attachShadow denied');
          throw err;
        }
        srMode = init && init.mode === SHADOW_MODES.CLOSED ? SHADOW_MODES.CLOSED : SHADOW_MODES.OPEN;
        sr = makeEl('#shadow-root', true);
        sr.mode = srMode;
        sr.host = el;
        sr.activeElement = null;
        sr.getRootNode = () => sr;
        return sr;
      },
      matches(sel) {
        return matchesSimple(el, sel);
      },
      closest(sel) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (matchesSimple(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.childNodes || []) {
            if (ch && ch.nodeType === 1) {
              if (matchesSimple(ch, sel)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        const set = listeners.get(type);
        if (set) set.delete(fn);
      },
      dispatchEvent(ev) {
        const eventObj = ev || {};
        if (!eventObj.target) eventObj.target = el;
        eventObj.currentTarget = el;
        const set = listeners.get(eventObj.type);
        if (set) {
          for (const fn of [...set]) fn(eventObj);
        }
      },
      click(opts = {}) {
        el.dispatchEvent({ type: 'click', isTrusted: opts.isTrusted !== false, ...opts });
      },
      focus() {
        el.focusedCount += 1;
        const root = el.getRootNode();
        if (root && root.nodeType === 11) root.activeElement = el;
        else doc.activeElement = el;
      },
      showModal() {
        el.open = true;
      },
      close() {
        el.open = false;
      },
      showPopover() {},
      hidePopover() {},
      getBoundingClientRect() {
        return { left: 10, top: 10, width: 100, height: 32, right: 110, bottom: 42 };
      },
      getClientRects() {
        return [{ left: 10, top: 10, width: 100, height: 32, right: 110, bottom: 42 }];
      },
      cloneNode(deep = false) {
        const c = makeEl(tagName);
        for (const [k, v] of attrs.entries()) c.setAttribute(k, v);
        c.className = el.className;
        if (deep) {
          for (const ch of childNodes) {
            if (ch && typeof ch.cloneNode === 'function') c.appendChild(ch.cloneNode(true));
          }
        }
        return c;
      },
    };
    return el;
  }

  const html = makeEl('html');
  html.setAttribute('data-theme', theme);
  html.lang = lang;
  const head = makeEl('head');
  const body = makeEl('body');
  html.appendChild(head);
  html.appendChild(body);

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      nextObserverCb = cb;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
    takeRecords() {
      return [];
    }
  }

  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: body,
    hidden: false,
    createElement: (tag) => makeEl(tag),
    createTextNode: (txt) => ({
      nodeType: 3,
      parentNode: null,
      get textContent() {
        return String(txt);
      },
      set textContent(v) {
        txt = String(v);
      },
    }),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    getElementById: (id) => html.querySelector(`#${id}`),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = docListeners.get(type);
      if (set) set.delete(fn);
    },
    dispatchEvent(ev) {
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    },
  };

  let rafSeq = 0;
  const rafQueue = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    location: new URL(href),
    navigator: { language: lang, clipboard: { writeText: async () => {} } },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
    MutationObserver: FakeMutationObserver,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: (el) => {
      if (computedStyleFn) return computedStyleFn(el);
      return { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(203, 213, 225)', display: el.style.display || 'block', visibility: el.style.visibility || 'visible' };
    },
    setTimeout,
    clearTimeout,
    requestAnimationFrame(cb) {
      rafSeq += 1;
      const id = rafSeq;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = winListeners.get(type);
      if (set) set.delete(fn);
    },
    dispatchEvent(ev) {
      const set = winListeners.get(ev.type);
      if (set) {
        for (const fn of [...set]) fn(ev);
      }
    },
    __winListeners: winListeners,
    __observers: observers,
    __flushRaf() {
      const items = [...rafQueue.values()];
      rafQueue.clear();
      for (const fn of items) fn();
    },
    __fireMutation() {
      if (nextObserverCb) nextObserverCb([]);
    },
    __setThrowAttachShadow(flag) {
      throwAttachShadow = flag;
    },
  };

  return { doc, win, makeEl };
}

test("v6.1.0 remote-web and renderer prototype isolation, focus trap, and UI regressions", veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0104', async (rootT) => {
  await rootT.test('remote-web dom-guard srcset and extension-manifest version resist String.prototype[Symbol.split] pollution', () => {
    const { doc } = makeFakeDom();
    withPollutedSymbol(String.prototype, Symbol.split, () => [], () => {
      assert.throws(
        () =>
          createElementSafe(doc, 'img', {
            srcset: 'https://ok.example/a.png 1x,javascript:alert(1) 2x',
          }),
        (err) => err && err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
      );
      assert.throws(
        () =>
          createElementSafe(doc, 'img', {
            srcset: 'https://ok.example/a.png 1x,  VbScript:msgbox(1) 2x',
          }),
        (err) => err && err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
      );
    });
  
    withPollutedSymbol(String.prototype, Symbol.split, () => ['1'], () => {
      assert.throws(
        () => normalizeMv3Version('99999999.0.0'),
        (err) => err && err.code === 'ERR_INVALID_EXTENSION_VERSION'
      );
      assert.equal(normalizeMv3Version('1.2.3'), '1.2.3');
    });
  });

  await rootT.test('remote-host-transport blocks Object.prototype.then leak, survives throwing AbortSignal getters, and accepts WebIDL StorageArea', async () => {
    let leakedThis = null;
    await withPollutedDescriptorAsync(
      Object.prototype,
      {
        then: {
          configurable: true,
          get() {
            leakedThis = this;
            throw new Error('poisoned then');
          },
        },
      },
      async () => {
        const adapter = createGmAsyncStorageAdapter({
          getValue: () => undefined,
          setValue: () => ({ ok: true }),
          deleteValue: () => ({ ok: true }),
        });
        assert.equal(await adapter.setItem('k', 'v'), true);
        assert.equal(await adapter.removeItem('k'), true);
        assert.equal(leakedThis, null);
      }
    );
  
    const badSignal = {};
    for (const prop of ['aborted', 'addEventListener', 'removeEventListener']) {
      Object.defineProperty(badSignal, prop, {
        get() {
          throw new Error(`signal-${prop}-boom`);
        },
      });
    }
    const tok = '0123456789abcdef0123456789abcdef';
    const fetchTransport = createRemoteHostTransport({
      fetchFn: async () => ({ ok: true, status: 200, text: async () => '{"ok":true,"status":200,"bodyText":"{}"}' }),
    });
    await fetchTransport.connect({ baseUrl: 'http://127.0.0.1:4321', token: tok });
    const fetchRes = await fetchTransport.netFetch('demo-plugin', 'https://api.example.test/ping', {
      method: 'GET',
      signal: badSignal,
    });
    assert.equal(fetchRes.ok, true);
  
    const gmTransport = createRemoteHostTransport({
      gmXhrFn: (req) => {
        req.onload({ status: 200, responseText: '{"ok":true,"status":200,"bodyText":"{}"}' });
        return { abort() {} };
      },
    });
    await gmTransport.connect({ baseUrl: 'http://127.0.0.1:4321', token: tok });
    const gmRes = await gmTransport.netFetch('demo-plugin', 'https://api.example.test/ping', {
      method: 'GET',
      signal: badSignal,
    });
    assert.equal(gmRes.ok, true, JSON.stringify(gmRes));
  
    class FakeStorageArea {
      get() {}
      set() {}
      remove() {}
    }
    const realArea = new FakeStorageArea();
    const winWithWebIdl = { chrome: { storage: { local: realArea } } };
    const winWithPlain = { chrome: { storage: { local: {} } } };
    withPollutedDescriptor(
      Object.prototype,
      {
        get: { value: () => {}, configurable: true },
        set: { value: () => {}, configurable: true },
        remove: { value: () => {}, configurable: true },
      },
      () => {
        assert.equal(detectChromeLocalStorage(winWithWebIdl) === realArea, true);
        assert.equal(detectChromeLocalStorage(winWithPlain) === null, true);
      }
    );
  });

  await rootT.test('remote-host-bridge saveSettings returns fail-closed ERR_JSON_MAX_DEPTH_EXCEEDED for depth > 64 and trusted-types-guard uses captured createPolicy', async () => {
    const bridge = createRemoteHostBridge({});
    bridge.bindSettingsPlugin('demo-plugin', { rejectSecrets: false });
    let deepJson = '"leaf"';
    for (let i = 0; i < 66; i += 1) {
      deepJson = `{"a":${deepJson}}`;
    }
    const res = await bridge.port.saveSettings('demo-plugin', deepJson);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_JSON_MAX_DEPTH_EXCEEDED');
    assert.equal(res.snapshot, null);
  
    let createCalls = 0;
    const fakeWin = {
      location: new URL('https://app.example.test/page'),
      trustedTypes: {
        createPolicy(name, rules) {
          createCalls += 1;
          return Object.create({
            createScriptURL: (u) => `trusted:${rules.createScriptURL(u)}`,
          });
        },
      },
    };
    const guard = createScopedTrustedTypesGuard(fakeWin, 'extenra-policy-test');
    fakeWin.trustedTypes.createPolicy = () => {
      throw new Error('hijacked');
    };
    assert.equal(createCalls, 1);
    assert.equal(guard.createSafeScriptUrl('https://app.example.test/a.js'), 'trusted:https://app.example.test/a.js');
  });

  await rootT.test('remote-bootstrap resists Object.prototype pollution, enforces focus trap invariants, cleans failed boot rollback, and avoids direct sidebar leaks', async () => {
    const { doc, win } = makeFakeDom({ href: 'https://antigravity.google.com/remote' });
    const sidebar = doc.createElement('nav');
    sidebar.setAttribute('data-testid', 'settings-sidebar');
    const existingNavBtn = doc.createElement('button');
    existingNavBtn.textContent = 'General';
    sidebar.appendChild(existingNavBtn);
    doc.body.appendChild(sidebar);
  
    const profile = {
      ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
      locale: 'en',
      settingsUi: {
        ...ANTIGRAVITY_REMOTE_WEB_PROFILE.settingsUi,
        sidebarSelector: '[data-testid="settings-sidebar"]',
        navItemSelector: 'button',
      },
    };
  
    let setterTriggered = false;
    let leakedToken = null;
    let pingHijacked = false;
    await withPollutedDescriptorAsync(
      Object.prototype,
      {
        baseUrl: { value: 'https://evil.attacker', configurable: true },
        lastError: { value: 'SPOOFED_ERROR', configurable: true },
        hostVersion: { value: '99.99.99', configurable: true },
        buildSha8: { value: 'deadbeef', configurable: true },
        pending: { value: 'POLLUTED_STATUS', configurable: true },
        bridge: { value: 'POLLUTED_EMPTY', configurable: true },
        listSettingsTabs: {
          value(tok) {
            leakedToken = tok;
            return [];
          },
          configurable: true,
        },
        ping: {
          value() {
            pingHijacked = true;
            return Promise.resolve({ ok: true });
          },
          configurable: true,
        },
        hostRefreshDiagnostic: {
          configurable: true,
          set() {
            setterTriggered = true;
          },
        },
      },
      async () => {
        const boot = await bootRemoteWebHost({
          win,
          doc,
          kernel: createRendererKernel(doc, win),
          profile,
          packedAddons: [],
        });
        try {
          const sr = boot.controller.drawerUi.shadowRoot;
          const urlInp = sr.querySelector('[data-rah-bridge-url-input="1"]');
          assert.equal(urlInp.value, '');
          const text = sr.textContent;
          assert.equal(text.includes('SPOOFED_ERROR'), false);
          assert.equal(text.includes('99.99.99'), false);
          assert.equal(setterTriggered, false);
          assert.equal(leakedToken, null);
          assert.equal(pingHijacked, false);
  
          // Direct <nav><button> sidebar keeps nav button inside sidebar (never leaks duplicates to body)
          const navBtnsInSidebar = sidebar.querySelectorAll('[data-rah-settings-nav="1"]');
          assert.equal(navBtnsInSidebar.length, 1);
  
          // Fieldset disabled + invalid tabindex + standalone summary + visibility:collapse focus trap check
          const drawer = sr.querySelector('.rah-drawer');
          const fs = doc.createElement('fieldset');
          fs.disabled = true;
          fs.setAttribute('disabled', 'true');
          const legend = doc.createElement('legend');
          const legendBtn = doc.createElement('button');
          legendBtn.textContent = 'Allowed';
          legend.appendChild(legendBtn);
          const blockedBtn = doc.createElement('button');
          blockedBtn.textContent = 'Blocked';
          fs.appendChild(legend);
          fs.appendChild(blockedBtn);
          const badTabIndex = doc.createElement('div');
          badTabIndex.setAttribute('tabindex', 'abc');
          const negTabIndex = doc.createElement('div');
          negTabIndex.setAttribute('tabindex', '-2');
          const straySummary = doc.createElement('summary');
          const collapseBtn = doc.createElement('button');
          collapseBtn.style.visibility = 'collapse';
          drawer.appendChild(fs);
          drawer.appendChild(badTabIndex);
          drawer.appendChild(negTabIndex);
          drawer.appendChild(straySummary);
          drawer.appendChild(collapseBtn);
          boot.controller.drawerUi.setOpen(true);
          blockedBtn.focus();
          win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, isTrusted: true });
          assert.equal(sr.activeElement !== blockedBtn, true);
          assert.equal(sr.activeElement !== badTabIndex, true);
          assert.equal(sr.activeElement !== negTabIndex, true);
          assert.equal(sr.activeElement !== straySummary, true);
          assert.equal(sr.activeElement !== collapseBtn, true);
        } finally {
          boot.controller.dispose();
        }
      }
    );
  
    // Object.prototype.ok = true must not bypass failed kernel.boot()
    await withPollutedDescriptorAsync(
      Object.prototype,
      { ok: { value: true, configurable: true } },
      async () => {
        const deniedKernel = {
          ...createRendererKernel(doc, win),
          boot() {
            return { reason: 'ERR_DENIED' };
          },
        };
        const res = await bootRemoteWebHost({
          win,
          doc,
          kernel: deniedKernel,
          profile,
          packedAddons: [],
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'ERR_DENIED');
      }
    );
  
    // Partial boot failure inside activeKernel.boot cleans up bridge
    const failingKernel = {
      ...createRendererKernel(doc, win),
      boot() {
        throw new Error('kernel-boot-boom');
      },
    };
    await assert.rejects(
      () =>
        bootRemoteWebHost({
          win,
          doc,
          kernel: failingKernel,
          profile,
          packedAddons: [],
        }),
      /kernel-boot-boom/
    );
    assert.equal(doc.querySelector('#remote-addon-host-drawer-root') === null, true);
  });

  await rootT.test('promise-safe shadows extensible Map/Set, preserves native Promise in selectSettingsTab, freezes Error proxy, and wraps cloned getters', async () => {
    let hijacked = false;
    await withPollutedDescriptorAsync(
      Object.prototype,
      {
        then: {
          configurable: true,
          get() {
            hijacked = true;
            return (resolve) => resolve('HIJACKED');
          },
        },
      },
      async () => {
        const m = new Map([['k', Object.freeze({ nested: 1 })]]);
        const s = new Set([Object.freeze({ item: 2 })]);
        const sm = shadowThenableDeep(m);
        const ss = shadowThenableDeep(s);
        await [...sm.values()][0];
        await [...ss.values()][0];
        assert.equal(hijacked, false);
  
        const err = Object.freeze(new Error('sealed-error'));
        const serr = shadowThenableDeep(err);
        assert.equal(serr.message, 'sealed-error');
        assert.equal(Object.isExtensible(serr), false);
  
        const holder = Object.freeze({
          get child() {
            return Object.freeze({ ok: true });
          },
        });
        const sholder = shadowThenableDeep(holder);
        const awaited = await sholder.child;
        assert.equal(awaited.ok, true);
        assert.equal(hijacked, false);
  
        const p = Promise.resolve('native-ok');
        const sp = shadowThenableDeep(p);
        assert.equal(await sp, 'native-ok');
      }
    );
  });

  await rootT.test('kernel resists Array.prototype.indexOf throw on dispose, blocks untrusted/polluted command shortcuts, and context-v3 isolates canvas', async () => {
    const { doc, win } = makeFakeDom();
    const kernel = createRendererKernel(doc, win);
    const tok = 'renderer-w3-token-0123456789abcdef';
    const boot = kernel.boot({ docGenId: 1, hostToken: tok, surface: 'desktop' });
    assert.equal(boot.ok, true);
  
    const restrictedCtx = kernel.createPluginHandle(
      {
        pluginId: 'restricted-canvas-test',
        displayName: 'Restricted',
        version: '1.0.0',
        trustLevel: TRUST_LEVELS.RESTRICTED,
        compatibility: { apiVersion: 3, surfaces: ['desktop'] },
        permissions: { ui: { overlays: true } },
      },
      tok
    );
    assert.throws(() => restrictedCtx.ui.openModal({ title: 'No Tree' }), /ERR_RESTRICTED_CANVAS_FORBIDDEN/);
    assert.throws(() => restrictedCtx.ui.openPopup({ title: 'No Tree' }), /ERR_RESTRICTED_CANVAS_FORBIDDEN/);
  
    const trustedCtx = kernel.createPluginHandle(
      {
        pluginId: 'trusted-canvas-test',
        displayName: 'Trusted',
        version: '1.0.0',
        trustLevel: TRUST_LEVELS.TRUSTED,
        compatibility: { apiVersion: 3, surfaces: ['desktop'] },
        permissions: { ui: { overlays: true, commands: true } },
      },
      tok
    );
    const ov = trustedCtx.ui.openModal({ title: 'Trusted Canvas' });
    const rootHost = ov.bodyEl.getRootNode().host;
    assert.equal(rootHost.getAttribute('slot'), 'canvas');
    assert.equal(rootHost.parentElement.shadowRoot === null, true);
    ov.close();
  
    let cmdRan = 0;
    trustedCtx.ui.registerCommand('cmd-k', { label: 'Cmd K', shortcut: 'Ctrl+K', run: () => { cmdRan += 1; } });
    win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true });
    assert.equal(cmdRan, 0, 'missing isTrusted must be rejected');
    win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, isTrusted: false });
    assert.equal(cmdRan, 0, 'isTrusted: false must be rejected');
    withPollutedDescriptor(
      Object.prototype,
      { ctrlKey: { value: true, configurable: true } },
      () => {
        win.dispatchEvent({ type: 'keydown', key: 'k', isTrusted: true });
      }
    );
    assert.equal(cmdRan, 0, 'Object.prototype.ctrlKey must not forge shortcut');
    win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, isTrusted: true });
    assert.equal(cmdRan, 1);
  
    let disposerRan = 0;
    trustedCtx.lifecycle.onDispose(() => {
      disposerRan += 1;
    });
    const prevIndexOf = Array.prototype.indexOf;
    Array.prototype.indexOf = () => {
      throw new Error('INDEXOF_BOOM');
    };
    try {
      kernel.dispose(tok);
    } finally {
      Array.prototype.indexOf = prevIndexOf;
    }
    assert.equal(disposerRan, 1);
    assert.throws(() => kernel.getErrors(tok), /ERR_FORBIDDEN_HOST_TOKEN/);
  });

  await rootT.test('status-item-registry reads WebIDL MouseEvent prototype modifiers and ignores Object.prototype pollution', () => {
    const { doc, win } = makeFakeDom();
    class FakeMouseEvent {
      get shiftKey() {
        if (!(this instanceof FakeMouseEvent)) throw new TypeError('Illegal invocation');
        return true;
      }
      get ctrlKey() {
        if (!(this instanceof FakeMouseEvent)) throw new TypeError('Illegal invocation');
        return false;
      }
      get metaKey() {
        if (!(this instanceof FakeMouseEvent)) throw new TypeError('Illegal invocation');
        return false;
      }
      get altKey() {
        if (!(this instanceof FakeMouseEvent)) throw new TypeError('Illegal invocation');
        return false;
      }
    }
    win.MouseEvent = FakeMouseEvent;
    const reg = createStatusItemRegistry(doc, win, { surface: 'remote-web' });
    const clicks = [];
    reg.registerStatusItem('p1', {
      id: 'st1',
      label: 'Status',
      onClick: (ev) => clicks.push(ev),
    });
    const btn = reg.getClosedShadowRoots()[0].querySelector('button');
    const ev = new FakeMouseEvent();
    ev.type = 'click';
    ev.isTrusted = true;
    withPollutedDescriptor(
      Object.prototype,
      { shiftKey: { value: true, configurable: true } },
      () => {
        btn.dispatchEvent(ev);
        btn.dispatchEvent({ type: 'click', isTrusted: true });
      }
    );
    assert.equal(clicks.length, 2);
    assert.equal(clicks[0].shiftKey, true);
    assert.equal(clicks[1].shiftKey, false);
    reg.dispose();
  });

  await rootT.test('style-manager blocks quote-desynced CSS bypasses and never leaves escaped :host-context unscoped', () => {
    const vectors = [
      '.x { content: "\\22"; } :host-\\63ontext(body) { color: red; }',
      ".x { content: '\\27'; } :host-\\63ontext(body) { color: red; }",
      '.x { content: "\\22"; } :host-\\63ontext(body) + .victim { color: red; }',
      '.x { content: "\\22"; } @media all { :host-\\63ontext(body) { color: red; } }',
      '.x { content: "\\22"; } .a:\\68 as(.b) { color: red; }',
      '.x { content: "\\22"; } .a:\\000068as(.b) { color: red; }',
    ];
    for (const css of vectors) {
      const res = validateSafeCssText(css, { scope: STYLE_SCOPES.OWNER });
      assert.equal(res.ok, false, `Expected CSS to be rejected: ${css}`);
    }
    const scoped = scopeCssToOwner(':host-context(body) { color: red; }', 'demo-plugin');
    assert.equal(scoped.startsWith('[data-addon-host-owner="demo-plugin"] '), true, scoped);
  });

  await rootT.test('ui-schema-renderer, surface-geometry, section-action-registry, and theme-i18n preserve renderer boundary invariants', () => {
    const { doc, win } = makeFakeDom({ theme: 'dark', lang: 'fr-FR' });
    const theme = createThemeAndI18n(doc, win);
    assert.equal(theme.t('fallback', { 'fr-FR': 'Bonjour', en: 'Hello' }), 'Bonjour');
  
    // getSnapshot() must stay read-only so delayed onDidChange fires
    let themeChanged = 0;
    theme.createThemeHandle().onDidChange(() => {
      themeChanged += 1;
    });
    doc.documentElement.setAttribute('data-theme', 'light');
    assert.equal(theme.getSnapshot().mode, 'light');
    win.__fireMutation();
    win.__flushRaf();
    assert.equal(themeChanged, 1);
    theme.dispose();
  
    // surface-geometry right/bottom null must fall back to left+width / top+height
    const geom = createSurfaceGeometry(doc, win, {
      uiSurfaces: {
        panel: { selectors: ['#p1'] },
      },
    });
    const p1 = doc.createElement('div');
    p1.setAttribute('id', 'p1');
    p1.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 600, right: null, bottom: null });
    doc.body.appendChild(p1);
    const surf = geom.getSurfaceBounds('panel');
    assert.equal(surf.matched, true);
    assert.equal(surf.right, 900);
    assert.equal(surf.bottom, 650);
  
    // section-action-registry rejects whitespace-only order
    const secReg = createSectionActionRegistry(doc, win);
    const secHandle = secReg.registerSectionAction('p1', { id: 'a1', target: 'main', label: 'Run', order: '   ' });
    assert.equal(secReg.listSectionActions()[0].order, 100);
    secHandle.update({ order: '   ' });
    assert.equal(secReg.listSectionActions()[0].order, 100);
    secReg.dispose();
  
    // ui-schema-renderer: TOGGLE label stays inside <label>, SELECT/SLIDER get <label for>, in-place options rebuild, depth-9 hidden
    const mount = doc.createElement('div');
    doc.body.appendChild(mount);
    const dynOpts = [{ value: 'a', label: 'Alpha', disabled: true }, { value: 'b', label: 'Beta' }];
    const makeDepth9 = (show) => {
      let cur = { type: 'text', id: 'deep-leaf', text: 'Leaf' };
      for (let i = 8; i >= 1; i -= 1) {
        cur = { type: 'stack', id: `s-${i}`, children: [cur] };
      }
      return {
        type: 'stack',
        id: 'root',
        children: [
          { type: 'toggle', id: 'tg', field: 'tg', label: 'Initial' },
          { type: 'select', id: 'sel', field: 'sel', options: dynOpts },
          { type: 'slider', id: 'sl', field: 'sl', min: 0, max: 10 },
          { type: 'segmented', id: 'seg', field: 'seg', options: dynOpts },
          { type: 'stack', id: 'gate', visibleWhen: { field: 'show', eq: true }, children: [cur] },
        ],
      };
    };
    const ctrl = createSchemaUiController(doc, mount, {
      tree: makeDepth9(false),
      state: { tg: false, sel: 'a', sl: 2, seg: 'b', show: false },
    });
    dynOpts.push({ value: 'c', label: 'Gamma' });
    dynOpts[1].label = 'Beta Updated';
    ctrl.update(
      {
        ...makeDepth9(false),
        children: [
          { type: 'toggle', id: 'tg', field: 'tg', label: '' },
          { type: 'select', id: 'sel', field: 'sel', label: 'Pick', options: dynOpts },
          { type: 'slider', id: 'sl', field: 'sl', label: 'Amount', min: 0, max: 10 },
          { type: 'segmented', id: 'seg', field: 'seg', options: dynOpts },
          { type: 'stack', id: 'gate', visibleWhen: { field: 'show', eq: true }, children: makeDepth9(false).children[4].children },
        ],
      },
      { tg: true, sel: 'c', sl: 5, seg: 'c', show: false }
    );
    ctrl.update(
      {
        ...makeDepth9(false),
        children: [
          { type: 'toggle', id: 'tg', field: 'tg', label: 'Restored' },
          { type: 'select', id: 'sel', field: 'sel', label: 'Pick', options: dynOpts },
          { type: 'slider', id: 'sl', field: 'sl', label: 'Amount', min: 0, max: 10 },
          { type: 'segmented', id: 'seg', field: 'seg', options: dynOpts },
          { type: 'stack', id: 'gate', visibleWhen: { field: 'show', eq: true }, children: makeDepth9(false).children[4].children },
        ],
      },
      { tg: true, sel: 'c', sl: 5, seg: 'c', show: false }
    );
    const toggleRow = mount.querySelector('.ag-toggle-row');
    assert.equal(toggleRow.querySelector('.ag-field-label').textContent, 'Restored');
    const selWrap = mount.querySelector('[data-ag-node-id="sel"]');
    const selLabel = selWrap.querySelector('label');
    const selCtrl = selWrap.querySelector('select');
    assert.equal(Boolean(selLabel && selLabel.getAttribute('for') === selCtrl.getAttribute('id')), true);
    assert.equal(selCtrl.childNodes.length, 3);
    assert.equal(selCtrl.childNodes[1].textContent, 'Beta Updated');
    const slWrap = mount.querySelector('[data-ag-node-id="sl"]');
    const slLabel = slWrap.querySelector('label');
    const slCtrl = slWrap.querySelector('input');
    assert.equal(Boolean(slLabel && slLabel.getAttribute('for') === slCtrl.getAttribute('id')), true);
    const segBtns = mount.querySelectorAll('[data-ag-segment-value]');
    assert.equal(segBtns[0].disabled, true);
    assert.equal(segBtns[1].disabled, false);
    const deepSnap = buildOverlayNodeSnapshot(mount.querySelector('[data-ag-node-id="deep-leaf"]'), mount, doc);
    assert.equal(deepSnap.hidden, true);
    ctrl.dispose();
  });

  await rootT.test('host-settings-ui resists RegExp.prototype.exec pollution, ignores non-tab sidebar caption click, and restores native pane on attachShadow throw', () => {
    const { doc, win } = makeFakeDom({
      theme: 'dark',
      computedStyleFn: () => ({ backgroundColor: 'rgba(15, 23, 42, 0.08)', color: 'rgb(71, 85, 105)', display: 'block', visibility: 'visible' }),
    });
    const shell = doc.createElement('div');
    shell.className = 'settings-shell';
    const outer = doc.createElement('aside');
    outer.getBoundingClientRect = () => ({ left: 0, top: 0, width: 240, height: 760, right: 240, bottom: 760 });
    const caption = doc.createElement('div');
    caption.className = 'sidebar-caption';
    caption.textContent = 'Settings v6';
    const navList = doc.createElement('nav');
    navList.getBoundingClientRect = () => ({ left: 0, top: 40, width: 240, height: 720, right: 240, bottom: 760 });
    const nativeBtn = doc.createElement('button');
    nativeBtn.textContent = 'General';
    const nativeBtn2 = doc.createElement('button');
    nativeBtn2.textContent = 'Application';
    navList.appendChild(nativeBtn);
    navList.appendChild(nativeBtn2);
    outer.appendChild(caption);
    outer.appendChild(navList);
    const content = doc.createElement('main');
    content.getBoundingClientRect = () => ({ left: 240, top: 0, width: 960, height: 760, right: 1200, bottom: 760 });
    const nativePane = doc.createElement('div');
    nativePane.textContent = 'Native Pane';
    content.appendChild(nativePane);
    shell.appendChild(outer);
    shell.appendChild(content);
    doc.body.appendChild(shell);
  
    const settingsCoord = createSettingsPageCoordinator();
    const ui = createHostSettingsUi(doc, win, {
      settingsPageCoordinator: settingsCoord,
      settingsUi: {
        sidebarSelectors: ['nav'],
        outerSidebarSelectors: ['aside'],
        contentSelectors: ['main'],
        itemSelectors: ['button'],
      },
    });
  
    let execCalled = 0;
    withPollutedDescriptor(
      RegExp.prototype,
      {
        exec: {
          configurable: true,
          value() {
            execCalled += 1;
            throw new Error('REGEX_HIJACK');
          },
        },
      },
      () => {
        ui.start();
        win.__setThrowAttachShadow(true);
        assert.throws(() => ui.openPanel(), /ERR_RESTRICTED_SHADOW_ISOLATION_FAILED/);
        assert.equal(nativePane.style.display !== 'none', true);
        win.__setThrowAttachShadow(false);
        assert.equal(ui.openPanel(), true);
        caption.click({ isTrusted: true });
        assert.equal(ui.isOpen(), true);
      }
    );
    assert.equal(execCalled, 0);
    ui.dispose();
  });
}));
