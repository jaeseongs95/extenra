'use strict';

const assert = require('node:assert/strict');

const path = require('node:path');

const fs = require('node:fs');

const os = require('node:os');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createHostSettingsUi, PLUGIN_NAV_ATTR, LANG_STORAGE_KEY } = require('../../src/runtime/renderer/host-settings-ui');

const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { validateAddonManifest } = require('../../src/core/manifest-validator');

const { buildAddonUserscript } = require('../../scripts/build-remote');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const http = require('node:http');

function createMinimalSettingsDom() {
  class FakeNode {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this.attributes = new Map();
      this.style = {};
      this.disabled = false;
      this._text = '';
      this.className = '';
      Object.defineProperties(this, {
        ownerDocument: { value: ownerDoc, writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        children: { value: [], writable: true, configurable: true, enumerable: false },
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        listeners: { value: new Map(), writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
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
    setAttribute(k, v) {
      this.attributes.set(String(k), String(v));
      if (k === 'class') this.className = String(v);
    }
    getAttribute(k) {
      return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null;
    }
    removeAttribute(k) {
      this.attributes.delete(String(k));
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
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      const ci = this.childNodes.indexOf(ref);
      if (ci >= 0) this.childNodes.splice(ci, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) {
        const ei = this.children.indexOf(ref);
        if (ei >= 0) this.children.splice(ei, 0, child);
        else this.children.push(child);
      }
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      const cIdx = this.children.indexOf(child);
      if (cIdx !== -1) this.children.splice(cIdx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }
    cloneNode(deep) {
      const copy = new FakeNode(this.tagName, this.ownerDocument);
      copy.className = this.className;
      copy._text = this._text;
      for (const [k, v] of this.attributes.entries()) copy.setAttribute(k, v);
      if (deep) {
        for (const ch of this.childNodes) {
          if (ch.nodeType === 3) {
            copy.appendChild(this.ownerDocument.createTextNode(ch.nodeValue));
          } else {
            copy.appendChild(ch.cloneNode(true));
          }
        }
      }
      return copy;
    }
    attachShadow(init) {
      const mode = init && init.mode === 'closed' ? 'closed' : 'open';
      const sr = new FakeNode('shadow-root', this.ownerDocument);
      sr.mode = mode;
      sr.nodeType = 11;
      this.shadowRoot = mode === 'open' ? sr : null;
      return sr;
    }
    contains(target) {
      if (target === this) return true;
      for (const ch of this.childNodes) {
        if (ch === target || (typeof ch.contains === 'function' && ch.contains(target))) return true;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      if (this.listeners.has(type)) this.listeners.get(type).delete(fn);
    }
    click() {
      const set = this.listeners.get('click');
      if (set) {
        for (const fn of Array.from(set)) fn({ target: this, isTrusted: true, preventDefault() {}, stopPropagation() {} });
      }
    }
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, width: 220, height: 36, right: 220, bottom: 36 };
    }
    matches(selector) {
      const parts = String(selector || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (p.startsWith('[') && p.endsWith(']')) {
          const inner = p.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq === -1) {
            if (this.attributes.has(inner)) return true;
          } else {
            const k = inner.slice(0, eq).trim();
            const val = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
            if (this.getAttribute(k) === val) return true;
          }
        } else if (p.startsWith('.')) {
          if (String(this.className || '').split(/\s+/).includes(p.slice(1))) return true;
        } else if (this.tagName.toLowerCase() === p.toLowerCase()) {
          return true;
        }
      }
      return false;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (!c || c.nodeType !== 1) continue;
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const doc = {
    readyState: 'complete',
    createElement(tag) {
      return new FakeNode(tag, doc);
    },
    createTextNode(text) {
      const node = {
        nodeType: 3,
        nodeName: '#text',
        nodeValue: String(text == null ? '' : text),
        get textContent() {
          return this.nodeValue;
        },
        set textContent(v) {
          this.nodeValue = String(v == null ? '' : v);
        },
      };
      Object.defineProperties(node, {
        ownerDocument: { value: doc, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
      });
      return node;
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement = new FakeNode('html', doc);
  doc.documentElement.lang = 'en';
  doc.body = new FakeNode('body', doc);
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1', backgroundColor: 'transparent', color: '#cbd5e1' }),
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win };
}

module.exports = {
  assert,
  path,
  fs,
  os,
  createRendererKernel,
  createHostSettingsUi,
  PLUGIN_NAV_ATTR,
  LANG_STORAGE_KEY,
  createSettingsPageCoordinator,
  createNetFetchBroker,
  createRemoteHostBridge,
  bootRemoteWebHost,
  validateAddonManifest,
  buildAddonUserscript,
  createTestHost,
  http,
  createMinimalSettingsDom,
};
