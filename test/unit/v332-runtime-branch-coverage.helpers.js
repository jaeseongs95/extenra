'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const Module = require('node:module');

const { execFileSync } = require('node:child_process');

const { buildHubToDir } = require('../../scripts/build-hub');

const { buildDistRuntime, verifyZeroDepTree } = require('../../scripts/build-runtime');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');

const {
  createRemoteHostTransport,
  normalizeBridgeBaseUrl,
  parsePairingCode,
} = require('../../src/adapters/remote-web/remote-host-transport');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { createConfigBridge } = require('../../src/runtime/main/config-bridge');

const { createHostRuntimeController, loadRawManifestsFromDir } = require('../../src/runtime/main/init-main');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { createTestHost } = require('../../packages/sdk/src/test-host');

function createSimpleDom() {
  function makeNode(tag) {
    const attrs = Object.create(null);
    const listeners = Object.create(null);
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      disabled: false,
      open: false,
      isConnected: true,
      style: {},
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      shadowRoot: null,
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k);
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      appendChild(ch) {
        ch.parentNode = this;
        ch.parentElement = this;
        this.children.push(ch);
        this.childNodes.push(ch);
        return ch;
      },
      removeChild(ch) {
        this.children = this.children.filter((c) => c !== ch);
        this.childNodes = this.childNodes.filter((c) => c !== ch);
        ch.parentNode = null;
        ch.parentElement = null;
        return ch;
      },
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
      },
      attachShadow(init) {
        const mode = init && init.mode === 'closed' ? 'closed' : 'open';
        const sr = makeNode('#shadow-root');
        sr.mode = mode;
        sr.host = this;
        this.shadowRoot = mode === 'open' ? sr : null;
        closedShadowRoots.set(this, sr);
        return sr;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
        this.dispatch('close', {});
      },
      focus() {
        this.focused = true;
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener(ev, fn) {
        if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatch(ev, evtObj = {}) {
        for (const fn of (listeners[ev] || []).slice()) fn(evtObj);
      },
      querySelectorAll(sel) {
        const res = [];
        const parts = sel.split(',').map((p) => p.trim()).filter(Boolean);
        const matchesPart = (el, part) => {
          if (!el || el.nodeType !== 1 || typeof el.getAttribute !== 'function') return false;
          if (part.startsWith('[') && part.endsWith(']')) {
            const inner = part.slice(1, -1);
            const eqIdx = inner.indexOf('=');
            if (eqIdx !== -1) {
              const k = inner.slice(0, eqIdx);
              const v = inner.slice(eqIdx + 1).replace(/^"|"$/g, '');
              return el.getAttribute(k) === v;
            }
            return el.hasAttribute(inner);
          }
          return el.tagName === part.toUpperCase();
        };
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (parts.some((p) => matchesPart(ch, p))) res.push(ch);
            walk(ch);
          }
          if (n.shadowRoot) walk(n.shadowRoot);
        };
        walk(this);
        return res;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
    };
    return node;
  }

  const closedShadowRoots = new WeakMap();
  const body = makeNode('body');
  const head = makeNode('head');
  const docEl = makeNode('html');
  docEl.lang = 'en';
  docEl.appendChild(head);
  docEl.appendChild(body);
  const doc = {
    body,
    head,
    documentElement: docEl,
    activeElement: null,
    createElement: makeNode,
    _getShadowRoot: (el) => closedShadowRoots.get(el) || null,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t), parentNode: null }),
    getElementById(id) {
      const find = (n) => {
        if (n.id === id) return n;
        for (const ch of n.children || []) {
          const hit = find(ch);
          if (hit) return hit;
        }
        return null;
      };
      return find(docEl);
    },
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(ev, fn) {
      docEl.addEventListener(ev, fn);
    },
    removeEventListener(ev, fn) {
      docEl.removeEventListener(ev, fn);
    },
  };
  return { doc, body, head, docEl, makeNode };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  Module,
  execFileSync,
  buildHubToDir,
  buildDistRuntime,
  verifyZeroDepTree,
  createRendererKernel,
  bootRemoteWebHost,
  createRemoteHostBridge,
  startRemoteLanServer,
  createRemoteHostTransport,
  normalizeBridgeBaseUrl,
  parsePairingCode,
  createToastAndDialogManager,
  createThemeAndI18n,
  createHostSettingsUi,
  createConfigBridge,
  createHostRuntimeController,
  loadRawManifestsFromDir,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createTestHost,
  createSimpleDom,
};
