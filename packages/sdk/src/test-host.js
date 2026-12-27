'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  readContainedManifestJson,
} = require('../bin/ag-addon');

function loadMonorepoOrDist(monorepoParts, distFileName) {
  const monoPath = path.resolve(__dirname, ...monorepoParts);
  let st = null;
  try {
    st = fs.lstatSync(monoPath);
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
  }
  if (st) {
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Unsafe monorepo module entry: ${monoPath}`);
    }
    return require(monoPath);
  }
  return require(path.resolve(__dirname, '..', 'dist', distFileName));
}

const {
  TRUST_LEVELS: TEST_HOST_TRUST_LEVELS,
  CONFIG_SNAPSHOT_STATUSES: TEST_HOST_CONFIG_SNAPSHOT_STATUSES,
  ACCESS_MODES: TEST_HOST_ACCESS_MODES,
  THEME_MODES: TEST_HOST_THEME_MODES,
  HOST_SURFACES: TEST_HOST_SURFACE,
  SHADOW_MODES: TEST_HOST_SHADOW_MODES,
  SECRETS_PERSISTENCE_MODES: TEST_HOST_SECRETS_PERSISTENCE_MODES,
} = loadMonorepoOrDist(['..', '..', '..', 'src', 'core', 'domain-enums.js'], 'domain-enums.cjs');
const { TEST_HOST_ERROR } = require('./index');
const { TEST_HARNESS_VERSION, createKernelTestHarness } = require('./test-harness-browser');

const { createRendererKernel } = loadMonorepoOrDist(['..', '..', '..', 'src', 'runtime', 'renderer', 'kernel.js'], 'kernel-bundle.cjs');
const {
  validateSecretKey,
  validateSecretValue,
  resolveSecretHeaders,
  findPlaintextSecretInObject,
} = loadMonorepoOrDist(['..', '..', '..', 'src', 'core', 'secrets-policy.js'], 'secrets-policy.cjs');
const {
  authorizePluginPortTarget,
  isValidPortNumber,
  sanitizePublicLeaseView,
} = loadMonorepoOrDist(['..', '..', '..', 'src', 'core', 'port-allocation-policy.js'], 'port-allocation-policy.cjs');
const { normalizeHostDiagnostic } = loadMonorepoOrDist(
  ['..', '..', '..', 'src', 'core', 'diagnostic-normalizer.js'],
  'diagnostic-normalizer.cjs'
);
const { validateAddonManifest } = loadMonorepoOrDist(
  ['..', '..', '..', 'src', 'core', 'manifest-validator.js'],
  'manifest-validator.cjs'
);
const { snapshotRendererBundleInMemory } = loadMonorepoOrDist(
  ['..', '..', '..', 'src', 'runtime', 'shared', 'renderer-bundle-snapshot.js'],
  'renderer-bundle-snapshot.cjs'
);
const { EMITTER_SURFACES, DESKTOP_WRAPPER_PARAMS, REMOTE_WRAPPER_PARAMS } = loadMonorepoOrDist(
  ['..', '..', '..', 'src', 'runtime', 'shared', 'plugin-module-emitter.js'],
  'plugin-module-emitter.cjs'
);
const { analyzeModuleGraph } = require('./js-sink-analyzer');

const FORBIDDEN_SERVER_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AUTO_MANIFEST_CANDIDATES = Object.freeze(['addon-manifest.v4.json', 'addon-manifest.json']);

function canonicalizeConfigBridgeScopes(rawBridge) {
  return rawBridge.scopes
    .filter((sc) => sc && typeof sc === 'object' && typeof sc.scopeId === 'string')
    .map((sc) => ({
      scopeId: sc.scopeId,
      access: sc.access === TEST_HOST_ACCESS_MODES.READ_WRITE ? TEST_HOST_ACCESS_MODES.READ_WRITE : TEST_HOST_ACCESS_MODES.READ_ONLY,
      maxBytes:
        Number.isInteger(sc.maxBytes) && sc.maxBytes >= 1024 && sc.maxBytes <= 262144 ? sc.maxBytes : 262144,
    }))
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : Number(a.scopeId > b.scopeId)));
}

function lstatOrNullBigInt(filePath) {
  try {
    return fs.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

function hasDangerousProtoKeyInValue(value) {
  const stack = [value];
  const seen = new Set();
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) {
        stack.push(cur[i]);
      }
      continue;
    }
    const entries = Object.entries(cur);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (DANGEROUS_PROTO_KEYS.has(entry[0])) return true;
      stack.push(entry[1]);
    }
  }
  return false;
}

function withTestDiagnostic(res) {
  if (!res || typeof res !== 'object') return res;
  let next = res;
  if (next.ok === false && !next.diagnostic && typeof next.reason === 'string' && next.reason) {
    next = {
      ...next,
      diagnostic: normalizeHostDiagnostic({
        code: next.reason,
        httpStatus: typeof next.status === 'number' ? next.status : null,
      }),
    };
  }
  if (
    next.hostRefreshed === false &&
    !next.hostRefreshDiagnostic &&
    typeof next.hostRefreshReason === 'string' &&
    next.hostRefreshReason
  ) {
    next = {
      ...next,
      hostRefreshDiagnostic: normalizeHostDiagnostic({ code: next.hostRefreshReason }),
    };
  }
  return next;
}

function normalizeTestServerName(payload) {
  const rawName = payload && typeof payload.serverName === 'string' ? payload.serverName.trim() : '';
  if (!rawName || rawName.length > 128 || FORBIDDEN_SERVER_NAMES.has(rawName)) return '';
  for (let ci = 0; ci < rawName.length; ci += 1) {
    const code = rawName.charCodeAt(ci);
    if (code < 0x20 || code === 0x7f) return '';
  }
  return rawName;
}

async function handleDefaultRefreshServerAction({
  pid,
  scopeId,
  actionId,
  payload,
  pluginConfigScopeAccess,
  onConfigScopeRefresh,
  scopeStore,
}) {
  const accessMap = pluginConfigScopeAccess.get(pid);
  if (!accessMap || accessMap.get(scopeId) !== TEST_HOST_ACCESS_MODES.READ_WRITE) {
    return withTestDiagnostic({
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: TEST_HOST_ERROR.CONFIG_SCOPE_READ_ONLY,
    });
  }
  const rec = scopeStore.get(scopeId);
  if (rec && Array.isArray(rec.actions) && !rec.actions.includes(actionId)) {
    return withTestDiagnostic({ ok: false, scopeId, actionId, reason: TEST_HOST_ERROR.CONFIG_ACTION_NOT_SUPPORTED });
  }
  const serverName = normalizeTestServerName(payload);
  if (!serverName) {
    return withTestDiagnostic({
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: TEST_HOST_ERROR.INVALID_SERVER_NAME,
    });
  }
  if (typeof onConfigScopeRefresh === 'function') {
    const rr = await onConfigScopeRefresh(scopeId, { pluginId: pid, kind: 'refresh-server', serverName });
    const ok = Boolean(rr && rr.hostRefreshed === true);
    const reason = ok ? null : ((rr && rr.hostRefreshReason) || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED);
    return withTestDiagnostic({ ok, scopeId, actionId, serverName, hostRefreshed: ok, hostRefreshReason: reason, reason });
  }
  if (rec && rec.hostRefreshed === false) {
    const reason = rec.hostRefreshReason || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED;
    return withTestDiagnostic({ ok: false, scopeId, actionId, serverName, hostRefreshed: false, hostRefreshReason: reason, reason });
  }
  return { ok: true, scopeId, actionId, serverName, hostRefreshed: true, hostRefreshReason: null, reason: null };
}

function createMockElement(tagName, ownerDocument, closedMockShadows = null) {
  const attrs = new Map();
  const listeners = new Map();
  const childNodes = [];
  const style = {};
  let textContentValue = '';
  let shadowRoot = null;
  let rect = { left: 100, top: 100, width: 300, height: 180, right: 400, bottom: 280 };

  const el = {
    tagName: String(tagName || 'div').toUpperCase(),
    nodeName: String(tagName || 'div').toUpperCase(),
    nodeType: 1,
    style,
    className: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    isConnected: true,
    setAttribute(k, v) {
      attrs.set(String(k), String(v));
      if (k === 'class') el.className = String(v);
      if (k === 'hidden') el.hidden = true;
    },
    getAttribute(k) {
      return attrs.has(String(k)) ? attrs.get(String(k)) : null;
    },
    removeAttribute(k) {
      attrs.delete(String(k));
      if (k === 'hidden') el.hidden = false;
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
    attachShadow({ mode } = {}) {
      const sr = createMockElement('#shadow-root', ownerDocument, closedMockShadows);
      sr.mode = mode || TEST_HOST_SHADOW_MODES.OPEN;
      Object.defineProperty(sr, 'host', {
        value: el,
        writable: true,
        configurable: true,
        enumerable: false,
      });
      if (mode !== TEST_HOST_SHADOW_MODES.CLOSED) {
        shadowRoot = sr;
      } else if (closedMockShadows) {
        closedMockShadows.set(el, sr);
      }
      return sr;
    },
    getRootNode() {
      let cur = el;
      while (cur && cur.parentNode) cur = cur.parentNode;
      if (cur && cur.tagName === '#shadow-root') return cur;
      return cur === ownerDocument.body || cur === ownerDocument.head || cur === ownerDocument.documentElement ? ownerDocument : cur;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchEvent(ev) {
      const type = ev && ev.type;
      const set = listeners.get(type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
    click(ev = {}) {
      return el.dispatchEvent({ type: 'click', isTrusted: true, ...ev });
    },
    focus() {
      const prevShadows = ownerDocument._focusedShadowRoots;
      if (Array.isArray(prevShadows)) {
        for (let i = 0; i < prevShadows.length; i += 1) {
          prevShadows[i].activeElement = null;
        }
        prevShadows.length = 0;
      }
      const root = el.getRootNode();
      if (root && root.tagName === '#shadow-root') {
        Object.defineProperty(root, 'activeElement', {
          value: el,
          writable: true,
          configurable: true,
          enumerable: false,
        });
        if (Array.isArray(prevShadows)) prevShadows.push(root);
        let top = root.host;
        while (top) {
          const topRoot = top.getRootNode();
          if (topRoot && topRoot.tagName === '#shadow-root') {
            Object.defineProperty(topRoot, 'activeElement', {
              value: top,
              writable: true,
              configurable: true,
              enumerable: false,
            });
            if (Array.isArray(prevShadows)) prevShadows.push(topRoot);
            top = topRoot.host;
          } else {
            ownerDocument.activeElement = top;
            break;
          }
        }
      } else {
        ownerDocument.activeElement = el;
      }
    },
    showModal() {
      el.open = true;
    },
    close() {
      el.open = false;
    },
    showPopover() {
      el.open = true;
    },
    hidePopover() {
      el.open = false;
    },
    setMockRect(nextRect) {
      rect = { ...rect, ...nextRect };
    },
    getBoundingClientRect() {
      return { ...rect };
    },
    querySelector(selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      const results = [];
      const seen = new Set();
      const parts = String(selector || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const matchSingle = (c, sel) => {
        const attrMatch = sel.match(/^([a-zA-Z0-9_-]+)?\[([^=\]]+)(?:="([^"]*)")?]$/);
        if (attrMatch) {
          if (attrMatch[1] && String(c.tagName || '').toLowerCase() !== attrMatch[1].toLowerCase()) return false;
          const val = typeof c.getAttribute === 'function' ? c.getAttribute(attrMatch[2]) : null;
          return val !== null && (attrMatch[3] === undefined || val === attrMatch[3]);
        }
        return typeof c.tagName === 'string' && c.tagName.toLowerCase() === sel.toLowerCase();
      };
      const walk = (node) => {
        if (!node || !Array.isArray(node.childNodes)) return;
        for (let i = 0; i < node.childNodes.length; i += 1) {
          const c = node.childNodes[i];
          if (!c || c.nodeType !== 1) continue;
          for (let p = 0; p < parts.length; p += 1) {
            if (!seen.has(c) && matchSingle(c, parts[p])) {
              seen.add(c);
              results.push(c);
              break;
            }
          }
          walk(c);
        }
      };
      walk(el);
      return results;
    },
  };
  Object.defineProperties(el, {
    ownerDocument: { value: ownerDocument, writable: true, configurable: true, enumerable: false },
    parentNode: { value: null, writable: true, configurable: true, enumerable: false },
    childNodes: { value: childNodes, writable: true, configurable: true, enumerable: false },
    host: { value: null, writable: true, configurable: true, enumerable: false },
    activeElement: { value: null, writable: true, configurable: true, enumerable: false },
    parentElement: { get() { return el.parentNode; }, configurable: true, enumerable: false },
    children: { get() { return childNodes.filter((c) => c && c.nodeType === 1); }, configurable: true, enumerable: false },
    firstChild: { get() { return childNodes[0] || null; }, configurable: true, enumerable: false },
    shadowRoot: { get() { return shadowRoot; }, configurable: true, enumerable: false },
    textContent: {
      get() {
        if (childNodes.length === 0) return textContentValue;
        return textContentValue + childNodes.map((c) => c.textContent || '').join('');
      },
      set(v) {
        textContentValue = String(v === undefined || v === null ? '' : v);
        childNodes.length = 0;
      },
      configurable: true,
      enumerable: false,
    },
  });
  return el;
}

function createMockEventTarget() {
  const listeners = new Map();
  return {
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
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    },
  };
}

function createMockDocumentAndWindow({
  viewport = { width: 1280, height: 800 },
  locale = 'en',
  themeMode = TEST_HOST_THEME_MODES.DARK,
} = {}) {
  const docEvents = createMockEventTarget();
  const winEvents = createMockEventTarget();
  const storageMap = new Map();
  const closedMockShadows = new WeakMap();

  const doc = {
    activeElement: null,
    _focusedShadowRoots: [],
    createElement(tag) {
      return createMockElement(tag, doc, closedMockShadows);
    },
    createTextNode(text) {
      const value = String(text === undefined || text === null ? '' : text);
      const node = {
        nodeType: 3,
        nodeName: '#text',
        nodeValue: value,
        textContent: value,
      };
      Object.defineProperties(node, {
        ownerDocument: { value: doc, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
      });
      return node;
    },
    ...docEvents,
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
  };

  doc.documentElement = createMockElement('html', doc, closedMockShadows);
  doc.documentElement.lang = locale;
  doc.documentElement.setAttribute('data-theme', themeMode);
  doc.head = createMockElement('head', doc, closedMockShadows);
  doc.body = createMockElement('body', doc, closedMockShadows);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    innerWidth: viewport.width,
    innerHeight: viewport.height,
    navigator: { language: locale },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(String(k), String(v)),
      removeItem: (k) => storageMap.delete(String(k)),
    },
    ...winEvents,
  };

  return { doc, win, closedMockShadows };
}

/**
 * Creates a real-kernel Desktop/Remote Web parity test host for verifying `AddonManifest.v4` plugins without Electron.
 *
 * @param {import('../index').TestHostOptions} [options]
 * @returns {import('../index').TestHostHandle}
 */
function createTestHost({
  surface = TEST_HOST_SURFACE.DESKTOP,
  hostVersion = '6.1.0',
  viewport = { width: 1280, height: 800 },
  locale = 'en',
  themeMode = TEST_HOST_THEME_MODES.DARK,
  remoteBridgeConnected = false,
  uiAnchors = {},
  uiSectionTargets = {},
  onOpenHostBridgeDialog = null,
  onClipboardWrite = null,
  onOpenExternal = null,
  netHandler = null,
  configScopes = {},
  onConfigScopeRefresh = null,
  onConfigScopeAction = null,
  initialSettings = {},
  initialPortAllocations = {},
  updateState = {},
  onPluginUpdateRequest = null,
} = {}) {
  const effectiveSurface =
    surface === TEST_HOST_SURFACE.REMOTE_WEB ? TEST_HOST_SURFACE.REMOTE_WEB : TEST_HOST_SURFACE.DESKTOP;
  const hasLiveRemoteBridge = effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB && remoteBridgeConnected === true;
  const { doc, win, closedMockShadows } = createMockDocumentAndWindow({ viewport, locale, themeMode });
  const kernel = createRendererKernel(doc, win);
  const hostToken = 'sdk-test-host-token-0123456789abcdef';
  const scopeStore = new Map(Object.entries(configScopes || {}));
  const backupStore = new Map(); // scopeId -> Array<{ fileName, sizeBytes, modifiedAt, data }>
  let configWriteSeq = 0;
  const settingsStore = new Map(Object.entries(initialSettings || {}));
  const settingsBindings = new Map(); // pluginId -> { rejectSecrets: boolean }
  const pluginUpdatesStore = new Map(Object.entries(updateState || {}));
  const mountedPluginIds = new Set();
  let hostDisposed = false;
  const pluginVersions = new Map();
  const pluginConfigScopeAccess = new Map(); // pluginId -> Map<scopeId, 'ro' | 'rw'>
  const secretsBindings = new Map(); // pluginId -> { maxKeys, maxBytes, allowRead }
  const secretsStore = new Map(); // pluginId -> Map<key, value>
  const netBindings = new Map(); // pluginId -> { pluginId, allowLoopback, localLoopback }
  const portLeaseStore = new Map(); // `${pluginId}\0${target}` -> lease
  let mockPortSeq = 49152;
  if (initialPortAllocations && typeof initialPortAllocations === 'object') {
    for (const [pid, targets] of Object.entries(initialPortAllocations)) {
      if (!targets || typeof targets !== 'object') continue;
      for (const [target, rawVal] of Object.entries(targets)) {
        /** @type {Record<string, any>} */
        const rawObj = rawVal && typeof rawVal === 'object' ? rawVal : null;
        const isObj = Boolean(rawObj);
        const objPort = isObj ? Number(rawObj.port) : Number.NaN;
        const port = typeof rawVal === 'number' ? rawVal : objPort;
        if (!isValidPortNumber(port)) continue;
        let preferredPort = port;
        if (isObj && Object.hasOwn(rawObj, 'preferredPort')) {
          if (rawObj.preferredPort === null) {
            preferredPort = null;
          } else if (isValidPortNumber(Number(rawObj.preferredPort))) {
            preferredPort = Number(rawObj.preferredPort);
          }
        }
        const fallbackUsed =
          isObj && Object.hasOwn(rawObj, 'fallbackUsed') && typeof rawObj.fallbackUsed === 'boolean'
            ? rawObj.fallbackUsed
            : preferredPort !== null && preferredPort !== port;
        const rawLeaseId =
          isObj && typeof rawObj.leaseId === 'string' && rawObj.leaseId.trim()
            ? rawObj.leaseId.trim().slice(0, 128)
            : '';
        const leaseId = rawLeaseId || `test-lease-${pid}-${target}`;
        portLeaseStore.set(`${pid}\0${target}`, {
          pluginId: pid,
          target,
          port,
          leaseId,
          preferredPort,
          fallbackUsed,
          allocatedAt: new Date().toISOString(),
          hostPid: process.pid,
        });
      }
    }
  }
  const abortedNetRequests = new Set();
  let defaultPersistence = TEST_HOST_SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED;
  if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB) {
    defaultPersistence = hasLiveRemoteBridge
      ? TEST_HOST_SECRETS_PERSISTENCE_MODES.REMOTE_BRIDGE
      : TEST_HOST_SECRETS_PERSISTENCE_MODES.SESSION_MEMORY;
  }

  function getSecretBucket(pid, create = false) {
    let b = secretsStore.get(pid);
    if (!b && create) {
      b = new Map();
      secretsStore.set(pid, b);
    }
    return b || null;
  }

  const hostBridge = {
    docGenId: 1,
    profileId: effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB ? 'sdk-test-remote-web' : 'sdk-test-desktop',
    setPortalClaim: () => ({ ok: true }),
    saveSettings: (pid, rawJson) => {
      let parsed;
      try {
        parsed = JSON.parse(rawJson);
      } catch (_parseErr) {
        return Promise.resolve({
          ok: false,
          reason: TEST_HOST_ERROR.SETTINGS_INVALID_JSON,
          snapshot: null,
          diagnostic: normalizeHostDiagnostic({ code: TEST_HOST_ERROR.SETTINGS_INVALID_JSON }),
        });
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return Promise.resolve({
          ok: false,
          reason: TEST_HOST_ERROR.SETTINGS_MUST_BE_OBJECT,
          snapshot: null,
          diagnostic: normalizeHostDiagnostic({ code: TEST_HOST_ERROR.SETTINGS_MUST_BE_OBJECT }),
        });
      }
      const binding = settingsBindings.get(pid);
      if (binding && binding.rejectSecrets !== false && findPlaintextSecretInObject(parsed).found) {
        return Promise.resolve({
          ok: false,
          reason: TEST_HOST_ERROR.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN,
          snapshot: null,
          diagnostic: normalizeHostDiagnostic({ code: TEST_HOST_ERROR.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN }),
        });
      }
      const snapshot = { status: TEST_HOST_CONFIG_SNAPSHOT_STATUSES.OK, data: parsed };
      settingsStore.set(pid, snapshot);
      kernel.pushPluginSettings(pid, snapshot, hostToken);
      return Promise.resolve({ ok: true, snapshot });
    },
    reportError: () => {},
    ping: () => Promise.resolve({ ok: true }),
    readConfigScope: (pid, scopeId) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || !accessMap.has(scopeId)) {
        return Promise.resolve(
          withTestDiagnostic({
            ok: false,
            scopeId,
            status: TEST_HOST_CONFIG_SNAPSHOT_STATUSES.MISSING,
            data: null,
            reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
          })
        );
      }
      const rec = scopeStore.get(scopeId);
      if (!rec) {
        return Promise.resolve(
          withTestDiagnostic({
            ok: false,
            scopeId,
            status: TEST_HOST_CONFIG_SNAPSHOT_STATUSES.MISSING,
            data: null,
            reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
          })
        );
      }
      return Promise.resolve({ ok: true, scopeId, status: TEST_HOST_CONFIG_SNAPSHOT_STATUSES.OK, data: rec.data, sha256: rec.sha256 || 'mock-sha' });
    },
    writeConfigScope: async (pid, scopeId, rawJson, opts = {}) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || accessMap.get(scopeId) !== TEST_HOST_ACCESS_MODES.READ_WRITE) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_READ_ONLY,
        });
      }
      if (!scopeStore.has(scopeId)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
        });
      }
      let data;
      try {
        data = JSON.parse(rawJson);
      } catch (_parseErr) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          reason: TEST_HOST_ERROR.CONFIG_INVALID_JSON,
        });
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          reason: TEST_HOST_ERROR.CONFIG_MUST_BE_OBJECT,
        });
      }
      if (hasDangerousProtoKeyInValue(data)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          reason: TEST_HOST_ERROR.CONFIG_UNSAFE_PROTO_KEY,
        });
      }
      const prev = scopeStore.get(scopeId);
      const currentSha = (prev && prev.sha256) || 'mock-sha';
      const expectedSha = opts && typeof opts.expectedSha256 === 'string' ? opts.expectedSha256.trim() : '';
      if (expectedSha && expectedSha !== currentSha) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          currentSha256: currentSha,
          reason: TEST_HOST_ERROR.CONFIG_CAS_CONFLICT,
        });
      }
      let backupFileName = null;
      if (prev && prev.data !== undefined) {
        const list = backupStore.get(scopeId) || [];
        configWriteSeq += 1;
        backupFileName = `scope.${configWriteSeq}.${crypto.randomUUID()}.bak`;
        const serializedPrev = JSON.stringify(prev.data, null, 2);
        list.unshift({
          fileName: backupFileName,
          sizeBytes: Buffer.byteLength(serializedPrev, 'utf8'),
          modifiedAt: new Date().toISOString(),
          data: JSON.parse(serializedPrev),
        });
        backupStore.set(scopeId, list.slice(0, 10));
      }
      const nextSha256 = crypto.hash('sha256', Buffer.from(JSON.stringify(data), 'utf8'), 'hex');
      /** @type {any} */
      const nextScopeEntry = { ...(prev && typeof prev === 'object' ? prev : {}), data, sha256: nextSha256 };
      scopeStore.set(scopeId, nextScopeEntry);
      const baseRes = { ok: true, backupFileName, currentSha256: nextSha256, snapshot: { data } };
      if (typeof onConfigScopeRefresh === 'function') {
        /** @type {any} */
        const rr = await onConfigScopeRefresh(scopeId, { pluginId: pid, kind: 'write' });
        if (rr && typeof rr === 'object' && typeof rr.hostRefreshed === 'boolean') {
          return withTestDiagnostic({
            ...baseRes,
            hostRefreshed: rr.hostRefreshed,
            hostRefreshReason: rr.hostRefreshed
              ? null
              : rr.hostRefreshReason || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED,
          });
        }
        return baseRes;
      }
      /** @type {Record<string, any> | undefined} */
      const prevRec = prev && typeof prev === 'object' ? prev : undefined;
      if (prevRec && typeof prevRec.hostRefreshed === 'boolean') {
        return withTestDiagnostic({
          ...baseRes,
          hostRefreshed: prevRec.hostRefreshed,
          hostRefreshReason: prevRec.hostRefreshed
            ? null
            : prevRec.hostRefreshReason || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED,
        });
      }
      return baseRes;
    },
    listConfigBackups: async (pid, scopeId) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || !accessMap.has(scopeId)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          backups: [],
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
        });
      }
      const list = backupStore.get(scopeId) || [];
      return {
        ok: true,
        scopeId,
        backups: list.map((b) => ({ fileName: b.fileName, sizeBytes: b.sizeBytes, modifiedAt: b.modifiedAt })),
        reason: null,
      };
    },
    restoreConfigBackup: async (pid, scopeId, opts = {}) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || accessMap.get(scopeId) !== TEST_HOST_ACCESS_MODES.READ_WRITE) {
        return withTestDiagnostic({
          ok: false,
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_READ_ONLY,
          currentSha256: null,
          snapshot: null,
        });
      }
      const list = backupStore.get(scopeId) || [];
      if (list.length === 0) {
        return withTestDiagnostic({
          ok: false,
          reason: TEST_HOST_ERROR.CONFIG_NO_BACKUPS_AVAILABLE,
          currentSha256: null,
          snapshot: null,
        });
      }
      const chosen =
        opts && opts.backupFileName
          ? list.find((b) => b.fileName === opts.backupFileName)
          : list[0];
      if (!chosen) {
        return withTestDiagnostic({
          ok: false,
          reason: TEST_HOST_ERROR.CONFIG_BACKUP_NOT_FOUND,
          currentSha256: null,
          snapshot: null,
        });
      }
      const writeRes = await hostBridge.writeConfigScope(pid, scopeId, JSON.stringify(chosen.data), {
        expectedSha256: opts && typeof opts.expectedSha256 === 'string' ? opts.expectedSha256 : null,
      });
      if (!writeRes || !writeRes.ok) return writeRes;
      return { ...writeRes, restoredFrom: chosen.fileName };
    },
    writeClipboardText: (text) =>
      typeof onClipboardWrite === 'function'
        ? Promise.resolve(onClipboardWrite(text)).then(withTestDiagnostic)
        : Promise.resolve({ ok: true, reason: null }),
    openExternal: (url) =>
      typeof onOpenExternal === 'function'
        ? Promise.resolve(onOpenExternal(url)).then(withTestDiagnostic)
        : Promise.resolve({ ok: true, reason: null }),
    abortNetFetch: (requestId) => {
      if (requestId) abortedNetRequests.add(requestId);
      return Promise.resolve({ ok: true, aborted: true });
    },
    refreshConfigScope: async (pid, scopeId) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || !accessMap.has(scopeId)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          hostRefreshed: false,
          hostRefreshReason: null,
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
        });
      }
      if (typeof onConfigScopeRefresh === 'function') {
        /** @type {any} */
        const rr = await onConfigScopeRefresh(scopeId, { pluginId: pid, kind: 'refresh' });
        const ok = Boolean(rr && rr.hostRefreshed === true);
        const reason = ok ? null : ((rr && rr.hostRefreshReason) || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED);
        return withTestDiagnostic({ ok, scopeId, hostRefreshed: ok, hostRefreshReason: reason, reason });
      }
      /** @type {Record<string, any> | undefined} */
      const rec = scopeStore.get(scopeId);
      if (rec && rec.hostRefreshed === false) {
        const reason = rec.hostRefreshReason || TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED;
        return withTestDiagnostic({ ok: false, scopeId, hostRefreshed: false, hostRefreshReason: reason, reason });
      }
      return { ok: true, scopeId, hostRefreshed: true, hostRefreshReason: null, reason: null };
    },
    invokeConfigAction: async (pid, scopeId, actionId, payload = {}) => {
      const accessMap = pluginConfigScopeAccess.get(pid);
      if (!accessMap || !accessMap.has(scopeId)) {
        return withTestDiagnostic({
          ok: false,
          scopeId,
          actionId,
          reason: TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND,
        });
      }
      if (typeof onConfigScopeAction === 'function') {
        const res = await onConfigScopeAction(scopeId, actionId, payload, { pluginId: pid });
        if (res && typeof res === 'object') {
          return withTestDiagnostic({ scopeId, actionId, ...res });
        }
        return withTestDiagnostic({ ok: false, scopeId, actionId, reason: TEST_HOST_ERROR.CONFIG_ACTION_FAILED });
      }
      if (actionId === 'get-states') {
        return { ok: true, scopeId, actionId, isLoading: false, servers: {}, reason: null };
      }
      if (actionId === 'refresh-server') {
        return handleDefaultRefreshServerAction({
          pid,
          scopeId,
          actionId,
          payload,
          pluginConfigScopeAccess,
          onConfigScopeRefresh,
          scopeStore,
        });
      }
      return withTestDiagnostic({ ok: false, scopeId, actionId, reason: TEST_HOST_ERROR.CONFIG_ACTION_NOT_SUPPORTED });
    },
    ...(hasLiveRemoteBridge
      ? {
          getRemoteBridgeStatus: () => ({
            configured: true,
            connected: true,
            baseUrl: 'http://127.0.0.1:19384',
            hostVersion,
            buildSha8: 'test',
            activePlugins: [],
            lastCheckedAt: new Date().toISOString(),
            lastError: null,
          }),
        }
      : {}),
    secretsSet: (pid, key, value) => {
      const binding = secretsBindings.get(pid);
      if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
      const kc = validateSecretKey(key);
      if (!kc.ok) return Promise.resolve(withTestDiagnostic({ ok: false, reason: kc.reason }));
      const vc = validateSecretValue(value);
      if (!vc.ok) return Promise.resolve(withTestDiagnostic({ ok: false, reason: vc.reason }));
      const bucket = getSecretBucket(pid, true);
      if (!bucket.has(kc.key) && bucket.size >= binding.maxKeys) {
        return Promise.resolve(withTestDiagnostic({ ok: false, reason: TEST_HOST_ERROR.SECRETS_MAX_KEYS_EXCEEDED }));
      }
      let projectedBytes =
        typeof vc.byteLength === 'number' ? vc.byteLength : Buffer.byteLength(vc.value, 'utf8');
      for (const [existingKey, existingVal] of bucket.entries()) {
        if (existingKey === kc.key) continue;
        projectedBytes += Buffer.byteLength(String(existingVal), 'utf8');
      }
      if (projectedBytes > binding.maxBytes) {
        return Promise.resolve(withTestDiagnostic({ ok: false, reason: TEST_HOST_ERROR.SECRETS_QUOTA_EXCEEDED }));
      }
      bucket.set(kc.key, vc.value);
      return Promise.resolve({ ok: true, key: kc.key, persistence: defaultPersistence, updatedAt: new Date().toISOString(), reason: null });
    },
    secretsHas: (pid, key) => {
      const binding = secretsBindings.get(pid);
      if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, exists: false, reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
      const kc = validateSecretKey(key);
      if (!kc.ok) return Promise.resolve(withTestDiagnostic({ ok: false, exists: false, reason: kc.reason }));
      const bucket = getSecretBucket(pid, false);
      return Promise.resolve({ ok: true, exists: Boolean(bucket && bucket.has(kc.key)), persistence: defaultPersistence, reason: null });
    },
    secretsGet: (pid, key) => {
      const binding = secretsBindings.get(pid);
      if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, exists: false, value: undefined, reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
      if (!binding.allowRead) return Promise.resolve(withTestDiagnostic({ ok: false, exists: false, value: undefined, reason: TEST_HOST_ERROR.SECRETS_READ_NOT_ALLOWED }));
      const kc = validateSecretKey(key);
      if (!kc.ok) return Promise.resolve(withTestDiagnostic({ ok: false, exists: false, value: undefined, reason: kc.reason }));
      const bucket = getSecretBucket(pid, false);
      if (!bucket || !bucket.has(kc.key)) return Promise.resolve({ ok: true, exists: false, value: undefined, persistence: defaultPersistence, reason: null });
      return Promise.resolve({ ok: true, exists: true, value: bucket.get(kc.key), persistence: defaultPersistence, reason: null });
    },
    secretsDelete: (pid, key) => {
      const binding = secretsBindings.get(pid);
      if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, deleted: false, reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
      const kc = validateSecretKey(key);
      if (!kc.ok) return Promise.resolve(withTestDiagnostic({ ok: false, deleted: false, reason: kc.reason }));
      const bucket = getSecretBucket(pid, false);
      return Promise.resolve({ ok: true, deleted: Boolean(bucket && bucket.delete(kc.key)), reason: null });
    },
    secretsList: (pid) => {
      const binding = secretsBindings.get(pid);
      if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, keys: [], reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
      const bucket = getSecretBucket(pid, false);
      const keys = bucket ? Array.from(bucket.keys()) : [];
      keys.sort((a, b) => (a < b ? -1 : Number(a > b)));
      return Promise.resolve({ ok: true, keys, persistence: defaultPersistence, reason: null });
    },
    netFetch: (pluginId, url, init) => {
      const safeInit = init && typeof init === 'object' ? { ...init } : {};
      if (safeInit.secretHeaders && typeof safeInit.secretHeaders === 'object') {
        const binding = secretsBindings.get(pluginId);
        if (!binding) return Promise.resolve(withTestDiagnostic({ ok: false, reason: TEST_HOST_ERROR.SECRETS_NOT_DECLARED }));
        const bucket = getSecretBucket(pluginId, false);
        const res = resolveSecretHeaders(safeInit.secretHeaders, (secretKey) => {
          if (!bucket || !bucket.has(secretKey)) return { ok: false, reason: `ERR_SECRET_NOT_FOUND:${secretKey}` };
          return { ok: true, value: bucket.get(secretKey) };
        });
        if (!res.ok) return Promise.resolve(withTestDiagnostic({ ok: false, reason: res.reason }));
        safeInit.headers = { ...(safeInit.headers || {}), ...res.headers };
      }
      if (typeof netHandler === 'function') {
        return Promise.resolve(netHandler(pluginId, url, safeInit)).then(withTestDiagnostic);
      }
      return Promise.resolve(withTestDiagnostic({ ok: false, reason: TEST_HOST_ERROR.TEST_HOST_NET_HANDLER_NOT_CONFIGURED }));
    },
    resolveNetPort: (pid, target) => {
      const binding = netBindings.get(pid);
      const auth = authorizePluginPortTarget(binding, target);
      if (!auth.ok) return Promise.resolve(withTestDiagnostic({ ok: false, target: String(target || ''), reason: auth.reason }));
      if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB && !hasLiveRemoteBridge) {
        return Promise.resolve(withTestDiagnostic({ ok: false, target: auth.target, reason: TEST_HOST_ERROR.REMOTE_HOST_NOT_CONNECTED }));
      }
      const key = `${auth.pluginId}\0${auth.target}`;
      let lease = portLeaseStore.get(key);
      if (!lease) {
        if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB) {
          return Promise.resolve(withTestDiagnostic({ ok: false, target: auth.target, reason: TEST_HOST_ERROR.PORT_LEASE_NOT_FOUND }));
        }
        const port = mockPortSeq++;
        lease = {
          pluginId: auth.pluginId,
          target: auth.target,
          port,
          leaseId: `test-lease-${port}`,
          preferredPort: null,
          fallbackUsed: false,
          allocatedAt: new Date().toISOString(),
          hostPid: process.pid,
        };
        portLeaseStore.set(key, lease);
      }
      return Promise.resolve(sanitizePublicLeaseView(lease));
    },
    allocateNetPort: (pid, target, opts = {}) => {
      if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB) {
        return Promise.resolve(withTestDiagnostic({ ok: false, target: String(target || ''), reason: TEST_HOST_ERROR.PORT_MUTATION_DESKTOP_ONLY }));
      }
      const binding = netBindings.get(pid);
      const auth = authorizePluginPortTarget(binding, target);
      if (!auth.ok) return Promise.resolve(withTestDiagnostic({ ok: false, target: String(target || ''), reason: auth.reason }));
      const key = `${auth.pluginId}\0${auth.target}`;
      let lease = portLeaseStore.get(key);
      if (!lease || (opts && opts.forceRotate)) {
        const port = mockPortSeq++;
        lease = {
          pluginId: auth.pluginId,
          target: auth.target,
          port,
          leaseId: `test-lease-${port}`,
          preferredPort: lease ? lease.preferredPort : null,
          fallbackUsed: Boolean(lease && lease.preferredPort && lease.preferredPort !== port),
          allocatedAt: new Date().toISOString(),
          hostPid: process.pid,
        };
        portLeaseStore.set(key, lease);
      }
      return Promise.resolve(sanitizePublicLeaseView(lease));
    },
    releaseNetPort: (pid, target) => {
      if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB) {
        return Promise.resolve(
          withTestDiagnostic({ ok: false, target: String(target || ''), released: false, reason: TEST_HOST_ERROR.PORT_MUTATION_DESKTOP_ONLY })
        );
      }
      const binding = netBindings.get(pid);
      const auth = authorizePluginPortTarget(binding, target);
      if (!auth.ok) {
        return Promise.resolve(withTestDiagnostic({ ok: false, target: String(target || ''), released: false, reason: auth.reason }));
      }
      const released = portLeaseStore.delete(`${auth.pluginId}\0${auth.target}`);
      return Promise.resolve({ ok: true, pluginId: auth.pluginId, target: auth.target, released, reason: null });
    },
    listNetPorts: (pid) => {
      const binding = netBindings.get(pid);
      if (!binding || binding.allowLoopback !== true) {
        return Promise.resolve(
          withTestDiagnostic({ ok: false, ports: Object.freeze([]), reason: TEST_HOST_ERROR.PORT_ALLOC_TRUSTED_REQUIRED })
        );
      }
      if (effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB && !hasLiveRemoteBridge) {
        return Promise.resolve(
          withTestDiagnostic({ ok: false, ports: Object.freeze([]), reason: TEST_HOST_ERROR.REMOTE_HOST_NOT_CONNECTED })
        );
      }
      const ports = [];
      for (const lease of portLeaseStore.values()) {
        if (lease.pluginId === pid) {
          ports.push(sanitizePublicLeaseView(lease));
        }
      }
      ports.sort((a, b) => (a.target < b.target ? -1 : Number(a.target > b.target)));
      return Promise.resolve({ ok: true, ports: Object.freeze(ports), reason: null });
    },
  };
  if (effectiveSurface === TEST_HOST_SURFACE.DESKTOP) {
    Object.assign(hostBridge, {
      getPluginUpdateStatus: (pid) => {
        const curVer = pluginVersions.get(pid) || null;
        const rec = pluginUpdatesStore.get(pid) || {};
        const isOk = rec.ok !== false;
        const reason = rec.reason || (isOk ? null : TEST_HOST_ERROR.UPDATE_CHECK_FAILED);
        return Promise.resolve(
          withTestDiagnostic({
            ok: isOk,
            supported: rec.supported !== false,
            pluginId: pid,
            currentVersion: rec.currentVersion || curVer,
            latestVersion: rec.latestVersion || curVer,
            updateAvailable: Boolean(rec.updateAvailable),
            releaseTag: rec.releaseTag || null,
            releaseUrl: rec.releaseUrl || null,
            publishedAt: rec.publishedAt || null,
            source: rec.source || null,
            trustedSource: rec.trustedSource !== false,
            reason,
            checkedAt: rec.checkedAt || null,
            pendingTrustApproval: Boolean(rec.pendingTrustApproval),
            host: rec.host || {
              currentVersion: hostVersion,
              latestVersion: hostVersion,
              updateAvailable: false,
              restartRequired: false,
              stagedVersion: null,
            },
          })
        );
      },
      checkPluginUpdate: (pid) => hostBridge.getPluginUpdateStatus(pid),
      requestPluginUpdate: async (pid) => {
        if (typeof onPluginUpdateRequest === 'function') {
          const res = await onPluginUpdateRequest(pid);
          return withTestDiagnostic({ ok: true, supported: true, applied: false, pluginId: pid, ...(res || {}) });
        }
        const cur = pluginUpdatesStore.get(pid) || {};
        return withTestDiagnostic({
          ok: Boolean(cur.updateAvailable),
          supported: true,
          applied: Boolean(cur.updateAvailable),
          pluginId: pid,
          version: cur.latestVersion || pluginVersions.get(pid) || null,
          reason: cur.updateAvailable ? null : TEST_HOST_ERROR.ALREADY_UP_TO_DATE,
        });
      },
    });
  }

  kernel.boot({
    docGenId: 1,
    hostToken,
    hostVersion,
    hostProfileId: hostBridge.profileId,
    surface: effectiveSurface,
    hostBridge,
    uiAnchors,
    uiSectionTargets,
  });
  if (typeof onOpenHostBridgeDialog === 'function') {
    kernel.setHostBridgeDialogOpener(onOpenHostBridgeDialog, hostToken);
  }

  function preparePluginMount(manifest) {
    const pluginId = manifest.pluginId;
    pluginVersions.set(pluginId, manifest.version || '1.0.0');
    const isTrusted = manifest.trustLevel === TEST_HOST_TRUST_LEVELS.TRUSTED;
    const topConfigBridge =
      manifest.configBridge && typeof manifest.configBridge === 'object' ? manifest.configBridge : null;
    const permsConfigBridge =
      manifest.permissions &&
      typeof manifest.permissions === 'object' &&
      manifest.permissions.configBridge &&
      typeof manifest.permissions.configBridge === 'object'
        ? manifest.permissions.configBridge
        : null;
    if (
      topConfigBridge &&
      Array.isArray(topConfigBridge.scopes) &&
      permsConfigBridge &&
      Array.isArray(permsConfigBridge.scopes)
    ) {
      const topCanon = canonicalizeConfigBridgeScopes(topConfigBridge);
      const permsCanon = canonicalizeConfigBridgeScopes(permsConfigBridge);
      if (JSON.stringify(topCanon) !== JSON.stringify(permsCanon)) {
        throw new Error(`${TEST_HOST_ERROR.MANIFEST_SCHEMA_INVALID}:Conflicting configBridge and permissions.configBridge`);
      }
    }
    const resolvedConfigBridge = topConfigBridge || permsConfigBridge;
    const cbScopes =
      resolvedConfigBridge && Array.isArray(resolvedConfigBridge.scopes) ? resolvedConfigBridge.scopes : [];
    const scopeAccessMap = new Map();
    let resolvedConfigScopes = [];
    if ((effectiveSurface === TEST_HOST_SURFACE.DESKTOP || hasLiveRemoteBridge) && isTrusted) {
      resolvedConfigScopes = cbScopes.map((s) => {
        if (!s || typeof s !== 'object') return s;
        const access =
          s.access === TEST_HOST_ACCESS_MODES.READ_WRITE
            ? TEST_HOST_ACCESS_MODES.READ_WRITE
            : TEST_HOST_ACCESS_MODES.READ_ONLY;
        if (typeof s.scopeId === 'string' && s.scopeId) {
          scopeAccessMap.set(s.scopeId, access);
        }
        const hostRec = typeof s.scopeId === 'string' ? scopeStore.get(s.scopeId) : null;
        const actions = hostRec && Array.isArray(hostRec.actions) ? hostRec.actions : null;
        return {
          scopeId: s.scopeId,
          access,
          ...(s.maxBytes !== undefined ? { maxBytes: s.maxBytes } : {}),
          ...(hostRec && typeof hostRec.supportsRefresh === 'boolean' ? { supportsRefresh: hostRec.supportsRefresh } : {}),
          ...(hostRec && typeof hostRec.supportsBackups === 'boolean' ? { supportsBackups: hostRec.supportsBackups } : {}),
          ...(actions ? { actions } : {}),
        };
      });
    }
    pluginConfigScopeAccess.set(pluginId, scopeAccessMap);
    const pluginMeta = {
      pluginId,
      displayName: manifest.displayName || pluginId,
      version: manifest.version || '1.0.0',
      apiVersion: 3,
      schemaVersion: 4,
      sourceSchemaVersion: 4,
      trustLevel: isTrusted ? TEST_HOST_TRUST_LEVELS.TRUSTED : TEST_HOST_TRUST_LEVELS.RESTRICTED,
      hasSettingsBridge: Boolean(manifest.settingsBridge && isTrusted),
      hasConfigBridge: Boolean(resolvedConfigScopes.length > 0),
      configScopes: resolvedConfigScopes,
      permissions: manifest.permissions || null,
      uiSlots: manifest.uiSlots || [],
      isolation: manifest.isolation || {},
    };

    if (manifest.settingsBridge && isTrusted) {
      settingsBindings.set(pluginId, {
        rejectSecrets: manifest.settingsBridge.rejectSecrets !== false,
      });
    }
    const secretsPerm = isTrusted && manifest.permissions && manifest.permissions.secrets ? manifest.permissions.secrets : null;
    if (secretsPerm) {
      secretsBindings.set(pluginId, {
        maxKeys: Number.isInteger(secretsPerm.maxKeys) ? secretsPerm.maxKeys : 32,
        maxBytes: Number.isInteger(secretsPerm.maxBytes) ? secretsPerm.maxBytes : 32768,
        allowRead: secretsPerm.allowRead === true,
      });
    }
    const netPerm = manifest.permissions && manifest.permissions.net ? manifest.permissions.net : null;
    const declaredLoopback = isTrusted && netPerm && Array.isArray(netPerm.localLoopback) ? netPerm.localLoopback.slice() : [];
    netBindings.set(pluginId, {
      pluginId,
      allowLoopback: isTrusted && declaredLoopback.length > 0,
      localLoopback: declaredLoopback,
    });
    const initialSnap = settingsStore.has(pluginId) ? settingsStore.get(pluginId) : null;
    mountedPluginIds.add(pluginId);
    return { pluginId, pluginMeta, initialSnap };
  }

  async function mountFactoryMapThroughKernel(manifest, modulesInput, entryKey) {
    const entries =
      modulesInput instanceof Map
        ? Array.from(modulesInput.entries())
        : modulesInput && typeof modulesInput === 'object'
          ? Object.entries(modulesInput)
          : null;
    if (!entries) {
      throw new Error(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN);
    }
    const jsFactories = [];
    const jsonEntries = [];
    for (let i = 0; i < entries.length; i += 1) {
      const [modKey, modVal] = entries[i];
      if (typeof modKey !== 'string' || !modKey) {
        throw new Error(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN);
      }
      if (modKey.toLowerCase().endsWith('.json')) {
        let rawJson;
        if (typeof modVal === 'string') {
          rawJson = JSON.stringify(JSON.parse(modVal));
        } else if (Buffer.isBuffer(modVal)) {
          let decoded;
          try {
            decoded = new TextDecoder('utf-8', { fatal: true }).decode(modVal);
          } catch (utf8Err) {
            throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${modKey}:invalid-utf8`, { cause: utf8Err });
          }
          rawJson = JSON.stringify(JSON.parse(decoded));
        } else {
          rawJson = JSON.stringify(modVal);
        }
        if (typeof rawJson !== 'string') {
          throw new Error(TEST_HOST_ERROR.PLUGIN_EXEC);
        }
        jsonEntries.push([modKey, rawJson]);
      } else if (typeof modVal === 'function') {
        jsFactories.push([modKey, modVal]);
      } else {
        throw new Error(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN);
      }
    }
    const { pluginId, pluginMeta, initialSnap } = preparePluginMount(manifest);
    const registerFn = (defineJs, defineJson) => {
      for (let i = 0; i < jsFactories.length; i += 1) {
        defineJs(jsFactories[i][0], jsFactories[i][1]);
      }
      for (let i = 0; i < jsonEntries.length; i += 1) {
        defineJson(jsonEntries[i][0], jsonEntries[i][1]);
      }
    };
    const stageRes = kernel.stagePluginHandle(pluginMeta, hostToken, initialSnap);
    if (!stageRes || stageRes.ok !== true || typeof stageRes.runNonce !== 'string') {
      throw new Error((stageRes && stageRes.reason) || TEST_HOST_ERROR.STAGE_HANDLE_FAILED);
    }
    const execRes = await kernel.runStagedModuleBundle(stageRes.runNonce, registerFn, entryKey);
    if (!execRes || execRes.ok !== true) {
      throw new Error((execRes && execRes.error) || TEST_HOST_ERROR.PLUGIN_EXEC);
    }
    return { ok: true, pluginId, entryKey, execRes };
  }

  async function mountPlugin(manifest, setupFnOrBundle) {
    if (hostDisposed) {
      throw new Error(TEST_HOST_ERROR.HOST_DISPOSED);
    }
    if (typeof setupFnOrBundle === 'string' || Buffer.isBuffer(setupFnOrBundle)) {
      throw new Error(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN);
    }
    if (setupFnOrBundle && typeof setupFnOrBundle === 'object') {
      const hasModulesProp = Object.hasOwn(setupFnOrBundle, 'modules');
      const hasFilesProp = Object.hasOwn(setupFnOrBundle, 'files');
      const modulesInput = hasModulesProp
        ? setupFnOrBundle.modules
        : hasFilesProp
          ? setupFnOrBundle.files
          : setupFnOrBundle;
      const entryKey =
        ((hasModulesProp || hasFilesProp) && typeof setupFnOrBundle.entryKey === 'string' && setupFnOrBundle.entryKey) ||
        (manifest && manifest.entry && manifest.entry.rendererBundle && manifest.entry.rendererBundle.entryFile) ||
        'index.js';
      return mountFactoryMapThroughKernel(manifest, modulesInput, entryKey);
    }
    const { pluginMeta, initialSnap } = preparePluginMount(manifest);
    const ctx = kernel.createPluginHandle(pluginMeta, hostToken, initialSnap);
    if (typeof setupFnOrBundle === 'function') {
      await setupFnOrBundle(ctx);
    }
    return ctx;
  }

  function resolvePluginDirManifest(pluginDir, explicitManifest) {
    const rawDir = typeof pluginDir === 'string' ? pluginDir : '';
    if (isUnsafeSdkPath(rawDir)) {
      throw new Error(`${TEST_HOST_ERROR.INVALID_MANIFEST_PATH}:unsafe-plugin-dir`);
    }
    if (explicitManifest !== null && explicitManifest !== undefined) {
      const rawRel = typeof explicitManifest === 'string' ? explicitManifest : '';
      if (!rawRel || rawRel.trim() !== rawRel || !rawRel.toLowerCase().endsWith('.json') || isUnsafeSdkPath(rawRel)) {
        throw new Error(`${TEST_HOST_ERROR.INVALID_MANIFEST_PATH}:${String(explicitManifest)}`);
      }
      const check = resolveContainedRelativePath(rawDir, rawRel, { mustExist: true, label: rawRel });
      if (!check.ok) {
        throw new Error(`${TEST_HOST_ERROR.INVALID_MANIFEST_PATH}:${check.error}`);
      }
      return readContainedManifestJson(check.resolvedPath, check.normalizedRel || rawRel);
    }
    const found = [];
    for (let i = 0; i < AUTO_MANIFEST_CANDIDATES.length; i += 1) {
      const name = AUTO_MANIFEST_CANDIDATES[i];
      const probe = resolveContainedRelativePath(rawDir, name, { mustExist: false, label: name });
      if (!probe.ok) {
        throw new Error(`${TEST_HOST_ERROR.INVALID_MANIFEST_PATH}:${probe.error}`);
      }
      const st = lstatOrNullBigInt(probe.resolvedPath);
      if (!st) continue;
      if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1n) {
        throw new Error(`${TEST_HOST_ERROR.INVALID_MANIFEST_PATH}:invalid-manifest-entry:${name}`);
      }
      found.push({ resolvedPath: fs.realpathSync(probe.resolvedPath), label: probe.normalizedRel || name });
    }
    if (found.length > 1) throw new Error(TEST_HOST_ERROR.AMBIGUOUS_MANIFEST);
    if (found.length === 0) throw new Error(TEST_HOST_ERROR.MANIFEST_FILE_NOT_FOUND);
    return readContainedManifestJson(found[0].resolvedPath, found[0].label);
  }

  async function mountPluginDir(pluginDir, opts = {}) {
    if (hostDisposed) {
      throw new Error(TEST_HOST_ERROR.HOST_DISPOSED);
    }
    const manifest = resolvePluginDirManifest(pluginDir, opts && opts.manifest);
    const validation = validateAddonManifest(manifest, { checkFilesExist: false });
    if (!validation.ok) {
      throw new Error(`${validation.reason || TEST_HOST_ERROR.MANIFEST_SCHEMA_INVALID}:${(validation.errors || []).join('; ')}`);
    }
    const bundleSpec = validation.manifest.entry && validation.manifest.entry.rendererBundle;
    if (!bundleSpec) {
      throw new Error(TEST_HOST_ERROR.MISSING_RENDERER_ENTRY);
    }
    const snap = snapshotRendererBundleInMemory(path.resolve(String(pluginDir)), bundleSpec, {
      mainHookScript: validation.manifest.entry.mainHookScript || null,
    });
    const declaredSha = validation.manifest.integrity && validation.manifest.integrity.rendererBundleSha256;
    if (typeof declaredSha === 'string' && declaredSha.toLowerCase() !== snap.bundleSha256.toLowerCase()) {
      throw new Error(`${TEST_HOST_ERROR.MANIFEST_BUNDLE_INTEGRITY_MISMATCH}: expected=${declaredSha} actual=${snap.bundleSha256}`);
    }
    const acorn = loadMonorepoOrDist(['..', '..', '..', 'node_modules', 'acorn', 'dist', 'acorn.js'], 'acorn.cjs');
    const emitterSurface =
      effectiveSurface === TEST_HOST_SURFACE.REMOTE_WEB ? EMITTER_SURFACES.REMOTE : EMITTER_SURFACES.DESKTOP;
    const wrapperParams = emitterSurface === EMITTER_SURFACES.DESKTOP ? DESKTOP_WRAPPER_PARAMS : REMOTE_WRAPPER_PARAMS;
    const graphRes = analyzeModuleGraph(snap.files, snap.entryKey, { wrapperParams, acorn });
    if (!graphRes || !graphRes.ok) {
      const msgs = graphRes && Array.isArray(graphRes.violations) ? graphRes.violations.join('; ') : 'static analysis failed';
      throw new Error(`Unsafe DOM/eval sink or module error in rendererBundle: ${msgs}`);
    }
    const entryRec = snap.files.get(snap.entryKey);
    if (!entryRec || typeof entryRec.realPath !== 'string' || !entryRec.realPath) {
      throw new Error(TEST_HOST_ERROR.MISSING_RENDERER_ENTRY);
    }
    const cacheBefore = new Set(Object.keys(require.cache));
    let loaded;
    try {
      loaded = require(entryRec.realPath);
    } finally {
      for (const k of Object.keys(require.cache)) {
        if (!cacheBefore.has(k)) {
          Reflect.deleteProperty(require.cache, k);
        }
      }
    }
    const setupFn =
      typeof loaded === 'function'
        ? loaded
        : loaded && typeof loaded.setup === 'function'
          ? loaded.setup
          : loaded && loaded.default && typeof loaded.default.setup === 'function'
            ? loaded.default.setup
            : loaded && typeof loaded.default === 'function'
              ? loaded.default
              : null;
    if (!setupFn) {
      throw new Error(TEST_HOST_ERROR.PLUGIN_EXEC);
    }
    const { pluginId, pluginMeta, initialSnap } = preparePluginMount(validation.manifest);
    const ctx = kernel.createPluginHandle(pluginMeta, hostToken, initialSnap);
    try {
      await setupFn(ctx);
    } catch (err) {
      const detail = err && typeof err.message === 'string' ? err.message : String(err);
      mountedPluginIds.delete(pluginId);
      kernel.disposePlugin(pluginId, hostToken);
      kernel.reportPluginError(pluginId, detail, hostToken);
      throw err;
    }
    return {
      ok: true,
      pluginId,
      entryKey: snap.entryKey,
      manifest: validation.manifest,
      rendererBundleSha256: snap.bundleSha256,
      fileCount: snap.fileCount,
    };
  }

  const harness = createKernelTestHarness(kernel, hostToken);

  function getShadowOrPrivate(hostEl) {
    if (!hostEl) return null;
    return hostEl.shadowRoot || closedMockShadows.get(hostEl) || hostEl;
  }

  function findElementDeep(root, matchKind, a, b, maxSteps = 4000) {
    const stack = [root];
    const seen = new Set();
    let steps = 0;
    while (stack.length > 0 && steps < maxSteps) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object' || seen.has(cur)) continue;
      seen.add(cur);
      steps += 1;
      if (matchKind === 'attr' && typeof cur.getAttribute === 'function' && cur.getAttribute(a) === b) return cur;
      if (matchKind === 'attr2' && typeof cur.getAttribute === 'function' && cur.getAttribute(a[0]) === b[0] && cur.getAttribute(a[1]) === b[1]) return cur;
      if (matchKind === 'attrEither' && typeof cur.getAttribute === 'function' && (cur.getAttribute(a[0]) === b || cur.getAttribute(a[1]) === b)) return cur;
      if (matchKind === 'class' && typeof cur.className === 'string' && cur.className.split(/\s+/).includes(a)) return cur;
      if (matchKind === 'classEither' && typeof cur.className === 'string') {
        const clsList = cur.className.split(/\s+/);
        if (clsList.includes(a) || clsList.includes(b)) return cur;
      }
      if (matchKind === 'tag' && typeof cur.tagName === 'string' && cur.tagName.toUpperCase() === a) return cur;
      if (matchKind === 'control' && cur !== root && typeof cur.tagName === 'string' && /^(?:INPUT|TEXTAREA|SELECT|BUTTON)$/.test(cur.tagName.toUpperCase())) return cur;
      const sr = cur.shadowRoot || closedMockShadows.get(cur) || null;
      if (sr) stack.push(sr);
      const kids = cur.childNodes || cur.children;
      if (kids && kids.length > 0) {
        for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
      }
    }
    return null;
  }

  function findToastCard(toastId) {
    const toastRoot = doc.querySelector('[data-addon-host-toast-root="1"]');
    const sr = getShadowOrPrivate(toastRoot);
    return sr ? findElementDeep(sr, 'attr', 'data-toast-id', toastId) : null;
  }

  function findDialogElement(dialogId) {
    return findElementDeep(doc.body || doc.documentElement, 'attr', 'data-ag-dialog-id', dialogId);
  }

  function findOverlayHostElement(overlayId) {
    return findElementDeep(doc.body || doc.documentElement, 'attr', 'data-ag-overlay-id', overlayId);
  }

  function unwrapMockFieldControl(el) {
    if (!el || typeof el.tagName !== 'string') return el;
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return el;
    if (tag === 'DIV' || tag === 'LABEL') {
      const inner = findElementDeep(el, 'control', '', '');
      if (inner) return inner;
    }
    return el;
  }

  function resolveMockOverlayTarget(overlayHost, target) {
    const rootSr = getShadowOrPrivate(overlayHost);
    if (!rootSr || !target) return null;
    if (typeof target === 'string') {
      return unwrapMockFieldControl(findElementDeep(rootSr, 'attr', 'data-ag-node-id', String(target)));
    }
    if (typeof target !== 'object') return null;
    if (target.headerControl === 'locale-ko') {
      return findElementDeep(rootSr, 'attr', 'data-addon-host-lang', 'ko');
    }
    if (target.headerControl === 'locale-en') {
      return findElementDeep(rootSr, 'attr', 'data-addon-host-lang', 'en');
    }
    if (target.headerControl === 'close') {
      return findElementDeep(rootSr, 'class', 'ag-ui-close', '');
    }
    let scope = rootSr;
    if (typeof target.nodeId === 'string' && target.nodeId) {
      scope = findElementDeep(rootSr, 'attr', 'data-ag-node-id', target.nodeId);
      if (!scope) return null;
    }
    if (typeof target.itemId === 'string' && target.itemId && typeof target.actionId === 'string' && target.actionId) {
      return findElementDeep(scope, 'attr2', ['data-ag-item-id', 'data-ag-action-id'], [target.itemId, target.actionId]);
    }
    if (typeof target.itemId === 'string' && target.itemId) {
      return findElementDeep(scope, 'attr', 'data-ag-item-id', target.itemId);
    }
    if (typeof target.actionId === 'string' && target.actionId) {
      return findElementDeep(scope, 'attr', 'data-ag-action-id', target.actionId);
    }
    if (typeof target.optionValue === 'string') {
      return findElementDeep(scope, 'attrEither', ['data-ag-tab-value', 'data-ag-segment-value'], target.optionValue);
    }
    if (target.listShowMore === true) {
      return findElementDeep(scope, 'attr', 'data-ag-list-show-more', '1');
    }
    return scope === rootSr ? null : unwrapMockFieldControl(scope);
  }

  function makeHarnessDomEvent(type, targetEl, extra = {}) {
    const trusted = extra.trusted !== false;
    return {
      type,
      isTrusted: trusted,
      target: targetEl,
      currentTarget: targetEl,
      bubbles: true,
      cancelable: true,
      key: extra.key,
      keyCode: extra.keyCode,
      isComposing: Boolean(extra.isComposing),
      shiftKey: Boolean(extra.shiftKey),
      ctrlKey: Boolean(extra.ctrlKey),
      metaKey: Boolean(extra.metaKey),
      altKey: Boolean(extra.altKey),
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      },
      defaultPrevented: false,
      propagationStopped: false,
    };
  }

  return Object.freeze({
    ...harness,
    testHarnessVersion: TEST_HARNESS_VERSION,
    surface: effectiveSurface,
    kernel,
    doc,
    win,
    mountPlugin,
    mountPluginDir,
    setViewport(width, height) {
      win.innerWidth = width;
      win.innerHeight = height;
      win.dispatchEvent({ type: 'resize' });
    },
    dismissToast(toastId, evOpts = {}) {
      const card = findToastCard(toastId);
      if (!card) return false;
      const closeBtn = findElementDeep(card, 'class', 'ag-toast-close', '');
      if (!closeBtn) return false;
      closeBtn.dispatchEvent(makeHarnessDomEvent('click', closeBtn, evOpts));
      return true;
    },
    triggerToastAction(toastId, evOpts = {}) {
      const card = findToastCard(toastId);
      if (!card) return { ok: false, reason: 'ERR_TOAST_NOT_FOUND' };
      const actBtn = findElementDeep(card, 'class', 'ag-toast-btn', '');
      if (!actBtn) return { ok: false, reason: 'ERR_TOAST_ACTION_NOT_FOUND' };
      actBtn.dispatchEvent(makeHarnessDomEvent('click', actBtn, evOpts));
      return { ok: true, reason: null };
    },
    respondDialog(dialogId, response = {}) {
      const dlg = findDialogElement(dialogId);
      if (!dlg) return { ok: false, reason: 'ERR_DIALOG_NOT_FOUND' };
      const action = response && response.action;
      if (action === 'escape') {
        dlg.dispatchEvent(makeHarnessDomEvent('cancel', dlg, response));
        return { ok: true, reason: null };
      }
      const sr = dlg.firstChild ? getShadowOrPrivate(dlg.firstChild) : getShadowOrPrivate(dlg);
      if (!sr) return { ok: false, reason: 'ERR_DIALOG_ROOT_MISSING' };
      if (response.value !== undefined) {
        const inputEl = findElementDeep(sr, 'tag', 'INPUT', '');
        if (inputEl) inputEl.value = String(response.value);
      }
      const attr = action === 'confirm' ? 'data-ag-dialog-confirm' : action === 'cancel' ? 'data-ag-dialog-cancel' : null;
      if (!attr) return { ok: false, reason: 'ERR_INVALID_DIALOG_ACTION' };
      const btn = findElementDeep(sr, 'attr', attr, '1');
      if (!btn) return { ok: false, reason: 'ERR_DIALOG_BUTTON_NOT_FOUND' };
      btn.dispatchEvent(makeHarnessDomEvent('click', btn, response));
      return { ok: true, reason: null };
    },
    triggerOverlayNode(overlayId, target, eventSpec = {}) {
      const overlayHost = findOverlayHostElement(overlayId);
      if (!overlayHost) return { ok: false, reason: 'ERR_OVERLAY_NOT_FOUND' };
      const el = resolveMockOverlayTarget(overlayHost, target);
      if (!el) return { ok: false, reason: 'ERR_OVERLAY_NODE_NOT_FOUND' };
      if (eventSpec.value !== undefined && typeof el.tagName === 'string') {
        const tag = el.tagName.toUpperCase();
        if (tag === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
          el.checked = Boolean(eventSpec.value);
        } else if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
          el.value = String(eventSpec.value);
        }
      }
      const type = String(eventSpec.type || 'click');
      if (type === 'focus' && typeof el.focus === 'function') el.focus();
      const ev = makeHarnessDomEvent(type, el, eventSpec);
      el.dispatchEvent(ev);
      if (!ev.propagationStopped && type === 'keydown' && eventSpec.key === 'Tab' && el !== overlayHost) {
        overlayHost.dispatchEvent(makeHarnessDomEvent('keydown', el, eventSpec));
      } else if (!ev.propagationStopped && type === 'keydown' && eventSpec.key === 'Escape') {
        win.dispatchEvent(makeHarnessDomEvent('keydown', el, eventSpec));
      }
      return { ok: true, reason: null };
    },
    closeOverlay(overlayId, evOpts = {}) {
      const overlayHost = findOverlayHostElement(overlayId);
      if (!overlayHost) return false;
      const closeBtn = resolveMockOverlayTarget(overlayHost, { headerControl: 'close' });
      if (!closeBtn) return false;
      closeBtn.dispatchEvent(makeHarnessDomEvent('click', closeBtn, evOpts));
      return true;
    },
    getOverlayCanvas(overlayId) {
      const overlays = harness.getOverlays(undefined);
      const match = overlays.find((o) => o && o.id === overlayId);
      if (!match || !match.hasCanvasBody) return null;
      const hostEl = findOverlayHostElement(overlayId);
      if (!hostEl) return null;
      const sr = getShadowOrPrivate(hostEl);
      if (!sr) return null;
      return findElementDeep(sr, 'classEither', 'ag-ui-body', 'ag-inline-body');
    },
    emitUpdateStatus(pluginId, status = {}) {
      const safeEntries = (obj) =>
        obj && typeof obj === 'object'
          ? Object.entries(obj).filter(([k]) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
          : [];
      /** @type {any} */
      const merged = Object.fromEntries([
        ...safeEntries(pluginUpdatesStore.get(pluginId)),
        ...safeEntries(status),
        ['pluginId', pluginId],
      ]);
      pluginUpdatesStore.set(pluginId, merged);
      const isSafeId = pluginId !== '__proto__' && pluginId !== 'constructor' && pluginId !== 'prototype';
      const pluginsMap = isSafeId ? Object.fromEntries([[pluginId, merged]]) : Object.create(null);
      return kernel.pushUpdateStatus({ kind: 'plugin-update-status', state: { plugins: pluginsMap } }, hostToken);
    },
    disposePlugin(pluginId) {
      mountedPluginIds.delete(pluginId);
      return harness.disposePlugin(pluginId);
    },
    dispose() {
      if (hostDisposed) return;
      hostDisposed = true;
      const disposeErrors = [];
      for (const pid of Array.from(mountedPluginIds)) {
        try {
          harness.disposePlugin(pid);
        } catch (err) {
          disposeErrors.push(err);
        }
      }
      scopeStore.clear();
      backupStore.clear();
      settingsStore.clear();
      settingsBindings.clear();
      pluginUpdatesStore.clear();
      mountedPluginIds.clear();
      pluginVersions.clear();
      pluginConfigScopeAccess.clear();
      secretsBindings.clear();
      secretsStore.clear();
      netBindings.clear();
      portLeaseStore.clear();
      abortedNetRequests.clear();
      if (kernel && typeof kernel.dispose === 'function') {
        try {
          kernel.dispose(hostToken);
        } catch (err) {
          disposeErrors.push(err);
        }
      }
      if (disposeErrors.length > 0) {
        throw new AggregateError(disposeErrors, 'ERR_TEST_HOST_DISPOSE_FAILED');
      }
    },
    markHostIgnored(el) {
      if (el && typeof el.setAttribute === 'function') {
        el.setAttribute('data-addon-host-ignore', 'true');
      }
      return el;
    },
    markSiblingAddonFixture(el, pluginId, slotId) {
      if (el && typeof el.setAttribute === 'function') {
        el.setAttribute('data-addon-host-owner', String(pluginId || ''));
        if (slotId !== undefined && slotId !== null) {
          el.setAttribute('data-addon-host-slot', String(slotId));
        }
      }
      return el;
    },
  });
}

module.exports = {
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
  TEST_HARNESS_VERSION,
  createKernelTestHarness,
  createTestHost,
};
