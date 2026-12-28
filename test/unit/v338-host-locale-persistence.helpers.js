'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const EventEmitter = require('node:events');

const { isReservedSettingsFileName } = require('../../src/core/manifest-validator');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const {
  DEFAULT_HOST_PREFS_FILENAME,
  normalizeHostLocaleValue,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createThemeAndI18n, HOST_LOCALE_STORAGE_KEY } = require('../../src/runtime/renderer/theme-i18n');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeWindow(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const listeners = new Map();
  const win = {
    navigator: { language: 'en-US', languages: ['en-US'] },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(String(k), String(v));
      },
      removeItem: (k) => {
        store.delete(String(k));
      },
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      const s = listeners.get(type);
      if (s) s.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const doc = {
    documentElement: { lang: 'en', className: 'dark', getAttribute: () => null },
    body: { appendChild() {}, removeChild() {} },
    head: { appendChild() {}, removeChild() {} },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      style: {},
      setAttribute() {},
      getAttribute: () => null,
      appendChild() {},
      remove() {},
    }),
  };
  return { win, doc, store };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  EventEmitter,
  isReservedSettingsFileName,
  IPC_CHANNELS,
  DEFAULT_HOST_PREFS_FILENAME,
  normalizeHostLocaleValue,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  createHostAdminService,
  createHostRuntimeController,
  wrapHostBridgePort,
  createThemeAndI18n,
  HOST_LOCALE_STORAGE_KEY,
  createRendererKernel,
  makeTempDir,
  makeFakeWindow,
};
