'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { spawnSync } = require('node:child_process');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const {
  MOUNTED_PLUGINS_ATTR,
  registerAddon,
  bootRemoteWebHost,
} = require('../../src/adapters/remote-web/remote-bootstrap');

const {
  buildAddonUserscript,
  normalizeHostLibUrl,
  normalizeConnectHosts,
} = require('../../scripts/build-remote');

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

function makeMockDom(urlStr) {
  let idSeq = 0;
  function makeNode(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      _id: ++idSeq,
      nodeType: 1,
      tagName: String(tagName || 'DIV').toUpperCase(),
      style: {},
      children: [],
      parentNode: null,
      shadowRoot: null,
      isConnected: true,
      disabled: false,
      open: false,
      _text: '',
      get id() {
        return attrs.get('id') || '';
      },
      set id(v) {
        attrs.set('id', String(v));
      },
      get className() {
        return attrs.get('class') || '';
      },
      set className(v) {
        attrs.set('class', String(v));
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v === undefined || v === null ? '' : v);
        this.children = [];
      },
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      dispatchEvent(ev) {
        const set = listeners.get(ev.type);
        if (!set) return true;
        for (const fn of Array.from(set)) fn(ev);
        return true;
      },
      click() {
        if (this.disabled) return;
        this.dispatchEvent({ type: 'click', target: this, currentTarget: this, isTrusted: true, preventDefault() {}, stopPropagation() {} });
      },
      focus() {},
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      attachShadow(init) {
        const mode = init && init.mode === 'closed' ? 'closed' : 'open';
        const sr = makeNode('#shadow-root');
        sr.mode = mode;
        sr.host = this;
        this.shadowRoot = mode === 'open' ? sr : null;
        return sr;
      },
      matches(sel) {
        return matchesSimple(this, sel);
      },
      querySelectorAll(sel) {
        const results = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (matchesSelector(c, sel)) results.push(c);
            walk(c);
          }
        };
        walk(this);
        return results;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
    };
    return node;
  }

  function matchesSimple(el, part) {
    const trimmed = part.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('#')) {
      return el.id === trimmed.slice(1);
    }
    const tokens = trimmed.match(/(\.[A-Za-z0-9_-]+|\[[^\]]+\]|^[A-Za-z0-9_-]+)/g) || [];
    if (tokens.length === 0) return false;
    for (const tok of tokens) {
      if (tok.startsWith('.')) {
        const cls = el.getAttribute('class') || '';
        if (!cls.split(/\s+/).includes(tok.slice(1))) return false;
      } else if (tok.startsWith('[')) {
        const m = tok.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
        if (!m) return false;
        const val = el.getAttribute(m[1]);
        if (m[2] !== undefined) {
          if (val !== m[2]) return false;
        } else if (val === null) {
          return false;
        }
      } else {
        if (el.tagName !== tok.toUpperCase()) return false;
      }
    }
    return true;
  }

  function matchesSelector(el, sel) {
    if (sel.includes('>')) {
      const [parentSel, childSel] = sel.split('>').map((s) => s.trim());
      return Boolean(el.parentNode && matchesSimple(el.parentNode, parentSel) && matchesSimple(el, childSel));
    }
    return matchesSimple(el, sel);
  }

  const documentElement = makeNode('html');
  const body = makeNode('body');
  documentElement.appendChild(body);
  const doc = {
    documentElement,
    body,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => documentElement.querySelector(`#${id}`),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
  };

  function makeSandboxWin() {
    return {
      innerWidth: 1280,
      innerHeight: 800,
      location: new URL(urlStr),
      document: doc,
      addEventListener() {},
      removeEventListener() {},
    };
  }

  return { doc, makeSandboxWin };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  spawnSync,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  MOUNTED_PLUGINS_ATTR,
  registerAddon,
  bootRemoteWebHost,
  buildAddonUserscript,
  normalizeHostLibUrl,
  normalizeConnectHosts,
  V4_BUNDLE_SPEC,
  makeModuleBundleAddon,
  makeMockDom,
};
