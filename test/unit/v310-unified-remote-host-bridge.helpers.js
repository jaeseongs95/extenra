'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const { validateAddonManifest, isReservedSettingsFileName } = require('../../src/core/manifest-validator');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');

const { createConfigBridge } = require('../../src/runtime/main/config-bridge');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createRemoteBridgeServer, decodePairingCode } = require('../../src/runtime/main/remote-bridge-server');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { createRemoteHostTransport, parsePairingCode } = require('../../src/adapters/remote-web/remote-host-transport');

const { bootRemoteWebHost, DRAWER_HOST_ID } = require('../../src/adapters/remote-web/remote-bootstrap');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeFakeDom({ href = 'https://remote.example.test/app' } = {}) {
  const storageMap = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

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

    const el = {
      tagName: String(tagName || 'div').toUpperCase(),
      nodeName: String(tagName || 'div').toUpperCase(),
      nodeType: 1,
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
      get nextSibling() {
        if (!el.parentNode) return null;
        const siblings = el.parentNode.childNodes;
        const idx = siblings.indexOf(el);
        return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
      },
      style,
      className: '',
      value: '',
      disabled: false,
      hidden: false,
      isConnected: true,
      get shadowRoot() {
        return shadowRoot;
      },
      get textContent() {
        if (childNodes.length === 0) return textContentValue;
        return textContentValue + childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        textContentValue = String(v === undefined || v === null ? '' : v);
        childNodes.length = 0;
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'class') el.className = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'value') el.value = val;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
        if (k === 'hidden') el.hidden = false;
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
        for (let i = 0; i < childNodes.length; i += 1) {
          if (childNodes[i] === target || (typeof childNodes[i].contains === 'function' && childNodes[i].contains(target))) {
            return true;
          }
        }
        return false;
      },
      cloneNode(deep) {
        const cloned = makeEl(el.tagName.toLowerCase());
        for (const [k, v] of attrs.entries()) cloned.setAttribute(k, v);
        if (childNodes.length === 0) {
          cloned.textContent = textContentValue;
        } else if (deep) {
          for (const c of childNodes) {
            if (c.nodeType === 3) cloned.appendChild(doc.createTextNode(c.textContent));
            else if (typeof c.cloneNode === 'function') cloned.appendChild(c.cloneNode(true));
          }
        }
        return cloned;
      },
      attachShadow({ mode } = {}) {
        const sr = makeEl('#shadow-root');
        sr.mode = mode || 'open';
        sr.host = el;
        if (mode !== 'closed') shadowRoot = sr;
        return sr;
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
      click() {
        return el.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
      },
      focus() {
        doc.activeElement = el;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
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
          if (p.startsWith('.')) {
            return String(node.className || '').split(/\s+/).includes(p.slice(1));
          }
          if (p.startsWith('#')) {
            return node.getAttribute('id') === p.slice(1);
          }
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
      closest(sel) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          const attrM = String(sel || '').match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const v = cur.getAttribute(attrM[1]);
            if (v !== null && (attrM[2] === undefined || v === attrM[2])) return cur;
          }
          cur = cur.parentElement;
        }
        return null;
      },
    };
    return el;
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (text) => ({ nodeType: 3, nodeName: '#text', textContent: String(text || ''), nodeValue: String(text || '') }),
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (docListeners.has(type)) docListeners.get(type).delete(fn);
    },
  };
  doc.documentElement = makeEl('html');
  doc.documentElement.lang = 'ko';
  doc.head = makeEl('head');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    location: new URL(href),
    innerWidth: 1280,
    innerHeight: 800,
    navigator: {
      language: 'ko-KR',
      clipboard: {
        written: null,
        async writeText(txt) {
          this.written = txt;
        },
      },
    },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(String(k), String(v)),
      removeItem: (k) => storageMap.delete(String(k)),
    },
    fetch: globalThis.fetch.bind(globalThis),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', color: '#94a3b8' }),
  };

  return { doc, win, storageMap };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  normalizeManifest,
  validateAddonManifest,
  isReservedSettingsFileName,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  createSettingsBridge,
  createConfigBridge,
  createNetFetchBroker,
  createRemoteBridgeServer,
  decodePairingCode,
  createHostAdminService,
  createRemoteHostTransport,
  parsePairingCode,
  bootRemoteWebHost,
  DRAWER_HOST_ID,
  createRendererKernel,
  createHostSettingsUi,
  createTestHost,
  snapshotRendererBundleInMemory,
  sha256Hex,
  makeFakeDom,
};
