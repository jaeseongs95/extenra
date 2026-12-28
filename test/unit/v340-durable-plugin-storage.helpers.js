'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { createPluginStorageStore, clampMaxBytes } = require('../../src/runtime/main/plugin-storage-store');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSimpleDom(href = 'http://127.0.0.1:51001/') {
  const attrs = new Map();
  const docEl = {
    nodeType: 1,
    tagName: 'HTML',
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    style: {},
    children: [],
    appendChild(c) {
      this.children.push(c);
      return c;
    },
  };
  const body = {
    nodeType: 1,
    tagName: 'BODY',
    children: [],
    style: {},
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i !== -1) this.children.splice(i, 1);
      return c;
    },
  };
  const doc = {
    documentElement: docEl,
    head: { children: [], appendChild: (c) => c },
    body,
    createElement: (tag) => ({
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      appendChild: (c) => c,
      addEventListener() {},
      removeEventListener() {},
      children: [],
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const win = {
    document: doc,
    location: { href, origin: new URL(href).origin },
    localStorage: {
      _m: new Map(),
      getItem(k) {
        return this._m.has(k) ? this._m.get(k) : null;
      },
      setItem(k, v) {
        this._m.set(k, String(v));
      },
      removeItem(k) {
        this._m.delete(k);
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  createPluginStorageStore,
  clampMaxBytes,
  createRendererKernel,
  createStorageV3,
  createRemoteHostBridge,
  bootRemoteWebHost,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createHostRuntimeController,
  IPC_CHANNELS,
  makeTmpDir,
  makeSimpleDom,
};
