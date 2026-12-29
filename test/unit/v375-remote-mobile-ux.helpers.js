'use strict';

const assert = require('node:assert/strict');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createRegionObserver, isNodeInsideEditable } = require('../../src/runtime/renderer/region-observer');

const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');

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
      get nextSibling() {
        if (!el.parentNode || !Array.isArray(el.parentNode.childNodes)) return null;
        const siblings = el.parentNode.childNodes;
        const idx = siblings.indexOf(el);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      cloneNode(deep = false) {
        const cloned = makeEl(el.tagName.toLowerCase());
        for (const [k, v] of attrs.entries()) cloned.setAttribute(k, v);
        if (el.className) cloned.className = el.className;
        if (deep) {
          for (const c of childNodes) {
            if (c && typeof c.cloneNode === 'function') cloned.appendChild(c.cloneNode(true));
          }
        }
        return cloned;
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
      get attributes() {
        return Array.from(attrs.entries(), ([name, value]) => ({ name, value }));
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

module.exports = {
  assert,
  createRendererKernel,
  createRegionObserver,
  isNodeInsideEditable,
  createPlacementEngine,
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
};
