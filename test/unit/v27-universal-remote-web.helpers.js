'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const {
  registerAddon,
  getRegisteredAddons,
  bootRemoteWebHost,
  createRemoteHostBridge,
  collectRemoteWebAddons,
  isOfflineConfigBridgeAddon,
  encodeQrMatrix,
  renderQrAscii,
  startRemoteLanServer,
  pickLanIpv4Address,
} = require('../../src/adapters/remote-web');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { loadRawManifestsFromDir } = require('../../src/adapters/electron/host-loader-builder');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { buildDistRemote } = require('../../scripts/build-remote');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const V4_BUNDLE_SPEC = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

function makeModuleBundleAddon(pluginMeta, activateFn) {
  return {
    pluginMeta: { schemaVersion: 4, ...pluginMeta },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = activateFn;
      });
    },
  };
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockDom(url = 'https://antigravity.google.com/workspace') {
  class MockNode {
    constructor(tagName, ownerDocument, nodeType = 1) {
      this.tagName = tagName ? String(tagName).toUpperCase() : '';
      this.nodeType = nodeType;
      this.attributes = new Map();
      this.style = {};
      this._text = '';
      this.className = '';
      this.id = '';
      Object.defineProperties(this, {
        ownerDocument: { value: ownerDocument, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        children: { value: [], writable: true, configurable: true, enumerable: false },
        listeners: { value: new Map(), writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }
    set textContent(v) {
      this.childNodes = [];
      this.children = [];
      this._text = String(v == null ? '' : v);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true;
        cur = cur.parentNode || cur.host || null;
      }
      return false;
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attributes.set(key, val);
      if (key === 'class') this.className = val;
      if (key === 'id') this.id = val;
    }
    getAttribute(k) {
      return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(String(k));
    }
    removeAttribute(k) {
      const key = String(k);
      this.attributes.delete(key);
      if (key === 'class') this.className = '';
      if (key === 'id') this.id = '';
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    }
    removeChild(child) {
      const ci = this.childNodes.indexOf(child);
      if (ci >= 0) this.childNodes.splice(ci, 1);
      const ei = this.children.indexOf(child);
      if (ei >= 0) this.children.splice(ei, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }
    attachShadow({ mode }) {
      const sr = new MockNode('#shadow-root', this.ownerDocument, 11);
      sr.mode = mode;
      sr.host = this;
      this.shadowRoot = sr;
      return sr;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
    click() {
      const arr = (this.listeners.get('click') || []).slice();
      for (const fn of arr) fn({ target: this, preventDefault() {}, stopPropagation() {} });
    }
    dispatchEvent(ev) {
      const type = ev && typeof ev.type === 'string' ? ev.type : '';
      const arr = (this.listeners.get(type) || []).slice();
      for (const fn of arr) {
        fn({
          preventDefault() {},
          stopPropagation() {},
          ...ev,
          target: (ev && ev.target) || this,
          currentTarget: (ev && ev.currentTarget) || this,
        });
      }
      return true;
    }
    focus() {}
    matches(sel) {
      const s = sel.trim();
      if (s.startsWith('#')) return this.id === s.slice(1);
      if (s.startsWith('.')) return this.className.split(/\s+/).includes(s.slice(1));
      const attrParts = s.match(/\[[^\]]+\]/g);
      if (attrParts && attrParts.join('') === s) {
        return attrParts.every((part) => {
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
          if (!m) return false;
          const actual = this.getAttribute(m[1]);
          return m[2] !== undefined ? actual === m[2] : actual !== null;
        });
      }
      return this.tagName === s.toUpperCase();
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return new MockNode(tag, doc, 1);
    },
    createTextNode(text) {
      const n = new MockNode('', doc, 3);
      n._text = String(text == null ? '' : text);
      return n;
    },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
  };
  doc.documentElement = new MockNode('html', doc, 1);
  doc.head = new MockNode('head', doc, 1);
  doc.body = new MockNode('body', doc, 1);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const parsed = new URL(url);
  const win = {
    document: doc,
    location: { href: parsed.href, origin: parsed.origin, protocol: parsed.protocol },
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win };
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

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  ANTIGRAVITY_HOST_PROFILE,
  createRendererKernel,
  registerAddon,
  getRegisteredAddons,
  bootRemoteWebHost,
  createRemoteHostBridge,
  collectRemoteWebAddons,
  isOfflineConfigBridgeAddon,
  encodeQrMatrix,
  renderQrAscii,
  startRemoteLanServer,
  pickLanIpv4Address,
  createHostAdminService,
  loadRawManifestsFromDir,
  createNodeFileSystemPort,
  buildDistRemote,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeModuleBundleAddon,
  sha256,
  makeTmpDir,
  makeMockDom,
  httpRequest,
};
