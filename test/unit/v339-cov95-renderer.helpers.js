'use strict';

const assert = require('node:assert/strict');

const promiseSafe = require('../../src/runtime/renderer/promise-safe');

const {
  HOST_LOCALE_STORAGE_KEY,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
} = require('../../src/runtime/renderer/theme-i18n');

const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');

const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');

const {
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
} = require('../../src/runtime/renderer/style-manager');

const {
  createSchemaUiController,
  createHeaderLocaleSwitch,
  buildOverlayChrome,
} = require('../../src/runtime/renderer/ui-schema-renderer');

const {
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
} = require('../../src/runtime/renderer/section-action-registry');

const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');

const {
  createRendererKernel,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
} = require('../../src/runtime/renderer/kernel');

const {
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  PLUGIN_PANE_ATTR,
  LANG_STORAGE_KEY,
  createHostSettingsUi,
} = require('../../src/runtime/renderer/host-settings-ui');

const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');

const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');

const { createServiceBus } = require('../../src/runtime/renderer/service-bus');

const { createEventBus } = require('../../src/runtime/renderer/event-bus');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

function matchSingleSelector(el, sel) {
  if (!el || el.nodeType !== 1 || !sel) return false;
  const s = String(sel).trim();
  if (!s) return false;
  // Tag + attribute: e.g. style[data-x="1"] or div[data-x]
  const tagAttr = /^([a-zA-Z0-9_-]+)?\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s);
  if (tagAttr) {
    if (tagAttr[1] && String(el.tagName || '').toLowerCase() !== tagAttr[1].toLowerCase()) {
      return false;
    }
    const v = typeof el.getAttribute === 'function' ? el.getAttribute(tagAttr[2]) : null;
    return v !== null && (tagAttr[3] === undefined || v === tagAttr[3]);
  }
  if (s.startsWith('.')) {
    return String(el.className || '').split(/\s+/).includes(s.slice(1));
  }
  if (s.startsWith('#')) {
    return el.getAttribute && el.getAttribute('id') === s.slice(1);
  }
  return String(el.tagName || '').toLowerCase() === s.toLowerCase();
}

function createFullMockDom({ withShadow = true, withStyleMethods = true } = {}) {
  const docRef = { current: null };
  const shadowRoots = new WeakMap();

  function makeStyle() {
    const st = {};
    if (withStyleMethods) {
      st.setProperty = (prop, value) => {
        const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
        st[camel] = value;
        st[prop] = value;
      };
      st.removeProperty = (prop) => {
        const camel = prop.replace(/-([a-z])/g, (_m, ch) => ch.toUpperCase());
        delete st[camel];
        delete st[prop];
      };
    }
    return st;
  }

  function makeTextNode(text, { includeNodeValue = true } = {}) {
    const node = {
      nodeType: 3,
      parentNode: null,
      get parentElement() {
        return node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null;
      },
      textContent: String(text === undefined || text === null ? '' : text),
    };
    if (includeNodeValue) {
      Object.defineProperty(node, 'nodeValue', {
        enumerable: true,
        configurable: true,
        get() {
          return node.textContent;
        },
        set(v) {
          node.textContent = String(v === undefined || v === null ? '' : v);
        },
      });
    }
    return node;
  }

  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    let textVal = '';
    let rect = { left: 100, top: 100, width: 120, height: 32, right: 220, bottom: 132 };
    let shadowRootRef = null;

    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      type: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      isConnected: true,
      style: makeStyle(),
      parentNode: null,
      get parentElement() {
        return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null;
      },
      childNodes,
      get children() {
        return childNodes.filter((c) => c && c.nodeType === 1);
      },
      get firstChild() {
        return childNodes[0] || null;
      },
      get firstElementChild() {
        return childNodes.find((c) => c && c.nodeType === 1) || null;
      },
      get nextSibling() {
        if (!el.parentNode || !Array.isArray(el.parentNode.childNodes)) return null;
        const idx = el.parentNode.childNodes.indexOf(el);
        return idx >= 0 && idx + 1 < el.parentNode.childNodes.length ? el.parentNode.childNodes[idx + 1] : null;
      },
      get shadowRoot() {
        return shadowRootRef;
      },
      get textContent() {
        if (childNodes.length === 0) return textVal;
        return textVal + childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        textVal = String(v === undefined || v === null ? '' : v);
        childNodes.length = 0;
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') el.className = String(v);
        if (k === 'hidden') el.hidden = true;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
        if (k === 'hidden') el.hidden = false;
      },
      appendChild(c) {
        if (!c) return c;
        if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
        c.parentNode = el;
        childNodes.push(c);
        return c;
      },
      insertBefore(c, ref) {
        if (!c) return c;
        if (c.parentNode && c.parentNode.removeChild) c.parentNode.removeChild(c);
        c.parentNode = el;
        const i = ref ? childNodes.indexOf(ref) : -1;
        if (i === -1) childNodes.push(c);
        else childNodes.splice(i, 0, c);
        return c;
      },
      removeChild(c) {
        const i = childNodes.indexOf(c);
        if (i !== -1) {
          childNodes.splice(i, 1);
          c.parentNode = null;
        }
        return c;
      },
      remove() {
        if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el);
      },
      contains(target) {
        if (target === el) return true;
        return childNodes.some((c) => c === target || (c && c.contains && c.contains(target)));
      },
      matches(sel) {
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        return parts.some((p) => matchSingleSelector(el, p));
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (cur.nodeType === 1 && cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      getRootNode() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur.nodeType === 11 ? cur : docRef.current;
      },
      cloneNode(deep = false) {
        const copy = makeEl(el.tagName);
        copy.className = el.className;
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        if (childNodes.length === 0 && textVal) {
          copy.textContent = textVal;
        } else if (deep) {
          for (const ch of childNodes) {
            if (ch.nodeType === 3) {
              copy.appendChild(makeTextNode(ch.textContent, { includeNodeValue: 'nodeValue' in ch }));
            } else if (ch.cloneNode) {
              copy.appendChild(ch.cloneNode(true));
            }
          }
        }
        return copy;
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
      focus() {
        if (docRef.current) docRef.current.activeElement = el;
      },
      select() {},
      showModal() {
        el.open = true;
      },
      close() {
        el.open = false;
      },
      showPopover() {
        el.open = true;
      },
      hidePopover() {
        el.open = false;
      },
      setMockRect(r) {
        rect = { ...rect, ...r };
      },
      getBoundingClientRect() {
        return { ...rect };
      },
      querySelectorAll(sel) {
        const out = [];
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        const walk = (node) => {
          for (const c of node.childNodes || []) {
            if (c && c.nodeType === 1 && parts.some((p) => matchSingleSelector(c, p))) {
              out.push(c);
            }
            if (c && c.childNodes) walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
    };

    if (withShadow) {
      el.attachShadow = ({ mode = 'open' } = {}) => {
        const sr = makeEl('shadow-root');
        sr.nodeType = 11;
        sr.mode = mode;
        sr.host = el;
        sr.activeElement = null;
        shadowRootRef = mode === 'open' ? sr : null;
        shadowRoots.set(el, sr);
        return sr;
      };
    }

    return el;
  }

  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  html.appendChild(head);
  html.appendChild(body);
  const docListeners = new Map();
  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: null,
    readyState: 'complete',
    createElement: makeEl,
    createTextNode: makeTextNode,
    _getShadowRoot: (el) => shadowRoots.get(el) || null,
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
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
  docRef.current = doc;

  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    crypto: globalThis.crypto,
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

  return { doc, win, html, head, body, makeEl, makeTextNode, docListeners, winListeners };
}

module.exports = {
  assert,
  promiseSafe,
  HOST_LOCALE_STORAGE_KEY,
  normalizeHostLocale,
  buildTokenCss,
  createThemeAndI18n,
  createPlacementEngine,
  createStatusItemRegistry,
  createToastAndDialogManager,
  createSurfaceGeometry,
  validateSafeCssText,
  scopeCssToOwner,
  createStyleManager,
  createSchemaUiController,
  createHeaderLocaleSwitch,
  buildOverlayChrome,
  SECTION_STYLE_ATTR,
  SECTION_GROUP_ATTR,
  SECTION_BTN_ATTR,
  createSectionActionRegistry,
  createAddonContextV3,
  createRendererKernel,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  PLUGIN_PANE_ATTR,
  LANG_STORAGE_KEY,
  createHostSettingsUi,
  createSlotManager,
  createRegionObserver,
  createServiceBus,
  createEventBus,
  createStorageV3,
  createSettingsPageCoordinator,
  matchSingleSelector,
  createFullMockDom,
};
