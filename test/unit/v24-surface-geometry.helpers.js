'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const path = require('node:path');

const { validateHostProfile } = require('../../src/core/host-profile-port');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../../src/profiles/antigravity-remote-web');

const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');

const { createRendererKernel, buildUiGridMergeCss } = require('../../src/runtime/renderer/kernel');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { verifyRemoteBundleAst } = require('../../scripts/build-remote');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeGeometryMockDom({
  viewportWidth = 1440,
  viewportHeight = 900,
  selectorMatches = {},
} = {}) {
  const resizeListeners = new Set();
  const children = [];

  function makeEl(tag, rect = null, { display = 'block', visibility = 'visible', opacity = '1', attrs = {} } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const elChildren = [];
    let shadowRoot = null;
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      style: {},
      parentNode: null,
      isConnected: true,
      open: false,
      _computedStyle: { display, visibility, opacity },
      get shadowRoot() {
        return shadowRoot;
      },
      get children() {
        return elChildren;
      },
      setAttribute(k, v) {
        attrMap.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrMap.has(String(k)) ? attrMap.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrMap.has(String(k));
      },
      removeAttribute(k) {
        attrMap.delete(String(k));
      },
      appendChild(c) {
        c.parentNode = this;
        elChildren.push(c);
        return c;
      },
      removeChild(c) {
        const idx = elChildren.indexOf(c);
        if (idx >= 0) elChildren.splice(idx, 1);
        c.parentNode = null;
        return c;
      },
      attachShadow(init) {
        const mode = init && init.mode === 'closed' ? 'closed' : 'open';
        const sr = makeEl('#shadow-root');
        sr.mode = mode;
        sr.host = el;
        if (mode === 'open') shadowRoot = sr;
        return sr;
      },
      focus() {},
      addEventListener() {},
      removeEventListener() {},
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      getBoundingClientRect() {
        return rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      },
    };
    return el;
  }

  const body = makeEl('body');
  const doc = {
    body,
    documentElement: { clientWidth: viewportWidth, clientHeight: viewportHeight },
    activeElement: null,
    createElement: (tag) => {
      const el = makeEl(tag);
      children.push(el);
      return el;
    },
    querySelectorAll(sel) {
      return selectorMatches[sel] || [];
    },
    querySelector(sel) {
      const arr = selectorMatches[sel] || [];
      return arr.length > 0 ? arr[0] : null;
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle(el) {
      return (el && el._computedStyle) || { display: 'block', visibility: 'visible', opacity: '1' };
    },
    addEventListener(type, fn) {
      if (type === 'resize') resizeListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'resize') resizeListeners.delete(fn);
    },
    emitResize(nextW, nextH) {
      win.innerWidth = nextW;
      win.innerHeight = nextH;
      doc.documentElement.clientWidth = nextW;
      doc.documentElement.clientHeight = nextH;
      for (const fn of Array.from(resizeListeners)) fn();
    },
    getResizeListenerCount() {
      return resizeListeners.size;
    },
  };

  return { doc, win, makeEl, selectorMatches };
}

module.exports = {
  assert,
  fs,
  path,
  validateHostProfile,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  createSurfaceGeometry,
  createRendererKernel,
  buildUiGridMergeCss,
  buildHostLoaderScriptSource,
  verifyRemoteBundleAst,
  REPO_ROOT,
  makeGeometryMockDom,
};
