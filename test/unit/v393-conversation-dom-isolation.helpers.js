'use strict';

const assert = require('node:assert/strict');

const { matchesDomSelector, isInsideSelectorList } = require('../../src/runtime/renderer/ignore-guard');

const { createHostSettingsUi, NAV_ATTR } = require('../../src/runtime/renderer/host-settings-ui');

const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE, toBrowserRemoteWebProfile } = require('../../src/profiles/antigravity-remote-web');

const { createTestHost } = require('../../packages/sdk');

function createObserverTrackerWin(baseWin = {}) {
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.disconnected = true;
    }
    takeRecords() {
      return [];
    }
    trigger(mutations) {
      if (!this.disconnected) this.cb(mutations);
    }
  }
  return {
    observers,
    win: {
      ...baseWin,
      MutationObserver: FakeMutationObserver,
      setTimeout,
      clearTimeout,
      addEventListener() {},
      removeEventListener() {},
    },
  };
}

function attachFakeParentProps(el) {
  el.isConnected = true;
  if (!el.style) {
    el.style = {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
    };
  }
  if (!el.classList) {
    const cls = new Set();
    el.classList = {
      add(c) { cls.add(c); },
      remove(c) { cls.delete(c); },
      contains(c) { return cls.has(c); },
    };
  }
  if (!Object.prototype.hasOwnProperty.call(el, 'parentElement')) {
    Object.defineProperty(el, 'parentElement', {
      configurable: true,
      get() {
        return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null;
      },
    });
  }
  const origAppend = el.appendChild.bind(el);
  el.appendChild = (child) => {
    const ret = origAppend(child);
    if (child && typeof child === 'object') attachFakeParentProps(child);
    return ret;
  };
  return el;
}

module.exports = {
  assert,
  matchesDomSelector,
  isInsideSelectorList,
  createHostSettingsUi,
  NAV_ATTR,
  createSectionActionRegistry,
  createRendererKernel,
  bootRemoteWebHost,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  createTestHost,
  createObserverTrackerWin,
  attachFakeParentProps,
};
