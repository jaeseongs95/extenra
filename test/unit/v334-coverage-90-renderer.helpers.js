'use strict';

const assert = require('node:assert/strict');

const {
  createSchemaUiController,
  buildOverlayChrome,
  createHeaderLocaleSwitch,
} = require('../../src/runtime/renderer/ui-schema-renderer');

const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');

const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');

const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');

const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { createServiceBus } = require('../../src/runtime/renderer/service-bus');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const { createStyleManager } = require('../../src/runtime/renderer/style-manager');

const { isNodeIgnored, isElementInsideIgnored } = require('../../src/runtime/renderer/ignore-guard');

const { createEventBus } = require('../../src/runtime/renderer/event-bus');

const { createSettingsTabCoordinator } = require('../../src/runtime/renderer/settings-tab-coordinator');

const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');

const { wrapHostBridgePort, isValidHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createTestHost } = require('../../packages/sdk/src/test-host');

function createRichMockDom() {
  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const childNodes = [];
    let textVal = '';
    let rect = { left: 100, top: 100, width: 120, height: 32, right: 220, bottom: 132 };
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      type: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      min: '',
      max: '',
      isConnected: true,
      style: {},
      parentNode: null,
      get parentElement() { return el.parentNode; },
      childNodes,
      get children() { return childNodes.filter((c) => c && c.nodeType === 1); },
      get firstChild() { return childNodes[0] || null; },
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
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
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
        if (i !== -1) { childNodes.splice(i, 1); c.parentNode = null; }
        return c;
      },
      remove() {
        if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el);
      },
      contains(target) {
        if (target === el) return true;
        return childNodes.some((c) => c === target || (c.contains && c.contains(target)));
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (sel.startsWith('[') && sel.endsWith(']')) {
            const inner = sel.slice(1, -1);
            if (cur.hasAttribute && cur.hasAttribute(inner)) return cur;
          } else if (sel.startsWith('.')) {
            if (String(cur.className || '').split(/\s+/).includes(sel.slice(1))) return cur;
          } else if (String(cur.tagName || '').toLowerCase() === sel.toLowerCase()) {
            return cur;
          }
          cur = cur.parentNode;
        }
        return null;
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
      setMockRect(r) { rect = { ...rect, ...r }; },
      getBoundingClientRect() { return { ...rect }; },
      select() { el._selected = true; },
      attachShadow({ mode } = {}) {
        const sr = makeEl('#shadow-root');
        sr.mode = mode || 'open';
        sr.host = el;
        el.shadowRoot = sr;
        return sr;
      },
      cloneNode(deep = false) {
        const clone = makeEl(tag);
        for (const [k, v] of attrs.entries()) clone.setAttribute(k, v);
        clone.className = el.className;
        clone.value = el.value;
        clone.setMockRect({ ...rect });
        if (deep) {
          for (const c of childNodes) {
            if (c && c.nodeType === 3) {
              clone.appendChild({ nodeType: 3, textContent: c.textContent, parentNode: null });
            } else if (c && typeof c.cloneNode === 'function') {
              clone.appendChild(c.cloneNode(true));
            }
          }
        }
        return clone;
      },
      querySelectorAll(sel) {
        const out = [];
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        const match = (n, p) => {
          if (!n || n.nodeType !== 1) return false;
          if (p.startsWith('[')) {
            const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p);
            if (!m) return false;
            const v = n.getAttribute(m[1]);
            return v !== null && (m[2] === undefined || v === m[2]);
          }
          if (p.startsWith('.')) return String(n.className || '').split(/\s+/).includes(p.slice(1));
          return n.tagName.toLowerCase() === p.toLowerCase();
        };
        const walk = (node) => {
          for (const c of node.childNodes || []) {
            if (parts.some((p) => match(c, p))) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    };
    return el;
  }
  const html = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  html.appendChild(head);
  html.appendChild(body);
  const doc = {
    documentElement: html,
    head,
    body,
    activeElement: null,
    createElement: makeEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t || ''), parentNode: null }),
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    addEventListener(type, fn) { html.addEventListener(type, fn); },
    removeEventListener(type, fn) { html.removeEventListener(type, fn); },
  };
  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener(t, fn) {
      if (winListeners.has(t)) winListeners.get(t).delete(fn);
    },
    dispatchEvent(ev) {
      const s = winListeners.get(ev && ev.type);
      if (s) for (const fn of Array.from(s)) fn(ev);
    },
  };
  return { doc, win, body, makeEl };
}

module.exports = {
  assert,
  createSchemaUiController,
  buildOverlayChrome,
  createHeaderLocaleSwitch,
  createPlacementEngine,
  createRendererKernel,
  createSectionActionRegistry,
  createRegionObserver,
  createStatusItemRegistry,
  createSurfaceGeometry,
  createHostSettingsUi,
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
};
