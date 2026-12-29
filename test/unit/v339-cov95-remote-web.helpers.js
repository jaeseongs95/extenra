'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { execFileSync } = require('node:child_process');

const domGuard = require('../../src/adapters/remote-web/dom-guard');

const extManifest = require('../../src/adapters/remote-web/extension-manifest');

const lanServer = require('../../src/adapters/remote-web/remote-lan-server');

const addonCollector = require('../../src/adapters/remote-web/addon-collector');

const remoteTransportMod = require('../../src/adapters/remote-web/remote-host-transport');

const remoteBridgeMod = require('../../src/adapters/remote-web/remote-host-bridge');

const remoteBootstrapMod = require('../../src/adapters/remote-web/remote-bootstrap');

const buildRemoteMod = require('../../scripts/build-remote');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeTmpDir(prefix = 'extenra-v339-rw-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function encodePairingCode(payloadObj) {
  const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  return `${remoteTransportMod.PAIRING_CODE_PREFIX}${b64}`;
}

function httpRequest(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function makeFakeDom({ href = 'https://antigravity.google.com/workspace', allowShadow = true } = {}) {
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
      id: '',
      value: '',
      disabled: false,
      hidden: false,
      isConnected: true,
      focusedCount: 0,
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
        if (key === 'id') el.id = val;
        if (key === 'hidden') el.hidden = true;
        if (key === 'value') el.value = val;
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'class') el.className = '';
        if (key === 'id') el.id = '';
        if (key === 'hidden') el.hidden = false;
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
      setSelectionRange(start, end) {
        el.selectionStart = start;
        el.selectionEnd = end;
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
          const notMatches = [];
          const base = p.replace(/:not\(\[([^=\]]+)(?:="([^"]*)")?\]\)/g, (_m, k, v) => {
            notMatches.push([k, v]);
            return '';
          });
          for (const [k, v] of notMatches) {
            const actual = node.getAttribute(k);
            if (actual !== null && (v === undefined || actual === v)) return false;
            if (k === 'disabled' && node.disabled === true) return false;
          }
          const attrM = base.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const val = node.getAttribute(attrM[1]);
            return val !== null && (attrM[2] === undefined || val === attrM[2]);
          }
          if (base.startsWith('.')) {
            return String(node.className || '').split(/\s+/).includes(base.slice(1));
          }
          if (base.startsWith('#')) {
            return node.getAttribute('id') === base.slice(1);
          }
          const tagWithAttr = base.match(/^([a-z0-9-]+)\[([^=\]]+)\]$/i);
          if (tagWithAttr) {
            return node.tagName.toLowerCase() === tagWithAttr[1].toLowerCase() && node.getAttribute(tagWithAttr[2]) !== null;
          }
          return node.tagName.toLowerCase() === base.toLowerCase();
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

    if (allowShadow) {
      el.attachShadow = ({ mode } = {}) => {
        const sr = makeEl('#shadow-root');
        sr.mode = mode || 'open';
        sr.host = el;
        if (mode !== 'closed') shadowRoot = sr;
        return sr;
      };
    }

    return el;
  }

  const doc = {
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      nodeName: '#text',
      textContent: String(text || ''),
      nodeValue: String(text || ''),
    }),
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
  doc.head = makeEl('head');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const parsed = href ? new URL(href) : null;
  const win = {
    document: doc,
    location: parsed ? { href: parsed.href, origin: parsed.origin, protocol: parsed.protocol } : {},
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(String(k), String(v)),
      removeItem: (k) => storageMap.delete(String(k)),
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    dispatchWinEvent(ev) {
      const set = winListeners.get(ev && ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    },
  };

  return { doc, win, storageMap, winListeners };
}

function makeValidProfile(overrides = {}) {
  return {
    id: 'test-remote-web',
    displayName: 'Test Remote Web',
    surface: 'remote-web',
    allowedOrigins: ['https://antigravity.google.com'],
    excludedUrlProtocols: ['chrome:', 'about:'],
    supportedCapabilities: ['renderer'],
    compatibleHostProfiles: ['antigravity-desktop'],
    forbiddenNetHosts: ['accounts.google.com'],
    uiAnchors: {
      'status-bar': '[data-remote-addon-host-slot-host="status-bar"]',
    },
    uiSurfaces: {},
    uiSectionTargets: {},
    extraNoTranslateAttributes: ['data-no-translate', 'onclick', ''],
    ...overrides,
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  execFileSync,
  domGuard,
  extManifest,
  lanServer,
  addonCollector,
  remoteTransportMod,
  remoteBridgeMod,
  remoteBootstrapMod,
  buildRemoteMod,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createRendererKernel,
  sha256Hex,
  makeTmpDir,
  encodePairingCode,
  httpRequest,
  makeFakeDom,
  makeValidProfile,
};
