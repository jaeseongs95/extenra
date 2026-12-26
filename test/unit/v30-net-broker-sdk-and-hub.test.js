'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { defineAddon, h, createTestHost } = require('../../packages/sdk/src');
const { cmdInit, cmdCheck, cmdBuildOrPack } = require('../../packages/sdk/bin/ag-addon');
const { buildCuratedAllInOneUserscript, buildHubFiles } = require('../../scripts/build-hub');

function runIsolatedNodeScript(source, timeout = 10000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-'));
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

test('TC-V30-09: Main-process net-fetch-broker blocks DNS-rebinding/IMDS and enforces 0-redirect localLoopback', async () => {
  // 1. DNS pre-resolution returning IMDS / RFC1918 / loopback MUST fail before connecting
  const brokerImds = createNetFetchBroker({
    lookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
  });
  const imdsRes = await brokerImds.fetchForPlugin(
    { httpsHosts: ['rebind.example.com'], localLoopback: [], allowLoopback: false },
    'https://rebind.example.com/latest/meta-data/'
  );
  assert.equal(imdsRes.ok, false);
  assert.equal(imdsRes.reason, 'ERR_NET_PRIVATE_IP_BLOCKED');
  assert.equal(imdsRes.reason.includes('169.254.169.254'), false);
  assert.equal(imdsRes.diagnostic && imdsRes.diagnostic.code, 'ERR_NET_PRIVATE_IP_BLOCKED');
  assert.equal(imdsRes.diagnostic && imdsRes.diagnostic.category, 'permission');

  // 2. Real local loopback HTTP server verifies explicit port allowlist & 0-redirect enforcement
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'leak=1' });
      res.end(JSON.stringify({ ok: true, host: req.headers.host, cookie: req.headers.cookie || null }));
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'http://127.0.0.1:9999/secret' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const broker = createNetFetchBroker();
    // Allowed port via localhost -> normalized to 127.0.0.1, Cookie stripped, Set-Cookie stripped
    const ok = await broker.fetchForPlugin(
      { httpsHosts: [], localLoopback: [port], allowLoopback: true },
      `http://localhost:${port}/ok`,
      { headers: { Cookie: 'forbidden=1', 'X-Test': 'yes' } }
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
    assert.equal(ok.channel, 'localLoopback');
    assert.equal(ok.headers['set-cookie'], undefined);
    const body = JSON.parse(ok.bodyText);
    assert.equal(body.cookie, null);
    assert.equal(body.host, `127.0.0.1:${port}`);

    // Undeclared port rejected
    const deniedPort = await broker.fetchForPlugin(
      { httpsHosts: [], localLoopback: [port + 1], allowLoopback: true },
      `http://127.0.0.1:${port}/ok`
    );
    assert.equal(deniedPort.ok, false);
    assert.match(deniedPort.reason, /ERR_NET_LOOPBACK_PORT_NOT_ALLOWED/);

    // Redirect on localLoopback strictly forbidden (0 redirects)
    const redir = await broker.fetchForPlugin(
      { httpsHosts: [], localLoopback: [port], allowLoopback: true },
      `http://127.0.0.1:${port}/redirect`
    );
    assert.equal(redir.ok, false);
    assert.equal(redir.reason, 'ERR_NET_LOOPBACK_REDIRECT_FORBIDDEN');

    // REG: GET with body must NOT send Content-Length header; cross-host HTTPS redirect MUST strip Authorization
    const capturedReqOpts = [];
    const mockHttps = {
      request(opts, cb) {
        capturedReqOpts.push(opts);
        const listeners = {};
        const reqObj = {
          setTimeout() {},
          on(ev, fn) {
            listeners[ev] = fn;
          },
          write() {},
          destroy() {},
          end() {
            const isFirst = capturedReqOpts.length === 1;
            const resListeners = {};
            const resObj = {
              statusCode: isFirst ? 302 : 200,
              statusMessage: isFirst ? 'Found' : 'OK',
              headers: isFirst ? { location: 'https://cdn.b.example/final' } : {},
              resume() {},
              on(ev, fn) {
                resListeners[ev] = fn;
              },
            };
            cb(resObj);
            if (!isFirst) {
              if (resListeners.data) resListeners.data(Buffer.from('DONE'));
              if (resListeners.end) resListeners.end();
            }
          },
        };
        return reqObj;
      },
    };
    const brokerRedir = createNetFetchBroker({
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: mockHttps,
    });
    const redirRes = await brokerRedir.fetchForPlugin(
      { httpsHosts: ['api.a.example', 'cdn.b.example'], localLoopback: [], allowLoopback: false },
      'https://api.a.example/start',
      { method: 'GET', body: 'ignored-on-get', headers: { Authorization: 'Bearer SECRET', 'X-Keep': 'yes' } }
    );
    assert.equal(redirRes.ok, true);
    assert.equal(capturedReqOpts.length, 2);
    assert.equal(capturedReqOpts[0].headers['Content-Length'], undefined, 'REG: GET must not emit Content-Length');
    assert.equal(capturedReqOpts[0].headers.Authorization, 'Bearer SECRET');
    assert.equal(capturedReqOpts[1].headers.Authorization, undefined, 'REG: Cross-host redirect must strip Authorization');
    assert.equal(capturedReqOpts[1].headers['X-Keep'], 'yes');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('TC-V30-10: Remote Web host bridge netFetch allows httpsHosts via GM_xmlhttpRequest and blocks localLoopback', async () => {
  const seen = [];
  let mockResp = { status: 200, statusText: 'OK', responseText: '{"ok":true}' };
  const bridge = createRemoteHostBridge({
    profileId: 'antigravity-remote-web',
    forbiddenNetHosts: ['antigravity.google.com', 'accounts.google.com'],
    netBindings: {
      'rw-addon': { httpsHosts: ['api.example.com'] },
    },
    netTransport(req) {
      seen.push(req);
      req.onload(mockResp);
    },
  });

  const ok = await bridge.port.netFetch('rw-addon', 'https://api.example.com/v1/ping', {
    headers: { Cookie: 'bad=1', 'X-Safe': '1' },
  });
  assert.equal(ok.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].anonymous, true);
  assert.equal(Object.getPrototypeOf(seen[0].headers), null);
  assert.deepEqual({ ...seen[0].headers }, { 'X-Safe': '1' });

  // REG: Redirect finalUrl to disallowed host MUST fail closed, and oversized body MUST fail
  mockResp = { status: 200, statusText: 'OK', responseText: 'secret', finalUrl: 'https://evil.example.com/leak' };
  const badRedirect = await bridge.port.netFetch('rw-addon', 'https://api.example.com/v1/redir');
  assert.equal(badRedirect.ok, false);
  assert.match(badRedirect.reason, /ERR_NET_REDIRECT_FORBIDDEN/);

  mockResp = { status: 200, statusText: 'OK', responseText: 'x'.repeat(2048) };
  const tooLarge = await bridge.port.netFetch('rw-addon', 'https://api.example.com/v1/big', { maxResponseBytes: 1024 });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, 'ERR_NET_RESPONSE_TOO_LARGE');

  // Multi-byte UTF-8 response (500 UTF-16 code units = 1500 UTF-8 bytes) MUST trip 1024-byte cap
  mockResp = { status: 200, statusText: 'OK', responseText: '한'.repeat(500) };
  const tooLargeUtf8 = await bridge.port.netFetch('rw-addon', 'https://api.example.com/v1/utf8', { maxResponseBytes: 1024 });
  assert.equal(tooLargeUtf8.ok, false);
  assert.equal(tooLargeUtf8.reason, 'ERR_NET_RESPONSE_TOO_LARGE');

  const loopDenied = await bridge.port.netFetch('rw-addon', 'http://127.0.0.1:11434/api/tags');
  assert.equal(loopDenied.ok, false);
  assert.equal(loopDenied.reason, 'ERR_NET_LOOPBACK_NOT_SUPPORTED');
});

test('TC-V30-11: @extenra/sdk parity harness (Desktop vs Remote Web) and extenra-addon / ag-addon CLI init/check/pack', async () => {
  const addon = defineAddon({
    setup(ctx) {
      ctx.ui.registerStatusItem({ id: 'btn', label: ctx.env.surface });
      ctx.ui.openPopup({
        title: 'Demo',
        tree: h('stack', { id: 'r' }, [h('text', { id: 't', text: ctx.env.surface })]),
      });
    },
  });
  const manifest = {
    schemaVersion: 4,
    pluginId: 'parity-addon',
    displayName: 'Parity Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: {
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434] },
      configBridge: { scopes: [{ scopeId: 'host:cfg', access: 'ro' }] },
    },
  };

  const desktopHost = createTestHost({ surface: 'desktop' });
  const remoteHost = createTestHost({ surface: 'remote-web' });
  const dCtx = await desktopHost.mountPlugin(manifest, addon.setup);
  const rCtx = await remoteHost.mountPlugin(manifest, addon.setup);

  assert.equal(dCtx.env.surface, 'desktop');
  assert.equal(dCtx.env.capabilities.hasLocalLoopback, true);
  assert.ok(dCtx.configBridge);

  assert.equal(rCtx.env.surface, 'remote-web');
  assert.equal(rCtx.env.capabilities.hasLocalLoopback, false);
  assert.equal(rCtx.configBridge, undefined);

  // CLI init -> check -> pack + unsafe sink detection
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sdk-cli-'));
  try {
    const initRes = cmdInit(tmpDir, 'demo-sdk-addon');
    assert.equal(initRes.ok, true);
    const checkOk = cmdCheck(tmpDir);
    assert.equal(checkOk.ok, true);
    const packOk = cmdBuildOrPack(tmpDir, 'pack');
    assert.equal(packOk.ok, true);
    assert.ok(fs.existsSync(path.join(tmpDir, 'dist', 'SHA256SUMS.txt')));

    // Inject unsafe innerHTML sink -> check MUST fail
    fs.appendFileSync(path.join(tmpDir, 'src', 'index.js'), '\ndocument.body.innerHTML = "xss";\n', 'utf8');
    const checkBad = cmdCheck(tmpDir);
    assert.equal(checkBad.ok, false);
    assert.ok(checkBad.errors.some((e) => /Unsafe DOM\/eval sink/i.test(e)));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V30-12: 1-Click Hub Safari routing guard & curated all-in-one closed Shadow DOM + GM_* closure shadowing (live VM)', async () => {
  const demoBundleSrc = [
    'module.exports = function activate(addonHost) {',
    '  const gmSnapshot = {',
    '    GM: typeof GM,',
    '    GM_xmlhttpRequest: typeof GM_xmlhttpRequest,',
    '    GM_getValue: typeof GM_getValue,',
    '    GM_setValue: typeof GM_setValue,',
    '    GM_deleteValue: typeof GM_deleteValue,',
    '    GM_addStyle: typeof GM_addStyle,',
    '    GM_info: typeof GM_info,',
    '    GM_openInTab: typeof GM_openInTab,',
    '    GM_registerMenuCommand: typeof GM_registerMenuCommand,',
    '    GM_notification: typeof GM_notification,',
    '    GM_download: typeof GM_download,',
    '    GM_cookie: typeof GM_cookie,',
    '    unsafeWindow: typeof unsafeWindow,',
    '  };',
    '  document.documentElement.setAttribute("data-gm-probe", JSON.stringify(gmSnapshot));',
    '  addonHost.ui.showToast("hi");',
    '};',
  ].join('\n');
  const demoBundleBuf = Buffer.from(demoBundleSrc, 'utf8');
  const demoBundleSha = crypto.hash('sha256', demoBundleBuf, 'hex');
  const curated = buildCuratedAllInOneUserscript({
    packedAddons: [
      {
        pluginMeta: { pluginId: 'demo-v3', displayName: 'Demo V3', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4 },
        entryKey: 'index.js',
        rendererBundleSha256: demoBundleSha,
        bundleSnapshot: {
          entryKey: 'index.js',
          format: 'cjs',
          bundleSha256: demoBundleSha,
          files: new Map([['index.js', { buf: demoBundleBuf, sha256: demoBundleSha, realPath: 'index.js' }]]),
        },
      },
    ],
    connectHosts: ['api.example.com'],
  });
  assert.equal(curated.includes('@require'), false);

  // Execute the curated all-in-one bundle in a fresh VM with live GM_* globals and a Shadow-tracking DOM
  const attachShadowCalls = [];
  const elementsById = new Map();
  function makeVmNode(tag) {
    const attrs = Object.create(null);
    const listeners = Object.create(null);
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      textContent: '',
      value: '',
      disabled: false,
      hidden: false,
      isConnected: true,
      style: {},
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      shadowRoot: null,
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'id') {
          this.id = String(v);
          elementsById.set(this.id, this);
        }
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k);
      },
      removeAttribute(k) {
        if (k === 'id' && this.id) elementsById.delete(this.id);
        delete attrs[k];
      },
      appendChild(ch) {
        ch.parentNode = this;
        ch.parentElement = this;
        this.children.push(ch);
        this.childNodes.push(ch);
        return ch;
      },
      removeChild(ch) {
        this.children = this.children.filter((c) => c !== ch);
        this.childNodes = this.childNodes.filter((c) => c !== ch);
        ch.parentNode = null;
        ch.parentElement = null;
        return ch;
      },
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
      },
      attachShadow(init) {
        const mode = init && init.mode ? String(init.mode) : 'open';
        const sr = makeVmNode('#shadow-root');
        sr.host = this;
        sr.mode = mode;
        attachShadowCalls.push({ id: this.getAttribute('id'), mode, hostEl: this });
        this.shadowRoot = mode === 'open' ? sr : null;
        return sr;
      },
      addEventListener(ev, fn) {
        if (!listeners[ev]) listeners[ev] = [];
        listeners[ev].push(fn);
      },
      removeEventListener(ev, fn) {
        if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      focus() {
        this.focused = true;
      },
    };
    return node;
  }

  const vmDocEl = makeVmNode('html');
  const vmHead = makeVmNode('head');
  const vmBody = makeVmNode('body');
  vmDocEl.appendChild(vmHead);
  vmDocEl.appendChild(vmBody);
  const vmDoc = {
    documentElement: vmDocEl,
    head: vmHead,
    body: vmBody,
    activeElement: null,
    createElement: (tag) => makeVmNode(tag),
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(ev, fn) {
      vmDocEl.addEventListener(ev, fn);
    },
    removeEventListener(ev, fn) {
      vmDocEl.removeEventListener(ev, fn);
    },
  };

  const vmStorageMap = new Map();
  const vmLocalStorage = {
    getItem: (k) => (vmStorageMap.has(k) ? vmStorageMap.get(k) : null),
    setItem: (k, v) => vmStorageMap.set(k, String(v)),
    removeItem: (k) => vmStorageMap.delete(k),
  };
  const vmBootWarnings = [];
  const winListeners = Object.create(null);
  const vmWin = {
    document: vmDoc,
    location: {
      href: 'https://antigravity.google.com/workspace',
      origin: 'https://antigravity.google.com',
      protocol: 'https:',
      hostname: 'antigravity.google.com',
    },
    navigator: { language: 'en-US' },
    crypto: crypto.webcrypto,
    URL,
    TextEncoder,
    TextDecoder,
    console: {
      warn(...args) {
        vmBootWarnings.push(args.join(' '));
      },
      error(...args) {
        vmBootWarnings.push(args.join(' '));
      },
    },
    localStorage: vmLocalStorage,
    setTimeout,
    clearTimeout,
    addEventListener(ev, fn) {
      if (!winListeners[ev]) winListeners[ev] = [];
      winListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((f) => f !== fn);
    },
    // Live userscript GM_* globals exposed in the VM to verify closure shadowing blocks exfiltration
    GM: { xmlHttpRequest: () => 'LEAKED' },
    GM_xmlhttpRequest: () => 'LEAKED',
    GM_getValue: () => 'LEAKED',
    GM_setValue: () => 'LEAKED',
    GM_deleteValue: () => 'LEAKED',
    GM_addStyle: () => 'LEAKED',
    GM_info: { script: { name: 'LEAKED' } },
    GM_openInTab: () => 'LEAKED',
    GM_registerMenuCommand: () => 'LEAKED',
    GM_notification: () => 'LEAKED',
    GM_download: () => 'LEAKED',
    GM_cookie: () => 'LEAKED',
    unsafeWindow: { leaked: true },
  };
  vmWin.window = vmWin;
  vmWin.globalThis = vmWin;
  vmWin.self = vmWin;

  const childOutRaw = runIsolatedNodeScript(`'use strict';
const { webcrypto } = require('node:crypto');
const elementsById = new Map();
const attachShadowCalls = [];
function makeVmNode(tag) {
  const attrs = new Map();
  const listeners = Object.create(null);
  const node = {
    nodeType: 1,
    tagName: String(tag || 'div').toUpperCase(),
    className: '',
    textContent: '',
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    children: [],
    childNodes: [],
    parentNode: null,
    parentElement: null,
    shadowRoot: null,
    isConnected: true,
    setAttribute(k, v) {
      const ks = String(k);
      const vs = String(v);
      attrs.set(ks, vs);
      if (ks === 'id') elementsById.set(vs, node);
    },
    getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
    hasAttribute(k) { return attrs.has(String(k)); },
    removeAttribute(k) { attrs.delete(String(k)); },
    appendChild(ch) {
      if (ch.parentNode && ch.parentNode.removeChild) ch.parentNode.removeChild(ch);
      ch.parentNode = this;
      ch.parentElement = this.nodeType === 1 ? this : null;
      this.children.push(ch);
      this.childNodes.push(ch);
      return ch;
    },
    removeChild(ch) {
      this.children = this.children.filter((c) => c !== ch);
      this.childNodes = this.childNodes.filter((c) => c !== ch);
      ch.parentNode = null;
      ch.parentElement = null;
      return ch;
    },
    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') this.parentNode.removeChild(this);
    },
    attachShadow(init) {
      const mode = init && init.mode ? String(init.mode) : 'open';
      const sr = makeVmNode('#shadow-root');
      sr.host = this;
      sr.mode = mode;
      attachShadowCalls.push({ id: this.getAttribute('id'), mode, hostEl: this });
      this.shadowRoot = mode === 'open' ? sr : null;
      return sr;
    },
    addEventListener(ev, fn) { if (!listeners[ev]) listeners[ev] = []; listeners[ev].push(fn); },
    removeEventListener(ev, fn) { if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() { this.focused = true; },
  };
  return node;
}
const vmDocEl = makeVmNode('html');
const vmHead = makeVmNode('head');
const vmBody = makeVmNode('body');
vmDocEl.appendChild(vmHead);
vmDocEl.appendChild(vmBody);
const vmDoc = {
  documentElement: vmDocEl,
  head: vmHead,
  body: vmBody,
  activeElement: null,
  createElement: (tag) => makeVmNode(tag),
  getElementById: (id) => elementsById.get(id) || null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener(ev, fn) { vmDocEl.addEventListener(ev, fn); },
  removeEventListener(ev, fn) { vmDocEl.removeEventListener(ev, fn); },
};
const vmStorageMap = new Map();
const vmLocalStorage = {
  getItem: (k) => (vmStorageMap.has(k) ? vmStorageMap.get(k) : null),
  setItem: (k, v) => vmStorageMap.set(k, String(v)),
  removeItem: (k) => vmStorageMap.delete(k),
};
const vmBootWarnings = [];
const winListeners = Object.create(null);
const sandbox = {
  document: vmDoc,
  location: { href: 'https://antigravity.google.com/workspace', origin: 'https://antigravity.google.com', protocol: 'https:', hostname: 'antigravity.google.com' },
  navigator: { language: 'en-US' },
  crypto: webcrypto,
  URL,
  TextEncoder,
  TextDecoder,
  console: {
    warn(...args) { vmBootWarnings.push(args.join(' ')); },
    error(...args) { vmBootWarnings.push(args.join(' ')); },
  },
  localStorage: vmLocalStorage,
  setTimeout,
  clearTimeout,
  addEventListener(ev, fn) { if (!winListeners[ev]) winListeners[ev] = []; winListeners[ev].push(fn); },
  removeEventListener(ev, fn) { if (winListeners[ev]) winListeners[ev] = winListeners[ev].filter((f) => f !== fn); },
  GM: { xmlHttpRequest: () => 'LEAKED' },
  GM_xmlhttpRequest: () => 'LEAKED',
  GM_getValue: () => 'LEAKED',
  GM_setValue: () => 'LEAKED',
  GM_deleteValue: () => 'LEAKED',
  GM_addStyle: () => 'LEAKED',
  GM_info: { script: { name: 'LEAKED' } },
  GM_openInTab: () => 'LEAKED',
  GM_registerMenuCommand: () => 'LEAKED',
  GM_notification: () => 'LEAKED',
  GM_download: () => 'LEAKED',
  GM_cookie: () => 'LEAKED',
  unsafeWindow: { leaked: true },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
(function (module, exports, window, globalThis, self, document, location, navigator, crypto, URL, TextEncoder, TextDecoder, console, localStorage, setTimeout, clearTimeout, addEventListener, removeEventListener) {
${curated}
})(undefined, undefined, sandbox.window, sandbox.globalThis, sandbox.self, sandbox.document, sandbox.location, sandbox.navigator, sandbox.crypto, sandbox.URL, sandbox.TextEncoder, sandbox.TextDecoder, sandbox.console, sandbox.localStorage, sandbox.setTimeout, sandbox.clearTimeout, sandbox.addEventListener, sandbox.removeEventListener);
setTimeout(() => {
  try {
    const drawerAttach = attachShadowCalls.find((c) => c.id === 'remote-addon-host-drawer-root') || null;
    const probeRaw = vmDocEl.getAttribute('data-gm-probe');
    process.stdout.write(JSON.stringify({
      vmBootWarnings,
      hasRuntime: Boolean(sandbox.__addonHostRemoteRuntime),
      drawerAttach: drawerAttach ? { mode: drawerAttach.mode, shadowRootIsNull: drawerAttach.hostEl.shadowRoot === null } : null,
      gmXhrIsUndefined: sandbox.GM_xmlhttpRequest === undefined,
      gmGetIsUndefined: sandbox.GM_getValue === undefined,
      hostGlobalIsUndefined: sandbox['__remoteAddonHost_antigravity-remote-web'] === undefined,
      probeRaw,
    }));
  } finally {
    const ctrlKey = '__remoteAddonHost_antigravity-remote-web';
    if (sandbox[ctrlKey] && typeof sandbox[ctrlKey].dispose === 'function') sandbox[ctrlKey].dispose();
  }
}, 60);
`);
  const childOut = JSON.parse(childOutRaw);
  // 1. Auto-boot MUST have booted runtime and mounted closed Shadow DOM drawer
  assert.deepEqual(childOut.vmBootWarnings, [], `Auto-boot emitted warnings: ${childOut.vmBootWarnings.join('; ')}`);
  assert.ok(childOut.hasRuntime, 'Curated bundle must initialize __addonHostRemoteRuntime');
  assert.ok(childOut.drawerAttach, 'Auto-boot must mount the host drawer shadow container');
  assert.equal(childOut.drawerAttach.mode, 'closed', 'Curated bundle drawer MUST attach Shadow DOM with mode: "closed"');
  assert.equal(childOut.drawerAttach.shadowRootIsNull, true, 'Closed Shadow DOM hostEl.shadowRoot MUST remain null to page/addon scripts');

  // 2. SECURITY: Bootstrap captures GM_* into private closure and masks globalThis.GM_* so neither lexical nor globalThis access leaks
  assert.equal(childOut.gmXhrIsUndefined, true, 'Bootstrap MUST mask globalThis.GM_xmlhttpRequest to undefined (SECURITY)');
  assert.equal(childOut.gmGetIsUndefined, true, 'Bootstrap MUST mask globalThis.GM_getValue to undefined (SECURITY)');
  assert.equal(childOut.hostGlobalIsUndefined, true, 'Remote Web bootstrap MUST NOT expose window.__remoteAddonHost_* global (SECURITY)');
  assert.ok(childOut.probeRaw, 'Packed addon must execute during auto-boot and record GM_* probe');
  const gmProbe = JSON.parse(childOut.probeRaw);
  for (const key of [
    'GM',
    'GM_xmlhttpRequest',
    'GM_getValue',
    'GM_setValue',
    'GM_deleteValue',
    'GM_addStyle',
    'GM_info',
    'GM_openInTab',
    'GM_registerMenuCommand',
    'GM_notification',
    'GM_download',
    'GM_cookie',
    'unsafeWindow',
  ]) {
    assert.equal(gmProbe[key], 'undefined', `Packed addon closure MUST shadow ${key} to undefined (observed: ${gmProbe[key]})`);
  }

  // REG: Remote Web collector forwards v3 apiVersion & sanitized permissions (stripping localLoopback)
  const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');
  const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
  const tmpPack = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v3-remote-pack-'));
  try {
    const addonsDir = path.join(tmpPack, 'addons.d');
    const pluginsRoot = path.join(tmpPack, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'v3-net-addon', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginsRoot, 'v3-net-addon', 'src', 'index.js'),
      'module.exports = function activate(addonHost) { addonHost.ui.showToast("ok"); };',
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'v3-net-addon.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'v3-net-addon',
        displayName: 'V3 Net Addon',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      }),
      'utf8'
    );
    const collected = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir: pluginsRoot,
      configJsonPath: null,
      trustPolicyPath: null,
      remotePrefsPath: null,
    });
    assert.equal(collected.addons.length, 1);
    assert.equal(collected.addons[0].pluginMeta.apiVersion, 3);
    assert.deepEqual(collected.addons[0].pluginMeta.permissions.net.httpsHosts, ['api.example.com']);
    assert.deepEqual(collected.addons[0].pluginMeta.permissions.net.localLoopback, []);

    // Electron addon store & collectExecutableAddons forward profile.forbiddenNetHosts
    const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
    const { collectExecutableAddons } = require('../../src/adapters/electron/host-loader-builder');
    const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
    fs.mkdirSync(path.join(pluginsRoot, 'v3-forbidden-net', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(pluginsRoot, 'v3-forbidden-net', 'src', 'index.js'),
      'module.exports = function activate(addonHost) { addonHost.ui.showToast("no"); };',
      'utf8'
    );
    const forbiddenManifestObj = {
      schemaVersion: 4,
      pluginId: 'v3-forbidden-net',
      displayName: 'Forbidden Net Host',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      permissions: { net: { httpsHosts: ['accounts.google.com'] } },
    };
    fs.writeFileSync(path.join(addonsDir, 'v3-forbidden-net.json'), JSON.stringify(forbiddenManifestObj), 'utf8');
    const storeCtx = {
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: pluginsRoot,
      },
    };
    const storePort = createElectronAddonStorePort();
    const valRes = storePort.validateManifest(storeCtx, forbiddenManifestObj, { checkFilesExist: true });
    assert.equal(valRes.ok, false, 'NEW-REG: storePort.validateManifest must reject profile-forbidden net host');
    const planRes = storePort.planAddons(storeCtx);
    assert.ok(
      planRes.rejected.some((r) => r.pluginId === 'v3-forbidden-net'),
      'NEW-REG: storePort.planAddons must reject profile-forbidden net host'
    );
    const execRes = collectExecutableAddons(storeCtx.paths, {
      hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
      compatibleHostProfiles: ANTIGRAVITY_HOST_PROFILE.compatibleHostProfiles,
      supportedCapabilities: ANTIGRAVITY_HOST_PROFILE.supportedCapabilities,
      forbiddenNetHosts: ANTIGRAVITY_HOST_PROFILE.forbiddenNetHosts,
    });
    assert.equal(
      (execRes.active || []).some((a) => a.pluginId === 'v3-forbidden-net'),
      false,
      'NEW-REG: collectExecutableAddons must exclude profile-forbidden net host'
    );
    assert.ok(
      (execRes.rejected || []).some((r) => r.pluginId === 'v3-forbidden-net'),
      'NEW-REG: collectExecutableAddons must record forbidden net host in rejected'
    );
  } finally {
    fs.rmSync(tmpPack, { recursive: true, force: true });
  }

  const hubFiles = buildHubFiles({ version: '3.0.0', hostLibSha256: 'a'.repeat(64) });
  assert.ok(hubFiles['index.html'].includes('#sha256=' + 'a'.repeat(64)));
  assert.equal(/<script>/.test(hubFiles['index.html']), false, 'Hub HTML must have zero inline scripts');

  // Verify hub.js Safari routing guard in an isolated child process
  const tmpHubDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-hub-')));
  const hubFile = path.join(tmpHubDir, 'hub.cjs');
  const runnerFile = path.join(tmpHubDir, 'runner.cjs');
  let envCheck;
  try {
    fs.writeFileSync(hubFile, hubFiles['hub.js'], { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.writeFileSync(
      runnerFile,
      [
        "'use strict';",
        "const { detectBrowserEnv } = require('./hub.cjs');",
        "process.stdout.write(JSON.stringify({",
        "  safari: detectBrowserEnv('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15').isSafari,",
        "  chrome: detectBrowserEnv('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36').isSafari,",
        "}));",
      ].join('\n'),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 }
    );
    const child = spawnSync(process.execPath, [runnerFile], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    envCheck = JSON.parse(child.stdout);
  } finally {
    fs.rmSync(tmpHubDir, { recursive: true, force: true });
  }
  assert.equal(envCheck.safari, true);
  assert.equal(envCheck.chrome, false);
});
