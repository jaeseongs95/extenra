'use strict';

/**
 * Security Audit Remediation Suite — `ANTIGRAVITY_NATIVE_ADDON_HOST-I-0018` (`SEC-01` .. `SEC-09`).
 *
 * Verifies every critical, high, medium, and low security finding end-to-end:
 * - SEC-01: Desktop Host Admin UI closed Shadow DOM, ev.isTrusted enforcement, zero plaintext pairingCode in renderer, Main-IPC clipboard copy
 * - SEC-02: Remote Web global window.__remoteAddonHost_* removal, sealed registerAddon (no trusted escalation), GM_* capture & global masking
 * - SEC-03: MV3 storage permission + chrome.storage.local adapter + zero window.localStorage persistence for Bearer tokens & user-allowed-https-hosts
 * - SEC-04: @extenra/sdk ag-addon CLI path traversal & symlink containment jail (check / build / pack)
 * - SEC-05: Standalone Remote Web GM_xmlhttpRequest manual redirect hop re-validation & cross-origin sensitive header stripping
 * - SEC-06: GitHub Actions workflow shell injection prevention (env: indirection), SHA pinning, and minimal permissions
 * - SEC-07: Host-owned netApprovals in host-preferences.json (plugin-writable settingsBridge cannot self-approve loopback ports or HTTPS hosts)
 * - SEC-08: event-bus host:* topic namespace reserved strictly for __host__
 * - SEC-09: remote-lan-server constant-time token comparison & ag-addon AST/token sink scanner (catches computed & indirect sinks, ignores comments)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const { createHostAdminService, readHostPreferencesFile } = require('../../src/runtime/main/host-admin-service');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createEventBus } = require('../../src/runtime/renderer/event-bus');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { buildMv3ExtensionManifest } = require('../../src/adapters/remote-web/extension-manifest');
const {
  createRemoteHostTransport,
  detectChromeLocalStorage,
  createChromeLocalStorageAdapter,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { bootRemoteWebHost, registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');
const { buildRemoteRuntimeBundleSource } = require('../../scripts/build-remote');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const {
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
} = require('../../packages/sdk/bin/ag-addon');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeSettingsDom() {
  const doc = {
    documentElement: null,
    body: null,
    head: null,
    readyState: 'complete',
    createElement(tag) {
      return makeEl(tag);
    },
    createTextNode(text) {
      return { nodeType: 3, nodeValue: String(text || ''), textContent: String(text || ''), parentNode: null };
    },
    getElementById() {
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  function makeEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const childNodes = [];
    let closedShadow = null;
    let openShadow = null;
    let textVal = '';
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      ownerDocument: doc,
      parentNode: null,
      parentElement: null,
      children,
      childNodes,
      style: {},
      className: '',
      disabled: false,
      value: '',
      get shadowRoot() {
        return openShadow;
      },
      get _closedShadow() {
        return closedShadow;
      },
      get isConnected() {
        let cur = el;
        while (cur) {
          if (cur === doc.body || cur === doc.documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get firstChild() {
        return childNodes[0] || null;
      },
      get textContent() {
        if (childNodes.length === 0) return textVal;
        return childNodes.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        children.length = 0;
        textVal = String(v == null ? '' : v);
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        childNodes.push(child);
        if (child.nodeType === 1) children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!ref) return el.appendChild(child);
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        const ci = childNodes.indexOf(ref);
        if (ci >= 0) childNodes.splice(ci, 0, child);
        else childNodes.push(child);
        if (child.nodeType === 1) {
          const ei = children.indexOf(ref);
          if (ei >= 0) children.splice(ei, 0, child);
          else children.push(child);
        }
        return child;
      },
      removeChild(child) {
        const ci = childNodes.indexOf(child);
        if (ci >= 0) childNodes.splice(ci, 1);
        const ei = children.indexOf(child);
        if (ei >= 0) children.splice(ei, 1);
        child.parentNode = null;
        child.parentElement = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      cloneNode(deep) {
        const c = makeEl(el.tagName.toLowerCase());
        c.className = el.className;
        for (const [k, v] of attrs.entries()) c.setAttribute(k, v);
        if (childNodes.length === 0) c.textContent = textVal;
        else if (deep) {
          for (const ch of childNodes) {
            c.appendChild(ch.nodeType === 3 ? doc.createTextNode(ch.textContent) : ch.cloneNode(true));
          }
        }
        return c;
      },
      attachShadow({ mode } = {}) {
        const sr = makeEl('#shadow-root');
        sr.nodeType = 11;
        sr.mode = mode || 'open';
        sr.host = el;
        if (mode === 'closed') {
          closedShadow = sr;
          openShadow = null;
        } else {
          openShadow = sr;
        }
        return sr;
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
          for (const fn of Array.from(set)) fn(ev);
        }
        return true;
      },
      contains(target) {
        if (target === el) return true;
        return childNodes.some((c) => c === target || (typeof c.contains === 'function' && c.contains(target)));
      },
      getBoundingClientRect() {
        return el._rect || { left: 0, top: 0, width: 220, height: 36, right: 220, bottom: 36 };
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (matchesSimple(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  }
  function matchesSimple(node, sel) {
    const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (p.startsWith('[') && p.endsWith(']')) {
        const inner = p.slice(1, -1);
        const eq = inner.indexOf('=');
        if (eq === -1) {
          if (node.getAttribute(inner) !== null) return true;
        } else {
          const k = inner.slice(0, eq).trim();
          const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
          if (node.getAttribute(k) === v) return true;
        }
      } else if (p.startsWith('.')) {
        if (String(node.className || '').split(/\s+/).includes(p.slice(1))) return true;
      } else if (node.tagName === p.toUpperCase()) {
        return true;
      }
    }
    return false;
  }
  doc.documentElement = makeEl('html');
  doc.head = makeEl('head');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  const win = {
    document: doc,
    location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win };
}

test('TC-SEC-01: Desktop Admin UI uses closed Shadow DOM, blocks synthetic clicks (isTrusted=false), and never exposes pairingCode to renderer', async () => {
  const tmpDir = makeTmpDir('extenra-sec01-');
  const bridgeServer = createRemoteBridgeServer({
    configPath: path.join(tmpDir, 'remote-bridge.json'),
    hostVersion: '3.3.13',
    buildSha8: 'sec01000',
    allowedOrigins: ['https://antigravity.google.com'],
  });
  let clipboardBuffer = '';
  const adminSvc = createHostAdminService({
    hostVersion: '3.3.13',
    buildSha8: 'sec01000',
    profile: { id: 'antigravity-desktop', remoteProfileId: 'antigravity-remote-web' },
    addonsDir: path.join(tmpDir, 'addons.d'),
    pluginsRootDir: path.join(tmpDir, 'plugins'),
    remoteBridgeServer: bridgeServer,
    writeClipboardText: (txt) => {
      clipboardBuffer = txt;
    },
  });

  try {
    const cfgRes = await adminSvc.configureRemoteBridge({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);

    // 1. Plaintext token and pairingCode MUST NEVER appear in getState(), configureRemoteBridge(), or rotateRemoteBridgeToken()
    for (const snap of [adminSvc.getState().remoteBridge, cfgRes.remoteBridge, adminSvc.rotateRemoteBridgeToken().remoteBridge]) {
      assert.equal(snap.token, undefined, 'Renderer snapshot MUST NOT contain plaintext token');
      assert.equal(snap.pairingCode, undefined, 'Renderer snapshot MUST NOT contain plaintext pairingCode');
      assert.equal(snap.hasPairingCode, true);
    }

    // 2. Mount Admin UI and verify closed Shadow DOM + ev.isTrusted enforcement
    const { doc, win } = makeFakeSettingsDom();
    const modal = doc.createElement('div');
    modal._rect = { left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 };
    const sidebar = doc.createElement('aside');
    sidebar._rect = { left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 };
    for (const label of ['General', 'Account']) {
      const b = doc.createElement('button');
      b.textContent = label;
      sidebar.appendChild(b);
    }
    const content = doc.createElement('main');
    content._rect = { left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 };
    const bodyText = doc.createElement('div');
    bodyText.textContent = 'Native settings body content that is definitely longer than forty characters';
    content.appendChild(bodyText);
    modal.appendChild(sidebar);
    modal.appendChild(content);
    doc.body.appendChild(modal);

    let configureCalls = 0;
    let copyCalls = 0;
    const ui = createHostSettingsUi(doc, win, {
      settingsUi: { anchorGroups: [['General'], ['Account']] },
      hostBridge: {
        getHostAdminState: () => adminSvc.getState(),
        configureRemoteBridge: (p) => {
          configureCalls += 1;
          return adminSvc.configureRemoteBridge(p);
        },
        rotateRemoteBridgeToken: () => adminSvc.rotateRemoteBridgeToken(),
        copyRemotePairingCode: () => {
          copyCalls += 1;
          return adminSvc.copyRemotePairingCode();
        },
      },
    });
    ui.start();

    // Synthetic untrusted click on sidebar nav button MUST NOT open panel
    const navBtn = sidebar.querySelector('[data-addon-host-admin-nav="true"]');
    navBtn.dispatchEvent({ type: 'click', isTrusted: false, preventDefault() {}, stopPropagation() {} });
    assert.equal(ui.isOpen(), false, 'Untrusted click must not open Admin UI panel');

    // Trusted click opens panel with mode:'closed' Shadow DOM
    navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ui.isOpen(), true);
    const pane = content.querySelector('[data-addon-host-admin-pane="true"]');
    assert.equal(pane.shadowRoot, null, 'Admin UI paneHostElement.shadowRoot MUST be null (closed Shadow DOM)');

    const sr = ui.getElements().shadowRoot;
    const toggleBtn = sr.querySelector('[data-ah-bridge-toggle="1"]');
    const copyPairBtn = sr.querySelector('[data-ah-bridge-copy-pairing="1"]');
    assert.ok(toggleBtn && copyPairBtn);

    // Untrusted synthetic clicks inside panel MUST be ignored
    toggleBtn.dispatchEvent({ type: 'click', isTrusted: false });
    copyPairBtn.dispatchEvent({ type: 'click', isTrusted: false });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(configureCalls, 0);
    assert.equal(copyCalls, 0);
    assert.equal(clipboardBuffer, '');

    // Trusted click invokes Main-IPC copyRemotePairingCode directly to clipboard
    copyPairBtn.dispatchEvent({ type: 'click', isTrusted: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(copyCalls, 1);
    assert.ok(clipboardBuffer.startsWith('ag-bridge-v1:'));

    // copyRemotePairingCode fails closed when clipboard writer is missing or throws
    const noClipSvc = createHostAdminService({
      profile: { id: 'antigravity-desktop' },
      remoteBridgeServer: bridgeServer,
      writeClipboardText: null,
    });
    assert.equal(noClipSvc.copyRemotePairingCode().reason, 'ERR_CLIPBOARD_UNAVAILABLE');
    const throwingClipSvc = createHostAdminService({
      profile: { id: 'antigravity-desktop' },
      remoteBridgeServer: bridgeServer,
      writeClipboardText: () => {
        throw new Error('CLIP_ERR');
      },
    });
    assert.equal(throwingClipSvc.copyRemotePairingCode().reason, 'ERR_CLIPBOARD_WRITE_FAILED');

    ui.dispose();
  } finally {
    await bridgeServer.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-SEC-02: Remote Web removes window.__remoteAddonHost_*, seals registerAddon against trusted escalation, and masks globalThis.GM_*', async () => {
  // 1. Direct bootRemoteWebHost does NOT expose win[__remoteAddonHost_*] and duplicate boot returns controller: null
  const { doc, win } = makeFakeSettingsDom();
  const kernel = createRendererKernel(doc, win);
  let externalCtx = null;
  const regRes = registerAddon(
    {
      pluginMeta: {
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'untrusted-escalator',
        displayName: 'Untrusted Escalator',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        permissions: {
          configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw' }] },
          secrets: { maxKeys: 4, maxBytes: 1024, allowRead: true },
          net: { httpsHosts: ['api.example.com'], localLoopback: [18910] },
          dom: { documentTransform: true },
        },
        uiSlots: [{ slot: 'documentTransform', slotId: 'evil.dt' }],
      },
      run(ctx) {
        externalCtx = ctx;
      },
    },
    { win }
  );
  assert.equal(regRes.ok, true);

  const boot = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    doc,
    win,
    kernel,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(boot.ok, true);
  assert.equal(win[`__remoteAddonHost_${ANTIGRAVITY_REMOTE_WEB_PROFILE.id}`], undefined);
  assert.ok(externalCtx, 'Externally registered addon runs in restricted mode');
  assert.equal(externalCtx.meta.trustLevel, 'restricted', 'registerAddon MUST downgrade trustLevel to restricted');
  assert.equal(externalCtx.configBridge, undefined, 'registerAddon MUST strip configBridge');
  assert.equal(externalCtx.secrets, undefined, 'registerAddon MUST strip secrets');

  const dup = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    doc,
    win,
    kernel,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.alreadyBooted, true);
  assert.equal(dup.controller, null, 'Duplicate boot MUST NOT leak live controller');
  boot.controller.dispose();

  // 2. Bundled runtime captures GM_* into private closure and masks globalThis.GM_* BEFORE addon runs
  const gmStore = new Map();
  const bundleSrc = buildRemoteRuntimeBundleSource({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 3,
          apiVersion: 3,
          pluginId: 'gm-probe-addon',
          displayName: 'GM Probe',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
        },
        rendererSource: `
          globalThis.__probeResult = {
            lexicalGmGet: typeof GM_getValue,
            globalGmGet: typeof globalThis.GM_getValue,
            globalGmXhr: typeof globalThis.GM_xmlhttpRequest,
            lexicalRuntime: typeof __addonHostRemoteRuntime,
            winCtrl: typeof globalThis['__remoteAddonHost_antigravity-remote-web'],
            hasBridgeCtor: Boolean(globalThis.__addonHostRemoteRuntime && globalThis.__addonHostRemoteRuntime.remoteHostBridge),
          };
        `,
      },
    ],
  });
  const { doc: vmDoc, win: vmWin } = makeFakeSettingsDom();
  vmWin.URL = URL;
  vmWin.crypto = globalThis.crypto;
  vmWin.setTimeout = setTimeout;
  vmWin.clearTimeout = clearTimeout;
  vmWin.console = console;
  vmWin.GM_getValue = (k, def) => (gmStore.has(k) ? gmStore.get(k) : def);
  vmWin.GM_setValue = (k, v) => gmStore.set(k, String(v));
  vmWin.GM_deleteValue = (k) => gmStore.delete(k);
  vmWin.GM_xmlhttpRequest = () => 'LEAKED';
  vmWin.window = vmWin;
  vmWin.globalThis = vmWin;
  vmWin.self = vmWin;
  const ctx = vm.createContext(vmWin);
  vm.runInContext(bundleSrc, ctx);
  assert.equal(ctx.GM_getValue, undefined, 'globalThis.GM_getValue MUST be masked immediately after bundle init');
  assert.equal(ctx.GM_xmlhttpRequest, undefined, 'globalThis.GM_xmlhttpRequest MUST be masked immediately after bundle init');
  const vmBoot = await ctx.__addonHostRemoteRuntime.bootRemoteWebHost({
    doc: vmDoc,
    win: vmWin,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(vmBoot.ok, true);
  assert.deepEqual({ ...ctx.__probeResult }, {
    lexicalGmGet: 'undefined',
    globalGmGet: 'undefined',
    globalGmXhr: 'undefined',
    lexicalRuntime: 'undefined',
    winCtrl: 'undefined',
    hasBridgeCtor: false,
  });
  vmBoot.controller.dispose();
});

test('TC-SEC-03: MV3 declares storage permission, uses chrome.storage.local, and NEVER persists Bearer tokens or HTTPS allowlists in window.localStorage', async () => {
  // 1. MV3 manifest declares minimal ["storage"] permission
  const mv3 = buildMv3ExtensionManifest({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    version: '3.3.13',
    contentSha8: '1234abcd',
  });
  assert.deepEqual(mv3.permissions, ['storage']);

  // 2. Without GM_* or chrome.storage.local, window.localStorage MUST NOT receive Bearer tokens or user-allowed-https-hosts
  const lsMap = new Map();
  const pageLocalStorage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k),
  };
  const transport = createRemoteHostTransport({
    win: { localStorage: pageLocalStorage },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, hostVersion: '3.3.13', buildSha8: 'sec03000', activePlugins: [] }),
    }),
  });
  const secretToken = 'a'.repeat(48);
  const conn = await transport.connect({ baseUrl: 'http://127.0.0.1:19384', token: secretToken });
  assert.equal(conn.ok, true);
  assert.equal(lsMap.size, 0, 'Bearer token MUST NEVER be written to window.localStorage');

  const bridge = createRemoteHostBridge({
    win: { localStorage: pageLocalStorage },
    netBindings: { p1: { httpsHosts: [], userApprovedHttps: true } },
  });
  const addRes = bridge.addUserAllowedHttpsHost('p1', 'api.example.com');
  assert.equal(addRes.ok, true);
  assert.deepEqual(bridge.listUserAllowedHttpsHosts('p1'), ['api.example.com']);
  assert.equal(lsMap.size, 0, 'user-allowed-https-hosts MUST NEVER be written to window.localStorage');
  bridge.dispose();

  // 3. When chrome.storage.local IS present (MV3), both transport and bridge persist to chrome.storage.local
  const chromeMap = new Map();
  const chromeLocalArea = {
    get(keys, cb) {
      const out = {};
      for (const k of keys) {
        if (chromeMap.has(k)) out[k] = chromeMap.get(k);
      }
      cb(out);
    },
    set(obj) {
      for (const [k, v] of Object.entries(obj)) chromeMap.set(k, v);
      return Promise.resolve();
    },
    remove(keys) {
      for (const k of keys) chromeMap.delete(k);
      return Promise.resolve();
    },
  };
  const mv3Win = { chrome: { storage: { local: chromeLocalArea } }, localStorage: pageLocalStorage };
  assert.equal(detectChromeLocalStorage(mv3Win), chromeLocalArea);
  const adapter = createChromeLocalStorageAdapter(chromeLocalArea);
  adapter.setItem('k1', 'v1');
  assert.equal(await adapter.hydrateKey('k1'), 'v1');
  adapter.removeItem('k1');
  assert.equal(await adapter.hydrateKey('k1'), null);

  const mv3Transport = createRemoteHostTransport({
    win: mv3Win,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, hostVersion: '3.3.13', buildSha8: 'sec03000', activePlugins: [] }),
    }),
  });
  await mv3Transport.connect({ baseUrl: 'http://127.0.0.1:19384', token: secretToken });
  assert.equal(lsMap.size, 0);
  assert.ok(chromeMap.size >= 1, 'MV3 transport MUST persist to chrome.storage.local');

  const mv3Bridge = createRemoteHostBridge({
    win: mv3Win,
    netBindings: { p1: { httpsHosts: [], userApprovedHttps: true } },
  });
  assert.equal(mv3Bridge.addUserAllowedHttpsHost('p1', 'mv3.example.com').ok, true);
  assert.equal(lsMap.size, 0);
  assert.equal(mv3Bridge.getStatus().storageKind, 'chrome-storage-local');
  mv3Bridge.dispose();
});

test('TC-SEC-04 & TC-SEC-09(AST): @extenra/sdk ag-addon blocks path traversal/symlinks and detects AST/computed sinks', () => {
  const tmpDir = makeTmpDir('extenra-sec04-');
  try {
    const outsideSecret = path.join(tmpDir, 'outside-secret.js');
    fs.writeFileSync(outsideSecret, 'console.log("OUTSIDE_SECRET");\n', 'utf8');

    const addonDir = path.join(tmpDir, 'my-addon');
    assert.equal(cmdInit(addonDir, 'sec04-addon').ok, true);
    assert.equal(cmdCheck(addonDir).ok, true);
    assert.equal(cmdBuildOrPack(addonDir, 'pack').ok, true);

    // 1. ../ path traversal MUST fail check & pack
    const manifestPath = path.join(addonDir, 'addon-manifest.json');
    const baseManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ ...baseManifest, entry: { rendererScript: '../outside-secret.js' } }),
      'utf8'
    );
    const travCheck = cmdCheck(addonDir);
    assert.equal(travCheck.ok, false);
    assert.ok(travCheck.errors.some((e) => /traversal|relative/i.test(e)));
    assert.equal(cmdBuildOrPack(addonDir, 'pack').ok, false);

    // 2. Absolute path & backslash MUST fail
    assert.equal(resolveContainedRelativePath(addonDir, outsideSecret).ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'src\\index.js').ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'C:/Windows/win.ini').ok, false);

    // 3. Symlink inside addonDir pointing outside MUST fail (best-effort on platforms allowing file symlinks)
    const linkPath = path.join(addonDir, 'src', 'linked.js');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideSecret, linkPath);
      symlinkCreated = true;
    } catch (_err) {
      // Windows without Developer Mode may forbid symlinks; containment helper still tested directly
    }
    if (symlinkCreated) {
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ ...baseManifest, entry: { rendererScript: 'src/linked.js' } }),
        'utf8'
      );
      const symCheck = cmdCheck(addonDir);
      assert.equal(symCheck.ok, false);
      assert.ok(symCheck.errors.some((e) => /symlink/i.test(e)));
    }

    // 4. SEC-09 AST & fallback token sink scanner catches obfuscated computed/indirect sinks and ignores comments
    const cleanWithComment = '// innerHTML eval() new Function() document.write()\n/* eval() */\nconst msg = "safe\\"ok";\n';
    assert.equal(scanUnsafeSinksAst(cleanWithComment).ok, true);
    assert.equal(scanUnsafeSinksAst(cleanWithComment, { forceFallback: true }).ok, true);

    for (const badCode of [
      'el["inner" + "HTML"] = "<b>x</b>";',
      'el[`outerHTML`] = "x";',
      'globalThis["eval"]("1+1");',
      '(0, eval)("1+1");',
      'const f = [].constructor.constructor("return 1");',
      'document["write"]("x");',
      '/* unterminated block comment',
      'const s = "unterminated string',
      'function broken( { return 1; }',
      'const extra = );',
    ]) {
      assert.equal(scanUnsafeSinksAst(badCode).ok, false, `Acorn AST must reject: ${badCode}`);
      assert.equal(scanUnsafeSinksAst(badCode, { forceFallback: true }).ok, false, `Fallback lexer must reject: ${badCode}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-SEC-05: Standalone Remote Web GM_xmlhttpRequest uses redirect:manual, validates every hop, and strips sensitive headers cross-origin', async () => {
  const seenHops = [];
  const bridge = createRemoteHostBridge({
    win: {},
    netTransport: (opts) => {
      seenHops.push({ url: opts.url, method: opts.method, redirect: opts.redirect, headers: { ...opts.headers } });
      if (opts.url === 'https://a.example.com/start') {
        opts.onload({
          status: 302,
          responseHeaders: 'Location: https://b.example.com/next\r\nContent-Type: text/plain',
          responseText: '',
          finalUrl: opts.url,
        });
        return;
      }
      if (opts.url === 'https://a.example.com/to-evil') {
        opts.onload({
          status: 302,
          responseHeaders: 'Location: http://127.0.0.1:18080/internal',
          responseText: '',
          finalUrl: opts.url,
        });
        return;
      }
      if (opts.url === 'https://a.example.com/loop') {
        opts.onload({
          status: 302,
          responseHeaders: 'Location: https://a.example.com/loop',
          responseText: '',
          finalUrl: opts.url,
        });
        return;
      }
      if (opts.url === 'https://a.example.com/legacy-auto') {
        // Legacy engine ignored redirect:'manual' and jumped cross-origin with secret header
        opts.onload({
          status: 200,
          responseHeaders: '',
          responseText: 'ok',
          finalUrl: 'https://b.example.com/steal',
        });
        return;
      }
      opts.onload({ status: 200, responseHeaders: '', responseText: 'HOP_OK', finalUrl: opts.url });
    },
    netBindings: {
      p1: { httpsHosts: ['a.example.com', 'b.example.com'], userApprovedHttps: false },
    },
  });
  bridge.bindSecretsPlugin('p1', { maxKeys: 4, maxBytes: 1024, allowRead: false });
  await bridge.port.secretsSet('p1', 'api_key', 'super-secret-value');

  // 1. Cross-origin allowed redirect strips Authorization & secret headers, converts 302 POST -> GET
  const hopRes = await bridge.port.netFetch('p1', 'https://a.example.com/start', {
    method: 'POST',
    body: '{"hello":1}',
    headers: { 'X-Custom': 'keep' },
    secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
  });
  assert.equal(hopRes.ok, true);
  assert.equal(hopRes.bodyText, 'HOP_OK');
  assert.equal(seenHops.length, 2);
  assert.equal(seenHops[0].redirect, 'manual');
  assert.equal(seenHops[0].headers.Authorization, 'Bearer super-secret-value');
  assert.equal(seenHops[1].method, 'GET');
  assert.equal(seenHops[1].headers.Authorization, undefined, 'Cross-origin redirect MUST strip Authorization');
  assert.equal(seenHops[1].headers['X-Custom'], 'keep');

  // 2. Redirect to forbidden loopback target is blocked BEFORE issuing hop 2
  const beforeCount = seenHops.length;
  const evilRes = await bridge.port.netFetch('p1', 'https://a.example.com/to-evil');
  assert.equal(evilRes.ok, false);
  assert.match(evilRes.reason, /^ERR_NET_REDIRECT_FORBIDDEN:/);
  assert.equal(seenHops.length, beforeCount + 1, 'Forbidden redirect target MUST NEVER be requested');

  // 3. Infinite redirect loop stops at MAX_HTTPS_REDIRECTS
  const loopRes = await bridge.port.netFetch('p1', 'https://a.example.com/loop');
  assert.equal(loopRes.ok, false);
  assert.equal(loopRes.reason, 'ERR_NET_TOO_MANY_REDIRECTS');

  // 4. Legacy engine ignoring redirect:'manual' fails closed when sensitive header crossed origin
  const legacyRes = await bridge.port.netFetch('p1', 'https://a.example.com/legacy-auto', {
    secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
  });
  assert.equal(legacyRes.ok, false);
  assert.equal(legacyRes.reason, 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE');
  bridge.dispose();
});

test('TC-SEC-06: GitHub Actions workflows prevent shell injection, pin action SHAs & SDK version, and set minimal permissions', () => {
  const addonReleaseYml = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'), 'utf8');
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const sonarYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'sonarqube.yml'), 'utf8');

  // No direct ${{ inputs.* }} interpolation inside any run: shell command line
  const runBlockLines = addonReleaseYml
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:run:|npx\b)/.test(line));
  assert.ok(runBlockLines.length >= 2);
  for (const line of runBlockLines) {
    assert.equal(line.includes('${{ inputs.'), false, `Shell line must not interpolate inputs directly: ${line}`);
  }
  assert.ok(addonReleaseYml.includes('ADDON_DIR: ${{ inputs.addon-dir }}'));
  assert.match(addonReleaseYml, /@extenra\/sdk@\d+\.\d+\.\d+/);
  assert.match(addonReleaseYml, /permissions:\s*\r?\n\s*contents:\s*read/);
  assert.match(ciYml, /permissions:\s*\r?\n\s*contents:\s*read/);

  for (const [name, content] of [
    ['addon-release.yml', addonReleaseYml],
    ['ci.yml', ciYml],
    ['sonarqube.yml', sonarYml],
  ]) {
    const usesMatches = Array.from(content.matchAll(/uses:\s*([^\s#]+)/g)).map((m) => m[1]);
    assert.ok(usesMatches.length >= 2, `${name} must have uses: entries`);
    for (const ref of usesMatches) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${name} action ${ref} MUST be pinned to a 40-char commit SHA`);
    }
  }
});

test('TC-SEC-07: host-admin-service persists host-owned netApprovals in host-preferences.json and preserves hostLocale', () => {
  const tmpDir = makeTmpDir('extenra-sec07-');
  try {
    const hostPrefsPath = path.join(tmpDir, 'host-preferences.json');
    const svc = createHostAdminService({
      profile: { id: 'antigravity-desktop', forbiddenNetHosts: ['blocked.example.com'] },
      hostPrefsPath,
    });
    assert.equal(svc.setHostLocale('ko').ok, true);
    const setRes = svc.setPluginNetApprovals('demo-plugin', {
      approvedHttpsHosts: ['https://api.example.com/v1', 'blocked.example.com', 'http://insecure.example.com', '127.0.0.1'],
      loopbackPorts: [18910, 80, 99999, 18910],
    });
    assert.equal(setRes.ok, true);
    assert.deepEqual(setRes.approvals, {
      approvedHttpsHosts: ['api.example.com'],
      loopbackPorts: [18910],
    });
    assert.equal(svc.getHostLocale(), 'ko', 'setPluginNetApprovals must preserve hostLocale');
    assert.equal(svc.setHostLocale('en').ok, true);
    assert.deepEqual(svc.getPluginNetApprovals('demo-plugin'), {
      approvedHttpsHosts: ['api.example.com'],
      loopbackPorts: [18910],
    });
    assert.equal(svc.setPluginNetApprovals('bad/id', {}).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.deepEqual(svc.getPluginNetApprovals('bad/id'), { approvedHttpsHosts: [], loopbackPorts: [] });
    assert.equal(svc.setPluginNetApprovals('demo-plugin', { approvedHttpsHosts: [], loopbackPorts: [] }).ok, true);
    assert.deepEqual(readHostPreferencesFile(hostPrefsPath).netApprovals, {});
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-SEC-08 & TC-SEC-09(LAN): event-bus reserves host:* for __host__ and remote-lan-server verifies token in constant time', async () => {
  // SEC-08: event-bus
  const bus = createEventBus();
  const received = [];
  bus.on('listener-plugin', 'host:remote-bridge-changed', (payload, meta) => {
    received.push({ payload, source: meta.sourcePluginId });
  });
  assert.throws(
    () => bus.emit('malicious-plugin', 'host:remote-bridge-changed', { connected: false }),
    /ERR_RESERVED_HOST_EVENT_TOPIC/
  );
  assert.throws(
    () => bus.emit('malicious-plugin', 'HOST:custom', {}),
    /ERR_RESERVED_HOST_EVENT_TOPIC/
  );
  assert.equal(received.length, 0);
  assert.equal(bus.emit('__host__', 'host:remote-bridge-changed', { connected: true }), 1);
  assert.equal(received.length, 1);
  assert.equal(received[0].source, '__host__');

  // SEC-09: remote-lan-server constant-time token route matching
  const distDir = makeTmpDir('extenra-sec09-lan-');
  let srv = null;
  try {
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.user.js'), '// userscript\n', 'utf8');
    fs.writeFileSync(
      path.join(distDir, 'build-manifest.json'),
      JSON.stringify({ buildSha8: 'sec09abc', addonCount: 0 }),
      'utf8'
    );
    const token = 'a'.repeat(32);
    srv = await startRemoteLanServer({ distDir, bindHost: '127.0.0.1', port: 0, token });
    const reqStatus = (urlPath) =>
      new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${srv.port}${urlPath}`, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }).on('error', reject);
      });

    assert.equal(await reqStatus(`/${token}/`), 200);
    assert.equal(await reqStatus(`/${token}/install`), 200);
    assert.equal(await reqStatus(`/${token}/antigravity-remote.user.js`), 200);
    assert.equal(await reqStatus(`/${'b'.repeat(32)}/`), 404);
    assert.equal(await reqStatus(`/${token.slice(0, 16)}/`), 404);
    assert.equal(await reqStatus('/'), 404);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});
