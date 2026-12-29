'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { execFile } = require('node:child_process');

const promiseSafe = require('../../src/runtime/renderer/promise-safe');

const domGuard = require('../../src/adapters/remote-web/dom-guard');

const remoteBootstrap = require('../../src/adapters/remote-web/remote-bootstrap');

const remoteBridgeMod = require('../../src/adapters/remote-web/remote-host-bridge');

const remoteTransportMod = require('../../src/adapters/remote-web/remote-host-transport');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');

const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

const { createSettingsTabCoordinator } = require('../../src/runtime/renderer/settings-tab-coordinator');

const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');

const { createServiceBus } = require('../../src/runtime/renderer/service-bus');

const { buildRemoteRuntimeBundleSource } = require('../../scripts/build-remote');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { CORE_ERROR_CODES, CONFIG_SNAPSHOT_STATUSES, SHADOW_MODES } = require('../../src/core/domain-enums');

const PROMISE_SAFE_FILE = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');

const DOM_GUARD_RESOLVED = require.resolve('../../src/adapters/remote-web/dom-guard');

const PRIMORDIALS_RESOLVED = require.resolve('../../src/runtime/renderer/primordials');

const REMOTE_BOOTSTRAP_RESOLVED = require.resolve('../../src/adapters/remote-web/remote-bootstrap');

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitForCondition(predicate, label = 'condition', timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

async function withFreshCapturedWarn(modulePaths, fn) {
  const warnings = [];
  const origWarn = console.warn;
  const savedEntries = new Map();
  for (const modPath of modulePaths) {
    const resolved = require.resolve(modPath);
    savedEntries.set(resolved, require.cache[resolved] || null);
    delete require.cache[resolved];
  }
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const loaded = modulePaths.map((modPath) => require(modPath));
    return await fn(warnings, loaded);
  } finally {
    console.warn = origWarn;
    for (const [resolved, entry] of savedEntries.entries()) {
      if (entry) require.cache[resolved] = entry;
      else delete require.cache[resolved];
    }
  }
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
          for (const fn of Array.from(set)) {
            fn(ev);
          }
        }
        return !(ev && ev.defaultPrevented);
      },
      focus() {
        el.focusedCount += 1;
        doc.activeElement = el;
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
          const attrM = p.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const val = node.getAttribute(attrM[1]);
            return val !== null && (attrM[2] === undefined || val === attrM[2]);
          }
          if (p.startsWith('.')) {
            return String(node.className || '').split(/\s+/).includes(p.slice(1));
          }
          if (p.startsWith('#')) {
            return node.getAttribute('id') === p.slice(1);
          }
          return node.tagName.toLowerCase() === p.toLowerCase();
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
    crypto: globalThis.crypto,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
    setTimeout,
    clearTimeout,
  };
  win.window = win;
  return { doc, win, makeEl, storageMap };
}

function makePackedAddon(pluginId, opts = {}) {
  return {
    pluginMeta: {
      pluginId,
      displayName: opts.displayName || pluginId,
      version: opts.version || '1.0.0',
      trustLevel: opts.trustLevel || 'trusted',
      hasSettingsBridge: Boolean(opts.hasSettingsBridge),
      permissions: opts.permissions || undefined,
    },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = opts.activate || (() => undefined);
      });
    },
  };
}

function loadFreshDomGuard() {
  const prev = require.cache[DOM_GUARD_RESOLVED];
  delete require.cache[DOM_GUARD_RESOLVED];
  try {
    return require('../../src/adapters/remote-web/dom-guard');
  } finally {
    if (prev) {
      require.cache[DOM_GUARD_RESOLVED] = prev;
    } else {
      delete require.cache[DOM_GUARD_RESOLVED];
    }
  }
}

function loadFreshRemoteBootstrap({ isolateDomGuard = false, reloadPrimordials = false } = {}) {
  const prevBootstrap = require.cache[REMOTE_BOOTSTRAP_RESOLVED];
  const prevDomGuard = isolateDomGuard ? require.cache[DOM_GUARD_RESOLVED] : null;
  const prevPrimordials = reloadPrimordials ? require.cache[PRIMORDIALS_RESOLVED] : null;
  delete require.cache[REMOTE_BOOTSTRAP_RESOLVED];
  if (isolateDomGuard) delete require.cache[DOM_GUARD_RESOLVED];
  if (reloadPrimordials) delete require.cache[PRIMORDIALS_RESOLVED];
  try {
    return require('../../src/adapters/remote-web/remote-bootstrap');
  } finally {
    if (prevBootstrap) require.cache[REMOTE_BOOTSTRAP_RESOLVED] = prevBootstrap;
    else delete require.cache[REMOTE_BOOTSTRAP_RESOLVED];
    if (isolateDomGuard) {
      if (prevDomGuard) require.cache[DOM_GUARD_RESOLVED] = prevDomGuard;
      else delete require.cache[DOM_GUARD_RESOLVED];
    }
    if (reloadPrimordials) {
      if (prevPrimordials) require.cache[PRIMORDIALS_RESOLVED] = prevPrimordials;
      else delete require.cache[PRIMORDIALS_RESOLVED];
    }
  }
}

module.exports = {
  assert,
  fs,
  os,
  path,
  execFile,
  promiseSafe,
  domGuard,
  remoteBootstrap,
  remoteBridgeMod,
  remoteTransportMod,
  createToastAndDialogManager,
  createAddonContextV3,
  createThemeAndI18n,
  createHostSettingsUi,
  createSettingsPageCoordinator,
  createSettingsTabCoordinator,
  createSchemaUiController,
  createServiceBus,
  buildRemoteRuntimeBundleSource,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  CORE_ERROR_CODES,
  CONFIG_SNAPSHOT_STATUSES,
  SHADOW_MODES,
  PROMISE_SAFE_FILE,
  DOM_GUARD_RESOLVED,
  PRIMORDIALS_RESOLVED,
  REMOTE_BOOTSTRAP_RESOLVED,
  makeDeferred,
  waitForCondition,
  runIsolatedNodeCjs,
  withFreshCapturedWarn,
  makeFakeDom,
  makePackedAddon,
  loadFreshDomGuard,
  loadFreshRemoteBootstrap,
};
