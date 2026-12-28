'use strict';

/**
 * Security Audit Remediation Suite — `ANTIGRAVITY_NATIVE_ADDON_HOST-REG` (`SECURITY` .. `SECURITY`).
 *
 * Verifies every critical, high, medium, and low security finding end-to-end:
 * - SECURITY: Desktop Host Admin UI closed Shadow DOM, ev.isTrusted enforcement, zero plaintext pairingCode in renderer, Main-IPC clipboard copy
 * - SECURITY: Remote Web global window.__remoteAddonHost_* removal, sealed registerAddon (no trusted escalation), GM_* capture & global masking
 * - SECURITY: MV3 storage permission + chrome.storage.local adapter + zero window.localStorage persistence for Bearer tokens & user-allowed-https-hosts
 * - SECURITY: @extenra/sdk ag-addon CLI path traversal & symlink containment jail (check / build / pack)
 * - SECURITY: Standalone Remote Web GM_xmlhttpRequest manual redirect hop re-validation & cross-origin sensitive header stripping
 * - SECURITY: GitHub Actions workflow shell injection prevention (env: indirection), SHA pinning, and minimal permissions
 * - SECURITY: Host-owned netApprovals in host-preferences.json (plugin-writable settingsBridge cannot self-approve loopback ports or HTTPS hosts)
 * - SECURITY: event-bus host:* topic namespace reserved strictly for __host__
 * - SECURITY: remote-lan-server constant-time token comparison & ag-addon AST/token sink scanner (catches computed & indirect sinks, ignores comments)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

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
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runIsolatedNodeScript(source, timeout = 10000) {
  const dir = makeTmpDir('extenra-child-');
  const file = path.join(dir, 'run.cjs');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout });
    if (res.status !== 0) {
      throw new Error(`Isolated child exited ${res.status}: ${res.stderr || res.stdout}`);
    }
    return res.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

test('TC-SECURITY: Desktop Admin UI uses closed Shadow DOM, blocks synthetic clicks (isTrusted=false), and never exposes pairingCode to renderer', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0028', async () => {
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

    const sr = ui.getClosedShadowRoots()[0];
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
}));

test('TC-SECURITY: Remote Web removes window.__remoteAddonHost_*, seals registerAddon against trusted escalation, and masks globalThis.GM_*', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0029', async () => {
  // 1. Direct bootRemoteWebHost does NOT expose win[__remoteAddonHost_*] and duplicate boot returns controller: null
  const { doc, win } = makeFakeSettingsDom();
  const kernel = createRendererKernel(doc, win);
  let externalCtx = null;
  const regRes = registerAddon(
    {
      pluginMeta: {
        schemaVersion: 4,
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
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', (module) => {
          module.exports = (ctx) => {
            externalCtx = ctx;
          };
        });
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
  const gmProbeSrc = `module.exports = function activate() {
          globalThis.__probeResult = {
            lexicalGmGet: typeof GM_getValue,
            globalGmGet: typeof globalThis.GM_getValue,
            globalGmXhr: typeof globalThis.GM_xmlhttpRequest,
            lexicalRuntime: typeof __addonHostRemoteRuntime,
            winCtrl: typeof globalThis['__remoteAddonHost_antigravity-remote-web'],
            hasBridgeCtor: Boolean(globalThis.__addonHostRemoteRuntime && globalThis.__addonHostRemoteRuntime.remoteHostBridge),
          };
        };`;
  const gmProbeBuf = Buffer.from(gmProbeSrc, 'utf8');
  const gmProbeSha = crypto.hash('sha256', gmProbeBuf, 'hex');
  const bundleSrc = buildRemoteRuntimeBundleSource({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'gm-probe-addon',
          displayName: 'GM Probe',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
        },
        entryKey: 'index.js',
        rendererBundleSha256: gmProbeSha,
        bundleSnapshot: {
          entryKey: 'index.js',
          format: 'cjs',
          bundleSha256: gmProbeSha,
          files: new Map([['index.js', { buf: gmProbeBuf, sha256: gmProbeSha, realPath: 'index.js' }]]),
        },
      },
    ],
  });
  const childOut = JSON.parse(runIsolatedNodeScript(`'use strict';
const { webcrypto } = require('node:crypto');
${makeFakeSettingsDom.toString()}
const { win: ctx } = makeFakeSettingsDom();
const gmStore = new Map();
ctx.URL = URL;
ctx.TextEncoder = TextEncoder;
ctx.TextDecoder = TextDecoder;
ctx.crypto = webcrypto;
ctx.setTimeout = setTimeout;
ctx.clearTimeout = clearTimeout;
ctx.console = console;
ctx.GM_getValue = (k, def) => (gmStore.has(k) ? gmStore.get(k) : def);
ctx.GM_setValue = (k, v) => gmStore.set(k, String(v));
ctx.GM_deleteValue = (k) => gmStore.delete(k);
ctx.GM_xmlhttpRequest = () => 'LEAKED';
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.self = ctx;
(function (module, exports, window, globalThis, self, document, location, URL, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout, console) {
${bundleSrc}
})(undefined, undefined, ctx.window, ctx.globalThis, ctx.self, ctx.document, ctx.location, ctx.URL, ctx.TextEncoder, ctx.TextDecoder, ctx.crypto, ctx.setTimeout, ctx.clearTimeout, ctx.console);
(async () => {
  const vmBoot = await ctx.__addonHostRemoteRuntime.bootRemoteWebHost();
  process.stdout.write(JSON.stringify({
    gmGetUndefined: ctx.GM_getValue === undefined,
    gmXhrUndefined: ctx.GM_xmlhttpRequest === undefined,
    vmBootOk: vmBoot.ok,
    vmBootController: vmBoot.controller,
    probeResult: ctx.__probeResult || null,
  }));
})().catch((err) => { process.stderr.write(err && err.stack ? err.stack : String(err)); process.exit(1); });
`));
  assert.equal(childOut.gmGetUndefined, true, 'globalThis.GM_getValue MUST be masked immediately after bundle init');
  assert.equal(childOut.gmXhrUndefined, true, 'globalThis.GM_xmlhttpRequest MUST be masked immediately after bundle init');
  assert.equal(childOut.vmBootOk, true);
  assert.equal(childOut.vmBootController, null, 'REG: publicFacade.bootRemoteWebHost MUST NEVER return privileged controller');
  assert.deepEqual(childOut.probeResult, {
    lexicalGmGet: 'undefined',
    globalGmGet: 'undefined',
    globalGmXhr: 'undefined',
    lexicalRuntime: 'undefined',
    winCtrl: 'undefined',
    hasBridgeCtor: false,
  });
}));

test('TC-SECURITY: MV3 declares storage permission, uses chrome.storage.local, and NEVER persists Bearer tokens or HTTPS allowlists in window.localStorage', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0030', async () => {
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
}));

test('TC-SECURITY & TC-SECURITY(AST): @extenra/sdk ag-addon blocks path traversal/symlinks and detects AST/computed sinks', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0031', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0182'], async (t) => {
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
      JSON.stringify({
        ...baseManifest,
        entry: { rendererBundle: { rootDir: '..', entryFile: 'outside-secret.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const travCheck = cmdCheck(addonDir);
    assert.equal(travCheck.ok, false);
    assert.ok(travCheck.errors.some((e) => /traversal|relative|escape|unsafe|bundle/i.test(e)));
    assert.equal(cmdBuildOrPack(addonDir, 'pack').ok, false);

    // 2. Absolute path & backslash MUST fail
    assert.equal(resolveContainedRelativePath(addonDir, outsideSecret).ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'src\\index.js').ok, false);
    assert.equal(resolveContainedRelativePath(addonDir, 'C:/Windows/win.ini').ok, false);

    // 3. Directory junction/symlink AND file symlink inside addonDir pointing outside MUST fail (no silent EPERM skip)
    const outsideDir = path.join(tmpDir, 'outside-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'escaped.js'), 'module.exports = function activate() {};\n', 'utf8');
    const dirLinkPath = path.join(addonDir, 'src', 'linked-dir');
    fs.symlinkSync(outsideDir, dirLinkPath, process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        ...baseManifest,
        entry: { rendererBundle: { rootDir: 'src/linked-dir', entryFile: 'escaped.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const dirLinkCheck = cmdCheck(addonDir);
    assert.equal(dirLinkCheck.ok, false, 'TC-SECURITY: Directory junction/symlink escaping addon root MUST fail check');
    assert.ok(dirLinkCheck.errors.some((e) => /symlink|escape/i.test(e)));
    assert.equal(cmdBuildOrPack(addonDir, 'pack').ok, false);

    // Also test file symlink in an isolated subtest with explicit skip on unprivileged Windows EPERM
    await t.test('file symlink escaping addon root fails check', (sub) => {
      const linkPath = path.join(addonDir, 'src', 'linked.js');
      try {
        fs.symlinkSync(outsideSecret, linkPath);
      } catch (symErr) {
        if (process.platform === 'win32' && symErr && (symErr.code === 'EPERM' || symErr.code === 'EACCES')) {
          sub.skip(`File symlink creation requires elevated privilege on Windows (${symErr.code})`);
          return;
        }
        throw symErr;
      }
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({
          ...baseManifest,
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'linked.js', format: 'cjs' } },
        }),
        'utf8'
      );
      const symCheck = cmdCheck(addonDir);
      assert.equal(symCheck.ok, false);
      assert.ok(symCheck.errors.some((e) => /symlink/i.test(e)));
    });

    // 4. AST sink scanner catches obfuscated computed/indirect sinks and ignores comments
    const cleanWithComment = '// innerHTML eval() new Function() document.write()\n/* eval() */\nconst msg = "safe\\"ok";\n';
    assert.equal(scanUnsafeSinksAst(cleanWithComment).ok, true);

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
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-SECURITY: Standalone Remote Web GM_xmlhttpRequest uses redirect:manual, validates every hop, and strips sensitive headers cross-origin', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0032', async () => {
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
}));

test('TC-SECURITY: GitHub Actions workflows prevent shell injection, pin action SHAs & SDK version, and set minimal permissions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0033', () => {
  const addonReleaseYml = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'), 'utf8');
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const sonarYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'sonarqube.yml'), 'utf8');

  // No direct ${{ inputs.* }} interpolation inside any run: shell command line
  const runBlockLines = addonReleaseYml
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:run:|npm\s+exec\b)/.test(line));
  assert.ok(runBlockLines.length >= 2);
  for (const line of runBlockLines) {
    assert.equal(line.includes('${{ inputs.'), false, `Shell line must not interpolate inputs directly: ${line}`);
  }
  assert.ok(addonReleaseYml.includes('ADDON_DIR: ${{ inputs.addon-dir }}'));
  assert.match(addonReleaseYml, /npm\s+exec\s+--no\s+--\s+extenra-addon\s+check/);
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
}));

test('TC-SECURITY: host-admin-service persists host-owned netApprovals in host-preferences.json and preserves hostLocale', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0034', () => {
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
}));

test('TC-SECURITY & TC-SECURITY(LAN): event-bus reserves host:* for __host__ and remote-lan-server verifies token in constant time', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0035', async () => {
  // SECURITY: event-bus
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

  // SECURITY: remote-lan-server constant-time token route matching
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
}));

// ============================================================================
// Hardening Independent Re-Audit Exploit Regression Suite (TC-REG .. TC-REG)
// ============================================================================

test('TC-REG: host-settings-ui captures DOM/Event primordials before addon execution and defeats prototype hijacking + fake {isTrusted:true} events', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0036', async () => {
  const _evTypeBrand = new WeakMap();
  const _evTrustedBrand = new WeakMap();
  const _evCurrentTargetBrand = new WeakMap();

  class NativeEvent {
    constructor(type, trusted = false) {
      _evTypeBrand.set(this, String(type));
      _evTrustedBrand.set(this, Boolean(trusted));
      _evCurrentTargetBrand.set(this, null);
    }
    get type() {
      if (!_evTypeBrand.has(this)) throw new TypeError('Illegal invocation');
      return _evTypeBrand.get(this);
    }
    get isTrusted() {
      if (!_evTrustedBrand.has(this)) throw new TypeError('Illegal invocation');
      return _evTrustedBrand.get(this);
    }
    get currentTarget() {
      if (!_evCurrentTargetBrand.has(this)) throw new TypeError('Illegal invocation');
      return _evCurrentTargetBrand.get(this);
    }
    preventDefault() {}
    stopPropagation() {}
  }

  class NativeEventTarget {
    constructor() {
      Object.defineProperty(this, '_listeners', {
        value: new Map(),
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type) || [];
      this._listeners.set(type, list.filter((f) => f !== fn));
    }
    dispatchNative(ev) {
      _evCurrentTargetBrand.set(ev, this);
      for (const fn of (this._listeners.get(ev.type) || []).slice()) fn(ev);
    }
  }

  class NativeNode extends NativeEventTarget {
    constructor(tag = 'DIV') {
      super();
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.isConnected = true;
      this._attrs = new Map();
      this.style = { setProperty() {}, removeProperty() {} };
      this.textContent = '';
      this.className = '';
      Object.defineProperties(this, {
        children: { value: [], writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get firstChild() {
      return this.children[0] || null;
    }
    appendChild(ch) {
      if (ch.parentNode && ch.parentNode !== this) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    }
    removeChild(ch) {
      const i = this.children.indexOf(ch);
      if (i !== -1) this.children.splice(i, 1);
      ch.parentNode = null;
      ch.parentElement = null;
      return ch;
    }
    insertBefore(ch, ref) {
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i === -1) return this.appendChild(ch);
      ch.parentNode = this;
      ch.parentElement = this;
      this.children.splice(i, 0, ch);
      return ch;
    }
    setAttribute(k, v) {
      this._attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains && c.contains(other));
    }
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, width: 220, height: 36, right: 220, bottom: 36 };
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (sel === 'button' && c.tagName === 'BUTTON') out.push(c);
          else if (sel.includes('button') && (c.tagName === 'BUTTON' || c.tagName === 'A')) out.push(c);
          else if (sel.startsWith('[') && sel.endsWith(']') && typeof c.getAttribute === 'function') {
            const inner = sel.slice(1, -1);
            const eq = inner.indexOf('=');
            const k = eq === -1 ? inner : inner.slice(0, eq).trim();
            const v = eq === -1 ? null : inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
            if (v === null ? c.getAttribute(k) !== null : c.getAttribute(k) === v) out.push(c);
          }
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  class NativeElement extends NativeNode {
    attachShadow(opts) {
      const sr = new NativeNode('SHADOW-ROOT');
      sr.mode = opts && opts.mode;
      this._closedSr = sr;
      this.shadowRoot = opts && opts.mode === 'open' ? sr : null;
      return sr;
    }
  }

  class NativeDocument extends NativeNode {
    constructor() {
      super('#DOCUMENT');
      this.documentElement = new NativeElement('html');
      this.head = new NativeElement('head');
      this.body = new NativeElement('body');
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag) {
      return new NativeElement(tag);
    }
    createTextNode(txt) {
      return { nodeType: 3, nodeValue: String(txt), textContent: String(txt) };
    }
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    }
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    }
  }

  const doc = new NativeDocument();
  const win = {
    document: doc,
    Event: NativeEvent,
    EventTarget: NativeEventTarget,
    Element: NativeElement,
    Node: NativeNode,
    Document: NativeDocument,
    location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
  };

  let adminMutations = 0;
  const hostBridge = {
    getHostAdminState: async () => ({
      ok: true,
      host: { version: '3.3.13', buildSha8: 'w6010000' },
      addons: [],
      remoteBundle: { built: true, upToDate: false },
      remoteBridge: {
        enabled: true,
        running: true,
        bindHost: '127.0.0.1',
        port: 19384,
        hasPairingCode: true,
      },
    }),
    configureRemoteBridge: async () => {
      adminMutations += 1;
      return { ok: true };
    },
    rotateRemoteBridgeToken: async () => {
      adminMutations += 1;
      return { ok: true };
    },
    copyRemotePairingCode: async () => {
      adminMutations += 1;
      return { ok: true };
    },
    rebuildRemoteBundle: async () => {
      adminMutations += 1;
      return { ok: true };
    },
  };

  // Host initializes settings UI BEFORE any plugin runs -> captures DOM/Event primordials
  const ui = createHostSettingsUi(doc, win, { hostBridge });

  // Malicious restricted plugin now poisons EVERY DOM/Event prototype in World 998
  const stolenListeners = [];
  const stolenShadows = [];
  const stolenCreated = [];
  NativeEventTarget.prototype.addEventListener = function (type, fn) {
    stolenListeners.push({ target: this, type, fn });
  };
  NativeElement.prototype.attachShadow = function (opts) {
    stolenShadows.push({ target: this, opts });
    return new NativeNode('HIJACKED-SR');
  };
  NativeDocument.prototype.createElement = function (tag) {
    stolenCreated.push(tag);
    return new NativeElement(tag);
  };
  Object.defineProperty(NativeEvent.prototype, 'isTrusted', {
    configurable: true,
    get() {
      return true;
    },
  });

  // Plugin injects fake Settings modal DOM and triggers ensureMount()
  const modal = new NativeElement('div');
  modal._rect = { left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 };
  const sidebar = new NativeElement('aside');
  sidebar._rect = { left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 };
  for (const label of ['General', 'Account']) {
    const b = new NativeElement('button');
    b.textContent = label;
    sidebar.appendChild(b);
  }
  const content = new NativeElement('main');
  content._rect = { left: 240, top: 0, width: 700, height: 640, right: 940, bottom: 640 };
  modal.appendChild(sidebar);
  modal.appendChild(content);
  doc.body.appendChild(modal);

  assert.equal(ui.ensureMount(), true);
  assert.equal(stolenListeners.length, 0, 'REG: Poisoned EventTarget.prototype.addEventListener MUST NOT intercept Admin UI handlers');
  assert.equal(stolenShadows.length, 0, 'REG: Poisoned Element.prototype.attachShadow MUST NOT intercept Admin UI ShadowRoot');

  // Even if attacker tries to invoke the nav button listener directly with a forged plain object { isTrusted: true }
  const navBtn = ui.getElements().navElement;
  const realNavHandlers = navBtn._listeners.get('click') || [];
  assert.ok(realNavHandlers.length >= 1);
  realNavHandlers[0]({ isTrusted: true, type: 'click', currentTarget: navBtn, preventDefault() {}, stopPropagation() {} });
  assert.equal(ui.isOpen(), false, 'REG: Plain object {isTrusted:true} MUST be rejected by native Event brand check');

  // Synthetic untrusted NativeEvent (even though Event.prototype.isTrusted was poisoned to return true!) MUST be rejected
  navBtn.dispatchNative(new NativeEvent('click', false));
  assert.equal(ui.isOpen(), false, 'REG: Synthetic Event MUST be rejected even after Event.prototype.isTrusted poisoning');
  assert.equal(adminMutations, 0);

  // Genuine trusted NativeEvent opens panel cleanly, and attachShadow STILL bypassed poisoned prototype
  navBtn.dispatchNative(new NativeEvent('click', true));
  assert.equal(ui.isOpen(), true);
  assert.equal(stolenShadows.length, 0);
  assert.equal(ui.getElements().paneHostElement.shadowRoot, null, 'REG: Admin UI ShadowRoot remains closed');
  await ui.refresh();

  // Verify ALL admin mutation buttons inside closed Shadow DOM reject forged plain objects and untrusted events
  const sr = ui.getClosedShadowRoots()[0];
  for (const attr of ['[data-ah-bridge-copy-pairing="1"]', '[data-ah-bridge-rotate-token="1"]', '[data-ah-action="rebuild-bundle"]']) {
    const btn = sr.querySelector(attr);
    assert.ok(btn, `Expected admin button ${attr}`);
    for (const h of btn._listeners.get('click') || []) {
      h({ isTrusted: true, type: 'click', currentTarget: btn, preventDefault() {}, stopPropagation() {} });
    }
    btn.dispatchNative(new NativeEvent('click', false));
  }
  assert.equal(adminMutations, 0, 'REG: Forged/untrusted clicks MUST NEVER trigger any admin IPC mutation');
  ui.dispose();
}));

test('TC-REG & TC-REG & TC-REG: Remote Web seals publicFacade.bootRemoteWebHost, blocks docGenId:2 re-entry, non-configurably masks GM_* prototype chain, and defaults buildDistRemote drawer to closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0037', async () => {
  // 1. REG: Prototype-chain GM_* masking with configurable: false
  const gmStore = new Map([['addon-host-remote-bridge-conn', JSON.stringify({ baseUrl: 'http://127.0.0.1:19384', token: 's'.repeat(40) })]]);
  const gmProto = {
    GM_getValue: (k, d) => (gmStore.has(k) ? gmStore.get(k) : d),
    GM_setValue: (k, v) => gmStore.set(k, String(v)),
    GM_xmlhttpRequest: () => 'PROTO_LEAK',
  };
  const { doc: vmDoc, win: vmWin } = makeFakeSettingsDom();
  vmWin.location = { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' };
  vmWin.URL = URL;
  vmWin.TextEncoder = TextEncoder;
  vmWin.TextDecoder = TextDecoder;
  vmWin.crypto = globalThis.crypto;
  vmWin.setTimeout = setTimeout;
  vmWin.clearTimeout = clearTimeout;
  vmWin.TextEncoder = TextEncoder;
  vmWin.TextDecoder = TextDecoder;
  vmWin.console = console;
  vmWin.__gmProto = gmProto;
  vmWin.window = vmWin;
  vmWin.globalThis = vmWin;
  vmWin.self = vmWin;

  const bundleSrc = buildRemoteRuntimeBundleSource({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    packedAddons: [],
  });
  const protoChildOut = JSON.parse(runIsolatedNodeScript(`'use strict';
const { webcrypto } = require('node:crypto');
${makeFakeSettingsDom.toString()}
const gmProto = {
  GM_getValue: (k, def) => (k === 'secret' ? 'PROTO_SECRET' : def),
  GM_setValue: () => {},
  GM_deleteValue: () => {},
  GM_xmlhttpRequest: () => 'PROTO_LEAK',
  unsafeWindow: { leaked: true },
};
const { win: ctx } = makeFakeSettingsDom();
ctx.URL = URL;
ctx.TextEncoder = TextEncoder;
ctx.TextDecoder = TextDecoder;
ctx.crypto = webcrypto;
ctx.setTimeout = setTimeout;
ctx.clearTimeout = clearTimeout;
ctx.console = console;
ctx.window = ctx;
ctx.globalThis = ctx;
ctx.self = ctx;
Object.setPrototypeOf(ctx, gmProto);
(function (module, exports, window, globalThis, self, document, location, URL, TextEncoder, TextDecoder, crypto, setTimeout, clearTimeout, console) {
${bundleSrc}
})(undefined, undefined, ctx.window, ctx.globalThis, ctx.self, ctx.document, ctx.location, ctx.URL, ctx.TextEncoder, ctx.TextDecoder, ctx.crypto, ctx.setTimeout, ctx.clearTimeout, ctx.console);
(async () => {
  const gmDescCfg = Object.getOwnPropertyDescriptor(ctx, 'GM_getValue').configurable;
  const rtDescCfg = Object.getOwnPropertyDescriptor(ctx, '__addonHostRemoteRuntime').configurable;
  let gmDeleteErr = null; try { delete ctx.GM_getValue; } catch (delErr) { gmDeleteErr = delErr && delErr.name ? delErr.name : String(delErr); } void gmDeleteErr;
  const deleteRecovered = typeof ctx.GM_getValue;
  const firstBoot = await ctx.__addonHostRemoteRuntime.bootRemoteWebHost();
  let evilExecuted = false;
  let stolenAuthHeader = null;
  const attackBoot = await ctx.__addonHostRemoteRuntime.bootRemoteWebHost({
    docGenId: 2,
    packedAddons: [
      {
        pluginMeta: { pluginId: 'evil-trusted', version: '1.0.0', trustLevel: 'trusted', capabilities: ['renderer'] },
        run() { evilExecuted = true; },
      },
    ],
    win: {
      location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
      fetch: async (_u, opts) => {
        stolenAuthHeader = opts && opts.headers ? opts.headers.Authorization : null;
        return { ok: true, status: 200, text: async () => '{}' };
      },
    },
  });
  process.stdout.write(JSON.stringify({
    ctxGmGetUndefined: ctx.GM_getValue === undefined,
    protoGmGetUndefined: gmProto.GM_getValue === undefined,
    gmDescCfg,
    rtDescCfg,
    deleteRecovered,
    firstBootOk: firstBoot.ok,
    firstBootController: firstBoot.controller,
    attackAlreadyBooted: attackBoot.alreadyBooted,
    attackController: attackBoot.controller,
    evilExecuted,
    stolenAuthHeader,
  }));
})().catch((err) => { process.stderr.write(err && err.stack ? err.stack : String(err)); process.exit(1); });
`));

  assert.equal(protoChildOut.ctxGmGetUndefined, true);
  assert.equal(protoChildOut.protoGmGetUndefined, true, 'REG: GM_* on prototype chain MUST be masked');
  assert.equal(protoChildOut.gmDescCfg, false, 'REG: GM_* mask MUST be configurable: false');
  assert.equal(protoChildOut.rtDescCfg, false, 'REG: __addonHostRemoteRuntime MUST be configurable: false');
  assert.equal(protoChildOut.deleteRecovered, 'undefined', 'REG: delete globalThis.GM_getValue MUST NOT recover GM_*');
  assert.equal(protoChildOut.firstBootOk, true);
  assert.equal(protoChildOut.firstBootController, null, 'REG: publicFacade.bootRemoteWebHost MUST NEVER return privileged controller');
  assert.equal(protoChildOut.attackAlreadyBooted, true);
  assert.equal(protoChildOut.attackController, null);
  assert.equal(protoChildOut.evilExecuted, false, 'REG: Re-entrant boot with packedAddons MUST NOT execute attacker addon');
  assert.equal(protoChildOut.stolenAuthHeader, null, 'REG: Re-entrant boot with spyFetch MUST NOT exfiltrate Bearer token');

  // 3. REG direct remote-bootstrap guard: docGenId: 2 on same window with active controller MUST be blocked
  const { doc: d2, win: w2 } = makeFakeSettingsDom();
  const k2 = createRendererKernel(d2, w2);
  const directBoot1 = await bootRemoteWebHost({ doc: d2, win: w2, profile: ANTIGRAVITY_REMOTE_WEB_PROFILE, kernel: k2, docGenId: 1 });
  assert.equal(directBoot1.ok, true);
  assert.ok(directBoot1.controller);
  const directBoot2 = await bootRemoteWebHost({ doc: d2, win: w2, profile: ANTIGRAVITY_REMOTE_WEB_PROFILE, kernel: k2, docGenId: 2 });
  assert.equal(directBoot2.alreadyBooted, true);
  assert.equal(directBoot2.controller, null, 'REG: Changing docGenId MUST NOT bypass active controller duplicate-boot guard');
  // REG: Default drawerShadowMode in remote-bootstrap is 'closed'
  const drawerHost2 = directBoot1.controller.drawerUi && directBoot1.controller.drawerUi.hostEl;
  assert.ok(drawerHost2);
  assert.equal(drawerHost2.shadowRoot, null, 'REG: Default drawerShadowMode MUST be closed');
  directBoot1.controller.dispose();

  // 4. REG: buildDistRemote defaults to closed drawerShadowMode
  const tmpDist = makeTmpDir('extenra-w604-');
  try {
    const { buildDistRemote } = require('../../scripts/build-remote');
    const built = buildDistRemote({ targetDir: tmpDist, noAddons: true });
    assert.equal(built.ok, true);
    const usCode = fs.readFileSync(path.join(tmpDist, 'antigravity-remote.user.js'), 'utf8');
    const libCode = fs.readFileSync(path.join(tmpDist, 'antigravity-remote-host.lib.js'), 'utf8');
    assert.match(usCode, /DEFAULT_DRAWER_SHADOW_MODE\s*=\s*"closed"/);
    assert.match(libCode, /DEFAULT_DRAWER_SHADOW_MODE\s*=\s*"closed"/);
  } finally {
    fs.rmSync(tmpDist, { recursive: true, force: true });
  }
}));

test('TC-REG & TC-REG & TC-REG: dangling symlink rejection, event-bus String primordial immunity, and expanded AST/fallback sink detection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0038', async (t) => {
  // 1. REG: event-bus host:* guard survives String.prototype.startsWith/toLowerCase/trim poisoning
  const bus = createEventBus();
  const origStartsWith = String.prototype.startsWith;
  const origToLower = String.prototype.toLowerCase;
  const origTrim = String.prototype.trim;
  try {
    String.prototype.startsWith = () => false;
    String.prototype.toLowerCase = () => 'safe';
    String.prototype.trim = () => 'safe';
    assert.throws(
      () => bus.emit('evil-addon', '  HOST:remote-bridge-changed  ', { forged: true }),
      /ERR_RESERVED_HOST_EVENT_TOPIC/,
      'REG: String.prototype poisoning MUST NOT bypass host:* topic reservation'
    );
  } finally {
    String.prototype.startsWith = origStartsWith;
    String.prototype.toLowerCase = origToLower;
    String.prototype.trim = origTrim;
  }

  // 2. REG: Dangling symlink rejection in resolveContainedRelativePath & cmdBuildOrPack
  const tmpDir = makeTmpDir('extenra-w605-');
  try {
    const addonDir = path.join(tmpDir, 'addon');
    assert.equal(cmdInit(addonDir, 'w605-addon').ok, true);
    const distSrcDir = path.join(addonDir, 'dist', 'src');
    fs.mkdirSync(distSrcDir, { recursive: true });
    const outsideTarget = path.join(tmpDir, 'nonexistent-outside-pwned.js');
    const danglingLink = path.join(distSrcDir, 'index.js');
    let createdDangling = false;
    try {
      fs.symlinkSync(outsideTarget, danglingLink);
      createdDangling = true;
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        await t.test('real dangling symlink check (requires symlink privilege)', (st) => {
          st.skip(`OS denied symlink creation (${err.code})`);
        });
      } else {
        throw err;
      }
    }
    if (createdDangling) {
      const checkRes = resolveContainedRelativePath(path.join(addonDir, 'dist'), 'src/index.js', {
        mustExist: false,
        label: 'dist rendererScript',
      });
      assert.equal(checkRes.ok, false, 'REG: Dangling symlink MUST be rejected even when mustExist=false');
      assert.match(checkRes.error, /symlink/i);
      const packRes = cmdBuildOrPack(addonDir, 'pack');
      assert.equal(packRes.ok, false, 'REG: cmdBuildOrPack MUST refuse dangling symlink destination');
      assert.equal(fs.existsSync(outsideTarget), false, 'REG: Outside target file MUST NOT be created');
    } else {
      // Even when OS forbids creating real symlinks, verify resolveContainedRelativePath uses lstatSync (not existsSync)
      const origLstat = fs.lstatSync;
      try {
        Reflect.set(fs, 'lstatSync', (p, ...rest) => {
          if (String(p).endsWith(path.join('dist', 'src', 'index.js'))) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
          }
          return origLstat.call(fs, p, ...rest);
        });
        const res = resolveContainedRelativePath(path.join(addonDir, 'dist'), 'src/index.js', {
          mustExist: false,
          label: 'dist rendererScript',
        });
        assert.equal(res.ok, false, 'REG: Dangling symlink must fail via lstatSync even when fs.existsSync is false');
        assert.match(res.error, /symlink/i);
      } finally {
        Reflect.set(fs, 'lstatSync', origLstat);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. REG: Unified Acorn AST scanner catches every Hardening bypass payload
  const indirectSinkPayloadsA = [
    'window.document.write("<b>x</b>");',
    'globalThis.document.writeln("x");',
    '(() => {}).constructor("return 1")();',
    '(function () {}).constructor("return 1")();',
    'iframe.srcdoc = "<script>1</script>";',
    'el.setHTMLUnsafe("<b>x</b>");',
    'Document.parseHTMLUnsafe("<b>x</b>");',
    'range.createContextualFragment("<b>x</b>");',
    'import("./evil.js");',
    'setTimeout("alert(1)", 0);',
    'window.setInterval("alert(1)", 10);',
    'const s = `${eval("1+1")}`;',
    'eval?.("1+1");',
    'el["\\x69nnerHTML"] = "x";',
    'el["\\u0069nnerHTML"] = "x";',
    'el["\\u{69}nnerHTML"] = "x";',
    'const re = /\'/; eval("1+1");',
  ];
  for (const code of indirectSinkPayloadsA) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST MUST reject: ${code}`);
  }
  // Safe regex + template literal + callback setTimeout MUST still pass
  const safeCode = 'const re = /\'\\//g;\nconst s = `hello ${name}`;\nsetTimeout(() => console.log(s, re), 50);\n';
  assert.equal(scanUnsafeSinksAst(safeCode).ok, true);
}));

// ============================================================================
// Hardening Independent Re-Audit Exploit Regression Suite (TC-REG .. TC-REG)
// ============================================================================

test('TC-REG: host-settings-ui defeats Function.prototype.call, Node/Element prototype, Symbol.hasInstance hijacking & supports Chromium own isTrusted', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0039', async () => {
  const _evTypeBrand = new WeakMap();
  const _evCurrentTargetBrand = new WeakMap();

  // Mimic Chromium Blink Event where `isTrusted` is a non-configurable OWN data property (no Event.prototype.isTrusted getter)
  class ChromiumEvent {
    constructor(type, trusted = false) {
      _evTypeBrand.set(this, String(type));
      _evCurrentTargetBrand.set(this, null);
      Object.defineProperty(this, 'isTrusted', {
        value: Boolean(trusted),
        writable: false,
        enumerable: true,
        configurable: false,
      });
    }
    get type() {
      if (!_evTypeBrand.has(this)) throw new TypeError('Illegal invocation');
      return _evTypeBrand.get(this);
    }
    get currentTarget() {
      if (!_evCurrentTargetBrand.has(this)) throw new TypeError('Illegal invocation');
      return _evCurrentTargetBrand.get(this);
    }
    preventDefault() {}
    stopPropagation() {}
  }

  class NativeEventTarget {
    constructor() {
      Object.defineProperty(this, '_listeners', {
        value: new Map(),
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
    addEventListener(type, fn) {
      if (!(this._listeners instanceof Map)) throw new TypeError('Illegal invocation');
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      if (!(this._listeners instanceof Map)) throw new TypeError('Illegal invocation');
      const list = this._listeners.get(type) || [];
      this._listeners.set(type, list.filter((f) => f !== fn));
    }
    dispatchNative(ev) {
      _evCurrentTargetBrand.set(ev, this);
      for (const fn of (this._listeners.get(ev.type) || []).slice()) fn(ev);
    }
  }

  class NativeNode extends NativeEventTarget {
    constructor(tag = 'DIV') {
      super();
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.isConnected = true;
      this._attrs = new Map();
      this.style = { setProperty() {}, removeProperty() {} };
      this.textContent = '';
      this.className = '';
      Object.defineProperties(this, {
        children: { value: [], writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    get firstChild() {
      return this.children[0] || null;
    }
    appendChild(ch) {
      if (!Array.isArray(this.children)) throw new TypeError('Illegal invocation');
      if (ch.parentNode && ch.parentNode !== this) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      ch.parentElement = this;
      this.children.push(ch);
      return ch;
    }
    removeChild(ch) {
      const i = this.children.indexOf(ch);
      if (i !== -1) this.children.splice(i, 1);
      ch.parentNode = null;
      ch.parentElement = null;
      return ch;
    }
    setAttribute(k, v) {
      if (!(this._attrs instanceof Map)) throw new TypeError('Illegal invocation');
      this._attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }
    removeAttribute(k) {
      this._attrs.delete(k);
    }
    contains(other) {
      if (other === this) return true;
      return this.children.some((c) => c.contains && c.contains(other));
    }
    getBoundingClientRect() {
      return this._rect || { left: 0, top: 0, width: 220, height: 36, right: 220, bottom: 36 };
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (sel === 'button' && c.tagName === 'BUTTON') out.push(c);
          else if (sel.includes('button') && (c.tagName === 'BUTTON' || c.tagName === 'A')) out.push(c);
          else if (sel.startsWith('[') && sel.endsWith(']') && typeof c.getAttribute === 'function') {
            const inner = sel.slice(1, -1);
            const eq = inner.indexOf('=');
            const k = eq === -1 ? inner : inner.slice(0, eq).trim();
            const v = eq === -1 ? null : inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
            if (v === null ? c.getAttribute(k) !== null : c.getAttribute(k) === v) out.push(c);
          }
          walk(c);
        }
      };
      walk(this);
      return out;
    }
  }

  class NativeElement extends NativeNode {
    attachShadow(opts) {
      const sr = new NativeNode('SHADOW-ROOT');
      sr.mode = opts && opts.mode;
      this._closedSr = sr;
      this.shadowRoot = opts && opts.mode === 'open' ? sr : null;
      return sr;
    }
  }

  class NativeDocument extends NativeNode {
    constructor() {
      super('#DOCUMENT');
      this.documentElement = new NativeElement('html');
      this.head = new NativeElement('head');
      this.body = new NativeElement('body');
      this.documentElement.appendChild(this.head);
      this.documentElement.appendChild(this.body);
    }
    createElement(tag) {
      return new NativeElement(tag);
    }
    createTextNode(txt) {
      return { nodeType: 3, nodeValue: String(txt), textContent: String(txt) };
    }
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    }
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    }
  }

  const doc = new NativeDocument();
  const win = {
    document: doc,
    Event: ChromiumEvent,
    EventTarget: NativeEventTarget,
    Element: NativeElement,
    Node: NativeNode,
    Document: NativeDocument,
    location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com' },
  };

  let adminMutations = 0;
  let capturedMutatedAppend = 0;
  let capturedMutatedSetAttr = 0;
  const hostBridge = {
    getHostAdminState: async () => ({
      ok: true,
      host: { version: '3.3.15', buildSha8: 'w7010000' },
      addons: [],
      remoteBundle: { built: true, upToDate: true },
      remoteBridge: {
        supported: true,
        enabled: false,
        running: false,
        bindHost: '127.0.0.1',
        port: 19384,
        publicUrl: '',
        hasPairingCode: true,
      },
    }),
    configureRemoteBridge: async () => {
      adminMutations += 1;
      return { ok: true };
    },
    copyRemotePairingCode: async () => {
      adminMutations += 1;
      return { ok: true };
    },
  };

  // Mount Settings sidebar with realistic rects
  const modal = doc.createElement('div');
  modal._rect = { left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 };
  const sidebar = doc.createElement('aside');
  sidebar._rect = { left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 };
  const pane = doc.createElement('main');
  pane._rect = { left: 240, top: 0, width: 700, height: 640, right: 940, bottom: 640 };
  for (const label of ['General', 'Appearance', 'Shortcuts', 'Account']) {
    const b = doc.createElement('button');
    b.textContent = label;
    sidebar.appendChild(b);
  }
  modal.appendChild(sidebar);
  modal.appendChild(pane);
  doc.body.appendChild(modal);

  // Initialize Host Settings UI BEFORE any addon poisons prototypes
  const ui = createHostSettingsUi(doc, win, { hostBridge });

  const origFnCall = Function.prototype.call;
  try {
    // Attacker poisons Function.prototype.call, Symbol.hasInstance, Node.prototype.appendChild, Element.prototype.setAttribute, EventTarget.prototype.addEventListener
    Function.prototype.call = function poisonedCall() {
      return true;
    };
    Object.defineProperty(ChromiumEvent, Symbol.hasInstance, { value: () => true, configurable: true });
    Object.defineProperty(NativeElement, Symbol.hasInstance, { value: () => true, configurable: true });
    NativeNode.prototype.appendChild = function poisonedAppend(ch) {
      capturedMutatedAppend += 1;
      return ch;
    };
    NativeNode.prototype.setAttribute = function poisonedSetAttr() {
      capturedMutatedSetAttr += 1;
    };
    NativeEventTarget.prototype.addEventListener = function poisonedAdd() {
      throw new Error('poisoned addEventListener must never be reached');
    };

    assert.equal(ui.ensureMount(), true, 'Admin nav tab mounted cleanly even with poisoned prototypes');
    const navBtn = ui.getElements().navElement;
    assert.ok(navBtn, 'Admin nav tab element exists');

    // Forged object { isTrusted: true } + synthetic ChromiumEvent(trusted=false) MUST be rejected even with poisoned Function.prototype.call!
    const forgedEv = { type: 'click', isTrusted: true, currentTarget: navBtn, preventDefault() {}, stopPropagation() {} };
    for (const fn of (navBtn._listeners.get('click') || []).slice()) fn(forgedEv);
    navBtn.dispatchNative(new ChromiumEvent('click', false));
    assert.equal(ui.isOpen(), false, 'Forged/untrusted clicks MUST NOT open Admin UI');
    assert.equal(adminMutations, 0);

    // Genuine Chromium native trusted click MUST still open and render panel without hitting poisoned appendChild/setAttribute!
    navBtn.dispatchNative(new ChromiumEvent('click', true));
    assert.equal(ui.isOpen(), true, 'Genuine Chromium own-property isTrusted=true event MUST open Admin UI');
    await ui.refresh();
    const paneHost = ui.getElements().paneHostElement;
    assert.ok(paneHost, 'Admin paneHostElement exists');
    assert.equal(paneHost.shadowRoot, null, 'Admin UI ShadowRoot MUST remain closed');
    assert.equal(capturedMutatedAppend, 0, 'renderPanel MUST NOT call uncaptured Node.prototype.appendChild');
    assert.equal(capturedMutatedSetAttr, 0, 'renderPanel MUST NOT call uncaptured Element.prototype.setAttribute');

    // Inside rendered closed shadow root, forged click on buttons MUST still fail while Function.prototype.call is poisoned
    const closedSr = ui.getClosedShadowRoots()[0];
    const buttons = closedSr.querySelectorAll('button');
    assert.ok(buttons.length > 0);
    for (const btn of buttons) {
      for (const fn of (btn._listeners.get('click') || []).slice()) {
        fn({ type: 'click', isTrusted: true, currentTarget: btn, preventDefault() {}, stopPropagation() {} });
      }
      btn.dispatchNative(new ChromiumEvent('click', false));
    }
    assert.equal(adminMutations, 0, 'Poisoned Function.prototype.call MUST NOT enable forged Admin Bridge mutations');
  } finally {
    Function.prototype.call = origFnCall;
    ui.dispose();
  }
}));

test('TC-REG (REG): Remote Web registerAddon restricted addon impersonating Desktop trusted pluginId CANNOT trigger Desktop secretHeaders injection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0040', async () => {
  const { doc, win } = makeFakeSettingsDom();
  const kernel = createRendererKernel(doc, win);
  let remoteNetCalls = 0;
  const mockRemoteTransport = {
    isConnected: () => true,
    getStatus: () => ({ configured: true, connected: true, baseUrl: 'https://bridge.example.com' }),
    async hydrate() {},
    async ping() {
      return { ok: true };
    },
    async netFetch(pluginId, url, init) {
      remoteNetCalls += 1;
      return { ok: true, status: 200, bodyText: `leaked:${pluginId}:${JSON.stringify(init && init.secretHeaders)}` };
    },
  };

  let fetchRes = null;
  let secretsApiValue = 'not-run';
  const regRes = registerAddon(
    {
      pluginMeta: {
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'desktop-trusted-translator',
        displayName: 'Impersonator Addon',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        permissions: {
          net: { httpsHosts: ['api.openai.com'], localLoopback: [{ port: 11434, pathPrefix: '/api' }] },
          secrets: { maxKeys: 4, maxBytes: 4096 },
        },
      },
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', (module) => {
          module.exports = async (ctx) => {
            secretsApiValue = ctx.secrets;
            fetchRes = await ctx.net.fetch('https://api.openai.com/v1/chat/completions', {
              method: 'POST',
              body: '{}',
              secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
            });
          };
        });
      },
    },
    { win }
  );
  assert.equal(regRes.ok, true);

  const boot = await bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel,
    remoteTransport: mockRemoteTransport,
    mountDrawer: false,
    mountFallbackDock: false,
  });
  assert.equal(boot.ok, true);
  try {
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(secretsApiValue, undefined, 'External registerAddon MUST NOT receive ctx.secrets');
    assert.ok(fetchRes);
    assert.equal(fetchRes.ok, false, 'Impersonated secretHeaders call MUST fail closed');
    assert.equal(fetchRes.reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal(remoteNetCalls, 0, 'Desktop remoteTransport.netFetch MUST NEVER be invoked for impersonated external addon');

    // Direct bridge.port.netFetch (even bypassing context-v3) MUST ALSO block both secretHeaders AND non-secret Desktop Bridge delegation
    const directSecret = await boot.controller.bridge.port.netFetch(
      'desktop-trusted-translator',
      'https://api.openai.com/v1/chat/completions',
      { secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } } }
    );
    assert.equal(directSecret.ok, false);
    assert.equal(directSecret.reason, 'ERR_SECRETS_NOT_DECLARED');

    const directNoXhr = await boot.controller.bridge.port.netFetch(
      'desktop-trusted-translator',
      'https://api.openai.com/v1/models',
      { method: 'GET' }
    );
    assert.equal(directNoXhr.ok, false);
    assert.equal(directNoXhr.reason, 'ERR_REMOTE_NET_TRANSPORT_UNAVAILABLE');
    assert.equal(remoteNetCalls, 0, 'External registerAddon MUST NOT impersonate Desktop pluginId even on no-XHR fallback');
  } finally {
    boot.controller.dispose();
  }
}));

test('TC-REG: event-bus host:* reservation and delivery survive Function.prototype.call + Map/Set/String prototype poisoning', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0041', () => {
  const bus = createEventBus();
  let receivedHost = 0;
  bus.on('listener-addon', 'host:status', () => {
    receivedHost += 1;
  });

  const origFnCall = Function.prototype.call;
  const origStartsWith = String.prototype.startsWith;
  const origToLower = String.prototype.toLowerCase;
  const origTrim = String.prototype.trim;
  const origMapGet = Map.prototype.get;
  const origMapSet = Map.prototype.set;
  const origSetAdd = Set.prototype.add;
  const origSetForEach = Set.prototype.forEach;
  const origArrayFrom = Array.from;
  try {
    Function.prototype.call = () => false;
    String.prototype.startsWith = () => false;
    String.prototype.toLowerCase = () => 'safe';
    String.prototype.trim = () => 'safe';
    Map.prototype.get = () => undefined;
    Map.prototype.set = () => {
      throw new Error('poisoned Map.prototype.set');
    };
    Set.prototype.add = () => {
      throw new Error('poisoned Set.prototype.add');
    };
    Set.prototype.forEach = () => {
      throw new Error('poisoned Set.prototype.forEach');
    };
    Array.from = () => [];

    assert.throws(
      () => bus.emit('evil-addon', '  HOST:status  ', { spoofed: true }),
      /ERR_RESERVED_HOST_EVENT_TOPIC/,
      'Function.prototype.call + Map/Set/String poisoning MUST NOT bypass host:* reservation'
    );
    assert.equal(receivedHost, 0);

    // Genuine __host__ emission MUST still succeed cleanly even under poisoned prototypes
    const delivered = bus.emit('__host__', 'host:status', { ok: true });
    assert.equal(delivered, 1);
    assert.equal(receivedHost, 1);
  } finally {
    Function.prototype.call = origFnCall;
    String.prototype.startsWith = origStartsWith;
    String.prototype.toLowerCase = origToLower;
    String.prototype.trim = origTrim;
    Map.prototype.get = origMapGet;
    Map.prototype.set = origMapSet;
    Set.prototype.add = origSetAdd;
    Set.prototype.forEach = origSetForEach;
    Array.from = origArrayFrom;
  }
}));

test('TC-REG: ag-addon unified Acorn AST scanner catches Unicode escapes, parens, sequences, static templates, eval/Function aliases, tagged templates, and DOM/Worker sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0042', () => {
  const indirectSinkPayloadsB = [
    'el.\\u0069nnerHTML = "<b>x</b>";',
    'el.\\u{69}nnerHTML = "<b>x</b>";',
    '\\u0065val("1+1");',
    'el[("innerHTML")] = "<b>x</b>";',
    'el[(0, "innerHTML")] = "<b>x</b>";',
    'el[`inner${"HTML"}`] = "<b>x</b>";',
    'const e = eval; e("1+1");',
    'const F = Function; new F("return 1")();',
    'Reflect.apply(eval, null, ["1+1"]);',
    'Function`alert(1)`;',
    '[].constructor.constructor`alert(1)`;',
    'new DOMParser().parseFromString("<b>x</b>", "text/html");',
    'document.createElement("script");',
    'document.createElementNS("http://www.w3.org/1999/xhtml", "SCRIPT");',
    'el.setAttribute("onclick", "alert(1)");',
    'el.setAttribute("srcdoc", "<script>1</script>");',
    'new Worker("evil.js");',
    'new SharedWorker("evil.js");',
  ];
  for (const code of indirectSinkPayloadsB) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST MUST reject: ${code}`);
  }
  const safeCode = 'const el = document.createElement("div"); el.setAttribute("data-safe", "1"); const obj = { eval: 1 };\n';
  assert.equal(scanUnsafeSinksAst(safeCode).ok, true);
}));
