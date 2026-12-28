'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const {
  PLUGIN_SYNC_WORK_DIR,
  resolvePluginSyncTempRoot,
  syncPluginDirectoryPreservingData,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const { computeRendererBundleSha256 } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const LINK_TYPE_DIR = process.platform === 'win32' ? 'junction' : 'dir';

function createMiniElement(tagName, ownerDocument) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const styleStore = new Map();
  const style = new Proxy(
    {
      setProperty(k, v) {
        styleStore.set(k, String(v));
      },
      removeProperty(k) {
        styleStore.delete(k);
      },
      getPropertyValue(k) {
        return styleStore.get(k) || '';
      },
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return styleStore.get(kebab) || '';
      },
      set(target, prop, val) {
        if (prop in target) {
          target[prop] = val;
          return true;
        }
        const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        if (val === '' || val === null || val === undefined) styleStore.delete(kebab);
        else styleStore.set(kebab, String(val));
        return true;
      },
    }
  );

  let shadowRoot = null;
  let textVal = '';

  const el = {
    nodeType: 1,
    tagName: String(tagName || 'DIV').toUpperCase(),
    ownerDocument,
    parentNode: null,
    parentElement: null,
    style,
    className: '',
    disabled: false,
    value: '',
    get isConnected() {
      let cur = el;
      while (cur) {
        if (cur === ownerDocument.body || cur === ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    get childNodes() {
      return children.slice();
    },
    get children() {
      return children.filter((c) => c && c.nodeType === 1);
    },
    get firstChild() {
      return children[0] || null;
    },
    get textContent() {
      if (children.length === 0) return textVal;
      return children.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    set textContent(v) {
      children.length = 0;
      textVal = v === null || v === undefined ? '' : String(v);
    },
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
      if (k === 'class') el.className = String(v);
    },
    getAttribute(k) {
      if (k === 'class') return el.className || null;
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    removeAttribute(k) {
      attrs.delete(String(k));
      if (k === 'class') el.className = '';
    },
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      child.parentElement = el.nodeType === 1 ? el : null;
      children.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (!refNode) return el.appendChild(child);
      const idx = children.indexOf(refNode);
      if (idx === -1) return el.appendChild(child);
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      child.parentElement = el.nodeType === 1 ? el : null;
      children.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) {
        children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    },
    cloneNode(deep = false) {
      const copy = createMiniElement(el.tagName, ownerDocument);
      copy.className = el.className;
      for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
      if (deep) {
        if (children.length === 0 && textVal) copy.textContent = textVal;
        for (const ch of children) {
          if (ch.nodeType === 3) copy.appendChild(ownerDocument.createTextNode(ch.nodeValue));
          else if (typeof ch.cloneNode === 'function') copy.appendChild(ch.cloneNode(true));
        }
      }
      return copy;
    },
    attachShadow() {
      if (!shadowRoot) {
        shadowRoot = createMiniElement('#shadow-root', ownerDocument);
        shadowRoot.nodeType = 11;
      }
      return shadowRoot;
    },
    get shadowRoot() {
      return shadowRoot;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx !== -1) arr.splice(idx, 1);
    },
    dispatchClick() {
      const ev = {
        type: 'click',
        currentTarget: el,
        target: el,
        preventDefault() {},
        stopPropagation() {},
      };
      Object.defineProperty(ev, 'isTrusted', { value: true, writable: false, configurable: false });
      for (const fn of (listeners.get('click') || []).slice()) fn(ev);
    },
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 200, bottom: 40, width: 200, height: 40 };
    },
    closest(sel) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (matchesMiniSelector(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const parts = String(sel)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      function walk(node) {
        for (const ch of node.children || []) {
          if (parts.some((p) => matchesMiniSelector(ch, p))) out.push(ch);
          walk(ch);
        }
      }
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] || null;
    },
  };
  return el;
}

function matchesMiniSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  if (sel.startsWith('.')) {
    const cls = sel.slice(1);
    return String(el.className || '')
      .split(/\s+/)
      .includes(cls);
  }
  const attrExact = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel);
  if (attrExact) {
    return el.getAttribute(attrExact[1]) === attrExact[2];
  }
  const attrHas = /^\[([^=\]]+)\]$/.exec(sel);
  if (attrHas) {
    return el.getAttribute(attrHas[1]) !== null;
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function createMiniSettingsDom(lang = 'ko') {
  const doc = {
    readyState: 'complete',
    createElement(tag) {
      return createMiniElement(tag, doc);
    },
    createTextNode(txt) {
      return { nodeType: 3, nodeValue: String(txt), textContent: String(txt), parentNode: null };
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
  };
  doc.documentElement = createMiniElement('html', doc);
  doc.documentElement.lang = lang;
  doc.body = createMiniElement('body', doc);
  doc.documentElement.appendChild(doc.body);

  const modal = doc.createElement('div');
  modal.className = 'settings-modal-container';
  const split = doc.createElement('div');
  const sidebar = doc.createElement('div');
  const navGeneral = doc.createElement('button');
  navGeneral.textContent = '일반';
  const navModels = doc.createElement('button');
  navModels.textContent = '모델';
  sidebar.appendChild(navGeneral);
  sidebar.appendChild(navModels);
  const contentPane = doc.createElement('div');
  contentPane.getBoundingClientRect = () => ({ top: 0, left: 200, right: 900, bottom: 600, width: 700, height: 600 });
  const nativeBody = doc.createElement('div');
  nativeBody.textContent = 'Native Settings';
  contentPane.appendChild(nativeBody);
  split.appendChild(sidebar);
  split.appendChild(contentPane);
  modal.appendChild(split);
  doc.body.appendChild(modal);

  const storageMap = new Map();
  const win = {
    navigator: { language: lang },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
    },
    getComputedStyle: () => ({ backgroundColor: 'transparent', color: '#cbd5e1' }),
  };
  return { doc, win };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  PLUGIN_SYNC_WORK_DIR,
  resolvePluginSyncTempRoot,
  syncPluginDirectoryPreservingData,
  installAddonFromGitHub,
  createHostAdminService,
  planAddonExecution,
  createNodeFileSystemPort,
  ANTIGRAVITY_HOST_PROFILE,
  createHostSettingsUi,
  buildDeterministicTarGz,
  computeRendererBundleSha256,
  LINK_TYPE_DIR,
  createMiniElement,
  matchesMiniSelector,
  createMiniSettingsDom,
};
